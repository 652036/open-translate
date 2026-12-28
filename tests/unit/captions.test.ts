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
      const found: FakeElement[] = []
      const walk = (node: FakeElement) => {
        for (const child of node.children) {
          if (child.tagName.toUpperCase() === 'VIDEO') found.push(child)
          walk(child)
        }
      }
      walk(this)
      return found.length || fakeVideos !== null ? found : fakeVideo ? [fakeVideo] : []
    }
    const found: FakeElement[] = []
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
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
const timers = new Map<number, { at: number; delay: number; fn: () => void }>()
let docListeners = new Map<string, Set<(e: Event) => void>>()
let winListeners = new Map<string, Set<(e: Event) => void>>()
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
    addEventListener(type: string, fn: (e: Event) => void) {
      let set = winListeners.get(type)
      if (!set) winListeners.set(type, (set = new Set()))
      set.add(fn)
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      winListeners.get(type)?.delete(fn)
    },
    setTimeout(fn: () => void, ms = 0) {
      const id = nextTimerId++
      const delay = Math.max(0, ms)
      timers.set(id, { at: fakeNow + delay, delay, fn })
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

function dispatchWinEvent(type: string) {
  for (const fn of winListeners.get(type) ?? [])
    fn({ type, target: globalThis.window } as unknown as Event)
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

test('isRollingUpdate handles Japanese, Chinese, Thai, mixed-script scrolls and ASR revisions', () => {
  // Two-line <br> scrolls rendered via captionText (spaces inserted at <br> boundaries)
  const makeTwoLine = (first: string, second: string) => {
    const el = new FakeElement('SPAN')
    el.append(first, new FakeElement('BR'), second)
    return captionText(el as unknown as HTMLElement)
  }

  assert.equal(
    isRollingUpdate(
      makeTwoLine('今日の会議では字幕について話します', '明日は新しい機能をテストします'),
      makeTwoLine('明日は新しい機能をテストします', '最後に質疑応答を行います'),
    ),
    true,
  )
  assert.equal(
    isRollingUpdate(
      makeTwoLine('欢迎来到今天的会议', '我们讨论实时字幕翻译'),
      makeTwoLine('我们讨论实时字幕翻译', '以及接下来的发布计划'),
    ),
    true,
  )

  // Comma-split (、 and ，) CJK scrolls
  assert.equal(
    isRollingUpdate(
      '今日の会議では、字幕の品質を改善します',
      '字幕の品質を改善します、次の課題に進みます',
    ),
    true,
  )
  assert.equal(
    isRollingUpdate('欢迎来到今天的会议，我们讨论字幕', '我们讨论字幕，以及接下来的计划'),
    true,
  )

  // Mixed CJK-plus-English scrolls
  assert.equal(
    isRollingUpdate(
      '本日はOpenAIのAPIについて説明します 次のスライドを見てください',
      '次のスライドを見てください Reactのフックを使います',
    ),
    true,
  )
  assert.equal(
    isRollingUpdate('今天演示TypeScript字幕处理 我们先看核心逻辑', '我们先看核心逻辑 然后运行单元测试'),
    true,
  )

  // Thai unspaced-script two-line scroll
  assert.equal(
    isRollingUpdate(
      'วันนี้เราจะทดสอบคำบรรยายสด พรุ่งนี้เราจะปล่อยเวอร์ชันใหม่',
      'พรุ่งนี้เราจะปล่อยเวอร์ชันใหม่ ขอบคุณทุกคนที่มาร่วมงาน',
    ),
    true,
  )

  // Mid-sentence CJK ASR revisions
  assert.equal(
    isRollingUpdate('今日の会議では字幕について話します', '今日の会議では翻訳について話します'),
    true,
  )
  assert.equal(isRollingUpdate('今天主要讨论实时字幕的翻译问题', '今天主要探讨实时字幕的翻译问题'), true)

  // Short two-line scroll where overlapping second line is 4 chars (caught by unspaced char fallback)
  assert.equal(isRollingUpdate('欢迎来到直播间 我们开始', '我们开始 今天的分享'), true)

  // Discrete unrelated Japanese and Chinese cue switches, including shared common endings
  assert.equal(isRollingUpdate('今日は晴れです', '明日は雨です'), false)
  assert.equal(isRollingUpdate('これはテストです', 'それは本番です'), false)
  assert.equal(isRollingUpdate('よろしくお願いします', '失礼いたします'), false)
  assert.equal(isRollingUpdate('とても嬉しいです', 'すごく楽しいです'), false)
  assert.equal(isRollingUpdate('火车准点到达。', '第一站是市中心。'), false)
  assert.equal(isRollingUpdate('车门即将关闭。', '祝您旅途愉快。'), false)
  assert.equal(isRollingUpdate('谢谢大家的观看', '明天见'), false)
})

test('isRollingUpdate falls back cleanly when Intl.Segmenter is unavailable', () => {
  const originalSegmenter = Intl.Segmenter
  Object.defineProperty(Intl, 'Segmenter', { value: undefined, configurable: true, writable: true })
  try {
    // Two-line <br> and comma-split CJK scrolls still match via compacted unspaced character fallback
    assert.equal(
      isRollingUpdate(
        '今日の会議では字幕について話します 明日は新しい機能をテストします',
        '明日は新しい機能をテストします 最後に質疑応答を行います',
      ),
      true,
    )
    assert.equal(
      isRollingUpdate('欢迎来到今天的会议，我们讨论字幕', '我们讨论字幕，以及接下来的计划'),
      true,
    )

    // Spaced English rolling update still works via regex tokenizer fallback
    assert.equal(
      isRollingUpdate('welcome to the session today we will', 'today we will cover captions'),
      true,
    )

    // Unrelated short CJK cues sharing common particles/endings still return false
    assert.equal(isRollingUpdate('今日は晴れです', '明日は雨です'), false)
    assert.equal(isRollingUpdate('よろしくお願いします', '失礼いたします'), false)
    assert.equal(isRollingUpdate('火车准点到达。', '第一站是市中心。'), false)
  } finally {
    Object.defineProperty(Intl, 'Segmenter', {
      value: originalSegmenter,
      configurable: true,
      writable: true,
    })
  }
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

for (const scenario of [
  {
    label: 'Japanese',
    lines: [
      '今日の会議では字幕について話します',
      '明日は新しい機能をテストします',
      '来週のリリースに向けて準備を進めます',
      '最後に質疑応答の時間があります',
    ],
  },
  {
    label: 'Chinese',
    lines: [
      '欢迎来到今天的直播会议',
      '我们主要讨论实时字幕的翻译效果',
      '接下来展示多行滚动字幕的处理',
      '最后进入大家的问答环节',
    ],
  },
]) {
  test(`multi-line <br> scrolling ${scenario.label} DOM caption stream has zero blanks, zero cancellations, and progressive updates`, async () => {
    fakeNow = 0
    timers.clear()
    docListeners = new Map()
    fakeDocElement.children = [fakeBody]
    fakeCaptionSelector = '.ytp-caption-segment'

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
    const active = new Map<string, { timerId: number }>()
    const latency = 350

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
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        return new Promise((resolve) => {
          const timerId = globalThis.window.setTimeout(() => {
            active.delete(batch.group)
            inFlight--
            resolve({ ok: true, value: { text: 'TR:' + batch.text } })
          }, latency)
          active.set(batch.group, { timerId })
        })
      }
      return Promise.resolve({ ok: true, value: true })
    }

    const settings = { ...defaults(), provider: 'google' as const, target: 'en' as const }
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

    const setTwoLineCaption = (first: string, second?: string) => {
      fakeCaptionEl!.textContent = ''
      fakeCaptionEl!.append(first)
      if (second) {
        fakeCaptionEl!.append(new FakeElement('BR'), second)
      }
    }

    // Build rolling two-line windows: [0], [0,1], [1,2], [2,3]
    const windows: Array<[string, string?]> = [
      [scenario.lines[0]],
      [scenario.lines[0], scenario.lines[1]],
      [scenario.lines[1], scenario.lines[2]],
      [scenario.lines[2], scenario.lines[3]],
    ]

    captions.setMode('manual')
    let displayedBeforeEnd = 0

    for (let i = 0; i < windows.length; i++) {
      await advanceTo(i * 600)
      setTwoLineCaption(windows[i][0], windows[i][1])
      observerCallback?.()
      await flushMicrotasks()
      if (i === windows.length - 1) displayedBeforeEnd = displayed.length
    }

    await advanceTo(windows.length * 600 + latency + 1000)

    assert.equal(blankTransitions, 0, `${scenario.label} rolling stream must never blank`)
    assert.equal(cancelled, 0, `${scenario.label} rolling stream must cancel zero requests`)
    assert.equal(maxInFlight, 1, 'Must keep at most one in-flight request at a time')
    assert.ok(
      displayedBeforeEnd >= 2,
      `Expected progressive updates before stream end, got ${displayedBeforeEnd}: ${JSON.stringify(displayed)}`,
    )
    assert.equal(displayed[displayed.length - 1], 'TR:' + scenario.lines[2] + ' ' + scenario.lines[3])

    onDomMutation = null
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
  winListeners = new Map()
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

test('auto and page modes enter zero-timer standby on non-video pages with zero document-wide MutationObservers', async () => {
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

    captions.setMode(mode)
    assert.equal(timers.size, 0, `${mode} mode must schedule zero timers on non-video page`)
    assert.equal(
      mockObservers.some((obs) => obs.target === fakeDocElement || obs.connected),
      false,
      `${mode} mode must attach zero MutationObservers to documentElement`,
    )
    assert.equal(queriedSelectors.length, 0, 'standby entry must not run document.querySelectorAll')

    // Advancing time runs zero timers and zero selector queries.
    await advanceTo(10_000)
    assert.equal(timers.size, 0)
    assert.equal(queriedSelectors.length, 0)

    // Hiding and showing the tab keeps zero timers and zero document observers.
    ;(globalThis.document as unknown as { hidden: boolean }).hidden = true
    dispatchDocEvent('visibilitychange', globalThis.document)
    assert.equal(timers.size, 0)

    ;(globalThis.document as unknown as { hidden: boolean }).hidden = false
    dispatchDocEvent('visibilitychange', globalThis.document)
    await advanceTo(fakeNow + 10)
    assert.equal(timers.size, 0)
    assert.equal(
      mockObservers.some((obs) => obs.target === fakeDocElement || obs.connected),
      false,
    )

    // Switching to off removes all listeners and leaves zero timers.
    captions.setMode('off')
    assert.equal(timers.size, 0)
    for (const listeners of docListeners.values()) assert.equal(listeners.size, 0)
    for (const listeners of winListeners.values()) assert.equal(listeners.size, 0)
  }
})

test('auto and page modes stay idle with zero timers for paused, ended, or off-screen videos and stop calling visibleRect', async () => {
  for (const mode of ['auto', 'page'] as const) {
    for (const state of ['paused', 'ended', 'offscreen'] as const) {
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

      let rectReads = 0
      const video = new FakeVideo()
      if (state === 'paused') video.paused = true
      if (state === 'ended') video.ended = true
      if (state === 'offscreen') video.visible = false
      const origRect = video.getBoundingClientRect.bind(video)
      video.getBoundingClientRect = () => {
        rectReads++
        return origRect()
      }
      fakeVideo = video
      fakeBody.children = [video]

      captions.setMode(mode)
      assert.equal(
        timers.size,
        0,
        `${mode} mode must schedule zero timers for ${state} video without active overlay`,
      )
      if (state === 'paused' || state === 'ended') {
        assert.equal(rectReads, 0, `${state} video must not trigger visibleRect() layout reads`)
      }
      for (const selector of [...players, xCaptions]) {
        assert.ok(
          !queriedSelectors.includes(selector),
          `${mode} mode must skip ${selector} scan for ${state} video`,
        )
      }

      const readsAfterInit = rectReads
      await advanceTo(10_000)
      assert.equal(timers.size, 0)
      assert.equal(rectReads, readsAfterInit, 'must not call visibleRect() on a timer while idle')

      captions.setMode('off')
    }
  }
})

test('page mode follows a paused showing track across gaps without polling or prefetching', async () => {
  resetStandbyEnv('www.youtube.com')
  const sent: string[] = []
  const handler = fakeChromeHandler!
  fakeChromeHandler = (msg) => {
    if (msg.type === 'translate') sent.push((msg.data as { text: string }).text)
    return handler(msg)
  }
  const cues = [
    { startTime: 1, endTime: 2, text: 'First line.' },
    { startTime: 2, endTime: 3, text: 'Second line.' },
  ]
  const track = Object.assign(new EventTarget(), {
    mode: 'showing',
    kind: 'subtitles',
    language: 'en',
    cues,
    activeCues: cues.slice(0, 0),
  })
  fakeVideo = new FakeVideo()
  fakeVideo.paused = true
  fakeVideo.currentTime = 0
  fakeVideo.textTracks = [track as unknown as TextTrack]
  fakeBody.children = [fakeVideo]
  const captions = new Captions(
    { ...defaults(), provider: 'google', target: 'zh-CN', captionPreload: true },
    () => {},
    () => undefined,
    () => {},
  )
  const line = (captions as unknown as { line: FakeElement }).line
  captions.setMode('page')
  await advanceTo(1000)
  assert.equal(timers.size, 0)
  assert.deepEqual(sent, [])

  fakeVideo.currentTime = 1.25
  track.activeCues = [cues[0]]
  track.dispatchEvent(new Event('cuechange'))
  await advanceTo(2000)
  assert.equal(line.textContent, '译:First line.')
  assert.deepEqual(sent, ['First line.'])
  assert.equal(timers.size, 0)

  track.activeCues = []
  track.dispatchEvent(new Event('cuechange'))
  await advanceTo(3000)
  assert.equal(line.textContent, '')
  assert.equal(timers.size, 0)
  assert.deepEqual(sent, ['First line.'])
  captions.setMode('off')
})

test('a playing video that scrolls into view wakes captions without another play event', async () => {
  resetStandbyEnv('www.youtube.com')
  const original = globalThis.IntersectionObserver
  let notify!: (visible: boolean) => void
  let observing = false
  const player = new FakeElement('DIV')
  player.className = 'html5-video-player'
  const video = Object.assign(new FakeVideo(), { isConnected: true, visible: false })
  fakeVideo = video
  fakeCaptionContainer = new FakeElement('DIV')
  fakeCaptionContainer.className = 'ytp-caption-window-container'
  fakeCaptionEl = new FakeElement('SPAN')
  fakeCaptionEl.className = 'ytp-caption-segment'
  fakeCaptionEl.textContent = 'Already playing.'
  fakeCaptionContainer.append(fakeCaptionEl)
  player.append(video, fakeCaptionContainer)
  fakeBody.children = [player]
  class Visibility {
    constructor(callback: (entries: unknown[], observer: Visibility) => void) {
      notify = (visible) => callback([{ target: video, isIntersecting: visible }], this)
    }
    observe(target: unknown) {
      assert.equal(target, video)
      observing = true
    }
    disconnect() {
      observing = false
    }
  }
  globalThis.IntersectionObserver = Visibility as unknown as typeof IntersectionObserver
  const captions = new Captions(
    { ...defaults(), provider: 'google', target: 'zh-CN', subtitles: true },
    () => {},
    () => undefined,
    () => {},
  )
  try {
    captions.setMode('page')
    dispatchDocEvent('timeupdate', video)
    assert.ok(observing)
    notify(false)
    assert.equal(timers.size, 0)
    video.visible = true
    notify(true)
    await advanceTo(200)
    assert.equal((captions as unknown as { line: FakeElement }).line.textContent, '译:Already playing.')
    assert.equal(observing, false)
    captions.setMode('off')
    notify(true)
    assert.equal(timers.size, 0)
  } finally {
    captions.setMode('off')
    globalThis.IntersectionObserver = original
  }
})

test('standby wakes immediately on capture-phase play, playing, and loadstart events for DOM and TextTrack captions', async () => {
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
  const host = (captions as unknown as { host: FakeElement }).host
  const line = (captions as unknown as { line: FakeElement }).line

  captions.setMode('auto')
  assert.equal(timers.size, 0)

  // 1. Dynamically mount a player with DOM captions and wake via capture-phase loadstart and playing.
  for (const eventType of ['loadstart', 'playing', 'play'] as const) {
    const player = new FakeElement('DIV')
    player.className = 'html5-video-player'
    fakeVideo = new FakeVideo()
    fakeCaptionContainer = new FakeElement('DIV')
    fakeCaptionContainer.className = 'ytp-caption-window-container'
    fakeCaptionEl = new FakeElement('SPAN')
    fakeCaptionEl.className = 'ytp-caption-segment'
    fakeCaptionEl.textContent = `Cue on ${eventType}.`
    fakeCaptionContainer.append(fakeCaptionEl)
    player.append(fakeVideo, fakeCaptionContainer)
    fakeBody.children = [player]

    dispatchDocEvent(eventType, fakeVideo)
    await advanceTo(fakeNow + 100)
    assert.equal(line.textContent, `译:Cue on ${eventType}.`)
    assert.ok(host.parentElement !== null, `overlay must mount on ${eventType}`)
    assert.ok(timers.size > 0, `${eventType} must resume active tracking`)

    // Pause with cleared caption -> returns to zero-timer standby immediately.
    fakeCaptionEl.textContent = ''
    fakeVideo.paused = true
    dispatchDocEvent('pause', fakeVideo)
    await advanceTo(fakeNow + 10)
    assert.equal(host.parentElement, null, 'overlay must clear when caption clears and video pauses')
    assert.equal(timers.size, 0, 'must return to zero-timer standby when paused with no overlay')

    fakeVideo = null
    fakeCaptionEl = null
    fakeBody.children = []
  }

  // 2. Wake from standby via playing on a video with an active native TextTrack cue.
  const trackListeners = new Map<string, Set<(e: Event) => void>>()
  const track = {
    mode: 'showing',
    kind: 'subtitles',
    language: 'en',
    activeCues: [{ text: 'Native track cue.' }],
    cues: [],
    addEventListener(type: string, fn: (e: Event) => void) {
      let set = trackListeners.get(type)
      if (!set) trackListeners.set(type, (set = new Set()))
      set.add(fn)
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      trackListeners.get(type)?.delete(fn)
    },
  } as unknown as TextTrack

  fakeVideo = new FakeVideo()
  fakeVideo.textTracks = [track]
  fakeBody.children = [fakeVideo]

  queriedSelectors.length = 0
  dispatchDocEvent('playing', fakeVideo)
  await advanceTo(fakeNow + 10)
  assert.equal(line.textContent, '译:Native track cue.')
  for (const selector of players) {
    assert.ok(
      !queriedSelectors.includes(selector),
      `active TextTrack must skip document-wide ${selector} query`,
    )
  }
  const scheduled = Array.from(timers.values())
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].delay, 1000, 'bound TextTrack must use 1000ms safety poll interval')

  captions.setMode('off')
})

test('scoped player container queries avoid document-wide players scans and observed containers use 1000ms safety polling', async () => {
  resetStandbyEnv('www.youtube.com')
  const settings = {
    ...defaults(),
    provider: 'google' as const,
    target: 'zh-CN' as const,
  }
  const captions = new Captions(
    settings,
    () => {},
    () => undefined,
    () => {},
  )
  const line = (captions as unknown as { line: FakeElement }).line

  const player = new FakeElement('DIV')
  player.className = 'html5-video-player'
  fakeVideo = new FakeVideo()
  fakeCaptionContainer = new FakeElement('DIV')
  fakeCaptionContainer.className = 'ytp-caption-window-container'
  fakeCaptionEl = new FakeElement('SPAN')
  fakeCaptionEl.className = 'ytp-caption-segment'
  fakeCaptionEl.textContent = 'Scoped player subtitle.'
  fakeCaptionContainer.append(fakeCaptionEl)
  player.append(fakeVideo, fakeCaptionContainer)
  fakeBody.children = [player]

  captions.setMode('page')
  await advanceTo(100)
  assert.equal(line.textContent, '译:Scoped player subtitle.')

  for (const selector of players) {
    assert.ok(
      !queriedSelectors.includes(selector),
      `scoped player query must avoid document.querySelectorAll(${selector})`,
    )
  }

  // Observed caption container uses 1000ms safety poll rather than 180ms.
  const scheduled = Array.from(timers.values())
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].delay, 1000)

  captions.setMode('off')
})

