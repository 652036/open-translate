import assert from 'node:assert/strict'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { defaults } from '../../src/shared/settings'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

const MODEL_SIZE = 41184862
const MODEL_SHA256 = 'f0b24bb92a48ca575b6a96500d6b543f0f079c573dfe85bbe16001fc0404e1d8'

function hexToBytes(hex: string) {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out.buffer
}

function makeModelResponse(size = MODEL_SIZE, contentLength: string | null = String(size)) {
  const bytes = new Uint8Array(size)
  const headers = new Headers()
  if (contentLength !== null) headers.set('content-length', contentLength)
  return new Response(bytes, { status: 200, headers })
}

test('speech-engine prepareWorklet, englishModel, and recognitionWorker cover success, cache, abort, and error paths', async () => {
  const chromeEnv = installChromeFake()
  const prevWorklet = Object.getOwnPropertyDescriptor(globalThis, '__OT_AUDIO_WORKLET__')
  const prevSpeech = Object.getOwnPropertyDescriptor(globalThis, '__OT_SPEECH__')
  const prevWorkletNode = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode')
  const prevWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
  const prevCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  const prevFetch = globalThis.fetch
  const origDigest = crypto.subtle.digest.bind(crypto.subtle)
  const origCreateURL = URL.createObjectURL
  const origRevokeURL = URL.revokeObjectURL

  try {
    const revoked: string[] = []
    URL.createObjectURL = () => 'blob:mock-speech-url'
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url)
    }

    Object.defineProperty(globalThis, '__OT_AUDIO_WORKLET__', {
      value: 'registerProcessor("open-translate-pcm", class {})',
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, '__OT_SPEECH__', {
      value: '',
      configurable: true,
      writable: true,
    })

    const { prepareWorklet, englishModel, recognitionWorker } =
      await import('../../src/content/speech-engine')

    // 1. prepareWorklet: missing AudioWorkletNode -> false
    delete (globalThis as Record<string, unknown>).AudioWorkletNode
    assert.equal(await prepareWorklet({} as AudioContext), false)

    // prepareWorklet: success & error
    Object.defineProperty(globalThis, 'AudioWorkletNode', {
      value: class FakeWorkletNode {},
      configurable: true,
      writable: true,
    })
    assert.equal(
      await prepareWorklet({
        audioWorklet: { async addModule() {} },
      } as unknown as AudioContext),
      true,
    )
    assert.equal(
      await prepareWorklet({
        audioWorklet: {
          async addModule() {
            throw new Error('blocked')
          },
        },
      } as unknown as AudioContext),
      false,
    )
    assert.ok(revoked.length >= 2)

    // 2. englishModel: cache miss -> fetch -> verified -> cache put -> cache hit
    const cacheStore = new Map<string, Response>()
    Object.defineProperty(globalThis, 'caches', {
      value: {
        async open() {
          return {
            async match(key: string) {
              return cacheStore.get(key)?.clone()
            },
            async put(key: string, res: Response) {
              cacheStore.set(key, res.clone())
            },
          }
        },
      },
      configurable: true,
      writable: true,
    })

    let digestResult = hexToBytes(MODEL_SHA256)
    crypto.subtle.digest = (async () => digestResult) as typeof crypto.subtle.digest

    let fetchCount = 0
    globalThis.fetch = (async () => {
      fetchCount++
      return makeModelResponse(MODEL_SIZE)
    }) as typeof fetch

    const percents: number[] = []
    const model = await englishModel(new AbortController().signal, (p) => percents.push(p))
    assert.equal(model.byteLength, MODEL_SIZE)
    assert.equal(fetchCount, 1)
    assert.ok(percents.includes(0) && percents.includes(100))

    // Second call hits cache without fetching
    const cached = await englishModel(new AbortController().signal, () => {})
    assert.equal(cached.byteLength, MODEL_SIZE)
    assert.equal(fetchCount, 1)

    // Cache miss + error paths: bad status, wrong content-length, truncated, oversized, bad hash
    cacheStore.clear()
    globalThis.fetch = (async () => new Response('nope', { status: 500 })) as typeof fetch
    await assert.rejects(() => englishModel(new AbortController().signal, () => {}), /speechModel/)

    globalThis.fetch = (async () => makeModelResponse(10, '10')) as typeof fetch
    await assert.rejects(() => englishModel(new AbortController().signal, () => {}), /speechModel/)

    globalThis.fetch = (async () => makeModelResponse(10, null)) as typeof fetch
    await assert.rejects(() => englishModel(new AbortController().signal, () => {}), /speechModel/)

    digestResult = hexToBytes('00'.repeat(32))
    globalThis.fetch = (async () => makeModelResponse(MODEL_SIZE)) as typeof fetch
    await assert.rejects(() => englishModel(new AbortController().signal, () => {}), /speechModel/)

    // 3. recognitionWorker: extension RPC path, abort termination, userscript gzip path, constructor throw
    chromeEnv.setRuntimeSendHandler((msg) => {
      if ((msg as { type: string }).type === 'speechWorker')
        return { ok: true, value: 'self.onmessage=()=>{}' }
      return { ok: true, value: true }
    })

    let terminated = 0
    let workerShouldThrow = false
    Object.defineProperty(globalThis, 'Worker', {
      value: class FakeWorker {
        constructor(public url: string) {
          if (workerShouldThrow) throw new Error('csp')
        }
        terminate() {
          terminated++
        }
      },
      configurable: true,
      writable: true,
    })

    const ac = new AbortController()
    const w1 = await recognitionWorker(ac.signal)
    assert.ok(w1)
    ac.abort()
    assert.equal(terminated, 1)

    // Userscript gzipped __OT_SPEECH__ path
    Object.defineProperty(globalThis, '__OT_SPEECH__', {
      value: gzipSync(Buffer.from('self.onmessage=()=>{}')).toString('base64'),
      configurable: true,
      writable: true,
    })
    const ac2 = new AbortController()
    const w2 = await recognitionWorker(ac2.signal)
    assert.ok(w2)
    ac2.abort()

    // Worker constructor throws -> revokes URL and rethrows
    workerShouldThrow = true
    await assert.rejects(() => recognitionWorker(new AbortController().signal), /csp/)
  } finally {
    crypto.subtle.digest = origDigest
    globalThis.fetch = prevFetch
    URL.createObjectURL = origCreateURL
    URL.revokeObjectURL = origRevokeURL
    if (prevWorklet) Object.defineProperty(globalThis, '__OT_AUDIO_WORKLET__', prevWorklet)
    else delete (globalThis as Record<string, unknown>).__OT_AUDIO_WORKLET__
    if (prevSpeech) Object.defineProperty(globalThis, '__OT_SPEECH__', prevSpeech)
    else delete (globalThis as Record<string, unknown>).__OT_SPEECH__
    if (prevWorkletNode) Object.defineProperty(globalThis, 'AudioWorkletNode', prevWorkletNode)
    else delete (globalThis as Record<string, unknown>).AudioWorkletNode
    if (prevWorker) Object.defineProperty(globalThis, 'Worker', prevWorker)
    else delete (globalThis as Record<string, unknown>).Worker
    if (prevCaches) Object.defineProperty(globalThis, 'caches', prevCaches)
    else delete (globalThis as Record<string, unknown>).caches
    chromeEnv.restore()
  }
})

