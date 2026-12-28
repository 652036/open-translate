import { type Rule, type Settings } from '../shared/settings'
import { webProvider } from '../shared/catalog'
import { codeOf } from '../shared/errors'
import { cancel, newGroup, type Translation } from '../shared/messages'
import { translateWithSource } from '../shared/translate'
import { releaseTranslators } from '../shared/native'
import { chunks, hasWords, maskTerms } from '../shared/text'
import {
  attrExcluded,
  blockAt,
  composedClosest,
  excluded,
  hidden,
  shadowHost,
  discover,
  fitsRequest,
  own,
  region,
  segments,
  validSelector,
  snapshot,
  isWebLabel,
  originalText,
  type Segment,
} from './segments'
import {
  commitSegment,
  measureSegment,
  syncSiblingAttrs,
  type PreparedSegment,
  type Rendered,
} from './render'
import { showProgress } from './progress'
import { readingPosition } from './reading-position'
import { readingHistory } from './reading-history'
import { twitter, tweetBodies, replySubject, watchPreview } from './twitter'
import { description, profileBio, ProfileLabels } from './twitter-profile'
import { modelAliases } from '../shared/quality'
import { independentPosts, siteRegion } from './sites'
import { needsSense } from '../shared/senses'
import { figurativeTopic } from '../shared/social'

type Task = {
  item: Segment
  index: number
  state: 'waiting' | 'queued' | 'working' | 'done' | 'failed'
  result?: Translation
  rendered?: Rendered
  removed?: boolean
  group?: string
  stopProgress?: () => void
  failure?: string
}

type RenderEntry = {
  task: Task
  item: Segment
  translated: Translation
  resolve: () => void
  reject: (reason: unknown) => void
}

const recoveryDelays = [2000, 6000, 15000]
const revealDelays = [150, 300, 600, 1200]
const maxDeferredParents = 100
const attrDiffNames = new Set(['hidden', 'inert', 'aria-hidden', 'lang', 'translate', 'contenteditable'])

function isOverlayNode(node: Node): boolean {
  if (!(node instanceof Element)) return false
  const kind = node.getAttribute('data-open-translate')
  return kind !== null && kind !== 'translation'
}

