import { readingBlock, readingNode, scrollContainer, type Tasks } from './reading-position'
import { twitter } from './twitter'

// A router can discard every element of a translated feed. Keep a small,
// document-local bookmark per history entry, never a reference to the old tree.
type Anchor = { top: number; nested: boolean } & ({ post: string } | { text: number; length: number })

function fingerprint(value: string) {
  let hash = 0
  for (let i = 0; i < value.length; i++) hash = (Math.imul(31, hash) + value.charCodeAt(i)) | 0
  return hash
}

function permalink(article: Element) {
  for (const time of article.querySelectorAll('a[href] time')) {
    const link = time.closest('a')
    const embedded = link?.parentElement?.closest('[role=link]')
    if (
      !link ||
      link.origin !== location.origin ||
      link.closest('article') !== article ||
      (embedded && embedded !== article && article.contains(embedded)) ||
      link.closest('[data-testid=quoteTweet],[data-slot=embedded-tweet-frame]')
    )
      continue
    const id = /^\/(?:\w+|i\/web)\/status\/(\d{1,22})\/?$/.exec(link.pathname)?.[1]
    if (id) return id
  }
}

function offset(el: HTMLElement, root: Element) {
  return (
    el.getBoundingClientRect().top -
    (root === document.scrollingElement ? 0 : root.getBoundingClientRect().top)
  )
}

// Routers can retain an inactive, full-size detail page before the timeline.
// Its permalink and text are identical but its coordinates are unrelated.
function visibleAnchor(el: HTMLElement) {
  return (
    el.isConnected &&
    !el.closest('[hidden],[inert],[aria-hidden=true]') &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    el.getBoundingClientRect().height > 0
  )
}

function remember(tasks: Tasks, clicked?: Element): Anchor | undefined {
  if (!tasks.size || document.hidden) return
  // In image-heavy lists the reading line may fall entirely on a cover.
  // A tapped title can still identify the entry after its nodes are gone.
  const block = readingBlock(tasks)?.block ?? (clicked && readingNode(tasks, clicked))
  const article = twitter && (clicked?.closest('article') ?? block?.item.parent.closest('article'))
  const post = article && permalink(article)
  const el = article && post ? article : block?.item.parent
  if (!el || !visibleAnchor(el)) return
  const scroller = scrollContainer(el)
  if (!scroller) return
  const position = { top: offset(el, scroller), nested: scroller !== document.scrollingElement }
  if (post) return { post, ...position }
  if (!block) return
  const text = block.item.text
  return { text: fingerprint(text), length: text.length, ...position }
}

function locate(anchor: Anchor, tasks: Tasks, previous?: HTMLElement) {
  if ('post' in anchor) {
    if (previous && visibleAnchor(previous) && permalink(previous) === anchor.post) return previous
    // Identical posts and recycled row indexes are common. A quoted permalink
    // inside another post must not become the reading target.
    for (const time of document.querySelectorAll(
      'article a[href*="/status/' + anchor.post + '"] time',
    )) {
      const article = time.closest('article')
      if (article && visibleAnchor(article) && permalink(article) === anchor.post) return article
    }
    return
  }
  const matches = (parent: HTMLElement) =>
    parent.isConnected &&
    tasks
      .get(parent)
      ?.some(({ item }) => item.text.length === anchor.length && fingerprint(item.text) === anchor.text)
  if (previous && matches(previous) && visibleAnchor(previous)) return previous
  let found: HTMLElement | undefined
  for (const parent of tasks.keys()) {
    if (!matches(parent) || !visibleAnchor(parent)) continue
    if (found) return // Repeated boilerplate is not a reliable anchor.
    found = parent
  }
  return found
}

function entry() {
  return window.navigation?.currentEntry?.key || location.href
}

