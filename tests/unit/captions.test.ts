import test from 'node:test'
import assert from 'node:assert/strict'
import { defaults } from '../../src/shared/settings'
import { players, xCaptions } from '../../src/content/caption-selectors'

// Minimal browser/DOM harness so we can import and deterministically drive Captions in Node.
class FakeRect {
  constructor(
    public x = 0,
    public y = 0,
    public width = 640,
    public height = 360,
  ) {}
  get left() {
    return this.x
  }
  get top() {
    return this.y
  }
  get right() {
    return this.x + this.width
  }
  get bottom() {
    return this.y + this.height
  }
}

class FakeElement {
  dataset: Record<string, string> = {}
  style: Record<string, unknown> = { cssText: '', setProperty() {} }
  translate = true
  dir = ''
  lang = ''
  parentElement: FakeElement | null = null
  children: FakeElement[] = []
  shadowRoot: FakeElement | null = null
  private _text = ''
  constructor(public tagName: string) {}
  checkVisibility() {
    return true
  }
  get textContent() {
    return this._text
  }
  set textContent(value: string) {
    this._text = value
    onDomMutation?.()
  }
  attachShadow() {
    this.shadowRoot = new FakeElement('#shadow')
    return this.shadowRoot
  }
  append(child: FakeElement) {
    if (child.parentElement && child.parentElement !== this) child.remove()
    if (!this.children.includes(child)) this.children.push(child)
    child.parentElement = this
    onDomMutation?.()
  }
  remove() {
    if (!this.parentElement) return
    const list = this.parentElement.children
    const i = list.indexOf(this)
    if (i >= 0) list.splice(i, 1)
    this.parentElement = null
    onDomMutation?.()
  }
  getBoundingClientRect() {
    return new FakeRect(0, 0, 640, 360)
  }
  hasAttribute(name: string) {
    return name === 'data-open-translate' && this.dataset.openTranslate !== undefined
  }
  closest(selector: string) {
    if (selector === '[data-open-translate]') {
      for (let el: FakeElement | null = this; el; el = el.parentElement) {
        if (el.dataset.openTranslate !== undefined) return el
      }
    }
    return null
  }
  querySelector(selector: string): FakeElement | null {
    if (selector === 'video') {
      for (const child of this.children) {
        if (child.tagName.toUpperCase() === 'VIDEO') return child
        const nested = child.querySelector(selector)
        if (nested) return nested
      }
    }
    return null
  }
  querySelectorAll(selector: string) {
    if (selector === 'video') return fakeVideo ? [fakeVideo] : []
    return []
  }
}

class FakeVideo extends FakeElement {
  paused = false
  ended = false
  muted = false
  volume = 1
  seeking = false
  srcObject = null
  currentSrc = 'https://video.example/live.mp4'
  currentTime = 1
  duration = 60
  playbackRate = 1
  textTracks: TextTrack[] = []
  constructor() {
    super('VIDEO')
  }
}

let fakeNow = 0
let nextTimerId = 1
const timers = new Map<number, { at: number; fn: () => void }>()
let docListeners = new Map<string, Set<(e: Event) => void>>()
let fakeVideo: FakeVideo | null = null
let fakeCaptionEl: FakeElement | null = null
let fakeCaptionContainer: FakeElement | null = null
let fakeCaptionSelector = '.ytp-caption-segment'
let observerCallback: (() => void) | null = null
let onDomMutation: (() => void) | null = null
let fakeChromeHandler: ((msg: { type: string; data: unknown }) => Promise<unknown>) | null = null
const queriedSelectors: string[] = []
type MockObserverEntry = {
  cb: (records: unknown[]) => void
  target: unknown
  options?: MutationObserverInit
  connected: boolean
  disconnectCount: number
}
const mockObservers: MockObserverEntry[] = []

const fakeDocElement = new FakeElement('HTML')
const fakeBody = new FakeElement('BODY')
fakeDocElement.append(fakeBody)

