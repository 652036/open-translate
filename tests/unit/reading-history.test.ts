import assert from 'node:assert/strict'
import test from 'node:test'
import type { Segment } from '../../src/content/segments'
import type { Rendered } from '../../src/content/render'
import { flush, installHappyDOM } from './helpers/happy-dom'

type Block = { item: Segment; rendered?: Rendered }

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return new DOMRect(left, top, width, height)
}

function makeSegment(parent: HTMLElement, text?: string): Segment {
  const value = text ?? parent.textContent ?? ''
  return {
    parent,
    nodes: [...parent.childNodes],
    text: value,
    marks: [],
    hint: '',
  }
}

function makeScrollable(el: HTMLElement, scrollTop: number, scrollHeight = 2000, clientHeight = 600) {
  let top = scrollTop
  const scrollByCalls: Array<{ top: number; behavior?: string }> = []
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true })
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true })
  Object.defineProperty(el, 'scrollTop', {
    get: () => top,
    set: (v: number) => {
      top = v
    },
    configurable: true,
  })
  el.scrollBy = ((arg: ScrollToOptions | number, y?: number) => {
    const delta = typeof arg === 'number' ? (y ?? 0) : (arg.top ?? 0)
    scrollByCalls.push({
      top: delta,
      behavior: typeof arg === 'object' ? arg.behavior : undefined,
    })
    top += delta
  }) as typeof el.scrollBy
  return {
    scrollByCalls,
    getScrollTop: () => top,
    setScrollTop: (v: number) => {
      top = v
    },
  }
}

function installNavigation(key = 'entry-1') {
  const listeners = new Map<string, Set<(ev: Event) => void>>()
  const nav = {
    currentEntry: { key },
    addEventListener(type: string, fn: (ev: Event) => void, opts?: { signal?: AbortSignal }) {
      if (opts?.signal?.aborted) return
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(fn)
      opts?.signal?.addEventListener('abort', () => set!.delete(fn), { once: true })
    },
    emitNavigate(navigationType: 'push' | 'traverse' | 'replace' | 'reload') {
      const ev = new Event('navigate')
      Object.defineProperty(ev, 'navigationType', { value: navigationType, configurable: true })
      for (const fn of [...(listeners.get('navigate') ?? [])]) fn(ev)
    },
    emitCurrentEntryChange(nextKey: string, navigationType: 'push' | 'traverse' | 'replace' | 'reload') {
      this.currentEntry = { key: nextKey }
      const ev = new Event('currententrychange')
      Object.defineProperty(ev, 'navigationType', { value: navigationType, configurable: true })
      for (const fn of [...(listeners.get('currententrychange') ?? [])]) fn(ev)
    },
  }
  Object.defineProperty(window, 'navigation', {
    value: nav,
    configurable: true,
    writable: true,
  })
  return nav
}

function makeTweetArticle(statusHref: string, text: string) {
  const article = document.createElement('article')
  const link = document.createElement('a')
  link.setAttribute('href', statusHref)
  const time = document.createElement('time')
  time.textContent = '1m'
  link.append(time)
  const body = document.createElement('div')
  body.textContent = text
  article.append(link, body)
  return { article, link, time, body }
}

test('readingHistory returns undefined when document.elementFromPoint is unavailable', async () => {
  // Install on x.com BEFORE importing reading-history so twitter === true for all tests in this file.
  const dom = installHappyDOM({ url: 'https://x.com/home', width: 1000, height: 800 })
  try {
    const { readingHistory } = await import('../../src/content/reading-history')
    Object.defineProperty(document, 'elementFromPoint', {
      value: undefined,
      configurable: true,
      writable: true,
    })
    assert.equal(readingHistory(new Map()), undefined)
  } finally {
    await dom.restore()
  }
})

