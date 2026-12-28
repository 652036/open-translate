import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults, type Settings } from '../../src/shared/settings'
import type { Config } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM } from './helpers/happy-dom'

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

function installSpeechMocks(initialVoices: SpeechSynthesisVoice[] = []) {
  const prevSpeech = Object.getOwnPropertyDescriptor(globalThis, 'speechSynthesis')
  const prevWinSpeech = Object.getOwnPropertyDescriptor(window, 'speechSynthesis')
  const prevUtterance = Object.getOwnPropertyDescriptor(globalThis, 'SpeechSynthesisUtterance')

  const spoken: FakeUtterance[] = []
  let cancelCount = 0
  let pauseCount = 0
  let resumeCount = 0
  let voices = initialVoices
  const voiceListeners = new Set<() => void>()

  const synth = {
    getVoices: () => voices,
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
    addEventListener(type: string, fn: () => void) {
      if (type === 'voiceschanged') voiceListeners.add(fn)
    },
    removeEventListener(type: string, fn: () => void) {
      if (type === 'voiceschanged') voiceListeners.delete(fn)
    },
  }

  Object.defineProperty(globalThis, 'speechSynthesis', {
    value: synth,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(window, 'speechSynthesis', {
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
      voices = next
      for (const fn of voiceListeners) fn()
    },
    restore() {
      if (prevSpeech) Object.defineProperty(globalThis, 'speechSynthesis', prevSpeech)
      else delete (globalThis as Record<string, unknown>).speechSynthesis
      if (prevWinSpeech) Object.defineProperty(window, 'speechSynthesis', prevWinSpeech)
      else delete (window as unknown as Record<string, unknown>).speechSynthesis
      if (prevUtterance) Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', prevUtterance)
      else delete (globalThis as Record<string, unknown>).SpeechSynthesisUtterance
    },
  }
}

function mountConfigRPC(
  chromeEnv: ReturnType<typeof installChromeFake>,
  overrides: Partial<Settings> = {},
) {
  let config: Config = {
    settings: { ...defaults('en-US'), ...overrides },
    approved: true,
    configured: ['openai', 'claude', 'gemini', 'qwenMt'],
  }
  chromeEnv.setRuntimeSendHandler((msg) => {
    const m = msg as { type: string; data: unknown }
    if (m.type === 'config') return { ok: true, value: structuredClone(config) }
    if (m.type === 'save') {
      const { patch } = m.data as { patch: Partial<Settings> }
      config = { ...config, settings: { ...config.settings, ...patch } }
      return { ok: true, value: structuredClone(config) }
    }
    if (m.type === 'translate') {
      // Simulate LLM provider omitting detected language
      return { ok: true, value: { text: 'Translated text' } }
    }
    return { ok: true, value: true }
  })
  return { getConfig: () => config }
}

test('TextPage and TextActions use shared TTS controls with LLM local fallback and pause/stop', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-id/app.html#text' })
  const chromeEnv = installChromeFake()
  const kyoko = makeVoice({ name: 'Kyoko', lang: 'ja-JP', voiceURI: 'uri:kyoko' })
  const speech = installSpeechMocks([kyoko])
  const container = document.createElement('div')
  document.body.append(container)
  try {
    mountConfigRPC(chromeEnv, {
      provider: 'openai',
      source: 'auto',
      target: 'en',
      speechRate: 0.85,
      speechPitch: 1.1,
      speechVoices: { ja: 'uri:kyoko' },
    })
    const { Provider } = await import('../../src/ui/common')
    const { TextPage } = await import('../../src/ui/text')

    render(
      <Provider>
        <TextPage />
      </Provider>,
      container,
    )
    await flush(25)

    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    textarea.value = 'こんにちは世界'
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)

    // Translate via LLM provider (returns { text } with no detected)
    ;(container.querySelector('button.primary') as HTMLButtonElement).click()
    await flush(25)

    // Click Listen to original immediately -> resolves 'ja' via local identify() fallback
    const listenOriginal = container.querySelector(
      'button[aria-label="Listen to original"]',
    ) as HTMLButtonElement
    assert.ok(listenOriginal)
    listenOriginal.click()
    await flush(20)

    assert.equal(speech.spoken.length, 1)
    assert.equal(speech.spoken[0].text, 'こんにちは世界')
    assert.equal(speech.spoken[0].lang, 'ja')
    assert.equal(speech.spoken[0].rate, 0.85)
    assert.equal(speech.spoken[0].pitch, 1.1)
    assert.equal(speech.spoken[0].voice, kyoko)

    // Pause -> Resume -> Stop on original
    const pauseBtn = container.querySelector('button[aria-label="Pause reading"]') as HTMLButtonElement
    assert.ok(pauseBtn)
    pauseBtn.click()
    await flush(10)
    assert.equal(speech.pauseCount, 1)

    const resumeBtn = container.querySelector('button[aria-label="Resume reading"]') as HTMLButtonElement
    assert.ok(resumeBtn)
    resumeBtn.click()
    await flush(10)
    assert.equal(speech.resumeCount, 1)

    const stopBtn = container.querySelector('button[aria-label="Stop reading"]') as HTMLButtonElement
    assert.ok(stopBtn)
    stopBtn.click()
    await flush(10)
    assert.ok(container.querySelector('button[aria-label="Listen to original"]'))

    // Read translation aloud in TextActions
    const listenTranslation = container.querySelector(
      'button[aria-label="Read translation aloud"]',
    ) as HTMLButtonElement
    assert.ok(listenTranslation)
    listenTranslation.click()
    await flush(10)
    assert.equal(speech.spoken.length, 2)
    assert.equal(speech.spoken[1].text, 'Translated text')
    assert.equal(speech.spoken[1].lang, 'en')
    assert.ok(container.querySelector('button[aria-label="Stop reading"]'))
  } finally {
    render(null, container)
    await flush(15)
    speech.restore()
    await dom.restore()
    chromeEnv.restore()
  }
})