Object.assign(globalThis, {
  location: { hostname: 'www.youtube.com', pathname: '/watch', search: '' },
  innerWidth: 1280,
  innerHeight: 720,
  DOMRect: FakeRect,
  NodeFilter: { SHOW_TEXT: 4 },
  MutationObserver: class {
    private entry: MockObserverEntry
    constructor(cb: (records: unknown[]) => void) {
      this.entry = { cb, target: null, connected: false, disconnectCount: 0 }
      mockObservers.push(this.entry)
      observerCallback = () => cb([])
    }
    observe(target: unknown, options?: MutationObserverInit) {
      this.entry.target = target
      this.entry.options = options
      this.entry.connected = true
    }
    disconnect() {
      this.entry.target = null
      this.entry.connected = false
      this.entry.disconnectCount++
    }
  },
  getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  performance: { now: () => fakeNow },
  window: {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    setTimeout(fn: () => void, ms = 0) {
      const id = nextTimerId++
      timers.set(id, { at: fakeNow + Math.max(0, ms), fn })
      return id
    },
    clearTimeout(id: number) {
      timers.delete(id)
    },
  },
  clearTimeout(id: number) {
    timers.delete(id)
  },
  document: {
    hidden: false,
    fullscreenElement: null,
    documentElement: fakeDocElement,
    body: fakeBody,
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
    createDocumentFragment: () => ({
      querySelector(selector: string) {
        if (!selector || selector.includes('[')) {
          if (!/^\[[^\]]+\]$/.test(selector)) throw new SyntaxError('Invalid selector')
        }
        return null
      },
    }),
    querySelector: (selector: string) => (selector === 'video' ? fakeVideo : null),
    querySelectorAll: (selector: string) => {
      queriedSelectors.push(selector)
      if (selector === 'video') return fakeVideo ? [fakeVideo] : []
      if (selector === fakeCaptionSelector) return fakeCaptionEl ? [fakeCaptionEl] : []
      return []
    },
    createTreeWalker: (el: FakeElement) => {
      let done = false
      return {
        nextNode() {
          if (done) return null
          done = true
          return { parentElement: el, textContent: el.textContent }
        },
      }
    },
    addEventListener(type: string, fn: (e: Event) => void) {
      let set = docListeners.get(type)
      if (!set) docListeners.set(type, (set = new Set()))
      set.add(fn)
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      docListeners.get(type)?.delete(fn)
    },
  },
  chrome: {
    runtime: {
      sendMessage: (msg: { type: string; data: unknown }) =>
        fakeChromeHandler ? fakeChromeHandler(msg) : Promise.resolve({ ok: true, value: true }),
    },
  },
})

const { Captions, hasSentenceBoundary, isRollingUpdate } = await import('../../src/content/captions')

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

async function advanceTo(targetMs: number) {
  while (true) {
    let nextId: number | undefined
    let nextAt = Infinity
    for (const [id, entry] of timers) {
      if (entry.at <= targetMs && entry.at < nextAt) {
        nextAt = entry.at
        nextId = id
      }
    }
    if (nextId === undefined) break
    const entry = timers.get(nextId)!
    timers.delete(nextId)
    fakeNow = entry.at
    entry.fn()
    await flushMicrotasks()
  }
  fakeNow = targetMs
  await flushMicrotasks()
}

function dispatchDocEvent(type: string, target: unknown) {
  for (const fn of docListeners.get(type) ?? []) fn({ type, target } as unknown as Event)
}