test('playing video without caption container or TextTrack backs off from 180ms to 1000ms and resets on seek, track-change, or resize', async () => {
  resetStandbyEnv('www.youtube.com')
  const settings = {
    ...defaults(),
    provider: 'google' as const,
    target: 'zh-CN' as const,
  }
  const captions = new Captions(
    settings,
    () => {},
    () => undefined,
    () => {},
  )

  const trackListListeners = new Map<string, Set<(e: Event) => void>>()
  fakeVideo = new FakeVideo()
  fakeVideo.textTracks = Object.assign([], {
    addEventListener(type: string, fn: (e: Event) => void) {
      let set = trackListListeners.get(type)
      if (!set) trackListListeners.set(type, (set = new Set()))
      set.add(fn)
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      trackListListeners.get(type)?.delete(fn)
    },
  }) as unknown as TextTrack[]
  fakeBody.children = [fakeVideo]

  const currentDelay = () => Array.from(timers.values())[0]?.delay

  captions.setMode('page')
  assert.equal(currentDelay(), 180, 'initial discovery check must poll at 180ms')

  // Advance through initial fast checks until backoff engages.
  await advanceTo(180 * 5)
  assert.equal(
    currentDelay(),
    1000,
    'playing video without captions must back off to 1000ms after initial checks',
  )

  // Seek event resets discovery interval back to 180ms.
  dispatchDocEvent('seeked', fakeVideo)
  await advanceTo(fakeNow + 1)
  assert.equal(currentDelay(), 180, 'seeked must reset discovery poll to 180ms')

  await advanceTo(fakeNow + 180 * 5)
  assert.equal(currentDelay(), 1000)

  // Track-change event resets discovery interval back to 180ms.
  for (const fn of trackListListeners.get('change') ?? []) fn({ type: 'change' } as Event)
  await advanceTo(fakeNow + 1)
  assert.equal(currentDelay(), 180, 'track change must reset discovery poll to 180ms')

  await advanceTo(fakeNow + 180 * 5)
  assert.equal(currentDelay(), 1000)

  // Window resize resets discovery interval back to 180ms.
  dispatchWinEvent('resize')
  await advanceTo(fakeNow + 1)
  assert.equal(currentDelay(), 180, 'resize must reset discovery poll to 180ms')

  captions.setMode('off')
})

