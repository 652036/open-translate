import assert from 'node:assert/strict'
import test from 'node:test'
import { SpeechPhrases } from '../../src/content/speech-phrases'
import { defaults } from '../../src/shared/settings'
import type { Batch, Message } from '../../src/shared/messages'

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

test('Voice forwards webPrevious within 8s under pageContext and clears it when disabled or after silence', async () => {
  const keys = [
    'chrome',
    'window',
    'document',
    'location',
    'innerWidth',
    'innerHeight',
    'getComputedStyle',
  ] as const
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const key of keys) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  const savedPerfNow = performance.now

  let now = 1000
  const sent: Batch[] = []
  const makeEl = () => ({
    dataset: {} as Record<string, string>,
    translate: true,
    dir: '',
    lang: '',
    type: '',
    textContent: '',
    style: { cssText: '', display: '', setProperty() {} },
    parentNode: null,
    attachShadow: () => ({ append() {} }),
    setAttribute() {},
    replaceChildren() {},
    append() {},
    remove() {},
  })

  const setGlobal = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
  setGlobal('location', { hostname: 'example.com', pathname: '/talk' })
  setGlobal('innerWidth', 1280)
  setGlobal('innerHeight', 720)
  setGlobal('getComputedStyle', () => ({ visibility: 'visible' }))
  setGlobal('document', {
    hidden: false,
    fullscreenElement: null,
    documentElement: makeEl(),
    createElement: () => makeEl(),
  })
  setGlobal('window', {
    setTimeout: () => 1,
    clearTimeout() {},
  })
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

  try {
    const { Voice } = await import('../../src/content/voice')
    const media = {
      isConnected: true,
      srcObject: null,
      mediaKeys: null,
      currentSrc: 'https://example.com/audio.mp4',
      getBoundingClientRect: () => ({
        x: 0,
        y: 0,
        width: 640,
        height: 360,
        top: 0,
        left: 0,
        right: 640,
        bottom: 360,
      }),
      checkVisibility: () => true,
      closest: () => null,
    } as unknown as HTMLMediaElement

    const settings = {
      ...defaults(),
      provider: 'openai' as const,
      profiles: { openai: { pageContext: true } },
    }
    const voice = new Voice(
      media,
      settings,
      undefined,
      () => {},
      () => undefined,
    )
    const receive = (data: { text?: string; final?: boolean; epoch?: number }) =>
      (voice as unknown as { receive: (d: unknown) => void }).receive({ epoch: 0, ...data })

    // Utterance 1 (final): no prior context
    receive({ text: 'The server crashed during deployment', final: true })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].webPrevious, undefined)

    // Utterance 2 within 8000ms: forwards Utterance 1 as webPrevious
    now = 5000
    receive({ text: 'It restarted after five seconds', final: true })
    assert.equal(sent.length, 2)
    assert.equal(sent[1].webPrevious, 'The server crashed during deployment')

    // Utterance 3 after >= 8000ms silence: clears webPrevious
    now = 14000
    receive({ text: 'Now all checks are green', final: true })
    assert.equal(sent.length, 3)
    assert.equal(sent[2].webPrevious, undefined)

    // Disable pageContext: webPrevious is stripped even within 8000ms
    settings.profiles.openai = { pageContext: false }
    now = 16000
    receive({ text: 'We can finish the rollout', final: true })
    assert.equal(sent.length, 4)
    assert.equal(sent[3].webPrevious, undefined)

    voice.stop()
  } finally {
    performance.now = savedPerfNow
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete (globalThis as Record<string, unknown>)[key]
    }
  }
})