function isOverlayOnly(record: MutationRecord): boolean {
  if (record.type !== 'childList') return false
  const { addedNodes, removedNodes } = record
  if (!addedNodes.length && !removedNodes.length) return false
  for (let i = 0; i < addedNodes.length; i++) if (!isOverlayNode(addedNodes[i])) return false
  for (let i = 0; i < removedNodes.length; i++) if (!isOverlayNode(removedNodes[i])) return false
  return true
}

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
  private previews = new WeakMap<HTMLElement, MutationObserver>()
  private active = 0
  private paused: false | 'network' | 'manual' = false
  private recovery?: AbortController
  private attempts = 0
  private probing = false
  private nearby = new WeakSet<HTMLElement>()
  private deferred = new Map<HTMLElement, number>()
  private revealTimer = 0
  private include = ''
  private path = ''
  private routePending = false
  private listeners?: AbortController
  private history?: ReturnType<typeof readingHistory>
  private profile = twitter ? new ProfileLabels() : undefined
  private bio?: HTMLElement
  private roots = new Set<ShadowRoot>()
  private changes = new Set<HTMLElement>()
  private added = new Set<HTMLElement>()
  private attrs = new Set<HTMLElement>()
  private observing = false
  private timer = 0
  private renderQueue: RenderEntry[] = []
  private renderFrame = 0
  private renderTimeout?: ReturnType<typeof setTimeout>
  private observer = new MutationObserver((records) => this.onMutation(records))
  private viewport = new IntersectionObserver(
    (records) => {
      for (const record of records) {
        const parent = record.target as HTMLElement
        if (record.isIntersecting) {
          this.nearby.add(parent)
          this.enqueue(parent)
        } else {
          this.nearby.delete(parent)
          this.deferred.delete(parent)
        }
      }
    },
    { rootMargin: '450px 0px' },
  )
  constructor(
    public s: Settings,
    public rule: Rule | undefined,
    private feedback: (error?: string) => void,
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
  private routeKey() {
    return (location.pathname ?? '') + (location.search ?? '') + (location.hash ?? '')
  }
  private scheduleFlush() {
    if (!this.timer) this.timer = window.setTimeout(() => this.flush(), 120)
  }
  private onRoute = () => {
    if (!this.running || !document.body) return
    const route = this.routeKey()
    if (route === this.path) return
    this.path = route
    this.routePending = true
    if (twitter) {
      for (const parent of this.tasks.keys()) this.changes.add(parent)
      for (const parent of this.changes) this.untrack(parent)
      this.observer.takeRecords()
      this.added.add(document.body)
    }
    this.scheduleFlush()
  }
  private onReveal = () => {
    if (!this.running || !this.deferred.size) return
    this.checkDeferred(false)
  }
  private defer(parent: HTMLElement) {
    if (!this.running || !this.nearby.has(parent) || !parent.isConnected || !this.tasks.has(parent))
      return
    if (!this.deferred.has(parent)) {
      if (this.deferred.size >= maxDeferredParents) return
      this.deferred.set(parent, 0)
    }
    this.scheduleReveal()
  }
  private scheduleReveal() {
    if (this.revealTimer || !this.running || !this.deferred.size) return
    let minAttempt = Infinity
    for (const attempts of this.deferred.values()) {
      if (attempts < minAttempt) minAttempt = attempts
    }
    const delay = revealDelays[Math.min(minAttempt, revealDelays.length - 1)]
    this.revealTimer = window.setTimeout(() => {
      this.revealTimer = 0
      this.checkDeferred(true)
    }, delay)
  }
  private checkDeferred(fromTimer = false) {
    if (!this.running || !this.deferred.size) {
      this.deferred.clear()
      return
    }
    if (this.paused) return
    for (const [parent, attempts] of [...this.deferred]) {
      const tasks = this.tasks.get(parent)
      if (!tasks || !parent.isConnected || !this.nearby.has(parent)) {
        this.deferred.delete(parent)
        continue
      }
      const waiting = tasks.filter((t) => !t.removed && t.state === 'waiting')
      if (!waiting.length) {
        this.deferred.delete(parent)
        continue
      }
      if (!this.changes.has(parent) && waiting.some((t) => !!snapshot(t.item, this.s, this.rule))) {
        this.deferred.delete(parent)
        this.enqueue(parent)
        continue
      }
      if (fromTimer) {
        if (attempts + 1 >= revealDelays.length) this.deferred.delete(parent)
        else this.deferred.set(parent, attempts + 1)
      }
    }
    if (this.deferred.size) this.scheduleReveal()
  }
  private applyInclude(next: string, added: Set<HTMLElement>) {
    if (next === this.include) return false
    if (next && !validSelector(next)) return false
    this.include = next
    if (next) {
      for (const parent of this.tasks.keys()) {
        if (parent === this.bio) continue
        if (!composedClosest(parent, next)) this.untrack(parent)
      }
    }
    if (document.body) added.add(document.body)
    return true
  }
  private refreshRegion(routePending: boolean, added: Set<HTMLElement>) {
    if (!this.running || twitter) return
    if (routePending && document.body) added.add(document.body)
    if (this.s.scope !== 'article' || this.rule?.include) return
    const fixed = siteRegion()
    if (fixed) {
      if (routePending) this.applyInclude(fixed, added)
      return
    }
    const shouldRefresh =
      routePending ||
      (!this.include && !!document.querySelector('main,[role=main],article')) ||
      (!!this.include && !document.querySelector(this.include))
    if (!shouldRefresh) return
    this.applyInclude(region(this.s, this.rule), added)
  }
  start(scope = this.s.scope) {
    this.stop()
    this.s = { ...this.s, scope }
    this.include = region(this.s, this.rule)
    this.path = this.routeKey()
    if (
      (this.include && !validSelector(this.include)) ||
      (this.rule?.exclude && !validSelector(this.rule.exclude))
    ) {
      this.lastError = 'invalid'
      this.feedback(this.lastError)
      return
    }
    this.running = true
    this.history = readingHistory(this.tasks)
    const controller = (this.listeners = new AbortController())
    const { signal } = controller
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('hashchange', this.onRoute, { signal })
      window.addEventListener('popstate', this.onRoute, { signal })
    }
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('transitionend', this.onReveal, { capture: true, signal })
      document.addEventListener('animationend', this.onReveal, { capture: true, signal })
    }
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
    if (twitter) {
      const preview = watchPreview(parent, () => {
        this.changes.add(parent)
        if (!this.timer) this.timer = window.setTimeout(() => this.flush(), 120)
      })
      if (preview) this.previews.set(parent, preview)
    }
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
    const sibling = (start: Element | null, following = false) => {
      let previous = start
      while (previous?.matches(own))
        previous = following ? previous.nextElementSibling : previous.previousElementSibling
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
      // A prior verified snapshot is usable while the element stays eligible and intact.
      if (this.s.mode === 'only' && task.rendered) {
        if (
          previous.isConnected &&
          !composedClosest(previous, excluded(this.rule, false, task.item.bio)) &&
          !previous.isContentEditable &&
          !hidden(previous) &&
          task.item.nodes.every((n) => n.parentNode === previous) &&
          task.rendered.intact?.()
        )
          return task.item.text
        return
      }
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
  private async execute(task: Task) {
    const item = snapshot(task.item, this.s, this.rule)
    if (!item || this.changes.has(item.parent)) {
      task.state = 'waiting'
      if (!item && !task.removed && !this.changes.has(task.item.parent)) this.defer(task.item.parent)
      return
    }
    task.item = item
    task.state = 'working'
    try {
      task.stopProgress = showProgress(item, this.s.accent)
      if (twitter || independentPosts()) task.group = newGroup()
      const group = task.group ?? this.group
      const options = {
        hint: item.hint,
        ...this.paragraphContext(item),
        webLabel: this.s.enhance && webProvider(this.s.provider) && isWebLabel(item),
        webBio: twitter && (item.bio || item.parent.matches(description)),
      }
      let translated: Translation
      if (fitsRequest(item.text, item.marks)) {
        translated = await translateWithSource(this.s, item.text, group, options)
      } else {
        const parts: Translation[] = []
        for (const part of chunks(item.text, 12000)) {
          if (task.removed) return
          if (!item.parent.isConnected || (item.bio && profileBio() !== item.parent)) {
            task.state = 'waiting'
            this.untrack(item.parent)
            return
          }
          if (this.changes.has(item.parent)) {
            task.state = 'waiting'
            return
          }
          parts.push(
            hasWords(part) ? await translateWithSource(this.s, part, group, options) : { text: part },
          )
        }
        const languages = new Set(parts.map((p) => p.detected).filter(Boolean))
        translated = {
          text: parts.map((p) => p.text).join(''),
          detected: languages.size === 1 ? languages.values().next().value : undefined,
        }
      }
      if (task.removed) return
      if (!item.parent.isConnected || (item.bio && profileBio() !== item.parent)) {
        task.state = 'waiting'
        this.untrack(item.parent)
        return
      }
      if (item.nodes.some((n) => n.parentNode !== item.parent) || this.changes.has(item.parent)) {
        task.state = 'waiting'
        return
      }
      if (
        this.s.enhance &&
        translated.text === item.text &&
        !hasWords(maskTerms(item.text, this.s.glossary, this.s.target, { source: this.s.source }).masked)
      ) {
        // Handles and model-only posts have no translation to add.
        task.state = 'done'
        this.feedback()
        return
      }
      await this.queueRender({ task, item, translated })
    } catch (e) {
      if (task.removed) return
      task.state = 'failed'
      const error = codeOf(e)
      task.failure = error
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
        for (const queued of this.pending) queued.state = transient ? 'waiting' : 'failed'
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
  private queueRender(entry: Omit<RenderEntry, 'resolve' | 'reject'>) {
    return new Promise<void>((resolve, reject) => {
      this.renderQueue.push({ ...entry, resolve, reject })
      if (this.renderQueue.length !== 1) return
      // An old callback must not commit the next navigation's translations.
      const pending = this.renderQueue
      const flush = () => {
        if (pending === this.renderQueue) this.flushRender()
      }
      if (!document.hidden && typeof requestAnimationFrame === 'function') {
        this.renderFrame = requestAnimationFrame(flush)
        // The page can be hidden after scheduling a frame and before its callback.
        this.renderTimeout = setTimeout(flush, 150)
      } else queueMicrotask(flush)
    })
  }
  private takeRenderBatch() {
    if (this.renderFrame && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(this.renderFrame)
    this.renderFrame = 0
    clearTimeout(this.renderTimeout)
    this.renderTimeout = undefined
    const batch = this.renderQueue
    this.renderQueue = []
    return batch
  }
  private flushRender() {
    const batch = this.takeRenderBatch()
    let committed = false
    try {
      this.mutate(() => {
        const valid = batch.filter(({ task, item }) => {
          if (task.removed) return false
          if (!item.parent.isConnected || (item.bio && profileBio() !== item.parent)) {
            task.state = 'waiting'
            this.untrack(item.parent)
            return false
          }
          if (this.changes.has(item.parent) || item.nodes.some((n) => n.parentNode !== item.parent)) {
            task.state = 'waiting'
            return false
          }
          return true
        })
        if (!valid.length) return
        const parent = valid[0].item.parent
        const changing = valid.every(({ item }) => item.parent === parent) ? parent : undefined
        const resume = readingPosition(this.tasks, changing)
        const prepared: Array<{ entry: RenderEntry; plan: PreparedSegment }> = []
        for (const entry of valid) {
          try {
            const plan = measureSegment(entry.item, entry.translated, this.s, entry.task.index)
            prepared.push({ entry, plan })
          } catch (e) {
            entry.reject(e)
          }
        }
        for (const { entry, plan } of prepared) {
          try {
            if (entry.task.removed) continue
            entry.task.rendered = commitSegment(plan)
            entry.task.result = entry.translated
            entry.task.state = 'done'
            entry.resolve()
            committed = true
          } catch (e) {
            entry.reject(e)
          }
        }
        resume?.()
        if (committed) this.history?.changed()
      })
      if (committed) this.feedback()
    } catch (e) {
      for (const entry of batch) entry.reject(e)
    } finally {
      for (const entry of batch) entry.resolve()
    }
  }
  private cancelRender() {
    for (const entry of this.takeRenderBatch()) entry.resolve()
  }
  restyle(s: Settings) {
    this.s = s
    this.mutate(() => {
      const resume = readingPosition(this.tasks)
      const ready: Task[] = []
      for (const tasks of this.tasks.values()) {
        for (const task of tasks) {
          if (task.state !== 'done' || !task.result || !task.item.parent.isConnected) continue
          task.rendered?.restore()
          task.rendered = undefined
          ready.push(task)
        }
      }
      const prepared: Array<{ task: Task; plan: PreparedSegment }> = []
      for (const task of ready) {
        if (task.item.nodes.every((n) => n.parentNode === task.item.parent)) {
          prepared.push({
            task,
            plan: measureSegment(task.item, task.result!, s, task.index),
          })
        }
      }
      for (const { task, plan } of prepared) {
        task.rendered = commitSegment(plan)
      }
      resume?.()
    })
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
    this.deferred.delete(parent)
    this.previews.get(parent)?.disconnect()
    this.previews.delete(parent)
    this.viewport.unobserve(parent)
    for (const task of this.tasks.get(parent) ?? []) {
      task.removed = true
      task.stopProgress?.()
      task.stopProgress = undefined
      if (task.group && task.state === 'working') cancel(task.group)
      task.rendered?.restore()
    }
    this.tasks.delete(parent)
  }
  private onMutation(records: MutationRecord[]) {
    if (!records.length) return
    this.history?.changed()
    const route = this.routeKey()
    if (this.running && this.path !== route && document.body) {
      this.path = route
      this.routePending = true
      if (twitter) {
        for (const parent of this.tasks.keys()) this.changes.add(parent)
        this.added.add(document.body)
      }
    }
    let removed = false
    for (const record of records) {
      if (isOverlayOnly(record)) continue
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
      (this.routePending ||
        this.changes.size ||
        this.added.size ||
        this.attrs.size ||
        (removed && this.tasks.size) ||
        (this.running && this.profile?.relevant))
    )
      this.scheduleFlush()
  }
  private flush() {
    this.timer = 0
    const routePending = this.routePending
    this.routePending = false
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
      if (this.running) {
        this.syncProfile()
        this.refreshRegion(routePending, added)
      }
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
      this.history?.changed()
      if (!this.running && !this.tasks.size) {
        this.observer.disconnect()
        this.observing = false
        this.roots.clear()
        this.bio = undefined
      }
    })
    if (this.running) this.checkDeferred(false)
  }
  stop() {
    const resume =
      this.path === this.routeKey() || !this.running ? readingPosition(this.tasks) : undefined
    this.clearRecovery()
    this.listeners?.abort()
    this.listeners = undefined
    this.cancelRender()
    this.attempts = 0
    this.running = false
    this.routePending = false
    this.history?.stop()
    this.history = undefined
    this.roots.clear()
    this.observer.disconnect()
    this.observing = false
    this.viewport.disconnect()
    this.profile?.restore()
    this.bio = undefined
    clearTimeout(this.timer)
    this.timer = 0
    clearTimeout(this.revealTimer)
    this.revealTimer = 0
    this.deferred.clear()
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
