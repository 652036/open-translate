import { identify, type Lang, type Source } from './languages'
import { translateText } from './text'
import type { Settings } from './settings'

type TranslatorInstance = { translate: (text: string) => Promise<string>; destroy?: () => void }
type Options = { sourceLanguage: string; targetLanguage: string }
type Api = {
  availability: (o: Options) => Promise<string>
  create: (o: Options) => Promise<TranslatorInstance>
}
const active = new Map<string, Promise<TranslatorInstance>>()
export function supportsNative() {
  return 'Translator' in globalThis
}
export async function localTranslate(
  s: Settings,
  text: string,
  source: Source,
  target: Lang,
  hint?: string,
) {
  const api = (globalThis as typeof globalThis & { Translator?: Api }).Translator
  if (!api) throw new Error('native')
  const src = source === 'auto' ? await identify(text, hint) : source
  if (src === target) return text
  const name = (lang: Lang) => (lang === 'zh-CN' ? 'zh' : lang === 'zh-TW' ? 'zh-Hant' : lang)
  const key = src + ':' + target
  const config = { sourceLanguage: name(src), targetLanguage: name(target) }
  if (!active.has(key)) {
    const ready = (async () => {
      const status = await api.availability(config)
      if (status === 'unavailable') throw new Error('native')
      if (status === 'downloadable' && !navigator.userActivation?.isActive) throw new Error('download')
      return api.create(config)
    })()
    active.set(key, ready)
    ready.catch(() => active.delete(key))
  }
  try {
    const translator = await active.get(key)!
    return await translateText(
      text,
      (input) => translator.translate(input),
      s.glossary,
      target,
      3200,
      s.enhance ? { source } : undefined,
    )
  } catch (e) {
    throw new Error(e instanceof Error && e.message === 'download' ? 'download' : 'native')
  }
}
export function releaseTranslators() {
  for (const promise of active.values()) promise.then((instance) => instance.destroy?.()).catch(() => {})
  active.clear()
}