test('readingHistory captures X/Twitter permalinks, excludes quoted/embedded/cross-origin links, and restores on traverse', async () => {
  const dom = installHappyDOM({ url: 'https://x.com/home', width: 1000, height: 800 })
  try {
    const { readingHistory } = await import('../../src/content/reading-history')
    const nav = installNavigation('timeline-1')
    const scrollingEl = document.documentElement
    Object.defineProperty(document, 'scrollingElement', {
      value: scrollingEl,
      configurable: true,
    })
    const rootScroll = makeScrollable(scrollingEl, 400)

    // Article with excluded links before the real permalink:
    // 1) cross-origin link, 2) non-status link, 3) quoteTweet, 4) embedded-tweet-frame,
    // 5) embedded [role=link], 6) nested <article>, and 7) valid /i/web/status/ permalink.
    const article = document.createElement('article')
    article.innerHTML = `
      <a href="https://evil.example/alice/status/111"><time>1m</time></a>
      <a href="/alice/likes"><time>2m</time></a>
      <div data-testid="quoteTweet"><a href="/bob/status/222"><time>3m</time></a></div>
      <div data-slot="embedded-tweet-frame"><a href="/carol/status/333"><time>4m</time></a></div>
      <div role="link"><a href="/dave/status/444"><time>5m</time></a></div>
      <article><a href="/eve/status/555"><time>6m</time></a></article>
      <a href="/i/web/status/987654321/"><time>7m</time></a>
    `
    const body = document.createElement('div')
    body.textContent = 'Primary tweet content'
    article.append(body)
    document.body.append(article)

    let articleTop = 200
    article.getBoundingClientRect = () => rect(100, articleTop, 600, 120)
    body.getBoundingClientRect = () => rect(100, articleTop + 20, 600, 60)

    const tasks = new Map<HTMLElement, readonly Block[]>([[body, [{ item: makeSegment(body) }]]])
    dom.setElementFromPoint(() => body)

    const history = readingHistory(tasks)!
    assert.ok(history)

    // Click inside article to capture its permalink anchor
    body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))

    // Navigate forward to detail page
    nav.emitCurrentEntryChange('detail-1', 'push')
    await flush(15)
    assert.equal(rootScroll.scrollByCalls.length, 0)

    // Recreate feed on return:
    // - An inactive hidden detail view with the same permalink (must be skipped by visibleAnchor)
    // - A quoting article that quotes 987654321 (must be skipped by permalink check)
    // - A zero-height element with the same permalink (must be skipped by visibleAnchor)
    // - The real recreated article shifted +45px lower
    article.remove()

    const hiddenInactive = makeTweetArticle('/alice/status/987654321', 'Hidden detail')
    hiddenInactive.article.setAttribute('aria-hidden', 'true')
    hiddenInactive.article.getBoundingClientRect = () => rect(100, 50, 600, 120)

    const quoting = makeTweetArticle('/other/status/777777', 'Quoting tweet')
    const quoteBox = document.createElement('div')
    quoteBox.setAttribute('data-testid', 'quoteTweet')
    quoteBox.innerHTML = '<a href="/alice/status/987654321"><time>7m</time></a>'
    quoting.article.append(quoteBox)
    quoting.article.getBoundingClientRect = () => rect(100, 80, 600, 120)

    const zeroHeight = makeTweetArticle('/alice/status/987654321', 'Collapsed')
    zeroHeight.article.getBoundingClientRect = () => rect(100, 90, 600, 0)

    const recreated = makeTweetArticle('/alice/status/987654321', 'Recreated primary tweet')
    let recreatedTop = 245
    recreated.article.getBoundingClientRect = () => rect(100, recreatedTop, 600, 120)

    document.body.append(hiddenInactive.article, quoting.article, zeroHeight.article, recreated.article)

    // Traverse back to timeline-1
    nav.emitCurrentEntryChange('timeline-1', 'traverse')
    await flush(25)
    assert.deepEqual(rootScroll.scrollByCalls, [{ top: 45, behavior: 'instant' }])

    // Subsequent layout shift detected via MutationObserver reuses `previous` target
    recreatedTop = 260
    recreated.article.setAttribute('style', 'transform: translateY(15px)')
    await flush(25)
    assert.deepEqual(rootScroll.scrollByCalls.at(-1), { top: 60, behavior: 'instant' })

    // If checkVisibility returns false on previous, locate() skips it
    rootScroll.scrollByCalls.length = 0
    dom.setCheckVisibility((el) => el !== recreated.article)
    recreatedTop = 290
    window.dispatchEvent(new Event('resize'))
    await flush(25)
    assert.equal(rootScroll.scrollByCalls.length, 0)

    history.stop()
  } finally {
    await dom.restore()
  }
})

