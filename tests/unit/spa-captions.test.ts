import test from 'node:test'
import assert from 'node:assert/strict'
import { defaults, type Settings } from '../../src/shared/settings'
import { players } from '../../src/content/caption-selectors'

type Listener = (event: Event) => void

class FakeElement {
  tagName: string
  id = ''
  className = ''
  dataset: Record<string, string> = {}
  style: Record<string, string> & {
    cssText: string
    setProperty: (k: string, v: string) => void
  }
  textContent = ''
  lang = ''
  dir = ''
  translate = true
  isConnected = true
  isContentEditable = false
  parentElement: FakeElement | null = null
  parentNode: FakeElement | null = null
  children: FakeElement[] = []
  childNodes: FakeElement[] = []
  shadowRoot: FakeElement | null = null
  attributes = new Map<string, string>()

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    this.style = Object.assign(
      {
        cssText: '',
        setProperty(k: string, v: string) {
          ;(this as unknown as Record<string, string>)[k] = v
        },
      },
      {} as Record<string, string>,
    )
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      node.parentElement = this
      node.parentNode = this
      this.children.push(node)
      this.childNodes.push(node)
    }
  }
  remove() {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
    this.parentElement.childNodes = this.parentElement.childNodes.filter((c) => c !== this)
    this.parentElement = null
    this.parentNode = null
  }
  attachShadow() {
    this.shadowRoot = new FakeElement('shadow-root')
    return this.shadowRoot
  }
  getRootNode() {
    return this
  }
  matches(selector: string): boolean {
    return selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .some((part) => {
        if (part.startsWith('.')) return this.className.split(/\s+/).includes(part.slice(1))
        if (part.startsWith('#')) return this.id === part.slice(1)
        const attr = /^\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/.exec(part)
        if (attr) {
          const val = attr[1] === 'data-testid' ? this.dataset.testid : this.attributes.get(attr[1])
          return attr[2] === undefined ? val !== undefined : val === attr[2]
        }
        return this.tagName.toLowerCase() === part.toLowerCase()
      })
  }
  closest(selector: string): FakeElement | null {
    for (let el: FakeElement | null = this; el; el = el.parentElement) {
      if (el.matches(selector)) return el
    }
    return null
  }
  querySelector(selector: string): FakeElement | null {
    for (const child of this.children) {
      if (child.matches(selector)) return child
      const nested = child.querySelector(selector)
      if (nested) return nested
    }
    return null
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = []
    for (const child of this.children) {
      if (child.matches(selector)) out.push(child)
      out.push(...child.querySelectorAll(selector))
    }
    return out
  }
  getBoundingClientRect() {
    return { top: 100, left: 100, right: 500, bottom: 400, width: 400, height: 300 } as DOMRect
  }
  checkVisibility() {
    return true
  }
  addEventListener() {}
  removeEventListener() {}
}

class FakeVideo extends FakeElement {
  paused = false
  ended = false
  muted = false
  volume = 1
  seeking = false
  currentSrc = 'https://example.com/video-1.mp4'
  currentTime = 12
  srcObject: MediaStream | null = null
  mediaKeys: MediaKeys | null = null
  textTracks = [] as unknown as TextTrackList
  constructor() {
    super('video')
  }
}

test('archived pre selectors never override the exclusion for preformatted blocks', async () => {
  const prevLocation = globalThis.location
  const prevDocument = globalThis.document
  const loc = { hostname: 'example.com', pathname: '/article', search: '' }
  Object.defineProperty(globalThis, 'location', { configurable: true, value: loc })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createDocumentFragment() {
        return { querySelector: () => null }
      },
      querySelector: () => ({}) as Element,
    },
  })
  try {
    const { excluded } = await import('../../src/content/segments')
    const { siteRegion } = await import('../../src/content/sites')

    const splitTokens = (sel: string) => sel.split(',').map((s) => s.trim())

    // Other sites must still exclude <pre>
    loc.hostname = 'example.com'
    assert.ok(splitTokens(excluded()).includes('pre'))

    loc.hostname = 'github.com'
    loc.pathname = '/user/repo'
    assert.ok(splitTokens(excluded()).includes('pre'))

    // A site's archived include selector must never weaken the default exclusion.
    for (const host of ['mail.jabber.org', 'antirez.com']) {
      loc.hostname = host
      loc.pathname = '/thread/1'
      assert.ok(splitTokens(excluded()).includes('pre'), host)
      assert.equal(siteRegion(), 'pre')
    }
  } finally {
    if (prevLocation === undefined) delete (globalThis as { location?: Location }).location
    else Object.defineProperty(globalThis, 'location', { configurable: true, value: prevLocation })
    if (prevDocument === undefined) delete (globalThis as { document?: Document }).document
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDocument })
  }
})