test('meeting hosts and valid custom captionSelector bypass standby without a video element', async () => {
  // 1. Meeting host bypass across all supported meeting hosts
  const settings = {
    ...defaults(),
    provider: 'google' as const,
    target: 'zh-CN' as const,
    subtitles: true,
  }
  const meetingHosts: Array<[string, string]> = [
    ['meet.google.com', '.iOzk7,.ygicle'],
    ['teams.microsoft.com', '[data-tid="closed-caption-text"]'],
    ['teams.live.com', '[data-tid="closed-caption-text"]'],
    ['app.zoom.us', '.live-transcription-subtitle__item,.closed-caption-subtitle__item'],
  ]
  for (const [hostName, selector] of meetingHosts) {
    resetStandbyEnv(hostName)
    fakeCaptionSelector = selector
    fakeCaptionEl = new FakeElement('DIV')
    fakeCaptionEl.textContent = `Hello from ${hostName}.`
    const captions = new Captions(
      settings,
      () => {},
      () => undefined,
      () => {},
    )
    const line = (captions as unknown as { line: FakeElement }).line

    captions.setMode('auto')
    assert.ok(timers.size > 0, `${hostName} must stay active without a video element`)
    await advanceTo(100)
    assert.equal(line.textContent, `译:Hello from ${hostName}.`)
    captions.setMode('off')
  }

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
  const customLine = (customCaptions as unknown as { line: FakeElement }).line
  customCaptions.rule = { domain: 'example.com', action: 'manual', captionSelector: '.custom-caption' }

  customCaptions.setMode('auto')
  assert.ok(timers.size > 0)
  await advanceTo(100)
  assert.equal(customLine.textContent, '译:Custom site caption.')

  // 3. Invalid custom rule.captionSelector falls back to zero-timer standby
  customCaptions.rule = { domain: 'example.com', action: 'manual', captionSelector: '[' }
  customCaptions.setMode('auto', true)
  assert.equal(timers.size, 0)
  assert.equal(
    mockObservers.some((obs) => obs.target === fakeDocElement || obs.connected),
    false,
  )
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
  const line = (captions as unknown as { line: FakeElement }).line

  captions.setMode('manual')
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
  const line = (captions as unknown as { line: FakeElement }).line
  captions.setMode('auto')
  assert.equal((captions as unknown as { standingBy: boolean }).standingBy, false)
  assert.ok(mockObservers.some((o) => o.connected && o.target === fakeCaptionEl))
  assert.ok(mockObservers.every((o) => !o.connected || o.target !== fakeDocElement))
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

test('11 English 10-word sliding-window frames at 350ms intervals under 1600ms latency render progressively without starvation', async () => {
  resetStandbyEnv('www.youtube.com')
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
  const active = new Map<string, number>()
  const latency = 1600

  fakeChromeHandler = (msg) => {
    if (msg.type === 'cancel') {
      const group = msg.data as string
      if (active.has(group)) {
        cancelled++
        timers.delete(active.get(group)!)
        active.delete(group)
        inFlight--
      }
      return Promise.resolve({ ok: true, value: true })
    }
    if (msg.type === 'translate') {
      const batch = msg.data as { text: string; group: string }
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      return new Promise((resolve) => {
        const timerId = globalThis.window.setTimeout(() => {
          active.delete(batch.group)
          inFlight--
          resolve({ ok: true, value: { text: '译:' + batch.text } })
        }, latency)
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

  const displayed: string[] = []
  onDomMutation = () => {
    if (host.parentElement !== null && line.textContent) {
      if (displayed[displayed.length - 1] !== line.textContent) displayed.push(line.textContent)
    }
  }

  // 30 distinct words forming 11 sliding 10-word windows advancing 2 words every 350ms.
  const vocab = [
    'alpha',
    'bravo',
    'charlie',
    'delta',
    'echo',
    'foxtrot',
    'golf',
    'hotel',
    'india',
    'juliet',
    'kilo',
    'lima',
    'mike',
    'november',
    'oscar',
    'papa',
    'quebec',
    'romeo',
    'sierra',
    'tango',
    'uniform',
    'victor',
    'whiskey',
    'xray',
    'yankee',
    'zulu',
    'amber',
    'bronze',
    'cobalt',
    'quartz',
  ]
  const frames = Array.from({ length: 11 }, (_, i) => vocab.slice(i * 2, i * 2 + 10).join(' '))
  // Confirm sliding-window drift exceeds isRollingUpdate overlap within one 1600ms request.
  assert.equal(isRollingUpdate(frames[0], frames[4]), false)

  captions.setMode('manual')
  for (let i = 0; i < frames.length; i++) {
    await advanceTo(i * 350)
    fakeCaptionEl.textContent = frames[i]
    observerCallback?.()
    await flushMicrotasks()
  }

  // Allow all queued same-epoch replies to settle.
  await advanceTo(frames.length * 350 + latency * 3)

  assert.equal(cancelled, 0, 'Continuous rolling sliding window must cancel zero requests')
  assert.equal(maxInFlight, 1, 'Must keep at most one in-flight translation request')
  assert.ok(
    displayed.length >= 3,
    `Expected multiple progressive overlays under 1600ms latency, got ${displayed.length}: ${JSON.stringify(displayed)}`,
  )
  assert.equal(displayed[displayed.length - 1], '译:' + frames[frames.length - 1])

  onDomMutation = null
  captions.setMode('off')
})

test('fast initial reply followed by slow or stalled rolling frames never freezes on frame 0', async () => {
  const vocab = [
    'alpha',
    'bravo',
    'charlie',
    'delta',
    'echo',
    'foxtrot',
    'golf',
    'hotel',
    'india',
    'juliet',
    'kilo',
    'lima',
    'mike',
    'november',
    'oscar',
    'papa',
    'quebec',
    'romeo',
    'sierra',
    'tango',
    'uniform',
    'victor',
    'whiskey',
    'xray',
    'yankee',
    'zulu',
    'amber',
    'bronze',
    'cobalt',
    'quartz',
  ]
  const frames = Array.from({ length: 11 }, (_, i) => vocab.slice(i * 2, i * 2 + 10).join(' '))

  // Case 1: frame 0 resolves in 200ms and later frames take 1600ms -> advances progressively instead of freezing on frame 0.
  {
    resetStandbyEnv('www.youtube.com')
    const player = new FakeElement('DIV')
    fakeVideo = new FakeVideo()
    fakeCaptionContainer = new FakeElement('DIV')
    fakeCaptionEl = new FakeElement('SPAN')
    fakeCaptionEl.parentElement = fakeCaptionContainer
    fakeCaptionContainer.parentElement = player
    fakeVideo.parentElement = player
    player.children = [fakeVideo, fakeCaptionContainer]
    fakeBody.children = [player]

    let callCount = 0
    let inFlight = 0
    let maxInFlight = 0
    let cancelled = 0
    const active = new Map<string, number>()

    fakeChromeHandler = (msg) => {
      if (msg.type === 'cancel') {
        const group = msg.data as string
        if (active.has(group)) {
          cancelled++
          timers.delete(active.get(group)!)
          active.delete(group)
          inFlight--
        }
        return Promise.resolve({ ok: true, value: true })
      }
      if (msg.type === 'translate') {
        const batch = msg.data as { text: string; group: string }
        const delay = callCount++ === 0 ? 200 : 1600
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        return new Promise((resolve) => {
          const timerId = globalThis.window.setTimeout(() => {
            active.delete(batch.group)
            inFlight--
            resolve({ ok: true, value: { text: '译:' + batch.text } })
          }, delay)
          active.set(batch.group, timerId)
        })
      }
      return Promise.resolve({ ok: true, value: true })
    }

    const captions = new Captions(
      { ...defaults(), provider: 'google', target: 'zh-CN' },
      () => {},
      () => undefined,
      () => {},
    )
    const host = (captions as unknown as { host: FakeElement }).host
    const line = (captions as unknown as { line: FakeElement }).line
    const displayed: string[] = []
    onDomMutation = () => {
      if (host.parentElement !== null && line.textContent) {
        if (displayed[displayed.length - 1] !== line.textContent) displayed.push(line.textContent)
      }
    }

    captions.setMode('manual')
    for (let i = 0; i < frames.length; i++) {
      await advanceTo(i * 350)
      fakeCaptionEl.textContent = frames[i]
      observerCallback?.()
      await flushMicrotasks()
    }
    await advanceTo(frames.length * 350 + 5000)

    assert.equal(cancelled, 0)
    assert.equal(maxInFlight, 1)
    assert.equal(displayed[0], '译:' + frames[0])
    assert.ok(
      displayed.length >= 3,
      `Overlay must advance beyond frame 0, got: ${JSON.stringify(displayed)}`,
    )
    assert.equal(displayed[displayed.length - 1], '译:' + frames[frames.length - 1])

    onDomMutation = null
    captions.setMode('off')
  }

  // Case 2: frame 0 resolves in 200ms and the follow-up request stalls while live captions drift -> clears after bounded staleness timeout.
  {
    resetStandbyEnv('www.youtube.com')
    const player = new FakeElement('DIV')
    fakeVideo = new FakeVideo()
    fakeCaptionContainer = new FakeElement('DIV')
    fakeCaptionEl = new FakeElement('SPAN')
    fakeCaptionEl.parentElement = fakeCaptionContainer
    fakeCaptionContainer.parentElement = player
    fakeVideo.parentElement = player
    player.children = [fakeVideo, fakeCaptionContainer]
    fakeBody.children = [player]

    let callCount = 0
    fakeChromeHandler = (msg) => {
      if (msg.type === 'translate') {
        const batch = msg.data as { text: string }
        const delay = callCount++ === 0 ? 200 : 5000
        return new Promise((resolve) => {
          globalThis.window.setTimeout(() => {
            resolve({ ok: true, value: { text: '译:' + batch.text } })
          }, delay)
        })
      }
      return Promise.resolve({ ok: true, value: true })
    }

    const captions = new Captions(
      { ...defaults(), provider: 'google', target: 'zh-CN' },
      () => {},
      () => undefined,
      () => {},
    )
    const host = (captions as unknown as { host: FakeElement }).host
    const line = (captions as unknown as { line: FakeElement }).line

    captions.setMode('manual')
    for (let i = 0; i <= 6; i++) {
      await advanceTo(i * 350)
      fakeCaptionEl.textContent = frames[i]
      observerCallback?.()
      await flushMicrotasks()
    }

    // Frame 0 rendered at 240ms and drifted past overlap at frame 4 (t=1400ms).
    // Before the stalled 5000ms reply arrives, bounded staleness timer must clear frame 0.
    assert.equal(line.textContent, '译:' + frames[0])
    await advanceTo(3600)
    assert.equal(line.textContent, '', 'Stale frame 0 overlay must clear after bounded staleness window')
    assert.equal(host.parentElement, null, 'Overlay host must detach when staleness timer clears it')

    // When the stalled same-epoch reply eventually completes, it renders and triggers the latest frame.
    await advanceTo(6000)
    assert.ok(line.textContent.startsWith('译:'), 'Overlay must recover once same-epoch replies resolve')

    captions.setMode('off')
  }
})

test('5 Japanese two-line <br> scrolling windows at 650ms intervals under 1600ms latency render progressively', async () => {
  resetStandbyEnv('www.youtube.com')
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
  const active = new Map<string, number>()
  const latency = 1600

  fakeChromeHandler = (msg) => {
    if (msg.type === 'cancel') {
      const group = msg.data as string
      if (active.has(group)) {
        cancelled++
        timers.delete(active.get(group)!)
        active.delete(group)
        inFlight--
      }
      return Promise.resolve({ ok: true, value: true })
    }
    if (msg.type === 'translate') {
      const batch = msg.data as { text: string; group: string }
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      return new Promise((resolve) => {
        const timerId = globalThis.window.setTimeout(() => {
          active.delete(batch.group)
          inFlight--
          resolve({ ok: true, value: { text: 'TR:' + batch.text } })
        }, latency)
        active.set(batch.group, timerId)
      })
    }
    return Promise.resolve({ ok: true, value: true })
  }

  const captions = new Captions(
    { ...defaults(), provider: 'google', target: 'en' },
    () => {},
    () => undefined,
    () => {},
  )
  const host = (captions as unknown as { host: FakeElement }).host
  const line = (captions as unknown as { line: FakeElement }).line

  const displayed: string[] = []
  onDomMutation = () => {
    if (host.parentElement !== null && line.textContent) {
      if (displayed[displayed.length - 1] !== line.textContent) displayed.push(line.textContent)
    }
  }

  const jpLines = [
    '今日の会議では字幕について話します',
    '明日は新しい機能をテストします',
    '来週のリリースに向けて準備を進めます',
    '最後に質疑応答の時間があります',
    '参加していただきありがとうございます',
    '次回は別のテーマを扱います',
  ]
  const windows: Array<[string, string]> = [
    [jpLines[0], jpLines[1]],
    [jpLines[1], jpLines[2]],
    [jpLines[2], jpLines[3]],
    [jpLines[3], jpLines[4]],
    [jpLines[4], jpLines[5]],
  ]
  const setTwoLine = (first: string, second: string) => {
    fakeCaptionEl!.textContent = ''
    fakeCaptionEl!.append(first, new FakeElement('BR'), second)
  }

  captions.setMode('manual')
  for (let i = 0; i < windows.length; i++) {
    await advanceTo(i * 650)
    setTwoLine(windows[i][0], windows[i][1])
    observerCallback?.()
    await flushMicrotasks()
  }

  await advanceTo(windows.length * 650 + latency * 3)

  assert.equal(cancelled, 0)
  assert.equal(maxInFlight, 1)
  assert.ok(
    displayed.length >= 2,
    `Expected progressive Japanese translations under 1600ms latency, got ${displayed.length}: ${JSON.stringify(displayed)}`,
  )
  assert.equal(displayed[displayed.length - 1], 'TR:' + jpLines[4] + ' ' + jpLines[5])

  onDomMutation = null
  captions.setMode('off')
})

test('discrete switch, empty caption, seek, container change, and native TextTrack change reject prior-epoch replies', async () => {
  resetStandbyEnv('www.youtube.com')
  const player = new FakeElement('DIV')
  fakeVideo = new FakeVideo()
  fakeCaptionContainer = new FakeElement('DIV')
  fakeCaptionEl = new FakeElement('SPAN')
  fakeCaptionEl.parentElement = fakeCaptionContainer
  fakeCaptionContainer.parentElement = player
  fakeVideo.parentElement = player
  player.children = [fakeVideo, fakeCaptionContainer]
  fakeBody.children = [player]

  // Keep resolvers manually controllable so we can resolve cancelled/superseded requests late.
  const pending: Array<{ text: string; resolve: (value: unknown) => void }> = []
  fakeChromeHandler = (msg) => {
    if (msg.type === 'translate') {
      const batch = msg.data as { text: string }
      return new Promise((resolve) => {
        pending.push({ text: batch.text, resolve })
      })
    }
    return Promise.resolve({ ok: true, value: true })
  }

  const captions = new Captions(
    { ...defaults(), provider: 'google', target: 'zh-CN' },
    () => {},
    () => undefined,
    () => {},
  )
  const line = (captions as unknown as { line: FakeElement }).line
  const epochOf = () => (captions as unknown as { streamEpoch: number }).streamEpoch

  captions.setMode('manual')

  // 1. Discrete switch increments epoch and blocks late reply from prior epoch.
  fakeCaptionEl.textContent = 'First unrelated topic.'
  observerCallback?.()
  await advanceTo(100)
  assert.equal(pending.length, 1)
  const epoch1 = epochOf()
  const req1 = pending.shift()!

  fakeCaptionEl.textContent = 'Completely different second topic.'
  observerCallback?.()
  await advanceTo(200)
  assert.ok(epochOf() > epoch1, 'Discrete switch must increment streamEpoch')
  assert.equal(pending.length, 1)
  const req2 = pending.shift()!

  req1.resolve({ ok: true, value: { text: '译:First unrelated topic.' } })
  await flushMicrotasks()
  assert.equal(line.textContent, '', 'Late reply from prior epoch must not render after discrete switch')

  req2.resolve({ ok: true, value: { text: '译:Completely different second topic.' } })
  await flushMicrotasks()
  assert.equal(line.textContent, '译:Completely different second topic.')

  // 2. Empty caption increments epoch and blocks late reply.
  fakeCaptionEl.textContent = 'Completely different second topic with more words'
  observerCallback?.()
  await advanceTo(600)
  const epoch2 = epochOf()
  assert.equal(pending.length, 1)
  const req3 = pending.shift()!

  fakeCaptionEl.textContent = ''
  observerCallback?.()
  await advanceTo(610)
  assert.ok(epochOf() > epoch2, 'Empty caption must increment streamEpoch')
  assert.equal(line.textContent, '')

  req3.resolve({ ok: true, value: { text: '译:stale rolling reply' } })
  await flushMicrotasks()
  assert.equal(line.textContent, '', 'Late reply must not render after empty caption')

  // 3. Video seek increments epoch and blocks late reply.
  fakeCaptionEl.textContent = 'Caption before seek.'
  observerCallback?.()
  await advanceTo(750)
  const epoch3 = epochOf()
  assert.equal(pending.length, 1)
  const req4 = pending.shift()!

  dispatchDocEvent('seeking', fakeVideo)
  await flushMicrotasks()
  assert.ok(epochOf() > epoch3, 'Seeking must increment streamEpoch')

  req4.resolve({ ok: true, value: { text: '译:Caption before seek.' } })
  await flushMicrotasks()
  assert.equal(line.textContent, '', 'Late reply must not render after seek')

  // 4. Container change increments epoch and blocks late reply even for rolling-similar text.
  fakeCaptionEl.textContent = 'Streaming caption one two three'
  observerCallback?.()
  await advanceTo(900)
  const epoch4 = epochOf()
  assert.equal(pending.length, 1)
  const req5 = pending.shift()!

  const secondContainer = new FakeElement('DIV')
  secondContainer.parentElement = player
  fakeCaptionEl.parentElement = secondContainer
  player.children = [fakeVideo, secondContainer]
  fakeCaptionEl.textContent = 'Streaming caption one two three four'
  await advanceTo(2000)
  assert.ok(epochOf() > epoch4, 'Container change must increment streamEpoch')

  req5.resolve({ ok: true, value: { text: '译:old container reply' } })
  await flushMicrotasks()
  assert.equal(line.textContent, '', 'Late reply from prior container epoch must not render')
  pending.length = 0

  captions.setMode('off')

  // 5. Native TextTrack still rejects replies whose active cue text changed.
  resetStandbyEnv('www.youtube.com')
  const track = Object.assign(new EventTarget(), {
    mode: 'showing',
    kind: 'subtitles',
    language: 'en',
    cues: [],
    activeCues: [{ startTime: 0, endTime: 2, text: 'Native cue one' }],
  })
  fakeVideo = new FakeVideo()
  fakeVideo.textTracks = [track as unknown as TextTrack]
  fakeBody.children = [fakeVideo]

  const nativePending: Array<(value: unknown) => void> = []
  fakeChromeHandler = (msg) => {
    if (msg.type === 'translate') {
      return new Promise((resolve) => {
        nativePending.push(resolve)
      })
    }
    return Promise.resolve({ ok: true, value: true })
  }

  const nativeCaptions = new Captions(
    { ...defaults(), provider: 'google', target: 'zh-CN' },
    () => {},
    () => undefined,
    () => {},
  )
  const nativeLine = (nativeCaptions as unknown as { line: FakeElement }).line
  nativeCaptions.setMode('manual')
  await flushMicrotasks()
  assert.equal(nativePending.length, 1)

  // Mutate active cue text before the reply resolves (even with prefix-similar text).
  track.activeCues = [{ startTime: 2, endTime: 4, text: 'Native cue one extended' }]
  nativePending[0]({ ok: true, value: { text: '译:Native cue one' } })
  await flushMicrotasks()
  assert.equal(
    nativeLine.textContent,
    '',
    'Native TextTrack must reject reply when live cue text differs',
  )

  nativeCaptions.setMode('off')
})
