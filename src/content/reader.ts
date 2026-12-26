import { type Rule, type Settings } from '../shared/settings'
import { webProvider, type EngineId } from '../shared/catalog'
import { codeOf } from '../shared/errors'
import { cancel, newGroup, translateWithSource, type Translation } from '../shared/messages'
import { releaseTranslators } from '../shared/native'
import { hasWords, maskTerms } from '../shared/text'
import {
  attrExcluded,
  blockAt,
  composedClosest,
  excluded,
  shadowHost,
  discover,
  own,
  plainText,
  region,
  segments,
  validSelector,
  snapshot,
  isWebLabel,
  originalText,
  type Segment,
} from './segments'
import { renderSegment, syncSiblingAttrs, type Rendered } from './render'
import { showProgress } from './progress'
import { readingPosition } from './reading-position'
import { twitter, tweetBodies, replySubject } from './twitter'
import { description, profileBio, ProfileLabels } from './twitter-profile'
import { modelAliases } from '../shared/quality'
import { independentPosts } from './sites'
import { needsSense } from '../shared/senses'
import { figurativeTopic } from '../shared/social'

export type Task = {
  item: Segment
  index: number
  state: 'waiting' | 'queued' | 'working' | 'done' | 'failed'
  result?: Translation
  rendered?: Rendered
  hidden?: boolean
  provider?: EngineId
  removed?: boolean
  group?: string
  stopProgress?: () => void
  stopFailure?: () => void
  failure?: string
}

const recoveryDelays = [2000, 6000, 15000]
const attrDiffNames = new Set(['hidden', 'inert', 'aria-hidden', 'lang', 'translate', 'contenteditable'])

function hasAncestorIn(el: HTMLElement, set: Set<HTMLElement>, includeSelf = false) {
  for (
    let cur: HTMLElement | null = includeSelf ? el : (el.parentElement ?? shadowHost(el));
    cur;
    cur = cur.parentElement ?? shadowHost(cur)
  ) {
    if (set.has(cur)) return true
  }
  return false
}

export class Reader {
  running = false
  lastError?: string
  private group = newGroup()
  private tasks = new Map<HTMLElement, Task[]>()
  private pending: Task[] = []
  private active = 0
  private paused: false | 'network' | 'manual' = false
  private recovery?: AbortController
  private attempts = 0
  private probing = false
  private nearby = new WeakSet<HTMLElement>()
  private include = ''
  private path = ''
  private profile = twitter ? new ProfileLabels() : undefined
  private bio?: HTMLElement
  private roots = new Set<ShadowRoot>()
  private changes = new Set<HTMLElement>()
  private added = new Set<HTMLElement>()
  private attrs = new Set<HTMLElement>()
  private observing = false
  private timer = 0
  private observer = new MutationObserver((records) => this.onMutation(records))
  private viewport = new IntersectionObserver(
    (records) => {
      for (const record of records) {
        const parent = record.target as HTMLElement
        if (record.isIntersecting) {
          this.nearby.add(parent)
          this.enqueue(parent)
        } else this.nearby.delete(parent)
      }
    },
    { rootMargin: '450px 0px' },
  )
  constructor(
    public s: Settings,
    public rule: Rule | undefined,
    private feedback: (error?: string) => void,
    private onFailure?: (task: Task) => (() => void) | undefined,
  ) {}