test('isRollingUpdate distinguishes rolling growth, revisions and scrolling from discrete cue switches', () => {
  // Incremental word growth
  assert.equal(isRollingUpdate('Hello', 'Hello everyone'), true)
  assert.equal(isRollingUpdate('Hello everyone', 'Hello everyone today'), true)
  assert.equal(isRollingUpdate('I', 'I think'), true)
  assert.equal(isRollingUpdate('你好', '你好世界'), true)
  assert.equal(isRollingUpdate('Hello.', 'Hello everyone'), true)

  // Live ASR minor revisions / scrolling windows
  assert.equal(isRollingUpdate('We are going to the', 'We are going to talk about'), true)
  assert.equal(
    isRollingUpdate('welcome to the session today we will', 'today we will cover captions'),
    true,
  )
  assert.equal(
    isRollingUpdate('Today we are going to talk', 'So today we are going to talk about'),
    true,
  )
  assert.equal(isRollingUpdate('欢迎来到今天的会议我们讨论', '今天的会议我们讨论字幕'), true)

  // Discrete cue replacements
  assert.equal(isRollingUpdate('First caption', 'Next caption'), false)
  assert.equal(isRollingUpdate('The train is on time.', 'The first stop is the city centre.'), false)
  assert.equal(isRollingUpdate('The doors are closing.', 'Have a pleasant journey.'), false)
  assert.equal(isRollingUpdate('A', 'Another day'), false)
  assert.equal(isRollingUpdate('', 'Hello'), false)
  assert.equal(isRollingUpdate('Hello', ''), false)
  assert.equal(isRollingUpdate('Hello', 'Hello'), false)
})

test('hasSentenceBoundary detects sentence-ending punctuation', () => {
  assert.equal(hasSentenceBoundary('The train is on time.'), true)
  assert.equal(hasSentenceBoundary('Are you ready?'), true)
  assert.equal(hasSentenceBoundary('Watch out!"'), true)
  assert.equal(hasSentenceBoundary('火车准点到达。'), true)
  assert.equal(hasSentenceBoundary('Hello everyone today'), false)
  assert.equal(hasSentenceBoundary('Hello, everyone'), false)
})

for (const latency of [350, 800]) {
  test(`11-word rolling DOM stream under ${latency}ms latency has zero blanks, zero cancellations, single-flight concurrency, and progressive translations`, async () => {
    fakeNow = 0
    timers.clear()
    docListeners = new Map()
    fakeDocElement.children = [fakeBody]

    const player = new FakeElement('DIV')
    fakeVideo = new FakeVideo()
    fakeCaptionContainer = new FakeElement('DIV')
    fakeCaptionEl = new FakeElement('SPAN')
    fakeCaptionEl.parentElement = fakeCaptionContainer
    fakeCaptionContainer.parentElement = player
    fakeVideo.parentElement = player
    player.children = [fakeVideo, fakeCaptionContainer]
    fakeBody.children = [player]

    let inFlight = 0
    let maxInFlight = 0
    let cancelled = 0
    const sent: string[] = []
    const active = new Map<string, { timerId: number }>()

    fakeChromeHandler = (msg) => {
      if (msg.type === 'cancel') {
        const group = msg.data as string
        if (active.has(group)) {
          cancelled++
          timers.delete(active.get(group)!.timerId)
          active.delete(group)
          inFlight--
        }
        return Promise.resolve({ ok: true, value: true })
      }
      if (msg.type === 'translate') {
        const batch = msg.data as { text: string; group: string }
        sent.push(batch.text)
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        return new Promise((resolve) => {
          const timerId = globalThis.window.setTimeout(() => {
            active.delete(batch.group)
            inFlight--
            resolve({ ok: true, value: { text: '译:' + batch.text } })
          }, latency)
          active.set(batch.group, { timerId })
        })
      }
      return Promise.resolve({ ok: true, value: true })
    }

    const settings = { ...defaults(), provider: 'google' as const, target: 'zh-CN' as const }
    const captions = new Captions(
      settings,
      () => {},
      () => undefined,
      () => {},
    )
    const host = (captions as unknown as { host: FakeElement }).host
    const line = (captions as unknown as { line: FakeElement }).line

    let seenFirst = false
    let blankTransitions = 0
    const displayed: string[] = []
    onDomMutation = () => {
      const mounted = host.parentElement !== null
      const text = line.textContent
      if (mounted && text) {
        seenFirst = true
        if (displayed[displayed.length - 1] !== text) displayed.push(text)
      } else if (seenFirst) {
        blankTransitions++
      }
    }

    const words = [
      'Today',
      'we',
      'are',
      'testing',
      'rolling',
      'live',
      'captions',
      'without',
      'any',
      'flickering',
      'issues',
    ]

    captions.setMode('manual')
    let displayedBeforeSpeechEnds = 0

    for (let i = 0; i < words.length; i++) {
      const t = i * 250
      await advanceTo(t)
      fakeCaptionEl.textContent = words.slice(0, i + 1).join(' ')
      observerCallback?.()
      await flushMicrotasks()
      if (i === words.length - 1) displayedBeforeSpeechEnds = displayed.length
    }

    // Let final translation complete.
    await advanceTo(words.length * 250 + latency + 1000)

    assert.equal(blankTransitions, 0, 'Overlay must never blank while speech continues')
    assert.equal(cancelled, 0, 'Rolling growth must cancel zero in-flight requests')
    assert.equal(maxInFlight, 1, 'Must keep at most one in-flight request at a time')
    assert.ok(
      displayedBeforeSpeechEnds >= 2,
      `Expected multiple progressive translations before speech stops, got ${displayedBeforeSpeechEnds}: ${JSON.stringify(displayed)}`,
    )
    assert.equal(displayed[displayed.length - 1], '译:' + words.join(' '))

    // Clearing caption immediately removes overlay.
    onDomMutation = null
    fakeCaptionEl.textContent = ''
    observerCallback?.()
    await advanceTo(fakeNow + 1)
    assert.equal(host.parentElement, null)
    assert.equal(line.textContent, '')

    captions.setMode('off')
  })
}

