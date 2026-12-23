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
  replaceChildren(...nodes: FakeElement[]) {
    for (const child of this.children) {
      child.parentElement = null
      child.parentNode = null
    }
    this.children = []
    this.childNodes = []
    this.append(...nodes)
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

test('Voice preserves captions during rolling updates in only and dual modes, coalesces requests, bounds stale hand-off, and recovers from transient errors', async () => {
  const prev = {
    location: globalThis.location,
    document: globalThis.document,
    window: globalThis.window,
    chrome: (globalThis as { chrome?: unknown }).chrome,
    getComputedStyle: globalThis.getComputedStyle,
    innerWidth: globalThis.innerWidth,
    innerHeight: globalThis.innerHeight,
  }
  const prevClearTimeout = globalThis.clearTimeout
  const prevDateNow = Date.now

  let now = 100000
  let nextTimerId = 1
  const timers = new Map<number, { fn: () => void; delay: number; due: number }>()
  const docBody = new FakeElement('body')
  const docRoot = new FakeElement('html')
  docRoot.append(docBody)

  const requests: Array<{
    text: string
    group: string
    resolve: (translated: string) => void
    reject: (error: string) => void
  }> = []
  const cancelled: string[] = []

  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { hostname: 'example.com', pathname: '/watch', search: '?v=voice' },
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      setTimeout(fn: () => void, delay = 0) {
        const id = nextTimerId++
        timers.set(id, { fn, delay, due: now + delay })
        return id
      },
      clearTimeout(id: number) {
        timers.delete(id)
      },
      setInterval: () => 1,
      clearInterval: () => {},
    },
  })
  Object.defineProperty(globalThis, 'clearTimeout', {
    configurable: true,
    value: (id: number) => timers.delete(id),
  })
  Object.defineProperty(Date, 'now', { configurable: true, value: () => now })
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: () => ({ visibility: 'visible' }),
  })
  Object.defineProperty(globalThis, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(globalThis, 'innerHeight', { configurable: true, value: 720 })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      hidden: false,
      fullscreenElement: null,
      documentElement: docRoot,
      body: docBody,
      createElement: (tag: string) => new FakeElement(tag),
    },
  })
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        sendMessage(msg: { type: string; data: unknown }) {
          if (msg.type === 'cancel') {
            cancelled.push(msg.data as string)
            return Promise.resolve({ ok: true, value: true })
          }
          if (msg.type === 'translate') {
            const payload = msg.data as { text: string; group: string }
            return new Promise((resolve) => {
              requests.push({
                text: payload.text,
                group: payload.group,
                resolve: (translated) => resolve({ ok: true, value: { text: translated } }),
                reject: (error) => resolve({ ok: false, error }),
              })
            })
          }
          return Promise.resolve({ ok: true, value: true })
        },
      },
    },
  })

  function advanceTimers(ms: number) {
    now += ms
    while (true) {
      let next: [number, { fn: () => void; due: number }] | undefined
      for (const entry of timers.entries()) {
        if (entry[1].due <= now && (!next || entry[1].due < next[1].due)) next = entry
      }
      if (!next) break
      timers.delete(next[0])
      next[1].fn()
    }
  }

  async function flushMicrotasks() {
    await new Promise((r) => setTimeout(r, 0))
  }

  function feedPartial(
    internal: { receive: (data: { text?: string; final?: boolean; epoch?: number }) => void },
    text: string,
  ) {
    for (let i = 0; i < 8; i++) internal.receive({ text, final: false, epoch: 0 })
  }

  try {
    const { Voice } = await import('../../src/content/voice')

    // 1. Only mode: non-blanking rolling updates + single-flight coalescing + 500ms stale hand-off
    const videoOnly = new FakeVideo()
    docBody.append(videoOnly)
    let closedOnly: string | undefined
    const errorsOnly: unknown[] = []
    const voiceOnly = new Voice(
      videoOnly as unknown as HTMLMediaElement,
      { ...defaults(), target: 'zh-CN', mode: 'only' },
      undefined,
      (err) => {
        closedOnly = err ?? 'closed'
      },
      () => undefined,
      (err) => errorsOnly.push(err),
    )
    const onlyInternal = voiceOnly as unknown as {
      receive: (data: { text?: string; final?: boolean; epoch?: number; error?: boolean }) => void
      line: FakeElement
    }

    feedPartial(onlyInternal, 'we should start now')
    assert.equal(requests.length, 1)
    requests[0].resolve('我们现在应该开始')
    await flushMicrotasks()
    assert.equal(onlyInternal.line.style.display, 'block')
    assert.deepEqual(
      onlyInternal.line.children.map((c) => c.textContent),
      ['我们现在应该开始'],
    )

    // Emit rapid rolling partials while follow-up request is in flight
    feedPartial(onlyInternal, 'we should start now with')
    feedPartial(onlyInternal, 'we should start now with chapter one')
    assert.equal(requests.length, 2)
    assert.equal(cancelled.length, 0, 'rolling updates must not cancel in-flight translation')
    assert.equal(
      onlyInternal.line.style.display,
      'block',
      'only mode must stay visible while follow-up translation is in flight',
    )
    assert.deepEqual(
      onlyInternal.line.children.map((c) => c.textContent),
      ['我们现在应该开始'],
    )

    // Another rapid partial while request 2 is still in flight coalesces without cancelling
    feedPartial(onlyInternal, 'we should start now with chapter one today')
    feedPartial(onlyInternal, 'we should start now with chapter one today please')
    assert.equal(
      requests.length,
      2,
      'single-flight must hold pending partial until active request settles',
    )
    assert.equal(cancelled.length, 0)

    // Settling request 2 dispatches only the latest coalesced partial
    requests[1].resolve('我们现在应该从第一章开始')
    await flushMicrotasks()
    assert.equal(requests.length, 3)
    assert.equal(requests[2].text, 'we should start now with chapter one today please')
    requests[2].resolve('我们现在应该今天从第一章开始吧')
    await flushMicrotasks()

    // Finalize utterance 1, then start discrete utterance 2 which stalls > 500ms
    onlyInternal.receive({
      text: 'we should start now with chapter one today please',
      final: true,
      epoch: 0,
    })
    feedPartial(onlyInternal, 'next topic begins here')
    assert.equal(requests.length, 4)
    assert.equal(
      onlyInternal.line.style.display,
      'block',
      'previous translation remains visible briefly during discrete hand-off',
    )
    advanceTimers(499)
    assert.equal(onlyInternal.line.style.display, 'block')
    advanceTimers(1)
    assert.equal(
      onlyInternal.line.style.display,
      'none',
      'stale caption must clear after 500ms if discrete utterance stalls',
    )

    // Transient error recovery & 15000ms throttling
    requests[3].reject('http 503')
    await flushMicrotasks()
    assert.equal(closedOnly, undefined, 'transient translation error must not close Voice')
    assert.equal(errorsOnly.length, 1, 'first transient error must be reported via onError')

    // Second failure within 15000ms is throttled
    onlyInternal.receive({ text: 'second failing sentence', final: true, epoch: 0 })
    assert.equal(requests.length, 5)
    requests[4].reject('http 503')
    await flushMicrotasks()
    assert.equal(closedOnly, undefined)
    assert.equal(errorsOnly.length, 1, 'second error within 15000ms must be throttled')

    // Next valid transcript after transient error translates cleanly
    onlyInternal.receive({ text: 'recovered cleanly after outage', final: true, epoch: 0 })
    assert.equal(requests.length, 6)
    requests[5].resolve('中断后已顺利恢复')
    await flushMicrotasks()
    assert.equal(onlyInternal.line.style.display, 'block')
    assert.deepEqual(
      onlyInternal.line.children.map((c) => c.textContent),
      ['中断后已顺利恢复'],
    )

    // Error after > 15000ms is reported again
    now += 15001
    onlyInternal.receive({ text: 'later transient outage', final: true, epoch: 0 })
    requests[6].reject('http 503')
    await flushMicrotasks()
    assert.equal(errorsOnly.length, 2)
    assert.equal(closedOnly, undefined)

    // Fatal worker error still closes immediately
    onlyInternal.receive({ error: true })
    assert.equal(closedOnly, 'speechUnavailable')
    voiceOnly.stop()

    // 2. Dual mode: rolling updates keep both English and previous translation rendered
    requests.length = 0
    cancelled.length = 0
    const videoDual = new FakeVideo()
    docBody.append(videoDual)
    const voiceDual = new Voice(
      videoDual as unknown as HTMLMediaElement,
      { ...defaults(), target: 'zh-CN', mode: 'dual' },
      undefined,
      () => {},
      () => undefined,
    )
    const dualInternal = voiceDual as unknown as {
      receive: (data: { text?: string; final?: boolean; epoch?: number }) => void
      line: FakeElement
    }

    feedPartial(dualInternal, 'good morning everyone')
    assert.equal(requests.length, 1)
    requests[0].resolve('大家早上好')
    await flushMicrotasks()
    assert.deepEqual(
      dualInternal.line.children.map((c) => c.textContent),
      ['good morning everyone', '大家早上好'],
    )

    // Rolling update in dual mode updates English row while keeping existing translation row
    feedPartial(dualInternal, 'good morning everyone welcome back')
    assert.equal(requests.length, 2)
    assert.equal(cancelled.length, 0)
    assert.equal(dualInternal.line.style.display, 'block')
    assert.deepEqual(
      dualInternal.line.children.map((c) => c.textContent),
      ['good morning everyone welcome back', '大家早上好'],
    )

    requests[1].resolve('大家早上好欢迎回来')
    await flushMicrotasks()
    assert.deepEqual(
      dualInternal.line.children.map((c) => c.textContent),
      ['good morning everyone welcome back', '大家早上好欢迎回来'],
    )
    // A stalled service should never enqueue an entire lecture or replay it late.
    requests.length = 0
    for (let i = 0; i < 40; i++)
      dualInternal.receive({ text: 'new sentence number ' + i, final: true, epoch: 0 })
    assert.equal(requests.length, 1)
    requests[0].resolve('过时的译文')
    await flushMicrotasks()
    assert.equal(requests[1].text, 'new sentence number 38')
    assert.ok(!dualInternal.line.children.some((c) => c.textContent === '过时的译文'))
    // Keep receiving fresh speech, allowing old work to expire even when
    // the caption display timer has been extended.
    advanceTimers(4000)
    dualInternal.receive({ text: 'live speech after a pause', final: true, epoch: 0 })
    advanceTimers(2600)
    requests[1].resolve('延迟的回复')
    await flushMicrotasks()
    assert.equal(requests[2].text, 'live speech after a pause')
    assert.ok(!dualInternal.line.children.some((c) => c.textContent === '延迟的回复'))
    requests[2].resolve('当前的译文')
    await flushMicrotasks()
    assert.equal(requests.length, 3)
    assert.deepEqual(
      dualInternal.line.children.map((c) => c.textContent),
      ['live speech after a pause', '当前的译文'],
    )
    voiceDual.stop()
  } finally {
    Object.defineProperty(globalThis, 'clearTimeout', {
      configurable: true,
      value: prevClearTimeout,
    })
    Object.defineProperty(Date, 'now', { configurable: true, value: prevDateNow })
    if (prev.location === undefined) delete (globalThis as { location?: Location }).location
    else Object.defineProperty(globalThis, 'location', { configurable: true, value: prev.location })
    if (prev.document === undefined) delete (globalThis as { document?: Document }).document
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prev.document })
    if (prev.window === undefined) delete (globalThis as { window?: Window }).window
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: prev.window })
    if (prev.chrome === undefined) delete (globalThis as { chrome?: unknown }).chrome
    else Object.defineProperty(globalThis, 'chrome', { configurable: true, value: prev.chrome })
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
  }
})
