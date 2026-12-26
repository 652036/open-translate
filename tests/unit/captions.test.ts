import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { defaults } from '../../src/shared/settings'
import { meetingSelector, players, xCaptions } from '../../src/content/caption-selectors'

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

const FAKE_BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'BLOCKQUOTE', 'SECTION', 'ARTICLE'])

class FakeText {
  nodeType = 3
  constructor(
    public textContent: string,
    public parentElement: FakeElement | null = null,
  ) {}
}

class FakeElement {
  nodeType = 1
  dataset: Record<string, string> = {}
  style: Record<string, unknown> = {
    cssText: '',
    setProperty(k: string, v: string) {
      ;(this as Record<string, unknown>)[k] = v
    },
  }
  translate = true
  dir = ''
  lang = ''
  visible = true
  className = ''
  rect?: FakeRect
  parentElement: FakeElement | null = null
  children: FakeElement[] = []
  childNodes: Array<FakeElement | FakeText> = []
  shadowRoot: FakeElement | null = null
  private _text = ''
  constructor(public tagName: string) {}
  checkVisibility() {
    return this.visible && this.style.display !== 'none' && this.style.visibility !== 'hidden'
  }
  get textContent(): string {
    if (this.childNodes.length) return this.childNodes.map((n) => n.textContent).join('')
    return this._text
  }
  set textContent(value: string) {
    this._text = value
    this.children = []
    this.childNodes = value ? [new FakeText(value, this)] : []
    onDomMutation?.()
  }
  attachShadow() {
    this.shadowRoot = new FakeElement('#shadow')
    return this.shadowRoot
  }
  append(...nodes: Array<FakeElement | FakeText | string>) {
    for (const item of nodes) {
      const child = typeof item === 'string' ? new FakeText(item, this) : item
      if (child instanceof FakeElement) {
        if (child.parentElement && child.parentElement !== this) child.remove()
        if (!this.children.includes(child)) this.children.push(child)
      }
      if (!this.childNodes.includes(child)) this.childNodes.push(child)
      child.parentElement = this
    }
    onDomMutation?.()
  }
  remove() {
    if (!this.parentElement) return
    const list = this.parentElement.children
    const i = list.indexOf(this)
    if (i >= 0) list.splice(i, 1)
    const nodes = this.parentElement.childNodes
    const j = nodes.indexOf(this)
    if (j >= 0) nodes.splice(j, 1)
    this.parentElement = null
    onDomMutation?.()
  }
  getBoundingClientRect() {
    if (!this.visible || this.style.display === 'none') return new FakeRect(0, 0, 0, 0)
    return this.rect ?? new FakeRect(0, 0, 640, 360)
  }
  matches(selector: string) {
    for (const raw of selector.split(',')) {
      const part = raw.trim()
      if (!part) continue
      if (part === '[data-open-translate]' && this.hasAttribute('data-open-translate')) return true
      if (part.startsWith('.')) {
        if (this.className.split(/\s+/).includes(part.slice(1))) return true
      } else if (/^[a-zA-Z0-9-]+$/.test(part)) {
        if (this.tagName === part.toUpperCase()) return true
      } else if (part === '[translate=no]') {
        if (!this.translate) return true
      }
    }
    return false
  }
  closest(selector: string): FakeElement | null {
    for (let el: FakeElement | null = this; el; el = el.parentElement) {
      if (el.matches(selector)) return el
    }
    return null
  }
  hasAttribute(name: string) {
    return name === 'data-open-translate' && this.dataset.openTranslate !== undefined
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
  querySelectorAll(selector: string): FakeElement[] {
    if (selector === 'video') {
      if (fakeVideos !== null) {
        const out: FakeElement[] = []
        for (const child of this.children) {
          if (child.tagName.toUpperCase() === 'VIDEO') out.push(child)
          out.push(...child.querySelectorAll(selector))
        }
        return out
      }
      return fakeVideo ? [fakeVideo] : []
    }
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
let fakeVideos: FakeVideo[] | null = null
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
  getComputedStyle: (el?: FakeElement) => ({
    display:
      (typeof el?.style?.display === 'string' && el.style.display) ||
      (el && FAKE_BLOCK_TAGS.has(el.tagName) ? 'block' : 'inline'),
    visibility: (typeof el?.style?.visibility === 'string' && el.style.visibility) || 'visible',
    opacity: (typeof el?.style?.opacity === 'string' && el.style.opacity) || '1',
  }),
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
    querySelector: (selector: string) =>
      selector === 'video' ? (fakeVideos !== null ? (fakeVideos[0] ?? null) : fakeVideo) : null,
    querySelectorAll: (selector: string) => {
      queriedSelectors.push(selector)
      if (selector === 'video') return fakeVideos !== null ? fakeVideos : fakeVideo ? [fakeVideo] : []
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

const {
  Captions,
  captionText,
  hasCaptionSource,
  hasSentenceBoundary,
  isRollingUpdate,
  supportsPageCaptions,
} = await import('../../src/content/captions')
const { excluded } = await import('../../src/content/segments')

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

function el(
  tag: string,
  children: Array<FakeElement | string> = [],
  opts?: { className?: string; display?: string; visible?: boolean },
) {
  const node = new FakeElement(tag.toUpperCase())
  if (opts?.className) node.className = opts.className
  if (opts?.display) node.style.display = opts.display
  if (opts?.visible === false) node.visible = false
  if (children.length) node.append(...children)
  return node
}

test('captionText preserves <br> and block line breaks without splitting inline spans', () => {
  // <br> line break inside a single container
  const brCaption = el('span', ['Hello', el('br'), 'world'])
  assert.equal(captionText(brCaption as unknown as HTMLElement), 'Hello world')

  // Multiple <br> tags collapse cleanly
  const multiBr = el('div', ['First', el('br'), el('br'), 'Second'])
  assert.equal(captionText(multiBr as unknown as HTMLElement), 'First Second')

  // Hidden <br> does not insert a space
  const hiddenBr = el('span', ['Hel', el('br', [], { display: 'none' }), 'lo'])
  assert.equal(captionText(hiddenBr as unknown as HTMLElement), 'Hello')

  // Nested <div> and <p> lines
  const divLines = el('div', [el('div', ['Line one']), el('div', ['Line two'])])
  assert.equal(captionText(divLines as unknown as HTMLElement), 'Line one Line two')

  const pLines = el('div', [el('p', ['Alpha']), el('p', ['Beta'])])
  assert.equal(captionText(pLines as unknown as HTMLElement), 'Alpha Beta')

  // Block-styled spans act as line boundaries
  const blockSpans = el('div', [
    el('span', ['First line'], { display: 'block' }),
    el('span', ['Second line'], { display: 'block' }),
  ])
  assert.equal(captionText(blockSpans as unknown as HTMLElement), 'First line Second line')

  // Adjacent inline spans stay joined without extra spaces
  const inlineSpans = el('div', [el('span', ['Hel']), el('span', ['lo']), el('span', ['!'])])
  assert.equal(captionText(inlineSpans as unknown as HTMLElement), 'Hello!')

  // Inline-block spans also stay joined without extra spaces
  const inlineBlockSpans = el('div', [
    el('span', ['Kara'], { display: 'inline-block' }),
    el('span', ['oke'], { display: 'inline-block' }),
  ])
  assert.equal(captionText(inlineBlockSpans as unknown as HTMLElement), 'Karaoke')

  // Hidden block element between inline spans does not split the word
  const hiddenBlock = el('div', [
    el('span', ['Hel']),
    el('div', ['hidden'], { visible: false }),
    el('span', ['lo']),
  ])
  assert.equal(captionText(hiddenBlock as unknown as HTMLElement), 'Hello')
})

test('captionText strips <rt> and <rp> ruby annotations and respects exclude selectors', () => {
  const ruby = el('div', [el('ruby', ['漢字', el('rt', ['かんじ'])])])
  assert.equal(captionText(ruby as unknown as HTMLElement), '漢字')

  const rubyWithRp = el('div', [
    el('ruby', ['漢字', el('rp', ['(']), el('rt', ['かんじ']), el('rp', [')'])]),
    'を読む',
  ])
  assert.equal(captionText(rubyWithRp as unknown as HTMLElement), '漢字を読む')

  const rubyWithNestedRt = el('div', [
    el('ruby', ['東京', el('rt', [el('span', ['とう']), el('span', ['きょう'])])]),
    el('br'),
    'へ行く',
  ])
  assert.equal(captionText(rubyWithNestedRt as unknown as HTMLElement), '東京 へ行く')

  // Excluded child selector is skipped without breaking surrounding text
  const withExcluded = el('div', [
    el('span', ['Speaker: '], { className: 'speaker-label' }),
    el('span', ['Hello']),
    el('br'),
    el('span', ['world']),
  ])
  assert.equal(captionText(withExcluded as unknown as HTMLElement, '.speaker-label'), 'Hello world')

  // Excluded root returns empty string
  const excludedRoot = el('div', ['Ignored'], { className: 'speaker-label' })
  assert.equal(captionText(excludedRoot as unknown as HTMLElement, '.speaker-label'), '')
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
  fakeVideos = null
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

test('two-video Google Meet container resolves unowned cue, records originalTop, and places overlay above native captions', async () => {
  resetStandbyEnv('meet.google.com')
  fakeCaptionSelector = '.iOzk7,.ygicle'

  const stage = new FakeElement('DIV')
  const v1 = new FakeVideo()
  const v2 = new FakeVideo()
  const captionBar = new FakeElement('DIV')
  fakeCaptionEl = new FakeElement('DIV')
  fakeCaptionEl.textContent = 'Welcome everyone to the call.'
  fakeCaptionEl.rect = new FakeRect(120, 520, 600, 48)
  captionBar.append(fakeCaptionEl)
  stage.append(v1, v2, captionBar)
  fakeBody.append(stage)
  fakeVideos = [v1, v2]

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
  const host = (captions as unknown as { host: FakeElement }).host
  const line = (captions as unknown as { line: FakeElement }).line

  captions.setMode('auto')
  const cue = (
    captions as unknown as {
      current: () => { text: string; video?: unknown; originalTop?: number } | undefined
    }
  ).current()
  assert.equal(cue?.text, 'Welcome everyone to the call.')
  assert.equal(cue?.video, undefined, 'multi-video meeting cue must resolve as unowned')
  assert.equal(cue?.originalTop, 520, 'unowned meeting cue must still record originalTop')

  await advanceTo(100)
  assert.equal(line.textContent, '译:Welcome everyone to the call.')
  assert.equal(host.style.position, 'fixed', 'unowned meeting cue must use fixed viewport placement')
  assert.equal(
    host.style.transform,
    'translate3d(640px,514px,0) translate(-50%,-100%)',
    'CaptionAnchor.place must position unowned meeting overlay 6px above originalTop',
  )
  captions.setMode('off')
})

test('two-video custom rule.captionSelector resolves when unlinked and stays strict when linked', async () => {
  resetStandbyEnv('app.internal.example')
  fakeCaptionSelector = '.spa-live-caption'

  const appRoot = new FakeElement('DIV')
  const v1 = new FakeVideo()
  const v2 = new FakeVideo()
  const captionWrap = new FakeElement('DIV')
  fakeCaptionEl = new FakeElement('DIV')
  fakeCaptionEl.textContent = 'Custom SPA live cue.'
  fakeCaptionEl.rect = new FakeRect(100, 540, 500, 40)
  captionWrap.append(fakeCaptionEl)
  appRoot.append(v1, v2, captionWrap)
  fakeBody.append(appRoot)
  fakeVideos = [v1, v2]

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
  captions.rule = {
    domain: 'app.internal.example',
    action: 'manual',
    captionSelector: '.spa-live-caption',
  }
  const line = (captions as unknown as { line: FakeElement }).line

  // Unlinked (auto) mode resolves page-level custom captionSelector across two videos.
  captions.setMode('auto')
  const autoCue = (
    captions as unknown as {
      current: () => { text: string; video?: unknown; originalTop?: number } | undefined
    }
  ).current()
  assert.equal(autoCue?.text, 'Custom SPA live cue.')
  assert.equal(autoCue?.video, undefined)
  assert.equal(autoCue?.originalTop, 540)

  await advanceTo(100)
  assert.equal(line.textContent, '译:Custom SPA live cue.')

  // Linked (page) mode must NOT allow page-level fallback in a two-video container.
  captions.setMode('page')
  const linkedCue = (captions as unknown as { current: () => { text: string } | undefined }).current()
  assert.equal(linkedCue?.text ?? '', '', 'linked page mode must not bypass multi-video ownership')
  captions.setMode('off')
})

test('unified meeting host helper recognizes teams.cloud.microsoft, zoom.us subdomains, and preserves webex.com exclusion', async () => {
  assert.equal(meetingSelector('meet.google.com'), '.iOzk7,.ygicle')
  assert.equal(meetingSelector('teams.microsoft.com'), '[data-tid="closed-caption-text"]')
  assert.equal(meetingSelector('teams.live.com'), '[data-tid="closed-caption-text"]')
  assert.equal(meetingSelector('teams.cloud.microsoft'), '[data-tid="closed-caption-text"]')
  assert.equal(meetingSelector('eu.teams.cloud.microsoft'), '[data-tid="closed-caption-text"]')
  assert.equal(
    meetingSelector('app.zoom.us'),
    '.live-transcription-subtitle__item,.closed-caption-subtitle__item',
  )
  assert.equal(
    meetingSelector('us06web.zoom.us'),
    '.live-transcription-subtitle__item,.closed-caption-subtitle__item',
  )
  assert.equal(
    meetingSelector('zoom.us'),
    '.live-transcription-subtitle__item,.closed-caption-subtitle__item',
  )
  assert.equal(meetingSelector('notzoom.us'), undefined)
  assert.equal(meetingSelector('webex.com'), undefined)

  // teams.cloud.microsoft without any <video> element
  resetStandbyEnv('teams.cloud.microsoft')
  assert.equal(supportsPageCaptions(), false)
  assert.equal(hasCaptionSource(), true)
  assert.equal(hasCaptionSource(undefined, true), false)
  assert.ok(
    excluded().includes('[data-tid="closed-caption-text"]'),
    'excluded() must include Teams caption selector on teams.cloud.microsoft',
  )

  fakeCaptionSelector = '[data-tid="closed-caption-text"]'
  fakeCaptionEl = new FakeElement('DIV')
  fakeCaptionEl.textContent = 'Teams cloud meeting caption.'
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
  assert.equal(standbyObs.connected, false, 'teams.cloud.microsoft must bypass standby')
  await advanceTo(100)
  assert.equal(line.textContent, '译:Teams cloud meeting caption.')
  captions.setMode('off')

  // webex.com remains excluded from supportsPageCaptions without a built-in meeting source.
  resetStandbyEnv('acme.webex.com')
  assert.equal(supportsPageCaptions(), false)
  assert.equal(hasCaptionSource(), false)
})

test('generic players selectors and xCaptions keep strict multi-video and selection isolation', () => {
  // 1. Generic players selector: two videos in a shared ancestor container must return empty text.
  resetStandbyEnv('www.youtube.com')
  fakeCaptionSelector = '.ytp-caption-segment'
  const shared = new FakeElement('DIV')
  const v1 = new FakeVideo()
  const v2 = new FakeVideo()
  fakeCaptionEl = new FakeElement('SPAN')
  fakeCaptionEl.textContent = 'Leaked feed caption.'
  shared.append(v1, v2, fakeCaptionEl)
  fakeBody.append(shared)
  fakeVideos = [v1, v2]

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
  captions.setMode('auto')
  const sharedCue = (captions as unknown as { current: () => { text: string } | undefined }).current()
  assert.equal(sharedCue?.text ?? '', '', 'generic player selector must reject multi-video container')

  // 2. Generic players selector: owning video paused while another video is playing must return empty text.
  const card1 = new FakeElement('DIV')
  const card2 = new FakeElement('DIV')
  const pausedVideo = new FakeVideo()
  pausedVideo.paused = true
  const playingVideo = new FakeVideo()
  const pausedCaption = new FakeElement('SPAN')
  pausedCaption.textContent = 'Paused player caption.'
  card1.append(pausedVideo, pausedCaption)
  card2.append(playingVideo)
  fakeBody.children = [card1, card2]
  fakeVideos = [pausedVideo, playingVideo]
  fakeCaptionEl = pausedCaption

  const pausedCue = (captions as unknown as { current: () => { text: string } | undefined }).current()
  assert.equal(
    pausedCue?.text ?? '',
    '',
    'generic player selector must reject non-selected owning video',
  )
  captions.setMode('off')

  // 3. xCaptions with twitter === true in an isolated happy-dom subprocess.
  const script = `
    import assert from 'node:assert/strict'
    import { installHappyDOM } from './tests/unit/helpers/happy-dom.ts'
    import { defaults } from './src/shared/settings.ts'

    const dom = installHappyDOM({ url: 'https://x.com/home' })
    try {
      const { Captions } = await import('./src/content/captions.ts')
      const makeVisible = (el) => {
        el.getBoundingClientRect = () => new DOMRect(0, 0, 640, 360)
        el.checkVisibility = () => true
      }

      // Case A: two videos share a [data-testid=videoComponent] container
      const comp = document.createElement('div')
      comp.setAttribute('data-testid', 'videoComponent')
      const xv1 = document.createElement('video')
      const xv2 = document.createElement('video')
      const xcap = document.createElement('div')
      xcap.setAttribute('data-testid', 'videoCaptions')
      xcap.textContent = 'Multi-video X caption'
      for (const el of [comp, xv1, xv2, xcap]) makeVisible(el)
      Object.defineProperties(xv1, { paused: { value: false }, ended: { value: false }, muted: { value: false }, volume: { value: 1 }, seeking: { value: false } })
      Object.defineProperties(xv2, { paused: { value: false }, ended: { value: false }, muted: { value: false }, volume: { value: 1 }, seeking: { value: false } })
      comp.append(xv1, xv2, xcap)
      document.body.append(comp)

      const caps = new Captions({ ...defaults(), target: 'zh-CN' }, () => {}, () => undefined, () => {})
      caps.setMode('auto')
      assert.equal(caps.current()?.text ?? '', '', 'xCaptions must reject multi-video ancestor')

      // Case B: caption owned by paused video while another tweet video is playing
      document.body.innerHTML = ''
      const tweet1 = document.createElement('article')
      const comp1 = document.createElement('div')
      comp1.setAttribute('data-testid', 'videoComponent')
      const paused = document.createElement('video')
      const pausedCap = document.createElement('div')
      pausedCap.setAttribute('data-testid', 'videoCaptions')
      pausedCap.textContent = 'Paused tweet caption'
      comp1.append(paused, pausedCap)
      tweet1.append(comp1)

      const tweet2 = document.createElement('article')
      const comp2 = document.createElement('div')
      comp2.setAttribute('data-testid', 'videoComponent')
      const playing = document.createElement('video')
      comp2.append(playing)
      tweet2.append(comp2)

      for (const el of [tweet1, comp1, paused, pausedCap, tweet2, comp2, playing]) makeVisible(el)
      Object.defineProperties(paused, { paused: { value: true }, ended: { value: false }, muted: { value: false }, volume: { value: 1 }, seeking: { value: false } })
      Object.defineProperties(playing, { paused: { value: false }, ended: { value: false }, muted: { value: false }, volume: { value: 1 }, seeking: { value: false } })
      document.body.append(tweet1, tweet2)

      assert.equal(caps.current()?.text ?? '', '', 'xCaptions must reject caption owned by paused video')
      caps.setMode('off')
    } finally {
      dom.restore()
    }
  `
  execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: process.cwd(),
    stdio: 'pipe',
  })
})
