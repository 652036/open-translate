import {
  bytesToBase64,
  speechModelFor,
  verifyModelResponse,
  type SpeechLang,
  type SpeechModel,
} from '../shared/speech'

const cacheName = 'open-translate-speech-v1'
const chunkSize = 786432 // 768 KiB (multiple of 3 for clean base64 chunking)

type Inflight = {
  promise: Promise<ArrayBuffer>
  listeners: Set<(percent: number) => void>
}

const inflight = new Map<SpeechLang, Inflight>()

async function fetchVerifiedModel(
  model: SpeechModel,
  onProgress: (percent: number) => void,
): Promise<ArrayBuffer> {
  let cache: Cache | undefined
  try {
    cache = await caches.open(cacheName)
    const stored = await cache.match(model.url)
    if (stored) {
      return await verifyModelResponse(stored, model, new AbortController().signal)
    }
  } catch {
    /* A disabled cache or corrupted entry is a cache miss. */
  }
  const existing = inflight.get(model.lang)
  if (existing) {
    existing.listeners.add(onProgress)
    try {
      return await existing.promise
    } finally {
      existing.listeners.delete(onProgress)
    }
  }
  const listeners = new Set<(percent: number) => void>([onProgress])
  const notify = (percent: number) => {
    for (const listener of listeners) listener(percent)
  }
  const promise = (async () => {
    notify(0)
    const timeout = AbortSignal.timeout(180000)
    const response = await fetch(model.url, {
      signal: timeout,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
    })
    const data = await verifyModelResponse(response, model, timeout, notify)
    if (cache) await cache.put(model.url, new Response(data.slice(0))).catch(() => {})
    return data
  })()
  inflight.set(model.lang, { promise, listeners })
  try {
    return await promise
  } finally {
    inflight.delete(model.lang)
  }
}

export function streamSpeechModel(port: chrome.runtime.Port, authorize: () => Promise<boolean>) {
  let closed = false
  let started = false
  port.onDisconnect.addListener(() => {
    closed = true
  })
  const send = (message: unknown) => {
    if (closed) return false
    try {
      port.postMessage(message)
      return true
    } catch {
      closed = true
      return false
    }
  }
  port.onMessage.addListener((message: { lang?: string }) => {
    if (started || closed) return
    started = true
    void (async () => {
      try {
        if (!(await authorize())) {
          send({ type: 'error', code: 'invalid' })
          port.disconnect()
          return
        }
        const model = typeof message?.lang === 'string' ? speechModelFor(message.lang) : undefined
        if (!model) {
          send({ type: 'error', code: 'speechLanguage' })
          port.disconnect()
          return
        }
        let lastPercent = -1
        const buffer = await fetchVerifiedModel(model, (percent) => {
          if (percent !== lastPercent) {
            lastPercent = percent
            send({ type: 'progress', percent })
          }
        })
        if (closed) return
        const bytes = new Uint8Array(buffer)
        for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
          if (closed) return
          const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength))
          if (!send({ type: 'chunk', offset, data: bytesToBase64(slice) })) return
        }
        send({ type: 'done' })
      } catch {
        send({ type: 'error', code: 'speechModel' })
      } finally {
        if (!closed) {
          try {
            port.disconnect()
          } catch {
            /* Already disconnected. */
          }
        }
      }
    })()
  })
}