test('readingHistory anchors non-article blocks by text fingerprint, supports clicked fallback, nested scrollers, and rejects duplicate text', async () => {
  const dom = installHappyDOM({ url: 'https://x.com/explore', width: 1000, height: 800 })
  try {
    const { readingHistory } = await import('../../src/content/reading-history')
    const nav = installNavigation('list-1')
    const scrollingEl = document.documentElement
    Object.defineProperty(document, 'scrollingElement', {
      value: scrollingEl,
      configurable: true,
    })
    makeScrollable(scrollingEl, 0)

    // Nested scroll container
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    const nestedScroll = makeScrollable(scroller, 120, 1800, 500)
    scroller.getBoundingClientRect = () => rect(0, 100, 800, 500)
    document.body.append(scroller)

    const link = document.createElement('a')
    link.setAttribute('href', '/item/42')
    const title = document.createElement('p')
    title.textContent = 'Unique feed item headline'
    link.append(title)
    scroller.append(link)

    let titleTop = 260 // offset relative to scroller = 260 - 100 = 160
    title.getBoundingClientRect = () => rect(50, titleTop, 500, 40)

    const tasks = new Map<HTMLElement, readonly Block[]>([[title, [{ item: makeSegment(title) }]]])
    // elementFromPoint returns null -> readingBlock returns undefined -> falls back to clicked readingNode!
    dom.setElementFromPoint(() => null)

    const history = readingHistory(tasks)!
    assert.ok(history)

    // Click inside link/title to save anchor using clicked fallback
    title.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
    nav.emitCurrentEntryChange('item-42', 'push')
    await flush(15)

    // Recreate node with same unique text in nested scroller shifted by +30px
    title.remove()
    tasks.clear()
    const title2 = document.createElement('p')
    title2.textContent = 'Unique feed item headline'
    scroller.append(title2)
    let title2Top = 290 // offset = 190, saved = 160 -> delta = +30
    title2.getBoundingClientRect = () => rect(50, title2Top, 500, 40)
    tasks.set(title2, [{ item: makeSegment(title2) }])

    nav.emitCurrentEntryChange('list-1', 'traverse')
    await flush(25)
    assert.deepEqual(nestedScroll.scrollByCalls, [{ top: 30, behavior: 'instant' }])

    // Reusing `previous` works on next scroll event
    title2Top = 305 // offset = 205, delta = +45
    window.dispatchEvent(new Event('scroll'))
    await flush(25)
    assert.deepEqual(nestedScroll.scrollByCalls.at(-1), { top: 45, behavior: 'instant' })

    // Duplicate text boilerplate must NOT be restored
    history.stop()
    nestedScroll.scrollByCalls.length = 0

    const nav2 = installNavigation('dup-1')
    const dupA = document.createElement('p')
    dupA.textContent = 'Read more'
    dupA.getBoundingClientRect = () => rect(50, 260, 500, 40)
    const dupLink = document.createElement('a')
    dupLink.setAttribute('href', '/dup')
    dupLink.append(dupA)
    scroller.append(dupLink)

    const dupTasks = new Map<HTMLElement, readonly Block[]>([[dupA, [{ item: makeSegment(dupA) }]]])
    const history2 = readingHistory(dupTasks)!
    dupA.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
    nav2.emitCurrentEntryChange('dup-2', 'push')

    // On return, two visible elements have the identical text 'Read more'
    dupA.remove()
    dupTasks.clear()
    const dup1 = document.createElement('p')
    dup1.textContent = 'Read more'
    dup1.getBoundingClientRect = () => rect(50, 310, 500, 40)
    const dup2 = document.createElement('p')
    dup2.textContent = 'Read more'
    dup2.getBoundingClientRect = () => rect(50, 410, 500, 40)
    scroller.append(dup1, dup2)
    dupTasks.set(dup1, [{ item: makeSegment(dup1) }])
    dupTasks.set(dup2, [{ item: makeSegment(dup2) }])

    nav2.emitCurrentEntryChange('dup-1', 'traverse')
    await flush(25)
    assert.equal(nestedScroll.scrollByCalls.length, 0, 'duplicate text must be rejected')

    history2.stop()
  } finally {
    await dom.restore()
  }
})