test('focus.text retains last completed sentence during rolling growth and updates on boundary, pause, or discrete switch', async () => {
  fakeNow = 0
  timers.clear()
  docListeners = new Map()
  fakeDocElement.children = [fakeBody]

  const player = new FakeElement('DIV')
  fakeVideo = new FakeVideo()
  fakeCaptionContainer = new FakeElement('DIV')
  fakeCaptionEl = new FakeElement('SPAN')
  fakeCaptionEl.parentElement = fakeCaptionContainer
  fakeCaptionContainer.parentElement = player
  fakeVideo.parentElement = player
  player.children = [fakeVideo, fakeCaptionContainer]
  fakeBody.children = [player]

  fakeChromeHandler = (msg) => {
    if (msg.type === 'translate') {
      const batch = msg.data as { text: string }
      return new Promise((resolve) => {
        globalThis.window.setTimeout(() => {
          resolve({ ok: true, value: { text: '译:' + batch.text } })
        }, 50)
      })
    }
    return Promise.resolve({ ok: true, value: true })
  }

  const settings = { ...defaults(), provider: 'google' as const, target: 'zh-CN' as const }
  const captions = new Captions(
    settings,
    () => {},
    () => undefined,
    () => {},
  )
  const focusOf = () => (captions as unknown as { focus?: { text: string } }).focus?.text

  captions.setMode('manual')

  // Completed sentence sets focus.text at sentence boundary.
  fakeCaptionEl.textContent = 'The train is on time.'
  observerCallback?.()
  await advanceTo(100)
  assert.equal(focusOf(), 'The train is on time.')

  // Caption clears, then a new rolling utterance grows without punctuation.
  fakeCaptionEl.textContent = ''
  observerCallback?.()
  await advanceTo(150)

  fakeCaptionEl.textContent = 'Please'
  observerCallback?.()
  await advanceTo(250)
  assert.equal(focusOf(), 'The train is on time.')

  fakeCaptionEl.textContent = 'Please take your'
  observerCallback?.()
  await advanceTo(600)
  assert.equal(focusOf(), 'The train is on time.')

  fakeCaptionEl.textContent = 'Please take your luggage'
  observerCallback?.()
  await advanceTo(1000)
  assert.equal(focusOf(), 'The train is on time.')

  // After a stabilization pause (>= 1200ms unchanged), focus.text updates.
  await advanceTo(2500)
  assert.equal(focusOf(), 'Please take your luggage')

  // Discrete switch commits previous text and starts fresh without blanking.
  fakeCaptionEl.textContent = 'Doors closing now'
  observerCallback?.()
  await advanceTo(2650)
  assert.equal(focusOf(), 'Please take your luggage')

  // Next discrete switch commits 'Doors closing now'.
  fakeCaptionEl.textContent = 'Have a nice trip'
  observerCallback?.()
  await advanceTo(2750)
  assert.equal(focusOf(), 'Doors closing now')

  captions.setMode('off')
})

