import test from 'node:test'
import assert from 'node:assert/strict'
import { defaults } from '../../src/shared/settings'
import type { Batch, Message } from '../../src/shared/messages'
import { buildRequest } from '../../src/background/provider'
import { contextExcerpt } from '../../src/shared/text'

type FakeElement = {
  tagName: string
  dataset: Record<string, string>
  translate: boolean
  dir: string
  lang: string
  style: Record<string, unknown> & { cssText: string; setProperty: (k: string, v: string) => void }
  textContent: string
  parentElement: FakeElement | null
  parentNode: FakeElement | null
  isConnected: boolean
  children: FakeElement[]
  attachShadow: () => { append: (...nodes: unknown[]) => void }
  append: (...nodes: unknown[]) => void
  remove: () => void
  getBoundingClientRect: () => DOMRect
  checkVisibility: () => boolean
  closest: () => null
  querySelectorAll: (selector: string) => FakeElement[]
  addEventListener: () => void
  removeEventListener: () => void
}

function makeRect(x = 0, y = 0, w = 640, h = 360) {
  return {
    x,
    y,
    width: w,
    height: h,
    top: y,
    left: x,
    right: x + w,
    bottom: y + h,
    toJSON: () => ({}),
  } as DOMRect
}

function makeElement(tagName = 'div', textContent = ''): FakeElement {
  const el: FakeElement = {
    tagName: tagName.toUpperCase(),
    dataset: {},
    translate: true,
    dir: '',
    lang: '',
    style: {
      cssText: '',
      setProperty() {},
    },
    textContent,
    parentElement: null,
    parentNode: null,
    isConnected: true,
    children: [],
    attachShadow() {
      return { append() {} }
    },
    append(...nodes: unknown[]) {
      for (const n of nodes) {
        const child = n as FakeElement
        child.parentElement = el
        child.parentNode = el
      }
    },
    remove() {
      el.parentElement = null
      el.parentNode = null
    },
    getBoundingClientRect: () => makeRect(0, 0, 640, 360),
    checkVisibility: () => true,
    closest: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  }
  return el
}

function installDomEnv() {
  const keys = [
    'chrome',
    'window',
    'document',
    'location',
    'MutationObserver',
    'NodeFilter',
    'DOMRect',
    'innerWidth',
    'innerHeight',
    'getComputedStyle',
  ] as const
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const key of keys) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  const savedPerfNow = performance.now

  let now = 1000
  let timers = new Map<number, () => void>()
  let nextTimer = 1
  const sent: Batch[] = []
  let queryMap: Record<string, FakeElement[]> = {}
  const loc = { hostname: 'meet.google.com', pathname: '/abc-defg-hij' }

  const body = makeElement('body')
  const docEl = makeElement('html')

  const doc = {
    hidden: false,
    body,
    documentElement: docEl,
    fullscreenElement: null,
    createElement: (tag: string) => makeElement(tag),
    querySelector: (sel: string) => (queryMap[sel] ?? [])[0] ?? null,
    querySelectorAll: (sel: string) => queryMap[sel] ?? [],
    addEventListener() {},
    removeEventListener() {},
    createTreeWalker(root: FakeElement) {
      let done = false
      return {
        nextNode() {
          if (done) return null
          done = true
          return { parentElement: root, textContent: root.textContent }
        },
      }
    },
  }

  const win = {
    addEventListener() {},
    removeEventListener() {},
    setTimeout(fn: () => void) {
      const id = nextTimer++
      timers.set(id, fn)
      return id
    },
    clearTimeout(id: number) {
      timers.delete(id)
    },
  }

  const setGlobal = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }

  setGlobal('location', loc)
  setGlobal('document', doc)
  setGlobal('window', win)
  setGlobal('innerWidth', 1280)
  setGlobal('innerHeight', 720)
  setGlobal('NodeFilter', { SHOW_TEXT: 4 })
  setGlobal('getComputedStyle', () => ({ visibility: 'visible' }))
  setGlobal(
    'DOMRect',
    class {
      x: number
      y: number
      width: number
      height: number
      top: number
      left: number
      right: number
      bottom: number
      constructor(x = 0, y = 0, width = 0, height = 0) {
        this.x = x
        this.y = y
        this.width = width
        this.height = height
        this.left = x
        this.top = y
        this.right = x + width
        this.bottom = y + height
      }
    },
  )
  setGlobal(
    'MutationObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  setGlobal('chrome', {
    runtime: {
      sendMessage: async (message: Message) => {
        if (message.type === 'translate') {
          sent.push(message.data as Batch)
          return { ok: true, value: { text: '译:' + (message.data as Batch).text } }
        }
        return { ok: true, value: true }
      },
    },
  })
  performance.now = () => now

  return {
    sent,
    loc,
    setNow(ms: number) {
      now = ms
    },
    setQuery(map: Record<string, FakeElement[]>) {
      queryMap = map
    },
    flushTimer() {
      const entries = [...timers.entries()]
      timers = new Map()
      for (const [, fn] of entries) fn()
    },
    restore() {
      performance.now = savedPerfNow
      for (const [key, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, key, desc)
        else delete (globalThis as Record<string, unknown>)[key]
      }
    },
  }
}