test('Captions pauses when hidden, skips video-less page scans, resets on query navigation, and coalesces observer mutations', async () => {
  const prev = {
    location: globalThis.location,
    document: globalThis.document,
    window: globalThis.window,
    MutationObserver: globalThis.MutationObserver,
    getComputedStyle: globalThis.getComputedStyle,
    innerWidth: globalThis.innerWidth,
    innerHeight: globalThis.innerHeight,
    HTMLAudioElement: globalThis.HTMLAudioElement,
    DOMRect: globalThis.DOMRect,
  }

  const loc = { hostname: 'www.youtube.com', pathname: '/watch', search: '?v=first' }
  const listeners = new Map<string, Set<Listener>>()
  const queriedSelectors: string[] = []
  let rectReads = 0
  let hidden = false
  let now = 1000
  let nextTimerId = 1
  const timers = new Map<number, { fn: () => void; delay: number; due: number }>()
  const scheduledDelays: number[] = []

  const observers: Array<{
    cb: (records?: unknown[]) => void
    target: FakeElement | null
    disconnected: boolean
  }> = []

  class MockMutationObserver {
    entry: { cb: (records?: unknown[]) => void; target: FakeElement | null; disconnected: boolean }
    constructor(cb: (records?: unknown[]) => void) {
      this.entry = { cb, target: null, disconnected: false }
      observers.push(this.entry)
    }
    observe(target: FakeElement) {
      this.entry.target = target
      this.entry.disconnected = false
    }
    disconnect() {
      this.entry.target = null
      this.entry.disconnected = true
    }
    takeRecords() {
      return []
    }
  }

  const docRoot = new FakeElement('html')
  const docBody = new FakeElement('body')
  docRoot.append(docBody)

  const fakeWindow = {
    setTimeout(fn: () => void, delay = 0) {
      const id = nextTimerId++
      scheduledDelays.push(delay)
      timers.set(id, { fn, delay, due: now + delay })
      return id
    },
    clearTimeout(id: number) {
      timers.delete(id)
    },
    addEventListener() {},
    removeEventListener() {},
  }

  const prevClearTimeout = globalThis.clearTimeout
  const prevPerfNow = performance.now.bind(performance)

  Object.defineProperty(globalThis, 'location', { configurable: true, value: loc })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow })
  Object.defineProperty(globalThis, 'clearTimeout', {
    configurable: true,
    value: (id: number) => timers.delete(id),
  })
  Object.defineProperty(globalThis, 'MutationObserver', {
    configurable: true,
    value: MockMutationObserver,
  })
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: () => ({ visibility: 'visible' }),
  })
  Object.defineProperty(globalThis, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(globalThis, 'innerHeight', { configurable: true, value: 720 })
  Object.defineProperty(globalThis, 'DOMRect', {
    configurable: true,
    value: class {
      constructor(
        public x = 0,
        public y = 0,
        public width = 0,
        public height = 0,
      ) {}
    },
  })
  Object.defineProperty(performance, 'now', { configurable: true, value: () => now })

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get hidden() {
        return hidden
      },
      fullscreenElement: null,
      documentElement: docRoot,
      body: docBody,
      createElement(tag: string) {
        return new FakeElement(tag)
      },
      createDocumentFragment() {
        return { querySelector: () => null }
      },
      querySelector(sel: string) {
        queriedSelectors.push(sel)
        return docBody.querySelector(sel)
      },
      querySelectorAll(sel: string) {
        queriedSelectors.push(sel)
        return docBody.querySelectorAll(sel)
      },
      addEventListener(type: string, fn: Listener) {
        const set = listeners.get(type) ?? new Set()
        set.add(fn)
        listeners.set(type, set)
      },
      removeEventListener(type: string, fn: Listener) {
        listeners.get(type)?.delete(fn)
      },
    },
  })

  function dispatchDocEvent(type: string) {
    for (const fn of listeners.get(type) ?? [])
      fn({ type, target: globalThis.document } as unknown as Event)
  }

  function runDueTimers(advanceMs: number) {
    now += advanceMs
    let ran = 0
    while (true) {
      let next: [number, { fn: () => void; due: number }] | undefined
      for (const entry of timers.entries()) {
        if (entry[1].due <= now && (!next || entry[1].due < next[1].due)) next = entry
      }
      if (!next) break
      timers.delete(next[0])
      ran++
      next[1].fn()
    }
    return ran
  }

  try {
    const { Captions } = await import('../../src/content/captions')
    const settings: Settings = { ...defaults(), target: 'zh-CN' }
    const captions = new Captions(
      settings,
      () => {},
      () => undefined,
      () => {},
    )

    // 1. Linked page mode with no <video> enters zero-timer standby and skips player selector scans
    queriedSelectors.length = 0
    captions.setMode('page')
    for (const playerSelector of players) {
      assert.ok(
        !queriedSelectors.includes(playerSelector),
        `should not query player selector ${playerSelector} when no video exists`,
      )
    }
    assert.equal(rectReads, 0)
    assert.equal(timers.size, 0)
    const standbyObs = observers[observers.length - 2]
    assert.equal(standbyObs.target, docRoot)

    // 2. Hidden tab disconnects standby observer and executes zero update() calls until visible again
    hidden = true
    dispatchDocEvent('visibilitychange')
    assert.equal(timers.size, 0, 'pending timer must be cancelled when document.hidden is true')
    assert.equal(standbyObs.target, null, 'standby observer must disconnect when hidden')
    assert.equal(runDueTimers(5000), 0, 'zero update() ticks while tab is hidden')

    // Becoming visible schedules a single check and returns to standby if still no video
    hidden = false
    dispatchDocEvent('visibilitychange')
    assert.equal(timers.size, 1, 'wake check must be scheduled when tab becomes visible')
    assert.ok(runDueTimers(10) >= 1)
    assert.equal(timers.size, 0, 'must return to zero-timer standby when still no video')
    assert.equal(standbyObs.target, docRoot)

    // 3. Player container without a caption subtree must NOT be observed
    const player = new FakeElement('div')
    player.className = 'html5-video-player'
    const video = new FakeVideo()
    const origRect = video.getBoundingClientRect.bind(video)
    video.getBoundingClientRect = () => {
      rectReads++
      return origRect()
    }
    player.append(video)
    docBody.append(player)
    standbyObs.cb([{ type: 'childList', target: docBody, addedNodes: [player] }])

    runDueTimers(10)
    assert.equal(standbyObs.target, null, 'standby observer must disconnect when video mounts')
    const obs = observers[observers.length - 1]
    assert.equal(
      obs.target,
      null,
      'must not observe entire .html5-video-player when no caption subtree exists',
    )

    // 4. Query-string navigation (?v=first -> ?v=second) resets Captions focus
    const internal = captions as unknown as {
      focus?: { page: string; text: string }
      update: () => void
    }
    assert.equal(internal.focus?.page, '/watch?v=first')
    internal.focus!.text = 'stale cue context'
    loc.search = '?v=second'
    internal.update()
    assert.equal(internal.focus?.page, '/watch?v=second')
    assert.equal(internal.focus?.text, '', 'focus context must reset on query-string change')

    // 5. Adding a caption subtree observes only that subtree, and rapid mutations coalesce
    const captionContainer = new FakeElement('div')
    captionContainer.className = 'ytp-caption-window-container'
    player.append(captionContainer)
    internal.update()
    assert.equal(obs.target, captionContainer, 'should observe only the caption subtree')

    scheduledDelays.length = 0
    // Fire 10 rapid mutations while a 180ms fallback timer is pending
    for (let i = 0; i < 10; i++) {
      now += 2
      obs.cb()
    }
    assert.equal(
      scheduledDelays.length,
      1,
      'rapid mutations must coalesce into a single scheduled callback',
    )
    assert.ok(
      scheduledDelays[0] >= 50 && scheduledDelays[0] <= 100,
      `expected throttled delay between 50-100ms, got ${scheduledDelays[0]}`,
    )

    captions.setMode('off')
    assert.equal(timers.size, 0)
  } finally {
    Object.defineProperty(globalThis, 'clearTimeout', {
      configurable: true,
      value: prevClearTimeout,
    })
    Object.defineProperty(performance, 'now', { configurable: true, value: prevPerfNow })
    if (prev.location === undefined) delete (globalThis as { location?: Location }).location
    else Object.defineProperty(globalThis, 'location', { configurable: true, value: prev.location })
    if (prev.document === undefined) delete (globalThis as { document?: Document }).document
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prev.document })
    if (prev.window === undefined) delete (globalThis as { window?: Window }).window
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: prev.window })
    if (prev.MutationObserver === undefined)
      delete (globalThis as { MutationObserver?: typeof MutationObserver }).MutationObserver
    else
      Object.defineProperty(globalThis, 'MutationObserver', {
        configurable: true,
        value: prev.MutationObserver,
      })
    if (prev.getComputedStyle === undefined)
      delete (globalThis as { getComputedStyle?: typeof getComputedStyle }).getComputedStyle
    else
      Object.defineProperty(globalThis, 'getComputedStyle', {
        configurable: true,
        value: prev.getComputedStyle,
      })
    Object.defineProperty(globalThis, 'innerWidth', {
      configurable: true,
      value: prev.innerWidth,
    })
    Object.defineProperty(globalThis, 'innerHeight', {
      configurable: true,
      value: prev.innerHeight,
    })
    if (prev.DOMRect === undefined) delete (globalThis as { DOMRect?: typeof DOMRect }).DOMRect
    else Object.defineProperty(globalThis, 'DOMRect', { configurable: true, value: prev.DOMRect })
  }
})