test('Discrete cue switch cancels in-flight request without blanking, while empty text and seek cancel and remove overlay', async () => {
  fakeNow = 0
  timers.clear()
  docListeners = new Map()
  fakeDocElement.children = [fakeBody]

  const player = new FakeElement('DIV')
  fakeVideo = new FakeVideo()
  fakeCaptionContainer = new FakeElement('DIV')
  fakeCaptionEl = new FakeElement('SPAN')
  fakeCaptionEl.parentElement = fakeCaptionContainer
  fakeCaptionContainer.parentElement = player
  fakeVideo.parentElement = player
  player.children = [fakeVideo, fakeCaptionContainer]
  fakeBody.children = [player]

  let cancelled = 0
  const active = new Map<string, number>()

  fakeChromeHandler = (msg) => {
    if (msg.type === 'cancel') {
      const group = msg.data as string
      if (active.has(group)) {
        cancelled++
        timers.delete(active.get(group)!)
        active.delete(group)
      }
      return Promise.resolve({ ok: true, value: true })
    }
    if (msg.type === 'translate') {
      const batch = msg.data as { text: string; group: string }
      return new Promise((resolve) => {
        const timerId = globalThis.window.setTimeout(() => {
          active.delete(batch.group)
          resolve({ ok: true, value: { text: '译:' + batch.text } })
        }, 500)
        active.set(batch.group, timerId)
      })
    }
    return Promise.resolve({ ok: true, value: true })
  }

  const settings = { ...defaults(), provider: 'google' as const, target: 'zh-CN' as const }
  const captions = new Captions(
    settings,
    () => {},
    () => undefined,
    () => {},
  )
  const host = (captions as unknown as { host: FakeElement }).host
  const line = (captions as unknown as { line: FakeElement }).line

  captions.setMode('manual')
  fakeCaptionEl.textContent = 'First sentence.'
  observerCallback?.()
  await advanceTo(600)
  assert.equal(line.textContent, '译:First sentence.')
  assert.ok(host.parentElement !== null)

  // Start second discrete cue, then interrupt with a third discrete cue while in-flight.
  fakeCaptionEl.textContent = 'Second unrelated cue.'
  observerCallback?.()
  await advanceTo(700) // sent at ~640ms, still in-flight
  assert.equal(active.size, 1)
  assert.equal(line.textContent, '译:First sentence.')

  fakeCaptionEl.textContent = 'Third unrelated cue.'
  observerCallback?.()
  await advanceTo(701)
  assert.equal(cancelled, 1, 'Discrete switch must cancel active in-flight request')
  assert.equal(
    line.textContent,
    '译:First sentence.',
    'Overlay retains previous translation until new one arrives',
  )
  assert.ok(host.parentElement !== null)

  // Wait for third cue to be in-flight, then trigger seek.
  await advanceTo(800)
  assert.equal(active.size, 1)
  dispatchDocEvent('seeking', fakeVideo)
  await flushMicrotasks()
  assert.equal(cancelled, 2, 'Seeking must cancel active request immediately')
  assert.equal(host.parentElement, null, 'Seeking must remove overlay immediately')
  assert.equal(line.textContent, '')

  captions.setMode('off')
})

