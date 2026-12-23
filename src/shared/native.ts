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
const preservedErrors = new Set(['download', 'empty', 'markers'])

function nativeApi(): Api | undefined {
  const api = (globalThis as typeof globalThis & { Translator?: Partial<Api> }).Translator
  if (
    (typeof api === 'object' || typeof api === 'function') &&
    api !== null &&
    typeof api.availability === 'function' &&
    typeof api.create === 'function'
  ) {
    return api as Api
  }
  return undefined
}

function destroyInstance(entry: Promise<TranslatorInstance>) {
  entry.then((instance) => instance.destroy?.()).catch(() => {})
}

function evict(key: string, entry: Promise<TranslatorInstance>) {
  if (active.get(key) !== entry) return
  active.delete(key)
  destroyInstance(entry)
}

export function supportsNative() {
  return Boolean(nativeApi())
}
export async function localTranslate(
  s: Settings,
  text: string,
  source: Source,
  target: Lang,
  hint?: string,
) {
  const api = nativeApi()
  if (!api) throw new Error('native')
  const src = source === 'auto' ? await identify(text, hint) : source
  if (src === target) return text
  const name = (lang: Lang) => (lang === 'zh-CN' ? 'zh' : lang === 'zh-TW' ? 'zh-Hant' : lang)
  const key = src + ':' + target
  const config = { sourceLanguage: name(src), targetLanguage: name(target) }
  let entry = active.get(key)
  if (!entry) {
    const ready = (async () => {
      const status = await api.availability(config)
      if (status === 'unavailable') throw new Error('native')
      if (status === 'downloadable' && !navigator.userActivation?.isActive) throw new Error('download')
      return api.create(config)
    })()
    entry = ready
    active.set(key, ready)
    ready.catch(() => evict(key, ready))
  }
  const current = entry
  try {
    const translator = await current
    return await translateText(
      text,
      async (input) => {
        try {
          return await translator.translate(input)
        } catch (err) {
          evict(key, current)
          throw err
        }
      },
      s.glossary,
      target,
      3200,
      s.enhance ? { source: src } : undefined,
    )
  } catch (e) {
    if (e instanceof Error && preservedErrors.has(e.message)) throw e
    throw new Error('native')
  }
}
export function releaseTranslators() {
  for (const promise of active.values()) destroyInstance(promise)
  active.clear()
}