test('readingHistory restore aborts on user input, document.hidden, entry change, nested mismatch, and 3000ms timeout', async () => {
  const dom = installHappyDOM({ url: 'https://x.com/home', width: 1000, height: 800 })
  const origWinSetTimeout = window.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  const timeoutCallbacks = new Map<number, () => void>()
  let nextTimeoutId = 9000
  try {
    const { readingHistory } = await import('../../src/content/reading-history')
    const nav = installNavigation('e1')
    const scrollingEl = document.documentElement
    Object.defineProperty(document, 'scrollingElement', {
      value: scrollingEl,
      configurable: true,
    })
    const rootScroll = makeScrollable(scrollingEl, 300)

    const { article, body } = makeTweetArticle('/alice/status/101', 'Abortable tweet')
    document.body.append(article)
    let top = 200
    article.getBoundingClientRect = () => rect(100, top, 600, 100)
    body.getBoundingClientRect = () => rect(100, top + 10, 600, 60)

    const tasks = new Map<HTMLElement, readonly Block[]>([[body, [{ item: makeSegment(body) }]]])
    dom.setElementFromPoint(() => body)

    // Intercept 3000ms restore timeout for deterministic testing
    window.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay === 3000 && typeof fn === 'function') {
        const id = ++nextTimeoutId
        timeoutCallbacks.set(id, () => fn(...args))
        return id
      }
      return origWinSetTimeout(fn, delay, ...args)
    }) as typeof window.setTimeout
    globalThis.clearTimeout = ((id?: number) => {
      if (typeof id === 'number' && timeoutCallbacks.has(id)) {
        timeoutCallbacks.delete(id)
        return
      }
      origClearTimeout(id)
    }) as typeof clearTimeout

    const history = readingHistory(tasks)!
    body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))

    // 1. User-input abort (wheel, pointerdown, keydown, touchstart, touchmove, visibilitychange, pagehide)
    for (const abortEvent of [
      'wheel',
      'pointerdown',
      'touchstart',
      'touchmove',
      'keydown',
      'visibilitychange',
      'pagehide',
    ]) {
      nav.emitCurrentEntryChange('e2', 'push')
      rootScroll.scrollByCalls.length = 0
      top = 250
      nav.emitCurrentEntryChange('e1', 'traverse')
      // Fire abort event before RAF runs
      window.dispatchEvent(new Event(abortEvent))
      await flush(20)
      assert.equal(rootScroll.scrollByCalls.length, 0, `${abortEvent} must abort restore`)
    }

    // 2. Auto-stop via 3000ms timeout
    nav.emitCurrentEntryChange('e2', 'push')
    rootScroll.scrollByCalls.length = 0
    top = 200
    nav.emitCurrentEntryChange('e1', 'traverse')
    await flush(20)
    assert.equal(timeoutCallbacks.size, 1)
    for (const cb of [...timeoutCallbacks.values()]) cb()
    top = 280
    history.changed()
    window.dispatchEvent(new Event('load'))
    await flush(20)
    assert.equal(rootScroll.scrollByCalls.length, 0, '3000ms timeout must stop restore')

    // 3. document.hidden during adjust stops restore
    nav.emitCurrentEntryChange('e2', 'push')
    rootScroll.scrollByCalls.length = 0
    top = 260
    nav.emitCurrentEntryChange('e1', 'traverse')
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    await flush(20)
    assert.equal(rootScroll.scrollByCalls.length, 0)
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })

    // 4. Nested mismatch guard: anchor saved on root (nested: false), but restored inside nested scroller
    const nested = document.createElement('div')
    nested.style.overflowY = 'auto'
    const nestedScroll = makeScrollable(nested, 100, 1500, 500)
    nested.getBoundingClientRect = () => rect(0, 0, 800, 500)
    document.body.append(nested)
    nested.append(article)
    nav.emitCurrentEntryChange('e2', 'push')
    rootScroll.scrollByCalls.length = 0
    top = 270
    nav.emitCurrentEntryChange('e1', 'traverse')
    await flush(20)
    assert.equal(nestedScroll.scrollByCalls.length, 0, 'nested mismatch must skip scrollBy')
    assert.equal(rootScroll.scrollByCalls.length, 0)

    history.stop()
  } finally {
    window.setTimeout = origWinSetTimeout
    globalThis.clearTimeout = origClearTimeout
    await dom.restore()
  }
})