function resetStandbyEnv(hostname = 'example.com') {
  fakeNow = 0
  timers.clear()
  docListeners = new Map()
  queriedSelectors.length = 0
  mockObservers.length = 0
  fakeDocElement.children = [fakeBody]
  fakeBody.children = []
  fakeVideo = null
  fakeCaptionEl = null
  fakeCaptionContainer = null
  fakeCaptionSelector = '.ytp-caption-segment'
  onDomMutation = null
  ;(globalThis.document as unknown as { hidden: boolean }).hidden = false
  ;(globalThis.location as unknown as { hostname: string; pathname: string; search: string }).hostname =
    hostname
  ;(globalThis.location as unknown as { pathname: string }).pathname = '/article'
  ;(globalThis.location as unknown as { search: string }).search = ''
  fakeChromeHandler = (msg) => {
    if (msg.type === 'translate') {
      const batch = msg.data as { text: string }
      return Promise.resolve({ ok: true, value: { text: '译:' + batch.text } })
    }
    return Promise.resolve({ ok: true, value: true })
  }
}

test('auto and page modes enter zero-timer standby on non-video pages, ignore unrelated/own-host mutations, and disconnect on hide or off', async () => {
  for (const mode of ['auto', 'page'] as const) {
    resetStandbyEnv('example.com')
    const settings = {
      ...defaults(),
      provider: 'google' as const,
      target: 'zh-CN' as const,
      subtitles: true,
    }
    const captions = new Captions(
      settings,
      () => {},
      () => undefined,
      () => {},
    )
    const standbyObs = mockObservers[0]

    captions.setMode(mode)
    assert.equal(timers.size, 0, `${mode} mode must schedule zero timers on non-video page`)
    assert.equal(standbyObs.connected, true, `${mode} mode must connect standby observer`)
    assert.equal(standbyObs.target, fakeDocElement)
    assert.deepEqual(standbyObs.options, { childList: true, subtree: true })
    assert.equal(queriedSelectors.length, 0, 'standby entry must not run document.querySelectorAll')

    // Advancing time runs zero timers.
    await advanceTo(10_000)
    assert.equal(timers.size, 0)
    assert.equal(queriedSelectors.length, 0)

    // Unrelated mutations, text nodes, attribute records, and own-host mutations must be ignored without DOM scans.
    const ownHost = new FakeElement('DIV')
    ownHost.dataset.openTranslate = 'controls'
    const videoInsideOwnHost = new FakeVideo()
    ownHost.append(videoInsideOwnHost)
    const unrelatedDiv = new FakeElement('DIV')
    unrelatedDiv.append(new FakeElement('P'))

    standbyObs.cb([
      { type: 'attributes', target: fakeBody, addedNodes: [] },
      { type: 'characterData', target: fakeBody, addedNodes: [] },
      { type: 'childList', target: fakeBody, addedNodes: [{ nodeType: 3, textContent: 'hi' }] },
      { type: 'childList', target: fakeBody, addedNodes: [unrelatedDiv] },
      { type: 'childList', target: fakeBody, addedNodes: [ownHost] },
      { type: 'childList', target: ownHost, addedNodes: [new FakeVideo()] },
    ])
    assert.equal(timers.size, 0, 'ignored mutations must not wake standby')
    assert.equal(queriedSelectors.length, 0, 'standby observer callback must never run querySelectorAll')

    // Hiding the tab disconnects the standby observer; becoming visible re-enters standby.
    ;(globalThis.document as unknown as { hidden: boolean }).hidden = true
    dispatchDocEvent('visibilitychange', globalThis.document)
    assert.equal(standbyObs.connected, false, 'standby observer must disconnect when hidden')
    assert.equal(timers.size, 0)

    ;(globalThis.document as unknown as { hidden: boolean }).hidden = false
    dispatchDocEvent('visibilitychange', globalThis.document)
    await advanceTo(fakeNow + 10)
    assert.equal(standbyObs.connected, true, 'standby observer must reconnect when visible again')
    assert.equal(timers.size, 0)

    // Switching to off disconnects the standby observer.
    captions.setMode('off')
    assert.equal(standbyObs.connected, false, 'standby observer must disconnect when off')
    assert.equal(timers.size, 0)
  }
})