// Follow a returning entry while the site recreates the feed, performs its
// own scroll restoration and measures the newly translated rows. Never
// disable native restoration, rewrite history.state or poll while reading.
function restore(anchor: Anchor, tasks: Tasks) {
  const controller = new AbortController()
  const { signal } = controller
  const key = entry()
  let frame = 0
  let target: HTMLElement | undefined
  const stop = () => controller.abort()
  const adjust = () => {
    frame = 0
    if (document.hidden || entry() !== key) return stop()
    target = locate(anchor, tasks, target)
    if (!target) return
    const root = scrollContainer(target, true)
    if (!root || anchor.nested !== (root !== document.scrollingElement)) return
    const delta = Math.round(offset(target, root)) - Math.round(anchor.top)
    if (delta) root.scrollBy({ top: delta, behavior: 'instant' })
  }
  const schedule = () => {
    if (!frame && !signal.aborted) frame = requestAnimationFrame(adjust)
  }
  // Reader already observes content and reports its own writes. Virtual
  // lists also reposition rows with CSS transforms after a layout pass.
  const observer = new MutationObserver(schedule)
  observer.observe(document.documentElement, {
    subtree: true,
    attributeFilter: ['style', 'class'],
  })
  for (const type of [
    'pointerdown',
    'touchstart',
    'touchmove',
    'wheel',
    'keydown',
    'visibilitychange',
    'pagehide',
  ])
    window.addEventListener(type, stop, { signal, capture: true, passive: true })
  for (const type of ['scroll', 'resize', 'load'])
    window.addEventListener(type, schedule, { signal, capture: true, passive: true })
  const timeout = window.setTimeout(stop, 3000)
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect()
      target = undefined
      cancelAnimationFrame(frame)
      clearTimeout(timeout)
    },
    { once: true },
  )
  schedule()
  return { stop, schedule }
}

export function readingHistory(tasks: Tasks) {
  if (!document.elementFromPoint || !window.addEventListener) return
  const controller = new AbortController()
  const options = { signal: controller.signal, capture: true, passive: true }
  const saved = new Map<string, Anchor>()
  let current = entry()
  let pending: ReturnType<typeof restore> | undefined
  let clickedAt = -Infinity
  const save = (el?: Element) => {
    const anchor = remember(tasks, el)
    saved.delete(current)
    if (anchor) saved.set(current, anchor)
    if (saved.size > 16) saved.delete(saved.keys().next().value!)
  }
  function enter(traversal: boolean, persisted = false) {
    const next = entry()
    // A site's earlier popstate listener can mutate the page before our
    // listener runs. That mutation may already have updated the entry key.
    if (!persisted && next === current && (!traversal || pending)) return
    pending?.stop()
    pending = undefined
    current = next
    clickedAt = -Infinity
    const anchor = traversal && saved.get(current)
    if (anchor) pending = restore(anchor, tasks)
  }
  // Capture before application click handlers recycle nodes. Older browsers
  // also deliver popstate without a preceding Navigation API event.
  window.addEventListener(
    'click',
    (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      const el = event.composedPath().find((n) => n instanceof Element)
      if (!(el instanceof Element) || !el.closest('a[href],article,[role=link]')) return
      save(el)
      clickedAt = performance.now()
    },
    options,
  )
  window.navigation?.addEventListener(
    'navigate',
    (event) => {
      if (event.navigationType === 'replace' || event.navigationType === 'reload') return
      if (performance.now() - clickedAt > 500) save()
    },
    options,
  )
  window.navigation?.addEventListener(
    'currententrychange',
    (event) => enter(event.navigationType === 'traverse'),
    options,
  )
  window.addEventListener('popstate', () => enter(true), options)
  window.addEventListener(
    'pagehide',
    (event) => {
      if (event.persisted && !document.hidden) save()
    },
    options,
  )
  window.addEventListener(
    'pageshow',
    (event) => {
      if (event.persisted) enter(true, true)
    },
    options,
  )
  return {
    changed() {
      enter(false)
      pending?.schedule()
    },
    stop() {
      controller.abort()
      pending?.stop()
      saved.clear()
    },
  }
}