test('SettingsPage Read-aloud loads voices, handles voiceschanged, persists settings, and previews', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-id/app.html#settings' })
  const chromeEnv = installChromeFake()
  const speech = installSpeechMocks([])
  const container = document.createElement('div')
  document.body.append(container)
  try {
    const rpc = mountConfigRPC(chromeEnv, { target: 'ja' })
    const { Provider } = await import('../../src/ui/common')
    const { SettingsPage } = await import('../../src/ui/preferences')

    render(
      <Provider>
        <SettingsPage />
      </Provider>,
      container,
    )
    await flush(25)

    // Trigger voiceschanged asynchronously
    const kyoko = makeVoice({ name: 'Kyoko', lang: 'ja-JP', voiceURI: 'uri:kyoko' })
    speech.setVoices([kyoko])
    await flush(15)

    const voiceSelect = container.querySelector(
      'select[aria-label="Preferred voice"]',
    ) as HTMLSelectElement
    assert.ok(voiceSelect)
    const options = [...voiceSelect.options].map((o) => o.value)
    assert.ok(options.includes('uri:kyoko'))

    // Persist preferred voice
    voiceSelect.value = 'uri:kyoko'
    voiceSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(rpc.getConfig().settings.speechVoices.ja, 'uri:kyoko')

    // Persist speed and pitch
    const speedSlider = container.querySelector('input[aria-label="Speech speed"]') as HTMLInputElement
    speedSlider.value = '0.85'
    speedSlider.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(rpc.getConfig().settings.speechRate, 0.85)

    const pitchSlider = container.querySelector('input[aria-label="Speech pitch"]') as HTMLInputElement
    pitchSlider.value = '1.2'
    pitchSlider.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(rpc.getConfig().settings.speechPitch, 1.2)

    // Preview voice applies persisted settings
    const previewBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Preview voice'),
    ) as HTMLButtonElement
    assert.ok(previewBtn)
    previewBtn.click()
    await flush(15)

    assert.equal(speech.spoken.length, 1)
    assert.equal(speech.spoken[0].lang, 'ja')
    assert.equal(speech.spoken[0].rate, 0.85)
    assert.equal(speech.spoken[0].pitch, 1.2)
    assert.equal(speech.spoken[0].voice, kyoko)
    assert.ok(previewBtn.textContent?.includes('Stop preview'))

    // Clicking Stop preview cancels speech
    previewBtn.click()
    await flush(15)
    assert.ok(previewBtn.textContent?.includes('Preview voice'))
  } finally {
    render(null, container)
    await flush(15)
    speech.restore()
    await dom.restore()
    chromeEnv.restore()
  }
})

test('Read-aloud controls stay hidden when speechSynthesis is absent', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-id/app.html#settings' })
  const chromeEnv = installChromeFake()
  const container = document.createElement('div')
  document.body.append(container)
  try {
    delete (window as unknown as Record<string, unknown>).speechSynthesis
    delete (globalThis as Record<string, unknown>).speechSynthesis
    mountConfigRPC(chromeEnv)
    const { Provider, TextActions } = await import('../../src/ui/common')
    const { SettingsPage } = await import('../../src/ui/preferences')

    render(
      <Provider>
        <SettingsPage />
        <TextActions original="Hello" result="你好" source="en" target="zh-CN" />
      </Provider>,
      container,
    )
    await flush(25)

    assert.equal(container.querySelector('input[aria-label="Speech speed"]'), null)
    assert.equal(container.querySelector('button[aria-label="Read translation aloud"]'), null)
  } finally {
    render(null, container)
    await flush(15)
    await dom.restore()
    chromeEnv.restore()
  }
})
