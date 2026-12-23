import test from 'node:test'
import assert from 'node:assert/strict'
import { defaults } from '../../src/shared/settings'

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
  style: Record<string, unknown> = { cssText: '', setProperty() {} }
  translate = true
  dir = ''
  lang = ''
  visible = true
  className = ''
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
    return new FakeRect(0, 0, 640, 360)
  }
  matches(selector: string) {
    for (const raw of selector.split(',')) {
      const part = raw.trim()
      if (!part) continue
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
let observerCallback: (() => void) | null = null
let onDomMutation: (() => void) | null = null
let fakeChromeHandler: ((msg: { type: string; data: unknown }) => Promise<unknown>) | null = null

const fakeDocElement = new FakeElement('HTML')
const fakeBody = new FakeElement('BODY')
fakeDocElement.append(fakeBody)

Object.assign(globalThis, {
  location: { hostname: 'www.youtube.com', pathname: '/watch' },
  innerWidth: 1280,
  innerHeight: 720,
  DOMRect: FakeRect,
  NodeFilter: { SHOW_TEXT: 4 },
  MutationObserver: class {
    constructor(cb: () => void) {
      observerCallback = cb
    }
    observe() {}
    disconnect() {}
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
    querySelector: (selector: string) => (selector === 'video' ? fakeVideo : null),
    querySelectorAll: (selector: string) => {
      if (selector === 'video') return fakeVideo ? [fakeVideo] : []
      if (selector === '.ytp-caption-segment') return fakeCaptionEl ? [fakeCaptionEl] : []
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

const { Captions, captionText, hasSentenceBoundary, isRollingUpdate } =
  await import('../../src/content/captions')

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