test('readingHistory handles click guards, navigate debounce, popstate, bfcache pagehide/pageshow, and 16-entry eviction', async () => {
  const dom = installHappyDOM({ url: 'https://x.com/home', width: 1000, height: 800 })
  const origPerfNow = performance.now.bind(performance)
  let now = 1000
  try {
    performance.now = () => now
    const { readingHistory } = await import('../../src/content/reading-history')
    const nav = installNavigation('entry-0')
    const scrollingEl = document.documentElement
    Object.defineProperty(document, 'scrollingElement', {
      value: scrollingEl,
      configurable: true,
    })
    const rootScroll = makeScrollable(scrollingEl, 300)

    const { article, body } = makeTweetArticle('/alice/status/500', 'Feed post')
    const plainDiv = document.createElement('div')
    plainDiv.textContent = 'Not a link or article'
    document.body.append(article, plainDiv)

    let top = 200
    article.getBoundingClientRect = () => rect(100, top, 600, 100)
    body.getBoundingClientRect = () => rect(100, top + 10, 600, 60)

    const tasks = new Map<HTMLElement, readonly Block[]>([[body, [{ item: makeSegment(body) }]]])
    dom.setElementFromPoint(() => body)

    const history = readingHistory(tasks)!

    // Click guards: non-left button, modifier keys, and non-link/non-article targets are ignored
    body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 2 }))
    body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, ctrlKey: true }))
    body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, metaKey: true }))
    body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, shiftKey: true }))
    body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, altKey: true }))
    plainDiv.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))

    // Verify nothing was saved for entry-0 yet
    nav.emitCurrentEntryChange('entry-other', 'push')
    top = 240
    nav.emitCurrentEntryChange('entry-0', 'traverse')
    await flush(20)
    assert.equal(rootScroll.scrollByCalls.length, 0)

    // Navigate event: 'replace' and 'reload' are ignored
    top = 200
    nav.emitNavigate('replace')
    nav.emitNavigate('reload')
    nav.emitCurrentEntryChange('entry-other', 'push')
    top = 240
    nav.emitCurrentEntryChange('entry-0', 'traverse')
    await flush(20)
    assert.equal(rootScroll.scrollByCalls.length, 0)

    // Navigate event: within 500ms of click does NOT overwrite anchor; >500ms DOES save
    top = 200
    body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })) // saves top=200 at now=1000
    top = 280
    now = 1200 // 200ms after click -> navigate must NOT overwrite saved top=200
    nav.emitNavigate('push')
    nav.emitCurrentEntryChange('entry-other', 'push')
    top = 250
    nav.emitCurrentEntryChange('entry-0', 'traverse')
    await flush(20)
    assert.deepEqual(rootScroll.scrollByCalls, [{ top: 50, behavior: 'instant' }])

    // Now advance >500ms without clicking: navigate saves top=280
    rootScroll.scrollByCalls.length = 0
    top = 280
    now = 2500
    nav.emitNavigate('push')
    nav.emitCurrentEntryChange('entry-other', 'push')
    top = 300
    // Test popstate traversal
    nav.currentEntry = { key: 'entry-0' }
    window.dispatchEvent(new Event('popstate'))
    await flush(20)
    assert.deepEqual(rootScroll.scrollByCalls, [{ top: 20, behavior: 'instant' }])

    // bfcache: pagehide with persisted=false does not save; persisted=true saves; pageshow with persisted=true restores
    rootScroll.scrollByCalls.length = 0
    nav.emitCurrentEntryChange('bfcache-entry', 'push')
    top = 180
    const nonPersistedHide = new Event('pagehide')
    Object.defineProperty(nonPersistedHide, 'persisted', { value: false })
    window.dispatchEvent(nonPersistedHide)

    const persistedShow = new Event('pageshow')
    Object.defineProperty(persistedShow, 'persisted', { value: true })
    top = 230
    window.dispatchEvent(persistedShow)
    await flush(20)
    assert.equal(rootScroll.scrollByCalls.length, 0, 'non-persisted pagehide must not save')

    // Now save via persisted pagehide and restore via persisted pageshow
    top = 180
    const persistedHide = new Event('pagehide')
    Object.defineProperty(persistedHide, 'persisted', { value: true })
    window.dispatchEvent(persistedHide)

    top = 215
    const nonPersistedShow = new Event('pageshow')
    Object.defineProperty(nonPersistedShow, 'persisted', { value: false })
    window.dispatchEvent(nonPersistedShow)
    await flush(20)
    assert.equal(rootScroll.scrollByCalls.length, 0, 'non-persisted pageshow must not restore')

    window.dispatchEvent(persistedShow)
    await flush(20)
    assert.deepEqual(rootScroll.scrollByCalls, [{ top: 35, behavior: 'instant' }])

    // 16-entry eviction: save 17 distinct entries (k-1 .. k-17). k-1 must be evicted; k-2 and k-17 retained.
    history.stop()
    const history3 = readingHistory(tasks)!
    for (let i = 1; i <= 17; i++) {
      nav.emitCurrentEntryChange(`k-${i}`, 'push')
      top = 200
      now += 1000
      nav.emitNavigate('push')
    }
    nav.emitCurrentEntryChange('k-after', 'push')

    // k-1 was evicted -> no scrollBy
    rootScroll.scrollByCalls.length = 0
    top = 240
    nav.emitCurrentEntryChange('k-1', 'traverse')
    await flush(20)
    assert.equal(rootScroll.scrollByCalls.length, 0, '1st entry must be evicted after 17th is saved')

    // k-2 is still retained -> restores +40
    nav.emitCurrentEntryChange('k-after', 'push')
    top = 240
    nav.emitCurrentEntryChange('k-2', 'traverse')
    await flush(20)
    assert.deepEqual(rootScroll.scrollByCalls, [{ top: 40, behavior: 'instant' }])

    // k-17 is still retained -> restores +25
    rootScroll.scrollByCalls.length = 0
    nav.emitCurrentEntryChange('k-after', 'push')
    top = 225
    nav.emitCurrentEntryChange('k-17', 'traverse')
    await flush(20)
    assert.deepEqual(rootScroll.scrollByCalls, [{ top: 25, behavior: 'instant' }])

    history3.stop()
  } finally {
    performance.now = origPerfNow
    await dom.restore()
  }
})
