export interface SpeechWorkerAsset {
  url: string
  size: number
  sha256: string
}

const cacheName = 'open-translate-speech-v1'
const downloadTimeout = 45000

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function verifyBytes(bytes: Uint8Array<ArrayBuffer>, asset: SpeechWorkerAsset) {
  if (bytes.byteLength !== asset.size) return false
  return (await sha256Hex(bytes)) === asset.sha256
}

async function decompressGzip(bytes: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).text()
}

function downloadAsset(asset: SpeechWorkerAsset): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    let finished = false
    let handle: ReturnType<typeof GM_xmlhttpRequest> | undefined
    function done(error?: unknown, bytes?: Uint8Array<ArrayBuffer>) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(bytes!)
    }
    const timer = setTimeout(() => {
      done(new Error('speechWorker'))
      handle?.abort?.()
    }, downloadTimeout)
    try {
      handle = GM_xmlhttpRequest({
        url: asset.url,
        method: 'GET',
        responseType: 'arraybuffer',
        anonymous: true,
        redirect: 'error',
        timeout: downloadTimeout,
        onload(response) {
          if (finished) return
          try {
            if (response.finalUrl && new URL(response.finalUrl).href !== asset.url)
              throw new Error('speechWorker')
            if (response.status !== 200) throw new Error('speechWorker')
            const payload = response.response
            if (!(payload instanceof ArrayBuffer)) throw new Error('speechWorker')
            done(undefined, new Uint8Array(payload))
          } catch {
            done(new Error('speechWorker'))
          }
        },
        onerror: () => done(new Error('speechWorker')),
        ontimeout: () => done(new Error('speechWorker')),
        onabort: () => done(new Error('speechWorker')),
      })
    } catch {
      done(new Error('speechWorker'))
    }
  })
}

let inflight: Promise<string> | undefined

async function resolveSpeechWorker(asset: SpeechWorkerAsset): Promise<string> {
  let cache: Cache | undefined
  if (typeof caches !== 'undefined') {
    try {
      cache = await caches.open(cacheName)
    } catch {
      /* A disabled cache falls back to verified network loading. */
    }
  }
  if (cache) {
    let stored: Response | undefined
    try {
      stored = await cache.match(asset.url)
    } catch {
      stored = undefined
    }
    if (stored) {
      let cached: Uint8Array<ArrayBuffer> | undefined
      try {
        cached = new Uint8Array(await stored.arrayBuffer())
      } catch {
        cached = undefined
      }
      if (cached && (await verifyBytes(cached, asset))) return decompressGzip(cached)
      // CacheStorage belongs to the site. Discard any tampered or mismatched entry.
      await cache.delete(asset.url).catch(() => {})
      throw new Error('speechWorker')
    }
  }
  const downloaded = await downloadAsset(asset)
  if (!(await verifyBytes(downloaded, asset))) throw new Error('speechWorker')
  if (cache) {
    await cache
      .put(asset.url, new Response(downloaded, { headers: { 'content-type': 'application/gzip' } }))
      .catch(() => {})
  }
  return decompressGzip(downloaded)
}

export function loadSpeechWorker(asset: SpeechWorkerAsset = __OT_SPEECH_WORKER__): Promise<string> {
  if (!inflight) {
    inflight = resolveSpeechWorker(asset).finally(() => {
      inflight = undefined
    })
  }
  return inflight
}