test('standby wakes on dynamically added video or subtree, coalesces mutations, and re-enters standby when all videos leave', async () => {
  resetStandbyEnv('www.youtube.com')
  const settings = {
    ...defaults(),
    provider: 'google' as const,
    target: 'zh-CN' as const,
    subtitles: true,
  }
  const captions = new Captions(
    settings,
    () => {},
    () => undefined,
    () => {},
  )
  const standbyObs = mockObservers[0]
  const host = (captions as unknown as { host: FakeElement }).host
  const line = (captions as unknown as { line: FakeElement }).line

  captions.setMode('auto')
  assert.equal(timers.size, 0)
  assert.equal(standbyObs.connected, true)

  // Dynamically mount a wrapper containing a <video> and caption element.
  const player = new FakeElement('DIV')
  fakeVideo = new FakeVideo()
  fakeCaptionContainer = new FakeElement('DIV')
  fakeCaptionEl = new FakeElement('SPAN')
  fakeCaptionEl.textContent = 'Dynamic player cue.'
  fakeCaptionEl.parentElement = fakeCaptionContainer
  fakeCaptionContainer.parentElement = player
  fakeVideo.parentElement = player
  player.children = [fakeVideo, fakeCaptionContainer]
  fakeBody.children = [player]

  // Multiple mutations in the same turn coalesce to a single wake timer.
  standbyObs.cb([{ type: 'childList', target: fakeBody, addedNodes: [player] }])
  standbyObs.cb([{ type: 'childList', target: fakeBody, addedNodes: [fakeVideo] }])
  assert.equal(timers.size, 1, 'multiple video mutations must coalesce into one wake timer')

  await advanceTo(100)
  assert.equal(
    standbyObs.connected,
    false,
    'standby observer must disconnect when entering active tracking',
  )
  assert.ok(timers.size > 0, 'active tracking must schedule polling timer')
  assert.equal(line.textContent, '译:Dynamic player cue.')
  assert.ok(host.parentElement !== null, 'overlay must be mounted while video is active')

  // Remove all <video> elements from the DOM -> overlay clears and standby re-engages with zero timers.
  fakeVideo = null
  fakeBody.children = []
  await advanceTo(300)
  assert.equal(host.parentElement, null, 'overlay must clear when all videos leave')
  assert.equal(line.textContent, '')
  assert.equal(timers.size, 0, 'must return to zero-timer standby when all videos leave')
  assert.equal(standbyObs.connected, true, 'standby observer must reconnect when all videos leave')

  // Direct <video> addition wakes standby again.
  fakeVideo = new FakeVideo()
  fakeBody.children = [fakeVideo]
  standbyObs.cb([{ type: 'childList', target: fakeBody, addedNodes: [fakeVideo] }])
  await advanceTo(310)
  assert.equal(standbyObs.connected, false)
  assert.ok(timers.size > 0)

  captions.setMode('off')
})

test('standby wakes immediately on capture-phase loadstart and playing media events', async () => {
  resetStandbyEnv('example.com')
  const settings = {
    ...defaults(),
    provider: 'google' as const,
    target: 'zh-CN' as const,
    subtitles: true,
  }
  const captions = new Captions(
    settings,
    () => {},
    () => undefined,
    () => {},
  )
  const standbyObs = mockObservers[0]

  captions.setMode('auto')
  assert.equal(timers.size, 0)
  assert.equal(standbyObs.connected, true)

  for (const eventType of ['loadstart', 'playing'] as const) {
    fakeVideo = new FakeVideo()
    dispatchDocEvent(eventType, fakeVideo)
    await advanceTo(fakeNow + 10)
    assert.equal(standbyObs.connected, false, `${eventType} must exit standby and disconnect observer`)
    assert.ok(timers.size > 0, `${eventType} must resume active tracking`)

    // Remove video to return to standby before testing next media event.
    fakeVideo = null
    await advanceTo(fakeNow + 200)
    assert.equal(timers.size, 0)
    assert.equal(standbyObs.connected, true)
  }

  captions.setMode('off')
})