test('Captions forwards webPrevious for video-less meeting cues and resets on 8s silence, container change, or pathname change', async () => {
  const env = installDomEnv()
  try {
    const { Captions } = await import('../../src/content/captions')
    const settings = {
      ...defaults(),
      provider: 'openai' as const,
      profiles: { openai: { pageContext: true } },
    }
    const captions = new Captions(
      settings,
      () => {},
      () => undefined,
      () => {},
    )

    const containerA = makeElement('div')
    const lineA = makeElement('div', 'We need to ship the release today.')
    lineA.parentElement = containerA
    env.setQuery({ '.iOzk7,.ygicle': [lineA] })

    // Cue 1: triggers 40ms debounce, then sends with no previous context
    captions.setMode('manual')
    env.setNow(1050)
    env.flushTimer()
    assert.equal(env.sent.length, 1)
    assert.equal(env.sent[0].text, 'We need to ship the release today.')
    assert.equal(env.sent[0].webPrevious, undefined)

    // Brief gap (< 8s) where caption DOM is empty must NOT lose prior context
    env.setQuery({ '.iOzk7,.ygicle': [] })
    env.setNow(2500)
    env.flushTimer()

    // Cue 2 in same container within 8s receives Cue 1 as webPrevious
    lineA.textContent = 'It fixes the crash on startup.'
    env.setQuery({ '.iOzk7,.ygicle': [lineA] })
    env.setNow(3000)
    env.flushTimer()
    env.setNow(3050)
    env.flushTimer()
    assert.equal(env.sent.length, 2)
    assert.equal(env.sent[1].text, 'It fixes the crash on startup.')
    assert.equal(env.sent[1].webPrevious, 'We need to ship the release today.')

    // Verify buildRequest produces LLM JSON { previous, text } and DeepL context
    const excerpt = contextExcerpt(env.sent[1].webPrevious, [], 'zh-CN')
    const openaiReq = buildRequest({
      provider: 'openai',
      key: 'TEST_KEY',
      source: 'en',
      target: 'zh-CN',
      text: env.sent[1].text,
      previous: excerpt,
      tone: 'natural',
    })
    assert.deepEqual(JSON.parse(JSON.parse(openaiReq.init.body as string).messages[1].content), {
      previous: 'We need to ship the release today.',
      text: 'It fixes the crash on startup.',
    })
    const deeplReq = buildRequest({
      provider: 'deepl',
      key: 'TEST_KEY',
      source: 'en',
      target: 'zh-CN',
      text: env.sent[1].text,
      previous: excerpt,
      tone: 'natural',
    })
    assert.equal(JSON.parse(deeplReq.init.body as string).context, 'We need to ship the release today.')

    // Silence > 8000ms resets video-less focus
    lineA.textContent = 'After a long pause we moved on.'
    env.setNow(12000)
    env.flushTimer()
    env.setNow(12050)
    env.flushTimer()
    assert.equal(env.sent.length, 3)
    assert.equal(env.sent[2].webPrevious, undefined)

    // Container change resets video-less focus
    const containerB = makeElement('div')
    const lineB = makeElement('div', 'A new caption widget appeared.')
    lineB.parentElement = containerB
    env.setQuery({ '.iOzk7,.ygicle': [lineB] })
    env.setNow(13000)
    env.flushTimer()
    env.setNow(13050)
    env.flushTimer()
    assert.equal(env.sent.length, 4)
    assert.equal(env.sent[3].webPrevious, undefined)

    // Consecutive cue in containerB retains context
    lineB.textContent = 'It belongs to the second speaker.'
    env.setNow(14000)
    env.flushTimer()
    env.setNow(14050)
    env.flushTimer()
    assert.equal(env.sent.length, 5)
    assert.equal(env.sent[4].webPrevious, 'A new caption widget appeared.')

    // Pathname change resets video-less focus
    env.loc.pathname = '/next-meeting-room'
    lineB.textContent = 'Welcome to the next call.'
    env.setNow(15000)
    env.flushTimer()
    env.setNow(15050)
    env.flushTimer()
    assert.equal(env.sent.length, 6)
    assert.equal(env.sent[5].webPrevious, undefined)

    captions.setMode('off')
  } finally {
    env.restore()
  }
})

