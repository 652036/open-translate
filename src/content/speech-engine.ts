// Only public, hash-pinned acoustic model data is fetched. The worker and WASM
// are compiled into the release. No external code or transcripts are loaded.
import { rpc } from '../shared/messages'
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
const address = 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz'
const size = 41184862
const sha256 = 'f0b24bb92a48ca575b6a96500d6b543f0f079c573dfe85bbe16001fc0404e1d8'
async function verified(response: Response, signal: AbortSignal, progress?: (value: number) => void) {
  const length = response.headers.get('content-length')
  if (!response.ok || !response.body || (length && Number(length) !== size))
    throw new Error('speechModel')
  const bytes = new Uint8Array(size)
  const reader = response.body.getReader()
  let offset = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.byteLength > size) throw new Error('speechModel')
      bytes.set(value, offset)
      offset += value.byteLength
      progress?.(Math.floor((offset * 100) / size))
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
  if (offset !== size) throw new Error('speechModel')
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  if (hash !== sha256) throw new Error('speechModel')
  return bytes.buffer
}

export async function englishModel(signal: AbortSignal, progress: (n: number) => void) {
  // Cache storage belongs to the site. Always check it like untrusted input,
  // and never put audio, the current URL or recognised speech in it.
  let cache: Cache | undefined
  try {
    cache = await caches.open('open-translate-speech-v1')
    const stored = await cache.match(address)
    if (stored) return await verified(stored, signal)
  } catch {
    /* A disabled cache or stale entry is a cache miss. */
  }
  signal.throwIfAborted()
  progress(0)
  const timeout = AbortSignal.timeout(180000)
  const response = await fetch(address, {
    signal: AbortSignal.any([signal, timeout]),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    cache: 'no-store',
  })
  const data = await verified(response, signal, progress)
  signal.throwIfAborted()
  if (cache) await cache.put(address, new Response(data)).catch(() => {})
  return data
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