  get stats() {
    let done = 0,
      failed = 0,
      total = 0
    for (const list of this.tasks.values())
      for (const task of list) {
        total++
        if (task.state === 'done') done++
        if (task.state === 'failed') failed++
      }
    return {
      running: this.running,
      busy: this.active > 0 || this.pending.length > 0,
      done,
      total,
      failed,
      lastError: this.lastError,
      scope: this.s.scope,
    }
  }
  start(scope = this.s.scope) {
    this.stop()
    this.s = { ...this.s, scope }
    this.include = region(this.s, this.rule)
    this.path = location.pathname + location.search
    if (
      (this.include && !validSelector(this.include)) ||
      (this.rule?.exclude && !validSelector(this.rule.exclude))
    ) {
      this.lastError = 'invalid'
      this.feedback(this.lastError)
      return
    }
    this.running = true
    this.syncProfile()
    this.observe()
    this.collect(document.body)
    if (!this.tasks.size && !twitter && !independentPosts()) this.feedback('noText')
  }
  private syncProfile() {
    if (!this.profile) return
    const bio = profileBio()
    if (this.bio && bio !== this.bio) this.untrack(this.bio)
    this.bio = bio
    this.profile.sync(this.s, this.rule, bio)
    if (bio && !this.tasks.has(bio))
      this.track(bio, segments(bio, this.s, this.rule?.include ?? '', this.rule, { bio: true }))
  }
  private observe(root: HTMLElement | ShadowRoot = document.documentElement) {
    if (root === document.documentElement) {
      if (this.observing) return
      this.observing = true
    }
    this.observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        'hidden',
        'inert',
        'aria-hidden',
        'lang',
        'translate',
        'contenteditable',
        ...(twitter ? ['data-testid', 'href', 'alt', 'dir'] : []),
      ],
    })
  }
  private mutate(fn: () => void) {
    // Preserve pending mutations from the application but ignore DOM writes made by this reader.
    this.onMutation(this.observer.takeRecords())
    try {
      fn()
    } finally {
      this.observer.takeRecords()
    }
  }
  private observeShadow = (root: ShadowRoot) => {
    if (this.roots.has(root)) return
    this.roots.add(root)
    this.observe(root)
  }
  private collect(root: HTMLElement) {
    const byParent = new Map<HTMLElement, Segment[]>()
    for (const item of discover(root, this.s, this.include, this.rule, this.observeShadow, this.tasks)) {
      if (this.tasks.has(item.parent)) continue
      const list = byParent.get(item.parent) ?? []
      list.push(item)
      byParent.set(item.parent, list)
    }
    for (const [parent, items] of byParent) this.track(parent, items)
  }
  private track(parent: HTMLElement, items: Segment[], immediate = false) {
    if (!items.length) return
    this.tasks.set(
      parent,
      items.map((item, index) => ({ item, index, state: 'waiting' })),
    )
    if (immediate) this.enqueue(parent)
    else this.viewport.observe(parent)
  }
  private enqueue(parent: HTMLElement) {
    for (const task of this.tasks.get(parent) ?? []) {
      if (task.state !== 'waiting' || this.paused) continue
      task.state = 'queued'
      this.pending.push(task)
    }
    this.drain()
  }
  private drain() {
    // Resume with one real paragraph. Keep the usual limit once it succeeds.
    while (this.active < (this.probing ? 1 : 4) && this.pending.length) {
      const task = this.pending.shift()!
      if (task.removed || !task.item.parent.isConnected) continue
      this.active++
      if (this.active === 1) this.feedback()
      this.execute(task).finally(() => {
        this.active--
        if (!task.removed && task.state === 'done') this.probing = false
        this.drain()
        if (!this.active) {
          if (this.paused === 'network') this.waitForNetwork()
          if (!this.paused) this.attempts = 0
          this.feedback()
        }
      })
    }
  }
  private paragraphContext(item: Segment) {
    const local =
      webProvider(this.s.provider) &&
      this.s.enhance &&
      needsSense(item.text, this.s.source, this.s.target)
    if (!this.running) return
    if (twitter) {
      if (!local || !/\b(?:helium|neon|cooked)\b/i.test(item.text)) return
      const subject = replySubject(item.parent)
      if (
        !subject ||
        this.changes.has(subject) ||
        !subject.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      )
        return
      const tasks = this.tasks.get(subject)
      if (tasks?.length !== 1) return
      const task = tasks[0]
      if (task.removed || task.state === 'failed' || task.item.hint !== item.hint) return
      const source = task.rendered ? task.item.text : snapshot(task.item, this.s, this.rule)?.text
      // A reply may echo an idiom or a model name from the focal post.
      // Carry only a fixed topic ID, never the original post or its author.
      if (source && /\bcooked\b/i.test(item.text) && figurativeTopic(source))
        return { senses: ['figurative'] }
      if (
        source &&
        [...modelAliases(source)].some(
          (name) =>
            /^(Helium|Neon)$/.test(name) && new RegExp('\\b' + name + '\\b', 'i').test(item.text),
        )
      )
        return { senses: ['ai'] }
      return
    }
    if (independentPosts() || (!local && !this.s.profiles[this.s.provider]?.pageContext)) return
    const { parent } = item
    if (
      !parent.matches('p') ||
      !parent.closest('article,main,section,[role=article]') ||
      parent.closest(
        'form,nav,aside,[role=feed],[data-testid=tweetText],.comment,.comments,.reply,.status__content__text,.tweet-content,.quote-text',
      )
    )
      return
    const sibling = (previous: Element | null, following = false) => {
      if (
        !(previous instanceof HTMLElement) ||
        !previous.matches(following ? 'p' : 'p,h1,h2,h3,h4,h5,h6') ||
        this.changes.has(previous)
      )
        return
      const list = this.tasks.get(previous)
      if (list?.length !== 1) return
      const task = list[0]
      if (
        task.removed ||
        (!local && task.state !== 'working' && task.state !== 'done') ||
        task.item.hint !== item.hint
      )
        return
      // Translation-only mode may have wrapped or changed the source text.
      // A prior verified snapshot is usable locally while its nodes are current.
      if (
        local &&
        this.s.mode === 'only' &&
        task.rendered &&
        !previous.isContentEditable &&
        previous.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
        task.item.nodes.every((n) => previous.contains(n))
      )
        return task.item.text
      // Re-validate the actual source, never read adjacent textContent. A page
      // can change a previously eligible element to hidden or editable at any time.
      const check = snapshot(task.item, this.s, this.rule)
      if (check && check.text === task.item.text) return check.text
    }
    const before = sibling(parent.previousElementSibling)
    if (!local) return { webPrevious: before }
    // The adjacent source stays in this page. The messaging layer reduces it
    // to a list of topic IDs. No cross-post context or additional HTTP call.
    const after = sibling(parent.nextElementSibling, true)
    return { localContext: [before?.slice(-240), after?.slice(0, 240)].filter(Boolean).join(' ') }
  }
  private clearFailure(task: Task) {
    task.stopFailure?.()
    task.stopFailure = undefined
  }
  private showFailure(task: Task) {
    this.clearFailure(task)
    if (task.removed || !task.item.parent.isConnected) return
    task.stopFailure = this.onFailure?.(task)
  }
  private async execute(task: Task) {
    const item = snapshot(task.item, this.s, this.rule)
    if (!item || this.changes.has(item.parent)) {
      task.state = 'waiting'
      return
    }
    this.clearFailure(task)
    task.failure = undefined
    task.item = item
    task.state = 'working'
    try {
      task.stopProgress = showProgress(item, this.s.accent)
      if (twitter || independentPosts()) task.group = newGroup()
      const translated = await translateWithSource(this.s, item.text, task.group ?? this.group, {
        hint: item.hint,
        ...this.paragraphContext(item),
        webLabel: this.s.enhance && webProvider(this.s.provider) && isWebLabel(item),
        webBio: twitter && (item.bio || item.parent.matches(description)),
      })
      if (
        task.removed ||
        !item.parent.isConnected ||
        item.nodes.some((n) => n.parentNode !== item.parent)
      )
        return
      if (this.changes.has(item.parent) || (item.bio && profileBio() !== item.parent)) return
      if (
        this.s.enhance &&
        translated.text === item.text &&
        !hasWords(maskTerms(item.text, this.s.glossary, this.s.target, { source: this.s.source }).masked)
      ) {
        // Handles and model-only posts have no translation to add.
        task.state = 'done'
        task.provider = this.s.provider
        this.feedback()
        return
      }
      let stale = false
      this.mutate(() => {
        if (
          task.removed ||
          this.changes.has(item.parent) ||
          !item.parent.isConnected ||
          item.nodes.some((n) => n.parentNode !== item.parent)
        ) {
          stale = true
          return
        }
        const resume = readingPosition(this.tasks, item.parent)
        task.result = translated
        task.hidden = false
        task.provider = this.s.provider
        task.rendered = renderSegment(item, translated, this.s, task.index)
        resume?.()
      })
      if (stale) return
      task.state = 'done'
      this.feedback()
    } catch (e) {
      if (task.removed) return
      task.state = 'failed'
      const error = codeOf(e)
      task.failure = error
      this.showFailure(task)
      // Never let a late connection error override a rate limit or permission failure.
      if (this.paused === 'manual') return
      const transient =
        this.running && webProvider(this.s.provider) && (error === 'network' || error === 'timeout')
      const notice = transient && this.attempts < recoveryDelays.length ? 'networkRetry' : error
      if (this.lastError !== notice && (!this.attempts || notice !== 'networkRetry'))
        this.feedback(notice)
      this.lastError = notice
      if (
        transient ||
        [
          'key',
          'consent',
          'permission',
          'http:401',
          'http:403',
          'http:429',
          'http:456',
          'network',
          'networkRedirect',
          'networkSetup',
          'native',
          'download',
        ].includes(error)
      ) {
        this.paused = transient ? 'network' : 'manual'
        for (const queued of this.pending) {
          queued.state = transient ? 'waiting' : 'failed'
          if (!transient) {
            queued.failure = error
            this.showFailure(queued)
          }
        }
        this.pending = []
      }
    } finally {
      task.stopProgress?.()
      task.stopProgress = undefined
    }
  }
  private waitForNetwork() {
    // VPN route changes can leave navigator.onLine true. Use bounded backoff
    // even without an online event, and wait for older requests to settle first.
    if (this.recovery || this.attempts >= recoveryDelays.length) return
    const controller = (this.recovery = new AbortController())
    const { signal } = controller
    const resume = (event?: Event) => {
      if (
        (!event || event.isTrusted) &&
        !signal.aborted &&
        !document.hidden &&
        navigator.onLine !== false
      )
        this.retry(true)
    }
    window.addEventListener('online', resume, { signal })
    document.addEventListener('visibilitychange', resume, { signal })
    const timer = window.setTimeout(resume, recoveryDelays[this.attempts])
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  }
  private clearRecovery() {
    this.recovery?.abort()
    this.recovery = undefined
    this.probing = false
  }
  private inRange(parent: HTMLElement) {
    const rect = parent.getBoundingClientRect()
    return rect.top < innerHeight + 450 && rect.bottom > -450
  }
  retry(automatic = false) {
    this.clearRecovery()
    this.attempts = automatic ? this.attempts + 1 : 0
    this.probing = automatic
    this.lastError = undefined
    this.paused = false
    for (const [parent, tasks] of this.tasks) {
      for (const task of tasks) {
        if (task.state === 'failed') {
          if (automatic && task.failure !== 'network' && task.failure !== 'timeout')
            this.lastError = task.failure
          else task.state = 'waiting'
        }
      }
      // The observer already accounts for nested scrollers. Avoid forced layout on recovery.
      if (automatic ? this.nearby.has(parent) : this.inRange(parent)) this.enqueue(parent)
    }
    this.feedback()
  }
  restyle(s: Settings) {
    this.s = s
    this.mutate(() => {
      const resume = readingPosition(this.tasks)
      for (const tasks of this.tasks.values()) {
        const ready: Task[] = []
        for (const task of tasks) {
          if (task.state !== 'done' || task.hidden || !task.result || !task.item.parent.isConnected)
            continue
          task.rendered?.restore()
          task.rendered = undefined
          ready.push(task)
        }
        for (const task of ready) {
          if (task.item.nodes.every((n) => n.parentNode === task.item.parent))
            task.rendered = renderSegment(task.item, task.result!, s, task.index)
        }
      }
      resume?.()
    })
  }
  taskAt(el: Element): Task | undefined {
    if (!el.isConnected) return
    const host = composedClosest(el, own)
    if (host instanceof HTMLElement && host.dataset.openTranslate === 'translation') {
      const direct = host.parentElement ? this.tasks.get(host.parentElement) : undefined
      if (direct && !this.changes.has(host.parentElement!)) {
        const match = direct.find((task) => !task.removed && task.rendered?.host === host)
        if (match) return match
      }
      for (const [parent, tasks] of this.tasks) {
        if (this.changes.has(parent)) continue
        const match = tasks.find((task) => !task.removed && task.rendered?.host === host)
        if (match) return match
      }
      return
    }
    if (host) return
    for (let parent: Element | null = el; parent; parent = parent.parentElement ?? shadowHost(parent)) {
      if (!(parent instanceof HTMLElement)) continue
      const tasks = this.tasks.get(parent)
      if (!tasks) continue
      if (this.changes.has(parent)) return
      const active = tasks.filter((t) => !t.removed)
      if (!active.length) return
      if (active.length === 1) return active[0]
      return (
        active.find((t) => t.item.nodes.some((n) => n === el || n.contains(el) || el.contains(n))) ??
        active[0]
      )
    }
  }
  blockText(task: Task): { original: string; translation?: string } | undefined {
    if (task.removed || !task.item.parent.isConnected) return
    const original = originalText(task.item)
    const translation = task.result ? plainText(task.result.text, task.item.marks) : undefined
    return { original, translation }
  }
  toggleBlock(task: Task): boolean {
    if (task.removed || task.state !== 'done' || !task.result || !task.item.parent.isConnected)
      return false
    if (!task.hidden && task.rendered) {
      this.mutate(() => {
        const resume = readingPosition(this.tasks, task.item.parent)
        task.rendered?.restore()
        task.rendered = undefined
        resume?.()
      })
      task.hidden = true
      return false
    }
    if (task.hidden) {
      let shown = false
      this.mutate(() => {
        if (task.item.nodes.every((n) => n.parentNode === task.item.parent)) {
          const resume = readingPosition(this.tasks, task.item.parent)
          task.rendered = renderSegment(task.item, task.result!, this.s, task.index)
          resume?.()
          shown = true
        }
      })
      if (shown) task.hidden = false
      return shown
    }
    return false
  }
  async retryBlock(task: Task, provider?: EngineId): Promise<boolean> {
    if (task.removed || !task.item.parent.isConnected) return false
    const effectiveProvider = provider ?? this.s.provider
    const priorGroup = task.group
    if (priorGroup && task.state === 'working') cancel(priorGroup)
    this.clearFailure(task)
    task.failure = undefined
    if (task.rendered) {
      this.mutate(() => {
        task.rendered?.restore()
        task.rendered = undefined
      })
    }
    const item = snapshot(task.item, this.s, this.rule)
    if (!item || this.changes.has(item.parent)) return false
    task.item = item
    task.state = 'working'
    const group = (task.group = newGroup())
    task.stopProgress?.()
    task.stopProgress = showProgress(item, this.s.accent)
    this.feedback()
    try {
      const translated = await translateWithSource(this.s, item.text, group, {
        hint: item.hint,
        ...this.paragraphContext(item),
        webLabel: this.s.enhance && webProvider(effectiveProvider) && isWebLabel(item),
        webBio: twitter && (item.bio || item.parent.matches(description)),
        override: effectiveProvider !== this.s.provider ? effectiveProvider : undefined,
      })
      if (
        task.removed ||
        task.group !== group ||
        !item.parent.isConnected ||
        item.nodes.some((n) => n.parentNode !== item.parent)
      )
        return false
      if (this.changes.has(item.parent) || (item.bio && profileBio() !== item.parent)) return false
      let stale = false
      this.mutate(() => {
        if (
          task.removed ||
          task.group !== group ||
          this.changes.has(item.parent) ||
          !item.parent.isConnected ||
          item.nodes.some((n) => n.parentNode !== item.parent)
        ) {
          stale = true
          return
        }
        const resume = readingPosition(this.tasks, item.parent)
        task.result = translated
        task.hidden = false
        task.provider = effectiveProvider
        task.rendered = renderSegment(item, translated, this.s, task.index)
        resume?.()
      })
      if (stale) return false
      task.state = 'done'
      this.feedback()
      return true
    } catch (e) {
      if (task.removed || task.group !== group) return false
      task.state = 'failed'
      const error = codeOf(e)
      task.failure = error
      this.showFailure(task)
      this.feedback(error)
      return false
    } finally {
      if (task.group === group) {
        task.stopProgress?.()
        task.stopProgress = undefined
      }
    }
  }
  original(el: Element) {
    if (this.s.mode !== 'only' || !el.isConnected) return
    const host = composedClosest(el, own)
    for (
      let parent: Element | null = host?.parentElement ?? el;
      parent;
      parent = parent.parentElement ?? shadowHost(parent)
    ) {
      if (!(parent instanceof HTMLElement)) continue
      const tasks = this.tasks.get(parent)
      if (!tasks) continue
      if (this.changes.has(parent)) return
      const item = tasks.find(
        (task) =>
          task.state === 'done' &&
          !task.hidden &&
          task.rendered &&
          (host ? task.rendered.host === host : tasks.length === 1 && !task.rendered.host),
      )
      if (item) return originalText(item.item)
      return
    }
  }
  paragraph(el: Element) {
    if (this.paused) {
      this.feedback(this.lastError)
      return
    }
    const bio = twitter && profileBio()
    const parent = bio && bio.contains(el) ? bio : blockAt(el, '', this.s.enhance)
    if (!parent || composedClosest(parent, own) || this.tasks.has(parent)) return
    if (this.rule?.exclude && !validSelector(this.rule.exclude)) return
    if (twitter && this.rule?.include && !validSelector(this.rule.include)) return
    const items = segments(parent, this.s, '', this.rule, { manual: true, bio: parent === bio })
    if (!items.length) return
    if (parent === bio) this.bio = bio
    this.track(parent, items, true)
    this.observe()
    const tree = parent.getRootNode()
    if (tree instanceof ShadowRoot) this.observeShadow(tree)
  }
  private untrack(parent: HTMLElement) {
    this.nearby.delete(parent)
    this.viewport.unobserve(parent)
    for (const task of this.tasks.get(parent) ?? []) {
      task.removed = true
      task.stopProgress?.()
      task.stopProgress = undefined
      this.clearFailure(task)
      if (task.group && task.state === 'working') cancel(task.group)
      task.rendered?.restore()
    }
    this.tasks.delete(parent)
  }
  private onMutation(records: MutationRecord[]) {
    if (!records.length) return
    const route = location.pathname + location.search
    if (this.running && this.path !== route && document.body) {
      this.path = route
      const include = twitter ? this.include : region(this.s, this.rule)
      if (twitter) {
        for (const parent of this.tasks.keys()) this.changes.add(parent)
      }
      if (twitter || include !== this.include) {
        this.include = include
        this.added.add(document.body)
      }
    }
    let removed = false
    for (const record of records) {
      if (
        record.target === document.documentElement &&
        record.type === 'childList' &&
        [...record.addedNodes, ...record.removedNodes].every(
          (n) => n instanceof HTMLElement && n.dataset.openTranslate === 'progress',
        )
      )
        continue
      const el =
        record.target instanceof ShadowRoot
          ? record.target.host
          : record.target instanceof Element
            ? record.target
            : record.target.parentElement
      if (!el || composedClosest(el, own)) continue
      const parent = this.bio?.contains(el) ? this.bio : blockAt(el, this.include, this.s.enhance)
      const isAttrDiff =
        record.type === 'attributes' &&
        record.attributeName !== null &&
        attrDiffNames.has(record.attributeName)
      if (isAttrDiff && el instanceof HTMLElement && (!parent || parent === el)) {
        this.attrs.add(el)
        continue
      }
      if (parent && (this.running || this.tasks.has(parent))) this.changes.add(parent)
      if (record.removedNodes.length) removed = true
      if (twitter) {
        if (el instanceof HTMLElement && this.tasks.has(el)) this.changes.add(el)
        if (parent) continue
        if (record.attributeName === 'href' || record.attributeName === 'alt') continue
      }
      if (
        record.type === 'childList' &&
        Array.from(record.addedNodes).every((node) => node instanceof Element && node.matches(own)) &&
        !record.removedNodes.length
      )
        continue
      if (record.type === 'attributes' && el instanceof HTMLElement) this.added.add(el)
      for (const child of record.addedNodes)
        if (
          child instanceof HTMLElement &&
          !child.matches(own) &&
          (!twitter || child.matches(tweetBodies) || child.querySelector(tweetBodies))
        )
          this.added.add(child)
    }
    if (twitter) {
      // X recycles timeline rows. Drop stale text and cancel just this
      // consumer now, before allowing a delayed response to paint it.
      if (removed)
        for (const [parent, tasks] of this.tasks) {
          const host = tasks[0].rendered?.host
          if (!parent.isConnected || (host && host.parentNode !== parent)) this.changes.add(parent)
        }
      for (const parent of this.changes) this.untrack(parent)
      this.observer.takeRecords()
    }
    if (
      !this.timer &&
      (this.changes.size ||
        this.added.size ||
        this.attrs.size ||
        (removed && this.tasks.size) ||
        (this.running && this.profile?.relevant))
    )
      this.timer = window.setTimeout(() => this.flush(), 120)
  }
  private flush() {
    this.timer = 0
    const changes = this.changes,
      added = this.added,
      attrs = this.attrs
    this.changes = new Set()
    this.added = new Set()
    this.attrs = new Set()
    this.mutate(() => {
      // Avoid quadratic work when a feed appends a large batch of new nodes.
      for (const parent of this.tasks.keys()) {
        if (!parent.isConnected || (added.size && hasAncestorIn(parent, added, true)))
          this.untrack(parent)
      }
      if (attrs.size) {
        for (const [parent, tasks] of this.tasks) {
          if (!hasAncestorIn(parent, attrs, true)) continue
          const bio = parent === this.bio
          const lang = composedClosest(parent, '[lang]')?.getAttribute('lang') || ''
          if (
            parent.isContentEditable ||
            composedClosest(parent, attrExcluded(this.rule, bio)) ||
            lang !== tasks[0].item.hint
          )
            this.untrack(parent)
          else if (attrs.has(parent)) {
            for (const task of tasks)
              if (task.rendered?.host) syncSiblingAttrs(parent, task.rendered.host)
          }
        }
      }
      if ([...this.roots].some((root) => !root.isConnected)) {
        // A single MutationObserver cannot unobserve an individual detached shadow tree.
        this.observer.disconnect()
        this.observing = false
        if (this.running || this.tasks.size) {
          this.observe()
          for (const root of this.roots) {
            if (!root.isConnected) this.roots.delete(root)
            else this.observe(root)
          }
        } else {
          this.roots.clear()
        }
      }
      if (this.running) this.syncProfile()
      for (const parent of changes) {
        if (parent === this.bio) continue
        this.untrack(parent)
        if (this.running && parent.isConnected)
          this.track(parent, segments(parent, this.s, this.include, this.rule))
      }
      if (this.running) {
        const connectedAdded = new Set<HTMLElement>()
        for (const el of added) if (el.isConnected) connectedAdded.add(el)
        for (const el of connectedAdded) {
          if (!hasAncestorIn(el, connectedAdded)) this.collect(el)
        }
        if (attrs.size) {
          const skip = excluded(this.rule)
          const eligibleAttrs = new Set<HTMLElement>()
          for (const el of attrs) {
            if (
              el.isConnected &&
              !el.isContentEditable &&
              !composedClosest(el, skip) &&
              (!connectedAdded.size || !hasAncestorIn(el, connectedAdded, true))
            )
              eligibleAttrs.add(el)
          }
          for (const el of eligibleAttrs) {
            if (!hasAncestorIn(el, eligibleAttrs)) this.collect(el)
          }
        }
      }
      if (!this.running && !this.tasks.size) {
        this.observer.disconnect()
        this.observing = false
        this.roots.clear()
      }
    })
  }
  stop() {
    const resume =
      this.path === location.pathname + location.search || !this.running
        ? readingPosition(this.tasks)
        : undefined
    this.clearRecovery()
    this.attempts = 0
    this.running = false
    this.roots.clear()
    this.observer.disconnect()
    this.observing = false
    this.viewport.disconnect()
    this.profile?.restore()
    this.bio = undefined
    clearTimeout(this.timer)
    this.timer = 0
    this.changes.clear()
    this.added.clear()
    this.attrs.clear()
    this.pending = []
    this.include = ''
    if (this.tasks.size && !twitter && !independentPosts()) cancel(this.group)
    this.group = newGroup()
    for (const parent of this.tasks.keys()) this.untrack(parent)
    resume?.()
    this.lastError = undefined
    this.paused = false
    releaseTranslators()
  }
}