test('Captions forwards webPrevious for video cues under pageContext, strips it when disabled, and preserves video focus resets', async () => {
  const env = installDomEnv()
  try {
    const { Captions } = await import('../../src/content/captions')
    const cue1 = { startTime: 0, endTime: 2, text: 'The Mars rover landed safely.' } as VTTCue
    const cue2 = { startTime: 2, endTime: 4, text: 'It started sending telemetry.' } as VTTCue
    const cue3 = { startTime: 20, endTime: 22, text: 'Later in the mission it drilled rock.' } as VTTCue
    const cue4 = { startTime: 22, endTime: 24, text: 'They analyzed the sample.' } as VTTCue

    const track = {
      mode: 'showing',
      kind: 'subtitles',
      language: 'en',
      cues: [cue1, cue2, cue3, cue4],
      activeCues: [cue1],
      addEventListener() {},
      removeEventListener() {},
    }
    const video = Object.assign(makeElement('video'), {
      paused: false,
      ended: false,
      muted: false,
      volume: 1,
      seeking: false,
      playbackRate: 1,
      duration: 60,
      currentTime: 0.5,
      currentSrc: 'https://example.test/video-1.mp4',
      textTracks: Object.assign([track], { addEventListener() {}, removeEventListener() {} }),
    })

    env.setQuery({ video: [video] })

    const settings = {
      ...defaults(),
      provider: 'openai' as const,
      captionPreload: false,
      profiles: { openai: { pageContext: true } },
    }
    const captions = new Captions(
      settings,
      () => {},
      () => undefined,
      () => {},
    )

    // Cue 1
    captions.setMode('manual')
    assert.equal(env.sent.length, 1)
    assert.equal(env.sent[0].webPrevious, undefined)

    // Cue 2 (normal playback advance)
    track.activeCues = [cue2]
    video.currentTime = 2.5
    env.setNow(3000)
    env.flushTimer()
    assert.equal(env.sent.length, 2)
    assert.equal(env.sent[1].webPrevious, 'The Mars rover landed safely.')

    // Seek jump >= 8s resets video focus
    track.activeCues = [cue3]
    video.currentTime = 20.5
    env.setNow(4000)
    env.flushTimer()
    assert.equal(env.sent.length, 3)
    assert.equal(env.sent[2].webPrevious, undefined)

    // src change resets video focus
    video.currentSrc = 'https://example.test/video-2.mp4'
    track.activeCues = [cue4]
    video.currentTime = 22.5
    env.setNow(5000)
    env.flushTimer()
    assert.equal(env.sent.length, 4)
    assert.equal(env.sent[3].webPrevious, undefined)

    // Disable pageContext: webPrevious must be stripped at the message layer
    captions.settings = {
      ...settings,
      profiles: { openai: { pageContext: false } },
    }
    track.activeCues = [cue1]
    video.currentTime = 23.0
    env.setNow(5500)
    env.flushTimer()
    assert.equal(env.sent.length, 5)
    assert.equal(env.sent[4].webPrevious, undefined)

    captions.setMode('off')
  } finally {
    env.restore()
  }
})
