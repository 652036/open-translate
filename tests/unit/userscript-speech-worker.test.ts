import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { gunzipSync, gzipSync } from 'node:zlib'
import { loadSpeechWorker, type SpeechWorkerAsset } from '../../src/userscript/speech-worker'

const workerPath = 'userscript/open-translate-speech-worker.js.gz'
const scriptPath = 'userscript/open-translate.user.js'
const metaPath = 'userscript/open-translate.meta.js'
const expectedUrl =
  'https://raw.githubusercontent.com/652036/open-translate/refs/heads/main/' + workerPath

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function createFakeCaches(initial?: Map<string, Uint8Array>) {
  const entries = new Map<string, Uint8Array>(initial)
  const deleted: string[] = []
  const puts: string[] = []
  const cache = {
    async match(key: string) {
      const data = entries.get(key)
      return data ? new Response(toArrayBuffer(data)) : undefined
    },
    async put(key: string, response: Response) {
      puts.push(key)
      entries.set(key, new Uint8Array(await response.arrayBuffer()))
    },
    async delete(key: string) {
      deleted.push(key)
      return entries.delete(key)
    },
  }
  const cacheStorage = {
    async open() {
      return cache
    },
  }
  return { cacheStorage, entries, deleted, puts }
}

function makeAsset(source: string): { asset: SpeechWorkerAsset; gzipped: Buffer } {
  const gzipped = gzipSync(source, { level: 9 })
  const sha256 = createHash('sha256').update(gzipped).digest('hex')
  return {
    asset: { url: expectedUrl, size: gzipped.byteLength, sha256 },
    gzipped,
  }
}

async function withGlobals<T>(
  overrides: {
    caches?: unknown
    GM_xmlhttpRequest?: unknown
  },
  fn: () => Promise<T>,
) {
  const g = globalThis as Record<string, unknown>
  const prevCaches = g.caches
  const prevGm = g.GM_xmlhttpRequest
  const hadCaches = 'caches' in g
  const hadGm = 'GM_xmlhttpRequest' in g
  if ('caches' in overrides) {
    if (overrides.caches === undefined) delete g.caches
    else g.caches = overrides.caches
  }
  if ('GM_xmlhttpRequest' in overrides) {
    if (overrides.GM_xmlhttpRequest === undefined) delete g.GM_xmlhttpRequest
    else g.GM_xmlhttpRequest = overrides.GM_xmlhttpRequest
  }
  try {
    return await fn()
  } finally {
    if (hadCaches) g.caches = prevCaches
    else delete g.caches
    if (hadGm) g.GM_xmlhttpRequest = prevGm
    else delete g.GM_xmlhttpRequest
  }
}

test('userscript build emits a separate SHA-256-pinned speech worker and stays under 750 KB', async () => {
  const [script, meta, workerGzip] = await Promise.all([
    readFile(scriptPath, 'utf8'),
    readFile(metaPath, 'utf8'),
    readFile(workerPath),
  ])
  assert.ok(Buffer.byteLength(script) < 750000, 'userscript must remain under 750,000 bytes')
  assert.ok(script.startsWith(meta))
  assert.doesNotMatch(script, /@connect\s+\*|@require\s+https?:|\/\/\s*@grant\s+unsafeWindow/)
  assert.match(meta, /@connect\s+raw\.githubusercontent\.com\n/)
  assert.match(
    meta,
    /@updateURL\s+https:\/\/github\.com\/652036\/open-translate\/raw\/refs\/heads\/main\/userscript\/open-translate\.meta\.js/,
  )
  assert.match(
    meta,
    /@downloadURL\s+https:\/\/github\.com\/652036\/open-translate\/raw\/refs\/heads\/main\/userscript\/open-translate\.user\.js/,
  )
  const sha256 = createHash('sha256').update(workerGzip).digest('hex')
  assert.ok(script.includes(expectedUrl), 'userscript must pin the worker URL')
  assert.ok(script.includes(sha256), 'userscript must pin the worker SHA-256 digest')
  assert.ok(script.includes(String(workerGzip.byteLength)), 'userscript must pin the worker byte length')
  const decompressed = gunzipSync(workerGzip).toString('utf8')
  assert.match(decompressed, /var voskWasm = \{exports: \{\}\};/)
  assert.doesNotMatch(script, /H4sIAAAAAAAA/)
})