test('Voice manages audio worklet, ScriptProcessor fallback, recognition phrases, translation, and lifecycle events', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/watch?v=1' })
  const chromeEnv = installChromeFake()
  const prevWorklet = Object.getOwnPropertyDescriptor(globalThis, '__OT_AUDIO_WORKLET__')
  const prevSpeech = Object.getOwnPropertyDescriptor(globalThis, '__OT_SPEECH__')
  const prevAudioCtx = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
  const prevWorkletNode = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode')
  const prevMediaStream = Object.getOwnPropertyDescriptor(globalThis, 'MediaStream')
  const prevWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
  const prevCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  const prevFetch = globalThis.fetch
  const origDigest = crypto.subtle.digest.bind(crypto.subtle)
  const origCreateURL = URL.createObjectURL
  const origRevokeURL = URL.revokeObjectURL

  try {
    URL.createObjectURL = () => 'blob:voice-mock'
    URL.revokeObjectURL = () => {}
    Object.defineProperty(globalThis, '__OT_AUDIO_WORKLET__', {
      value: '/* worklet */',
      configurable: true,
    })
    Object.defineProperty(globalThis, '__OT_SPEECH__', { value: '', configurable: true })
    crypto.subtle.digest = (async () => hexToBytes(MODEL_SHA256)) as typeof crypto.subtle.digest
    globalThis.fetch = (async () => makeModelResponse(MODEL_SIZE)) as typeof fetch
    Object.defineProperty(globalThis, 'caches', {
      value: {
        async open() {
          return { async match() {}, async put() {} }
        },
      },
      configurable: true,
    })

    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: { text?: string } }
      if (m.type === 'speechWorker') return { ok: true, value: '/* worker */' }
      if (m.type === 'translate') return { ok: true, value: { text: '译:' + m.data.text } }
      return { ok: true, value: true }
    })

    const postedToWorker: unknown[] = []
    type MockWorker = {
      onmessage?: (e: { data: unknown }) => void
      onerror?: () => void
      postMessage: (data: unknown) => void
      terminate: () => void
    }
    type MockWorklet = {
      port: {
        onmessage: ((e: { data: unknown }) => void) | null
        postMessage: (d: unknown) => void
        close: () => void
      }
      onprocessorerror: (() => void) | null
      connect: (n: unknown) => unknown
      disconnect: () => void
    }
    type MockProcessor = {
      onaudioprocess:
        ((e: { inputBuffer: { getChannelData: (c: number) => Float32Array } }) => void) | null
      connect: (n: unknown) => unknown
      disconnect: () => void
    }
    const state: {
      worker?: MockWorker
      worklet?: MockWorklet
      processor?: MockProcessor
    } = {}

    Object.defineProperty(globalThis, 'Worker', {
      value: class FakeWorker {
        onmessage?: (e: { data: unknown }) => void
        onerror?: () => void
        constructor() {
          state.worker = this
        }
        postMessage(data: unknown) {
          postedToWorker.push(data)
        }
        terminate() {}
      },
      configurable: true,
    })

    let workletAddModuleFails = false

    Object.defineProperty(globalThis, 'AudioWorkletNode', {
      value: class FakeAudioWorkletNode {
        port = {
          onmessage: null as ((e: { data: unknown }) => void) | null,
          postMessage() {},
          close() {},
        }
        onprocessorerror: (() => void) | null = null
        constructor() {
          state.worklet = this
        }
        connect(next: unknown) {
          return next
        }
        disconnect() {}
      },
      configurable: true,
    })

    Object.defineProperty(globalThis, 'MediaStream', {
      value: class FakeMediaStream {
        constructor(public tracks: unknown[] = []) {}
        getAudioTracks() {
          return this.tracks
        }
        getVideoTracks() {
          return []
        }
        getTracks() {
          return this.tracks
        }
      },
      configurable: true,
    })

    Object.defineProperty(globalThis, 'AudioContext', {
      value: class FakeAudioContext {
        sampleRate = 16000
        destination = {}
        audioWorklet = {
          async addModule() {
            if (workletAddModuleFails) throw new Error('no worklet')
          },
        }
        async resume() {}
        async close() {}
        createMediaStreamSource() {
          return { connect: (n: unknown) => n }
        }
        createGain() {
          return { gain: { value: 1 }, connect: (n: unknown) => n }
        }
        createScriptProcessor() {
          state.processor = {
            onaudioprocess: null,
            connect: (n: unknown) => n,
            disconnect() {},
          }
          return state.processor
        }
      },
      configurable: true,
    })

    const { playableMedia, selectedMedia, Voice } = await import('../../src/content/voice')

    const makeVideo = () => {
      const video = document.createElement('video') as HTMLVideoElement & {
        captureStream?: () => MediaStream
      }
      Object.defineProperty(video, 'currentSrc', {
        value: 'https://example.com/v.mp4',
        configurable: true,
      })
      Object.defineProperty(video, 'paused', { value: false, configurable: true, writable: true })
      Object.defineProperty(video, 'ended', { value: false, configurable: true, writable: true })
      Object.defineProperty(video, 'muted', { value: false, configurable: true, writable: true })
      Object.defineProperty(video, 'volume', { value: 1, configurable: true, writable: true })
      Object.defineProperty(video, 'seeking', { value: false, configurable: true, writable: true })
      video.getBoundingClientRect = () => new DOMRect(0, 0, 640, 360)
      const audioTrack = {
        readyState: 'live',
        stop() {},
        addEventListener() {},
      }
      const videoTrack = { readyState: 'live', stop() {} }
      video.captureStream = () =>
        ({
          getAudioTracks: () => [audioTrack],
          getVideoTracks: () => [videoTrack],
          getTracks: () => [audioTrack, videoTrack],
        }) as unknown as MediaStream
      document.body.append(video)
      return video
    }

    const video = makeVideo()
    assert.equal(playableMedia().length, 1)
    assert.equal(selectedMedia(), video)

    const closedErrors: Array<string | undefined> = []
    const voice = new Voice(
      video,
      defaults('en-US'),
      undefined,
      (err) => {
        closedErrors.push(err)
        voice.stop()
      },
      () => undefined,
    )
    await voice.start()
    assert.ok(state.worker)

    // Boot -> loads model and posts it to worker
    state.worker.onmessage?.({ data: { boot: true } })
    await flush(30)
    assert.ok(postedToWorker.some((m) => typeof m === 'object' && m !== null && 'model' in m))

    // Ready -> connects stream through AudioWorkletNode
    state.worker.onmessage?.({ data: { ready: true } })
    assert.ok(state.worklet)

    // Send audio samples via worklet port
    state.worklet.port.onmessage?.({ data: { samples: new Float32Array(128), epoch: 0 } })
    assert.ok(postedToWorker.some((m) => typeof m === 'object' && m !== null && 'samples' in m))

    // Worker sends final transcript -> triggers translation and updates shadow DOM
    state.worker.onmessage?.({
      data: { text: 'hello world from english audio', final: true, epoch: 0 },
    })
    await flush(25)

    // Pause, seeking (reset), ended (finish)
    video.dispatchEvent(new Event('pause'))
    video.dispatchEvent(new Event('seeking'))
    assert.ok(postedToWorker.some((m) => typeof m === 'object' && m !== null && 'reset' in m))
    video.dispatchEvent(new Event('ended'))
    assert.ok(postedToWorker.some((m) => typeof m === 'object' && m !== null && 'flush' in m))

    // Status button: untrusted click ignored, trusted click closes
    const host = document.querySelector('[data-open-translate="voice"]')!
    const root = dom.closedRoots.get(host)!
    const stopBtn = root.querySelector('button') as HTMLButtonElement
    stopBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    assert.equal(closedErrors.length, 0)
    stopBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(closedErrors.length, 1)

    // ScriptProcessorNode fallback path
    workletAddModuleFails = true
    const voice2 = new Voice(
      video,
      { ...defaults('en-US'), target: 'en' },
      undefined,
      () => voice2.stop(),
      () => undefined,
    )
    await voice2.start()
    state.worker?.onmessage?.({ data: { ready: true } })
    assert.ok(state.processor)
    state.processor.onaudioprocess?.({
      inputBuffer: { getChannelData: () => new Float32Array([0.5, -0.5]) },
    })
    // Trigger speechSlow by flooding 16+ outstanding frames
    for (let i = 0; i < 16; i++) {
      state.processor.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array([0.1]) },
      })
    }
    voice2.stop()
  } finally {
    crypto.subtle.digest = origDigest
    globalThis.fetch = prevFetch
    URL.createObjectURL = origCreateURL
    URL.revokeObjectURL = origRevokeURL
    if (prevWorklet) Object.defineProperty(globalThis, '__OT_AUDIO_WORKLET__', prevWorklet)
    else delete (globalThis as Record<string, unknown>).__OT_AUDIO_WORKLET__
    if (prevSpeech) Object.defineProperty(globalThis, '__OT_SPEECH__', prevSpeech)
    else delete (globalThis as Record<string, unknown>).__OT_SPEECH__
    if (prevAudioCtx) Object.defineProperty(globalThis, 'AudioContext', prevAudioCtx)
    else delete (globalThis as Record<string, unknown>).AudioContext
    if (prevWorkletNode) Object.defineProperty(globalThis, 'AudioWorkletNode', prevWorkletNode)
    else delete (globalThis as Record<string, unknown>).AudioWorkletNode
    if (prevMediaStream) Object.defineProperty(globalThis, 'MediaStream', prevMediaStream)
    else delete (globalThis as Record<string, unknown>).MediaStream
    if (prevWorker) Object.defineProperty(globalThis, 'Worker', prevWorker)
    else delete (globalThis as Record<string, unknown>).Worker
    if (prevCaches) Object.defineProperty(globalThis, 'caches', prevCaches)
    else delete (globalThis as Record<string, unknown>).caches
    chromeEnv.restore()
    await dom.restore()
  }
})
