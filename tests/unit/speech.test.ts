import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults } from '../../src/shared/settings'
import { SpeechPhrases, commitWordCount } from '../../src/content/speech-phrases'

test('speech previews use audio duration, withhold fragments and preserve short complete answers', () => {
  const turns = new SpeechPhrases()
  for (let i = 0; i < 40; i++) assert.equal(turns.accept('the', false, 0), false)
  assert.equal(turns.accept('the', true, 0), false)
  assert.equal(turns.accept('yes', true, 0), true)
  assert.equal(turns.accept('stop now', true, 0), true)
  for (let i = 0; i < 25; i++) assert.equal(turns.accept('ready for the', false, 0), false)
  assert.equal(turns.accept('ready for the train', true, 0), true)
})
test('speech waits for recognition to catch up, deduplicates previews and forgets them on seek', () => {
  const turns = new SpeechPhrases()
  const phrase = 'we should be there in twenty minutes'
  for (let i = 0; i < 16; i++) assert.equal(turns.accept(phrase, false, 5), false)
  assert.equal(turns.accept(phrase, false, 0), true)
  for (let i = 0; i < 32; i++) assert.equal(turns.accept(phrase, false, 0), false)
  turns.reset()
  for (let i = 0; i < 7; i++) assert.equal(turns.accept(phrase, false, 0), false)
  assert.equal(turns.accept(phrase, false, 0), true)
  assert.equal(turns.accept('we should be there in thirty minutes', true, 0), true)
})

test('commitWordCount splits long utterances within the 24-30 word budget without cutting trailing function words', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i + 1}`)
  assert.equal(commitWordCount(words(24)), 0)
  assert.equal(commitWordCount(words(38)), 24)
  const dangling = [...words(23), 'the', 'train', 'arrived', 'early']
  assert.equal(commitWordCount(dangling), 25)
  const allDangling = [...words(23), 'of', 'the', 'and', 'to', 'in', 'with', 'for', 'station']
  assert.equal(commitWordCount(allDangling), 30)
})

test('Voice chunks 38-word uninterrupted transcripts across segments without dropping leading words and resets cursor on final and seek', async () => {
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

  class MockEl {
    tagName: string
    dataset: Record<string, string> = {}
    style: Record<string, string> = { cssText: '' }
    textContent = ''
    lang = ''
    dir = ''
    translate = true
    isConnected = true
    children: MockEl[] = []
    constructor(tag: string) {
      this.tagName = tag.toUpperCase()
    }
    setAttribute() {}
    attachShadow() {
      return new MockEl('shadow-root')
    }
    append(...nodes: MockEl[]) {
      this.children.push(...nodes)
    }
    replaceChildren(...nodes: MockEl[]) {
      this.children = [...nodes]
    }
    remove() {}
    closest() {
      return null
    }
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 400, bottom: 300, width: 400, height: 300 } as DOMRect
    }
    checkVisibility() {
      return true
    }
  }

  const sent: Array<{ text: string; group: string }> = []
  const resolvers: Array<(text: string) => void> = []

  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { hostname: 'example.com', pathname: '/lecture', search: '' },
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
    },
  })
  Object.defineProperty(globalThis, 'clearTimeout', { configurable: true, value: () => {} })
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
      documentElement: new MockEl('html'),
      createElement: (tag: string) => new MockEl(tag),
    },
  })
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        sendMessage(msg: { type: string; data: { text?: string; group?: string } }) {
          if (msg.type === 'translate') {
            sent.push({ text: msg.data.text ?? '', group: msg.data.group ?? '' })
            return new Promise((resolve) => {
              resolvers.push((translated) => resolve({ ok: true, value: { text: translated } }))
            })
          }
          return Promise.resolve({ ok: true, value: true })
        },
      },
    },
  })

  try {
    const { Voice } = await import('../../src/content/voice')
    const media = Object.assign(new MockEl('video'), {
      currentSrc: 'https://example.com/lecture.mp4',
      srcObject: null,
      mediaKeys: null,
    })
    const voice = new Voice(
      media as unknown as HTMLMediaElement,
      { ...defaults(), target: 'zh-CN', mode: 'only' },
      undefined,
      () => {},
      () => undefined,
    )
    const internal = voice as unknown as {
      receive: (data: { text?: string; final?: boolean; epoch?: number }) => void
      reset: () => void
      cursor: number
      previous: string
    }

    const words38 = Array.from({ length: 38 }, (_, i) => `word${i + 1}`)
    internal.receive({ text: words38.join(' '), final: true, epoch: 0 })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].text, words38.slice(0, 24).join(' '))
    assert.equal(internal.cursor, 0, 'cursor must reset after final transcript')

    // Resolving the first segment immediately dispatches the trailing 14 words
    resolvers.shift()!('第一段译文')
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(sent.length, 2)
    assert.equal(sent[1].text, words38.slice(24).join(' '))
    assert.deepEqual(
      sent.flatMap((item) => item.text.split(' ')),
      words38,
      'all 38 words including word1..word8 must be sent across segments',
    )
    resolvers.shift()!('第二段译文')
    await new Promise((r) => setTimeout(r, 0))

    // Interim transcript crossing 24 words advances cursor, and reset() clears it
    const next30 = Array.from({ length: 30 }, (_, i) => `next${i + 1}`)
    internal.receive({ text: next30.join(' '), final: false, epoch: 0 })
    assert.equal(internal.cursor, 24)
    assert.equal(internal.previous, next30.slice(0, 24).join(' '))
    internal.reset()
    assert.equal(internal.cursor, 0, 'cursor must reset on media seek')
    voice.stop()
  } finally {
    Object.defineProperty(globalThis, 'clearTimeout', {
      configurable: true,
      value: prevClearTimeout,
    })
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
