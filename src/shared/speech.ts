import { identify, languages, normalizeLang, type Lang, type Source } from './languages'
import type { Settings } from './settings'

export type SpeechPlaybackState = 'idle' | 'playing' | 'paused'

export type SpeechState = {
  activeId: string | null
  state: SpeechPlaybackState
}

export type SpeechPreferences = Pick<Settings, 'speechRate' | 'speechPitch' | 'speechVoices'>

export type SpeakOptions = {
  id: string
  text: string
  lang?: Lang
  source?: Source
  detected?: Lang
  hint?: string
  settings?: Partial<SpeechPreferences>
}

const SAMPLE_PHRASES: Partial<Record<Lang, string>> = {
  'zh-CN': '语言是一扇窗，带我们看见更广阔的世界。',
  'zh-TW': '語言是一扇窗，帶我們看見更廣闊的世界。',
  en: 'A language is a window on the world.',
  ja: '言葉は世界を見るための窓です。',
  ko: '언어는 세상을 바라보는 창입니다.',
  es: 'Un idioma es una ventana al mundo.',
  fr: 'Une langue est une fenêtre sur le monde.',
  de: 'Eine Sprache ist ein Fenster zur Welt.',
  ru: 'Язык — это окно в мир.',
  pt: 'Um idioma é uma janela para o mundo.',
  it: 'Una lingua è una finestra sul mondo.',
  ar: 'اللغة نافذة على العالم.',
  vi: 'Ngôn ngữ là một cánh cửa nhìn ra thế giới.',
  th: 'ภาษาคือหน้าต่างสู่โลกกว้าง',
  hi: 'भाषा दुनिया को देखने की एक खिड़की है।',
}

export function samplePhrase(lang: Lang): string {
  return SAMPLE_PHRASES[lang] ?? `${languages[lang]} — Open Translate`
}

function getSynthesis(): SpeechSynthesis | undefined {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return undefined
  return window.speechSynthesis
}

export function speechAvailable(): boolean {
  return Boolean(getSynthesis()) && typeof SpeechSynthesisUtterance === 'function'
}

export function listVoices(): SpeechSynthesisVoice[] {
  const synth = getSynthesis()
  if (!synth || typeof synth.getVoices !== 'function') return []
  try {
    return synth.getVoices() ?? []
  } catch {
    return []
  }
}

export function subscribeVoices(listener: () => void): () => void {
  const synth = getSynthesis()
  if (!synth) return () => {}
  if (typeof synth.addEventListener === 'function') {
    synth.addEventListener('voiceschanged', listener)
    return () => {
      try {
        synth.removeEventListener('voiceschanged', listener)
      } catch {
        /* Ignore cleanup errors in restricted environments. */
      }
    }
  }
  const prev = synth.onvoiceschanged
  const wrapped: NonNullable<SpeechSynthesis['onvoiceschanged']> = function (ev) {
    if (typeof prev === 'function') prev.call(this, ev)
    listener()
  }
  synth.onvoiceschanged = wrapped
  return () => {
    if (synth.onvoiceschanged === wrapped) synth.onvoiceschanged = prev ?? null
  }
}

export function voicesForLang(
  voices: readonly SpeechSynthesisVoice[],
  lang: Lang,
): SpeechSynthesisVoice[] {
  const targetLower = lang.toLowerCase()
  const matched = voices.filter((voice) => normalizeLang(voice.lang) === lang)
  return matched.sort((a, b) => {
    const aExact = a.lang.toLowerCase().replaceAll('_', '-') === targetLower ? 1 : 0
    const bExact = b.lang.toLowerCase().replaceAll('_', '-') === targetLower ? 1 : 0
    if (aExact !== bExact) return bExact - aExact
    const aDefault = a.default ? 1 : 0
    const bDefault = b.default ? 1 : 0
    if (aDefault !== bDefault) return bDefault - aDefault
    const aLocal = a.localService ? 1 : 0
    const bLocal = b.localService ? 1 : 0
    if (aLocal !== bLocal) return bLocal - aLocal
    return a.name.localeCompare(b.name)
  })
}

export function selectVoice(
  voices: readonly SpeechSynthesisVoice[],
  lang: string,
  speechVoices?: Partial<Record<Lang, string>>,
): SpeechSynthesisVoice | undefined {
  const key = normalizeLang(lang)
  const preferred = key ? speechVoices?.[key] : undefined
  if (!preferred) return undefined
  return voices.find((v) => v.voiceURI === preferred) ?? voices.find((v) => v.name === preferred)
}

