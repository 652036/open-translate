import { identify, type Lang, type Source } from './languages'
import { translateText } from './text'
import type { Settings } from './settings'

type TranslatorInstance = { translate: (text: string) => Promise<string>; destroy?: () => void }
type Options = { sourceLanguage: string; targetLanguage: string }
type Api = {
  availability: (o: Options) => Promise<string>
  create: (o: Options) => Promise<TranslatorInstance>
}
type CacheEntry = {
  key: string
  promise: Promise<TranslatorInstance>
  instance?: TranslatorInstance
  inFlight: number
  evicted: boolean
  destroyed: boolean
  idleTimer?: ReturnType<typeof setTimeout>
}

export const NATIVE_IDLE_MS = 5 * 60_000

const active = new Map<string, CacheEntry>()
const preservedErrors = new Set(['download', 'empty', 'markers', 'cancelled'])

function abortError() {
  return new Error('cancelled')
}

function isAbortError(err: unknown) {
  return err instanceof Error && (err.message === 'cancelled' || err.name === 'AbortError')
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError()
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    promise.catch(() => {})
    return Promise.reject(abortError())
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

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

function clearIdleTimer(entry: CacheEntry) {
  if (entry.idleTimer !== undefined) {
    clearTimeout(entry.idleTimer)
    entry.idleTimer = undefined
  }
}

function destroyEntry(entry: CacheEntry) {
  if (entry.destroyed) return
  clearIdleTimer(entry)
  if (!entry.instance) return
  entry.destroyed = true
  try {
    entry.instance.destroy?.()
  } catch {
    /* Ignore destroy errors from browser translator instances. */
  }
}

function scheduleIdle(entry: CacheEntry) {
  clearIdleTimer(entry)
  if (entry.evicted || entry.inFlight > 0 || active.get(entry.key) !== entry) return
  const timer = setTimeout(() => {
    entry.idleTimer = undefined
    if (entry.inFlight === 0) evict(entry.key, entry)
  }, NATIVE_IDLE_MS)
  if (
    typeof timer === 'object' &&
    timer !== null &&
    'unref' in timer &&
    typeof timer.unref === 'function'
  ) {
    timer.unref()
  }
  entry.idleTimer = timer
}

function acquire(entry: CacheEntry) {
  clearIdleTimer(entry)
  entry.inFlight++
}

function release(entry: CacheEntry) {
  entry.inFlight = Math.max(0, entry.inFlight - 1)
  if (entry.inFlight === 0) {
    if (entry.evicted) destroyEntry(entry)
    else if (entry.instance && active.get(entry.key) === entry) scheduleIdle(entry)
  }
}

function evict(key: string, entry: CacheEntry) {
  clearIdleTimer(entry)
  entry.evicted = true
  if (active.get(key) === entry) active.delete(key)
  if (entry.inFlight === 0) destroyEntry(entry)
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
  signal?: AbortSignal,
) {
  throwIfAborted(signal)
  const api = nativeApi()
  if (!api) throw new Error('native')
  const src = source === 'auto' ? await raceAbort(Promise.resolve(identify(text, hint)), signal) : source
  throwIfAborted(signal)
  if (src === target) return text
  const name = (lang: Lang) => (lang === 'zh-CN' ? 'zh' : lang === 'zh-TW' ? 'zh-Hant' : lang)
  const key = src + ':' + target
  const config = { sourceLanguage: name(src), targetLanguage: name(target) }
  let entry = active.get(key)
  if (!entry) {
    throwIfAborted(signal)
    const created: CacheEntry = {
      key,
      promise: undefined as unknown as Promise<TranslatorInstance>,
      inFlight: 0,
      evicted: false,
      destroyed: false,
    }
    acquire(created)
    created.promise = (async () => {
      const status = await api.availability(config)
      if (status === 'unavailable') throw new Error('native')
      if (status === 'downloadable' && !navigator.userActivation?.isActive) throw new Error('download')
      if (created.inFlight === 0) {
        evict(key, created)
        throw abortError()
      }
      const instance = await api.create(config)
      created.instance = instance
      return instance
    })()
    active.set(key, created)
    created.promise.then(
      () => {
        if (created.evicted && created.inFlight === 0) destroyEntry(created)
        else if (!created.evicted && created.inFlight === 0 && active.get(key) === created) {
          scheduleIdle(created)
        }
      },
      () => {
        evict(key, created)
      },
    )
    entry = created
  } else {
    throwIfAborted(signal)
    acquire(entry)
  }
  const current = entry
  let released = false
  const releaseOnce = () => {
    if (released) return
    released = true
    release(current)
  }
  try {
    const translator = await raceAbort(current.promise, signal)
    throwIfAborted(signal)
    return await translateText(
      text,
      async (input) => {
        throwIfAborted(signal)
        acquire(current)
        // Keep the instance alive until the browser settles, even when the caller
        // has already cancelled. A synchronous failure must release it as well.
        const tracked = (async () => {
          try {
            return await translator.translate(input)
          } catch (err) {
            if (!isAbortError(err)) evict(key, current)
            throw err
          } finally {
            release(current)
          }
        })()
        return await raceAbort(tracked, signal)
      },
      s.glossary,
      target,
      3200,
      s.enhance ? { source: src } : undefined,
      undefined,
      signal,
      s.glossarySets,
    )
  } catch (e) {
    if (signal?.aborted || isAbortError(e)) throw abortError()
    if (e instanceof Error && preservedErrors.has(e.message)) throw e
    throw new Error('native')
  } finally {
    releaseOnce()
  }
}
export function releaseTranslators() {
  const entries = [...active.values()]
  active.clear()
  for (const entry of entries) evict(entry.key, entry)
}
