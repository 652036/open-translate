import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'

const VOSK_SHA256 = '7ba6b482f49ff3d49290b85f4ca13d5c6a5787b237cac1c6d15129668d36f529'
const voskSliceCache = new Map()

// Extract only the local WASM engine from the pinned Apache-2.0 package.
// The vendor's network loader, worker protocol and IDB cache are not used.
async function loadVoskSlice(root = '.') {
  const voskPath = join(root, 'node_modules/vosk-browser/dist/vosk.js')
  if (voskSliceCache.has(voskPath)) return voskSliceCache.get(voskPath)
  const source = await readFile(voskPath, 'utf8')
  const payload = source.match(/WorkerFactory = createBase64WorkerFactory\('([a-zA-Z0-9+/=]+)'/)?.[1]
  assert.ok(payload)
  const bytes = Buffer.from(payload, 'base64')
  assert.equal(createHash('sha256').update(bytes).digest('hex'), VOSK_SHA256)
  const original = bytes.toString('utf8')
  const start = original.indexOf('var voskWasm = {exports: {}};')
  const end = original.indexOf('var ClientMessage;')
  assert.ok(start > 0 && end > start)
  const slice = original.slice(start, end)
  voskSliceCache.set(voskPath, slice)
  return slice
}

export async function buildSpeechWorker({ root = '.' } = {}) {
  const [slice, bindings, worker] = await Promise.all([
    loadVoskSlice(root),
    readFile(join(root, 'src/content/speech-bindings.js'), 'utf8'),
    readFile(join(root, 'src/content/speech-worker.js'), 'utf8'),
  ])
  const loader = slice
    // The WASM bytes are already here. The generic Emscripten path tries
    // fetch(data:...), which is also blocked by many sites' connect-src policy.
    .replace(
      /function getBinaryPromise\(\)\{.*?(?=function createWasm\(\))/,
      'function getBinaryPromise(){return Promise.resolve(getBinary(wasmBinaryFile))}',
    )
    .replace(
      /function instantiateAsync\(\)\{.*?(?=if\(Module\["instantiateWasm"\]\))/,
      'function instantiateAsync(){return instantiateArrayBuffer(receiveInstantiationResult)}',
    )
    // Keep the function wrapper static under MV3 and strict page policies.
    .replace(
      /function createNamedFunction\(name,body\)\{.*?\(body\)\}/,
      'function createNamedFunction(name,body){return function(){return body.apply(this,arguments)}}',
    )
    .replace(
      /function craftInvokerFunction\(.*?(?=function heap32VectorToArray\()/,
      () => '\n' + bindings + '\n',
    )
    .replace(/function __emval_get_method_caller\(argCount,.*?(?=function __emval_incref\()/, '')
  assert.doesNotMatch(loader, /new Function\(|new_\(Function,|\beval\(|fetch\(wasmBinaryFile/)
  assert.match(loader, /wasmBinaryFile="data:application\/octet-stream;base64,AGFzbQ/)
  return loader + '\n' + worker
}

export async function buildSpeechBundle(options = {}) {
  const worker = await buildSpeechWorker(options)
  return gzipSync(worker, { level: 9 }).toString('base64')
}

export async function buildAudioWorklet({ root = '.' } = {}) {
  return readFile(join(root, 'src/content/speech-worklet.js'), 'utf8')
}