export async function resolveSpeechLang(
  text: string,
  source?: Source,
  detected?: Lang,
  hint?: string,
): Promise<Lang> {
  if (source && source !== 'auto') return source
  if (detected) return detected
  return identify(text.slice(0, 1800), hint)
}

function clampRateOrPitch(value: number | undefined, fallback = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(0.5, Math.min(2, value))
}

let currentState: SpeechState = { activeId: null, state: 'idle' }
let activeGeneration = 0
const listeners = new Set<(state: SpeechState) => void>()

function emit(next: SpeechState) {
  if (currentState.activeId === next.activeId && currentState.state === next.state) return
  currentState = next
  for (const listener of [...listeners]) {
    try {
      listener(currentState)
    } catch {
      /* Isolate subscriber errors. */
    }
  }
}

export function getSpeechState(): SpeechState {
  return currentState
}

export function subscribeSpeech(listener: (state: SpeechState) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function startUtterance(
  synth: SpeechSynthesis,
  gen: number,
  id: string,
  text: string,
  lang: Lang,
  settings?: Partial<SpeechPreferences>,
): boolean {
  if (gen !== activeGeneration) return false
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = lang
  utterance.rate = clampRateOrPitch(settings?.speechRate, 1)
  utterance.pitch = clampRateOrPitch(settings?.speechPitch, 1)
  const voice = selectVoice(listVoices(), lang, settings?.speechVoices)
  if (voice) utterance.voice = voice

  utterance.onstart = () => {
    if (gen === activeGeneration) emit({ activeId: id, state: 'playing' })
  }
  utterance.onpause = () => {
    if (gen === activeGeneration) emit({ activeId: id, state: 'paused' })
  }
  utterance.onresume = () => {
    if (gen === activeGeneration) emit({ activeId: id, state: 'playing' })
  }
  utterance.onend = () => {
    if (gen === activeGeneration) emit({ activeId: null, state: 'idle' })
  }
  utterance.onerror = () => {
    if (gen === activeGeneration) emit({ activeId: null, state: 'idle' })
  }

  emit({ activeId: id, state: 'playing' })
  try {
    synth.speak(utterance)
    return true
  } catch {
    if (gen === activeGeneration) emit({ activeId: null, state: 'idle' })
    return false
  }
}

export async function speak(options: SpeakOptions): Promise<boolean> {
  const text = options.text.trim()
  const synth = getSynthesis()
  if (!text || !synth || typeof SpeechSynthesisUtterance !== 'function') return false

  const gen = ++activeGeneration
  try {
    synth.cancel()
  } catch {
    /* Ignore cancel errors before starting a new utterance. */
  }

  // Synchronous fast path when language is already known, preserving user gesture activation.
  const knownLang =
    options.lang ?? (options.source && options.source !== 'auto' ? options.source : options.detected)
  if (knownLang) {
    return startUtterance(synth, gen, options.id, text, knownLang, options.settings)
  }

  const resolved = await resolveSpeechLang(text, options.source, options.detected, options.hint)
  return startUtterance(synth, gen, options.id, text, resolved, options.settings)
}

export function pauseSpeech(id?: string): void {
  if (currentState.state !== 'playing') return
  if (id && currentState.activeId !== id) return
  const synth = getSynthesis()
  if (!synth) return
  try {
    synth.pause?.()
  } catch {
    /* Some browsers do not support pause reliably; stop remains available. */
  }
  emit({ activeId: currentState.activeId, state: 'paused' })
}

export function resumeSpeech(id?: string): void {
  if (currentState.state !== 'paused') return
  if (id && currentState.activeId !== id) return
  const synth = getSynthesis()
  if (!synth) return
  try {
    synth.resume?.()
  } catch {
    /* Ignore resume errors. */
  }
  emit({ activeId: currentState.activeId, state: 'playing' })
}

export function stopSpeech(id?: string): void {
  if (id && currentState.activeId !== id) return
  activeGeneration++
  const synth = getSynthesis()
  try {
    synth?.cancel?.()
  } catch {
    /* Ignore cancel errors. */
  }
  emit({ activeId: null, state: 'idle' })
}