test('loadSpeechWorker downloads, verifies, caches, and reuses verified cache with zero network calls', async () => {
  const workerSource = 'self.onmessage = () => postMessage({ boot: true });'
  const { asset, gzipped } = makeAsset(workerSource)
  const fake = createFakeCaches()
  const requests: Record<string, unknown>[] = []
  await withGlobals(
    {
      caches: fake.cacheStorage,
      GM_xmlhttpRequest(options: Record<string, unknown> & { onload: (r: unknown) => void }) {
        requests.push(options)
        options.onload({
          status: 200,
          responseText: '',
          response: toArrayBuffer(gzipped),
          finalUrl: asset.url,
        })
        return { abort() {} }
      },
    },
    async () => {
      const first = await loadSpeechWorker(asset)
      assert.equal(first, workerSource)
      assert.equal(requests.length, 1)
      assert.equal(requests[0].url, asset.url)
      assert.equal(requests[0].method, 'GET')
      assert.equal(requests[0].responseType, 'arraybuffer')
      assert.equal(requests[0].anonymous, true)
      assert.equal(requests[0].redirect, 'error')
      assert.deepEqual(fake.puts, [asset.url])

      // Second session must reuse the verified cache with zero network requests.
      const second = await loadSpeechWorker(asset)
      assert.equal(second, workerSource)
      assert.equal(requests.length, 1)
    },
  )
})

test('loadSpeechWorker rejects and discards corrupted cache entries, allowing a clean retry', async () => {
  const workerSource = 'self.postMessage({ boot: true });'
  const { asset, gzipped } = makeAsset(workerSource)
  const tampered = Buffer.from(gzipped)
  tampered[tampered.length - 1] ^= 0xff
  const fake = createFakeCaches(new Map([[asset.url, tampered]]))
  let networkCalls = 0
  await withGlobals(
    {
      caches: fake.cacheStorage,
      GM_xmlhttpRequest(options: { onload: (r: unknown) => void }) {
        networkCalls++
        options.onload({
          status: 200,
          responseText: '',
          response: toArrayBuffer(gzipped),
          finalUrl: asset.url,
        })
        return { abort() {} }
      },
    },
    async () => {
      await assert.rejects(() => loadSpeechWorker(asset), { message: 'speechWorker' })
      assert.equal(networkCalls, 0)
      assert.deepEqual(fake.deleted, [asset.url])
      assert.equal(fake.entries.has(asset.url), false)

      // Retry after invalid entry is discarded fetches fresh verified bytes.
      const recovered = await loadSpeechWorker(asset)
      assert.equal(recovered, workerSource)
      assert.equal(networkCalls, 1)
      assert.equal(fake.entries.has(asset.url), true)
    },
  )
})

test('loadSpeechWorker rejects tampered network responses, redirects, HTTP errors, and offline failures without caching', async () => {
  const workerSource = 'self.postMessage({ ready: true });'
  const { asset, gzipped } = makeAsset(workerSource)
  const wrongByte = Buffer.from(gzipped)
  wrongByte[0] ^= 0x01
  const wrongSize = Buffer.concat([gzipped, Buffer.from([0])])
  const cases: Array<(opts: Record<string, (...args: unknown[]) => void>) => void> = [
    (opts) =>
      opts.onload({
        status: 200,
        responseText: '',
        response: toArrayBuffer(wrongByte),
        finalUrl: asset.url,
      }),
    (opts) =>
      opts.onload({
        status: 200,
        responseText: '',
        response: toArrayBuffer(wrongSize),
        finalUrl: asset.url,
      }),
    (opts) =>
      opts.onload({
        status: 200,
        responseText: '',
        response: toArrayBuffer(gzipped),
        finalUrl: 'https://evil.example/worker.js.gz',
      }),
    (opts) =>
      opts.onload({
        status: 404,
        responseText: '',
        response: toArrayBuffer(gzipped),
        finalUrl: asset.url,
      }),
    (opts) =>
      opts.onload({
        status: 200,
        responseText: 'not binary',
        response: 'not binary',
        finalUrl: asset.url,
      }),
    (opts) => opts.onerror(),
    (opts) => opts.ontimeout(),
    (opts) => opts.onabort(),
  ]
  for (const respond of cases) {
    const fake = createFakeCaches()
    await withGlobals(
      {
        caches: fake.cacheStorage,
        GM_xmlhttpRequest(options: Record<string, (...args: unknown[]) => void>) {
          respond(options)
          return { abort() {} }
        },
      },
      async () => {
        await assert.rejects(() => loadSpeechWorker(asset), { message: 'speechWorker' })
        assert.equal(fake.puts.length, 0)
        assert.equal(fake.entries.size, 0)
      },
    )
  }
})

test('loadSpeechWorker still works when CacheStorage is unavailable', async () => {
  const workerSource = 'self.postMessage({ boot: true });'
  const { asset, gzipped } = makeAsset(workerSource)
  await withGlobals(
    {
      caches: {
        async open() {
          throw new Error('SecurityError')
        },
      },
      GM_xmlhttpRequest(options: { onload: (r: unknown) => void }) {
        options.onload({
          status: 200,
          responseText: '',
          response: toArrayBuffer(gzipped),
          finalUrl: asset.url,
        })
        return { abort() {} }
      },
    },
    async () => {
      assert.equal(await loadSpeechWorker(asset), workerSource)
    },
  )
})