test('Voice invalidates active session and Reader refreshes route state on query-string navigation', async () => {
  const prev = {
    location: globalThis.location,
    document: globalThis.document,
    window: globalThis.window,
    MutationObserver: globalThis.MutationObserver,
    IntersectionObserver: globalThis.IntersectionObserver,
    getComputedStyle: globalThis.getComputedStyle,
    innerWidth: globalThis.innerWidth,
    innerHeight: globalThis.innerHeight,
    HTMLElement: globalThis.HTMLElement,
    Element: globalThis.Element,
    ShadowRoot: globalThis.ShadowRoot,
    NodeFilter: globalThis.NodeFilter,
  }

  const loc = { hostname: 'www.youtube.com', pathname: '/watch', search: '?v=alpha' }
  const docBody = new FakeElement('body')
  const docRoot = new FakeElement('html')
  docRoot.append(docBody)

  class MockMutationObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return []
    }
  }
  class MockIntersectionObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  Object.defineProperty(globalThis, 'location', { configurable: true, value: loc })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
    },
  })
  Object.defineProperty(globalThis, 'MutationObserver', {
    configurable: true,
    value: MockMutationObserver,
  })
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: MockIntersectionObserver,
  })
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: () => ({ visibility: 'visible' }),
  })
  Object.defineProperty(globalThis, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(globalThis, 'innerHeight', { configurable: true, value: 720 })
  Object.defineProperty(globalThis, 'Element', { configurable: true, value: FakeElement })
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: FakeElement })
  Object.defineProperty(globalThis, 'ShadowRoot', { configurable: true, value: class {} })
  Object.defineProperty(globalThis, 'NodeFilter', {
    configurable: true,
    value: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      hidden: false,
      fullscreenElement: null,
      documentElement: docRoot,
      body: docBody,
      createElement(tag: string) {
        return new FakeElement(tag)
      },
      createDocumentFragment() {
        return { querySelector: () => null }
      },
      createTreeWalker() {
        return { nextNode: () => null }
      },
      querySelector(sel: string) {
        return docBody.querySelector(sel)
      },
      querySelectorAll(sel: string) {
        return docBody.querySelectorAll(sel)
      },
    },
  })

  try {
    const { Voice } = await import('../../src/content/voice')
    const { Reader } = await import('../../src/content/reader')

    // Voice: query-string change invalidates session
    const video = new FakeVideo()
    docBody.append(video)
    let closed = false
    const voice = new Voice(
      video as unknown as HTMLMediaElement,
      { ...defaults(), target: 'zh-CN' },
      undefined,
      () => {
        closed = true
      },
      () => undefined,
    )
    const voiceInternal = voice as unknown as { valid: () => boolean; position: () => void }
    assert.equal(voiceInternal.valid(), true)
    loc.search = '?v=beta'
    assert.equal(voiceInternal.valid(), false)
    voiceInternal.position()
    assert.equal(closed, true, 'Voice session must close when location.search changes')

    // Reader: query-string change refreshes route identity
    loc.search = '?v=alpha'
    const reader = new Reader({ ...defaults(), target: 'zh-CN' }, undefined, () => {})
    reader.start()
    const readerInternal = reader as unknown as {
      path: string
      onMutation: (records: MutationRecord[]) => void
    }
    assert.equal(readerInternal.path, '/watch?v=alpha')
    loc.search = '?v=gamma'
    readerInternal.onMutation([
      {
        type: 'childList',
        target: docBody as unknown as Node,
        addedNodes: [] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      } as MutationRecord,
    ])
    assert.equal(
      readerInternal.path,
      '/watch?v=gamma',
      'Reader must refresh tracked route on location.search change',
    )
    reader.stop()
  } finally {
    if (prev.location === undefined) delete (globalThis as { location?: Location }).location
    else Object.defineProperty(globalThis, 'location', { configurable: true, value: prev.location })
    if (prev.document === undefined) delete (globalThis as { document?: Document }).document
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prev.document })
    if (prev.window === undefined) delete (globalThis as { window?: Window }).window
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: prev.window })
    if (prev.MutationObserver === undefined)
      delete (globalThis as { MutationObserver?: typeof MutationObserver }).MutationObserver
    else
      Object.defineProperty(globalThis, 'MutationObserver', {
        configurable: true,
        value: prev.MutationObserver,
      })
    if (prev.IntersectionObserver === undefined)
      delete (globalThis as { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver
    else
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        configurable: true,
        value: prev.IntersectionObserver,
      })
    if (prev.getComputedStyle === undefined)
      delete (globalThis as { getComputedStyle?: typeof getComputedStyle }).getComputedStyle
    else
      Object.defineProperty(globalThis, 'getComputedStyle', {
        configurable: true,
        value: prev.getComputedStyle,
      })
    Object.defineProperty(globalThis, 'innerWidth', {
      configurable: true,
      value: prev.innerWidth,
    })
    Object.defineProperty(globalThis, 'innerHeight', {
      configurable: true,
      value: prev.innerHeight,
    })
    if (prev.HTMLElement === undefined)
      delete (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement
    else
      Object.defineProperty(globalThis, 'HTMLElement', {
        configurable: true,
        value: prev.HTMLElement,
      })
    if (prev.Element === undefined) delete (globalThis as { Element?: typeof Element }).Element
    else Object.defineProperty(globalThis, 'Element', { configurable: true, value: prev.Element })
    if (prev.ShadowRoot === undefined)
      delete (globalThis as { ShadowRoot?: typeof ShadowRoot }).ShadowRoot
    else
      Object.defineProperty(globalThis, 'ShadowRoot', {
        configurable: true,
        value: prev.ShadowRoot,
      })
    if (prev.NodeFilter === undefined)
      delete (globalThis as { NodeFilter?: typeof NodeFilter }).NodeFilter
    else
      Object.defineProperty(globalThis, 'NodeFilter', {
        configurable: true,
        value: prev.NodeFilter,
      })
  }
})
