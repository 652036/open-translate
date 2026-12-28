import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults, importPreferences, normalizeSettings, portable } from '../../src/shared/settings'
import {
  getSpeechState,
  listVoices,
  pauseSpeech,
  resolveSpeechLang,
  resumeSpeech,
  selectVoice,
  speak,
  speechAvailable,
  stopSpeech,
  subscribeSpeech,
  voicesForLang,
  type SpeechState,
} from '../../src/shared/speech'

function makeVoice(overrides: Partial<SpeechSynthesisVoice>): SpeechSynthesisVoice {
  return {
    default: false,
    lang: 'en-US',
    localService: true,
    name: 'Voice',
    voiceURI: 'uri:voice',
    ...overrides,
  }
}

class FakeUtterance {
  lang = ''
  rate = 1
  pitch = 1
  voice: SpeechSynthesisVoice | null = null
  onstart: ((ev: Event) => void) | null = null
  onpause: ((ev: Event) => void) | null = null
  onresume: ((ev: Event) => void) | null = null
  onend: ((ev: Event) => void) | null = null
  onerror: ((ev: Event) => void) | null = null
  constructor(public text: string) {}
}

function installFakeSpeech(voices: SpeechSynthesisVoice[] = []) {
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const prevSpeech = Object.getOwnPropertyDescriptor(globalThis, 'speechSynthesis')
  const prevUtterance = Object.getOwnPropertyDescriptor(globalThis, 'SpeechSynthesisUtterance')

  const spoken: FakeUtterance[] = []
  let cancelCount = 0
  let pauseCount = 0
  let resumeCount = 0
  let currentVoices = voices
  const voiceListeners = new Set<() => void>()

  const synth = {
    getVoices: () => currentVoices,
    speak(u: FakeUtterance) {
      spoken.push(u)
    },
    cancel() {
      cancelCount++
    },
    pause() {
      pauseCount++
    },
    resume() {
      resumeCount++
    },
    addEventListener(event: string, fn: () => void) {
      if (event === 'voiceschanged') voiceListeners.add(fn)
    },
    removeEventListener(event: string, fn: () => void) {
      if (event === 'voiceschanged') voiceListeners.delete(fn)
    },
  }

  const fakeWin = { speechSynthesis: synth }
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'speechSynthesis', {
    value: synth,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
    value: FakeUtterance,
    configurable: true,
    writable: true,
  })

  return {
    spoken,
    get cancelCount() {
      return cancelCount
    },
    get pauseCount() {
      return pauseCount
    },
    get resumeCount() {
      return resumeCount
    },
    setVoices(next: SpeechSynthesisVoice[]) {
      currentVoices = next
      for (const fn of voiceListeners) fn()
    },
    restore() {
      stopSpeech()
      if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
      else delete (globalThis as Record<string, unknown>).window
      if (prevSpeech) Object.defineProperty(globalThis, 'speechSynthesis', prevSpeech)
      else delete (globalThis as Record<string, unknown>).speechSynthesis
      if (prevUtterance) Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', prevUtterance)
      else delete (globalThis as Record<string, unknown>).SpeechSynthesisUtterance
    },
  }
}

test('normalizeSettings, portable, and importPreferences bound speech rate/pitch and sanitize voices', () => {
  const base = defaults('en-US')
  assert.equal(base.speechRate, 1)
  assert.equal(base.speechPitch, 1)
  assert.deepEqual(base.speechVoices, {})

  const normalized = normalizeSettings({
    speechRate: 0.1,
    speechPitch: 4.9,
    speechVoices: {
      ja: '  Kyoko\u0000\n  ',
      en: 'x'.repeat(250),
      'zh-CN': '   ',
      invalidLang: 'bad-voice',
      ko: 123,
    },
  })
  assert.equal(normalized.speechRate, 0.5)
  assert.equal(normalized.speechPitch, 2)
  assert.deepEqual(normalized.speechVoices, {
    ja: 'Kyoko',
    en: 'x'.repeat(200),
  })

  const custom = normalizeSettings({
    speechRate: 0.85,
    speechPitch: 1.15,
    speechVoices: { ja: 'com.apple.voice.compact.ja-JP.Kyoko' },
  })
  assert.equal(custom.speechRate, 0.85)
  assert.equal(custom.speechPitch, 1.15)
  const exported = portable(custom)
  assert.equal(exported.speechRate, 0.85)
  assert.equal(exported.speechPitch, 1.15)
  assert.deepEqual(exported.speechVoices, { ja: 'com.apple.voice.compact.ja-JP.Kyoko' })

  const imported = importPreferences(
    {
      version: 1,
      preferences: {
        ...exported,
        speechRate: 99,
        speechPitch: -3,
        speechVoices: { ja: '\u0007Kyoko ', bogus: 'ignored' },
      },
    },
    base,
  )
  assert.equal(imported.speechRate, 2)
  assert.equal(imported.speechPitch, 0.5)
  assert.deepEqual(imported.speechVoices, { ja: 'Kyoko' })
})

