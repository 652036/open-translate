// Only public, hash-pinned acoustic model data is fetched. The worker and WASM
// are compiled into the release. No external code or transcripts are loaded.
import { rpc } from '../shared/messages'
import { isUserscript } from '../shared/platform'
import {
  base64ToBytes,
  speechModelFor,
  speechModelHost,
  verifyModelBytes,
  verifyModelResponse,
  type SpeechLang,
  type SpeechModel,
} from '../shared/speech'

export {
  speechModels,
  speechModelFor,
  speechLangCodes,
  resolveSpeechLang,
  modelSizeMB,
  type SpeechLang,
  type SpeechModel,
} from '../shared/speech'

declare const __OT_SPEECH__: string
declare const __OT_AUDIO_WORKLET__: string

// Only bundled code runs here. Some browsers and sites permit a standard
// audio graph but not worklet modules. Keep a main-thread fallback for them.
export async function prepareWorklet(context: AudioContext) {
  if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') return false
  const url = URL.createObjectURL(new Blob([__OT_AUDIO_WORKLET__], { type: 'application/javascript' }))
  try {
    await context.audioWorklet.addModule(url, { credentials: 'omit' })
    return true
  } catch {
    return false
  } finally {
    URL.revokeObjectURL(url)
  }
}

type PortMessage =
  | { type: 'progress'; percent: number }
  | { type: 'chunk'; offset: number; data: string }
  | { type: 'done' }
  | { type: 'error'; code?: string }

async function streamFromExtension(
  model: SpeechModel,
  signal: AbortSignal,
  progress: (n: number) => void,
): Promise<ArrayBuffer> {
  signal.throwIfAborted()
  const port = chrome.runtime.connect({ name: 'speech-model' })
  const bytes = new Uint8Array(model.size)
  let received = 0
  return new Promise<ArrayBuffer>((resolve, reject) => {
    let settled = false
    let verifying = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      try {
        port.disconnect()
      } catch {
        /* Already disconnected. */
      }
      fn()
    }
    const onAbort = () => finish(() => reject(signal.reason ?? new Error('cancelled')))
    signal.addEventListener('abort', onAbort, { once: true })
    port.onDisconnect.addListener(() => {
      if (!verifying) finish(() => reject(new Error('speechModel')))
    })
    port.onMessage.addListener((msg: PortMessage) => {
      if (settled) return
      if (msg.type === 'progress') {
        progress(msg.percent)
      } else if (msg.type === 'chunk') {
        try {
          const chunk = base64ToBytes(msg.data)
          if (msg.offset < 0 || msg.offset + chunk.byteLength > model.size) {
            finish(() => reject(new Error('speechModel')))
            return
          }
          bytes.set(chunk, msg.offset)
          received += chunk.byteLength
        } catch {
          finish(() => reject(new Error('speechModel')))
        }
      } else if (msg.type === 'done') {
        if (received !== model.size) {
          finish(() => reject(new Error('speechModel')))
          return
        }
        verifying = true
        verifyModelBytes(bytes, model).then(
          (buffer) => finish(() => resolve(buffer)),
          (err) => finish(() => reject(err)),
        )
      } else if (msg.type === 'error') {
        finish(() => reject(new Error(msg.code || 'speechModel')))
      }
    })
    port.postMessage({ lang: model.lang })
  })
}

async function fetchModelDirect(
  model: SpeechModel,
  signal: AbortSignal,
  progress: (n: number) => void,
): Promise<ArrayBuffer> {
  // Userscript fallback: cache storage belongs to the site. Always verify like
  // untrusted input, and never store audio, the current URL or transcripts.
  let cache: Cache | undefined
  try {
    cache = await caches.open('open-translate-speech-v1')
    const stored = await cache.match(model.url)
    if (stored) return await verifyModelResponse(stored, model, signal)
  } catch {
    /* A disabled cache or stale entry is a cache miss. */
  }
  signal.throwIfAborted()
  progress(0)
  const timeout = AbortSignal.timeout(180000)
  const origin = new URL(speechModelHost).origin
  let cspBlocked = false
  const onViolation = (event: SecurityPolicyViolationEvent) => {
    if (
      event.violatedDirective.startsWith('connect-src') &&
      (!event.blockedURI || event.blockedURI.startsWith(origin) || event.blockedURI === 'inline')
    )
      cspBlocked = true
  }
  document.addEventListener('securitypolicyviolation', onViolation)
  let response: Response
  try {
    response = await fetch(model.url, {
      signal: AbortSignal.any([signal, timeout]),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
    })
  } catch (err) {
    if (cspBlocked) throw new Error('speechCsp')
    throw err
  } finally {
    document.removeEventListener('securitypolicyviolation', onViolation)
  }
  const data = await verifyModelResponse(response, model, signal, progress)
  signal.throwIfAborted()
  if (cache) await cache.put(model.url, new Response(data.slice(0))).catch(() => {})
  return data
}

export async function speechModel(lang: SpeechLang, signal: AbortSignal, progress: (n: number) => void) {
  const model = speechModelFor(lang)
  if (!model) throw new Error('speechLanguage')
  if (!isUserscript && typeof chrome !== 'undefined' && typeof chrome.runtime?.connect === 'function') {
    return streamFromExtension(model, signal, progress)
  }
  return fetchModelDirect(model, signal, progress)
}

export function englishModel(signal: AbortSignal, progress: (n: number) => void) {
  return speechModel('en', signal, progress)
}

async function unpack(encoded: string) {
  const binary = atob(encoded)
  const data = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i)
  const content = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(content).blob()
}

export async function recognitionWorker(signal: AbortSignal) {
  // A userscript is self-contained. The extension can read its own bundled
  // worker lazily and keep the initial content script small on every site.
  const blob = __OT_SPEECH__ ? await unpack(__OT_SPEECH__) : await rpc('speechWorker')
  signal.throwIfAborted()
  const url = URL.createObjectURL(new Blob([blob], { type: 'application/javascript' }))
  try {
    const worker = new Worker(url, { name: 'Open Translate · Offline speech' })
    const release = () => {
      worker.terminate()
      URL.revokeObjectURL(url)
    }
    signal.addEventListener('abort', release, { once: true })
    return worker
  } catch (e) {
    URL.revokeObjectURL(url)
    throw e
  }
}