test('meeting hosts and valid custom captionSelector bypass standby without a video element', async () => {
  // 1. Meeting host bypass
  resetStandbyEnv('meet.google.com')
  fakeCaptionSelector = '.iOzk7,.ygicle'
  fakeCaptionEl = new FakeElement('DIV')
  fakeCaptionEl.textContent = 'Hello from Google Meet.'
  const settings = {
    ...defaults(),
    provider: 'google' as const,
    target: 'zh-CN' as const,
    subtitles: true,
  }
  const captions = new Captions(
    settings,
    () => {},
    () => undefined,
    () => {},
  )
  const standbyObs = mockObservers[0]
  const line = (captions as unknown as { line: FakeElement }).line

  captions.setMode('auto')
  assert.equal(standbyObs.connected, false, 'meeting host must bypass standby')
  assert.ok(timers.size > 0, 'meeting host must stay active without a video element')
  await advanceTo(100)
  assert.equal(line.textContent, '译:Hello from Google Meet.')
  captions.setMode('off')

  // 2. Valid custom rule.captionSelector bypass
  resetStandbyEnv('example.com')
  fakeCaptionSelector = '.custom-caption'
  fakeCaptionEl = new FakeElement('DIV')
  fakeCaptionEl.textContent = 'Custom site caption.'
  const customCaptions = new Captions(
    settings,
    () => {},
    () => undefined,
    () => {},
  )
  const customStandbyObs = mockObservers[0]
  const customLine = (customCaptions as unknown as { line: FakeElement }).line
  customCaptions.rule = { domain: 'example.com', action: 'manual', captionSelector: '.custom-caption' }

  customCaptions.setMode('auto')
  assert.equal(customStandbyObs.connected, false, 'valid custom captionSelector must bypass standby')
  assert.ok(timers.size > 0)
  await advanceTo(100)
  assert.equal(customLine.textContent, '译:Custom site caption.')

  // 3. Invalid custom rule.captionSelector falls back to standby
  customCaptions.rule = { domain: 'example.com', action: 'manual', captionSelector: '[' }
  customCaptions.setMode('auto', true)
  assert.equal(customStandbyObs.connected, true, 'invalid captionSelector must enter standby')
  assert.equal(timers.size, 0)
  customCaptions.setMode('off')
})

test('manual mode remains responsive without a video element, while auto mode currentCue skips player selector scans', async () => {
  resetStandbyEnv('example.com')
  fakeCaptionEl = new FakeElement('SPAN')
  fakeCaptionEl.textContent = 'Manual caption without video.'
  const settings = { ...defaults(), provider: 'google' as const, target: 'zh-CN' as const }
  const captions = new Captions(
    settings,
    () => {},
    () => undefined,
    () => {},
  )
  const standbyObs = mockObservers[0]
  const line = (captions as unknown as { line: FakeElement }).line

  captions.setMode('manual')
  assert.equal(standbyObs.connected, false, 'manual mode must not enter standby')
  assert.equal(timers.size, 1, 'manual mode must keep polling active without a video element')
  await advanceTo(100)
  assert.equal(line.textContent, '译:Manual caption without video.')

  // In auto mode on a non-meeting, non-override page without video, currentCue skips players/xCaptions scans.
  queriedSelectors.length = 0
  captions.setMode('auto')
  ;(captions as unknown as { current: () => unknown }).current()
  for (const selector of [...players, xCaptions]) {
    assert.ok(
      !queriedSelectors.includes(selector),
      `currentCue must skip ${selector} in auto mode on non-meeting, non-override pages without video`,
    )
  }

  captions.setMode('off')
})