test('resolveSpeechLang follows explicit source -> provider detected -> local identify fallback', async () => {
  // Explicit non-auto source takes priority over detected and text script
  assert.equal(await resolveSpeechLang('こんにちは世界', 'fr', 'ja', 'en'), 'fr')
  // Provider detected wins when source is auto
  assert.equal(await resolveSpeechLang('Hello world', 'auto', 'de', 'en'), 'de')
  // Local identify fallback when provider omits detected (e.g. chat/claude/gemini/qwen-mt)
  assert.equal(await resolveSpeechLang('こんにちは世界', 'auto', undefined), 'ja')
  assert.equal(await resolveSpeechLang('안녕하세요 세계', 'auto', undefined), 'ko')
  assert.equal(await resolveSpeechLang('你好世界', 'auto', undefined), 'zh-CN')
  assert.equal(await resolveSpeechLang('Привет мир', 'auto', undefined), 'ru')
  assert.equal(await resolveSpeechLang('Bonjour le monde', 'auto', undefined, 'fr-FR'), 'fr')
})

test('voicesForLang and selectVoice match normalized language tags and preferred URIs', () => {
  const voices = [
    makeVoice({ name: 'Samantha', lang: 'en-US', voiceURI: 'uri:samantha', default: true }),
    makeVoice({ name: 'Daniel', lang: 'en-GB', voiceURI: 'uri:daniel', localService: true }),
    makeVoice({ name: 'Kyoko', lang: 'ja-JP', voiceURI: 'uri:kyoko' }),
    makeVoice({ name: 'Tingting', lang: 'zh-CN', voiceURI: 'uri:tingting' }),
    makeVoice({ name: 'Meijia', lang: 'zh-TW', voiceURI: 'uri:meijia' }),
  ]

  const enVoices = voicesForLang(voices, 'en')
  assert.deepEqual(
    enVoices.map((v) => v.name),
    ['Samantha', 'Daniel'],
  )
  assert.deepEqual(
    voicesForLang(voices, 'zh-CN').map((v) => v.name),
    ['Tingting'],
  )
  assert.deepEqual(
    voicesForLang(voices, 'zh-TW').map((v) => v.name),
    ['Meijia'],
  )

  assert.equal(selectVoice(voices, 'ja', { ja: 'uri:kyoko' })?.name, 'Kyoko')
  assert.equal(selectVoice(voices, 'ja-JP', { ja: 'Kyoko' })?.voiceURI, 'uri:kyoko')
  assert.equal(selectVoice(voices, 'ja', { ja: 'uri:missing' }), undefined)
  assert.equal(selectVoice(voices, 'ja', {}), undefined)
})

test('shared TTS controller manages playback state transitions, preferences, and cancellation', async () => {
  const kyoko = makeVoice({ name: 'Kyoko', lang: 'ja-JP', voiceURI: 'uri:kyoko' })
  const env = installFakeSpeech([kyoko])
  const states: SpeechState[] = []
  const unsub = subscribeSpeech((st) => states.push(st))
  try {
    assert.equal(speechAvailable(), true)
    assert.equal(listVoices().length, 1)
    assert.deepEqual(getSpeechState(), { activeId: null, state: 'idle' })

    const ok = await speak({
      id: 'slot-1',
      text: 'こんにちは世界',
      source: 'auto',
      settings: { speechRate: 0.85, speechPitch: 1.1, speechVoices: { ja: 'uri:kyoko' } },
    })
    assert.equal(ok, true)
    assert.equal(env.spoken.length, 1)
    assert.equal(env.spoken[0].lang, 'ja')
    assert.equal(env.spoken[0].rate, 0.85)
    assert.equal(env.spoken[0].pitch, 1.1)
    assert.equal(env.spoken[0].voice, kyoko)
    assert.deepEqual(getSpeechState(), { activeId: 'slot-1', state: 'playing' })

    pauseSpeech('slot-1')
    assert.equal(env.pauseCount, 1)
    assert.deepEqual(getSpeechState(), { activeId: 'slot-1', state: 'paused' })

    resumeSpeech('slot-1')
    assert.equal(env.resumeCount, 1)
    assert.deepEqual(getSpeechState(), { activeId: 'slot-1', state: 'playing' })

    // Switching to another slot cancels previous and ignores stale onend
    const firstUtterance = env.spoken[0]
    await speak({ id: 'slot-2', text: 'Hello', lang: 'en' })
    assert.equal(env.spoken.length, 2)
    assert.deepEqual(getSpeechState(), { activeId: 'slot-2', state: 'playing' })
    firstUtterance.onend?.(new Event('end'))
    assert.deepEqual(getSpeechState(), { activeId: 'slot-2', state: 'playing' })

    // Active utterance onend transitions back to idle
    env.spoken[1].onend?.(new Event('end'))
    assert.deepEqual(getSpeechState(), { activeId: null, state: 'idle' })

    // Stop transitions immediately and calls cancel
    await speak({ id: 'slot-3', text: 'Test', lang: 'en' })
    const beforeCancel = env.cancelCount
    stopSpeech('slot-3')
    assert.equal(env.cancelCount, beforeCancel + 1)
    assert.deepEqual(getSpeechState(), { activeId: null, state: 'idle' })

    assert.ok(states.length >= 6)
  } finally {
    unsub()
    env.restore()
  }

  assert.equal(speechAvailable(), false)
})
