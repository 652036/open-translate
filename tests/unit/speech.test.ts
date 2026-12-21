import assert from 'node:assert/strict'
import test from 'node:test'
import { SpeechPhrases, trimSpeechText } from '../../src/content/speech-phrases'
import { PcmResampler } from '../../src/content/speech-resampler'
import {
  base64ToBytes,
  bytesToBase64,
  formatTranscript,
  resolveSpeechLang,
  sha256Hex,
  speechLangCodes,
  speechModelHost,
  speechModels,
  verifyModelBytes,
  verifyModelResponse,
  type SpeechModel,
} from '../../src/shared/speech'
import { normalizeSettings } from '../../src/shared/settings'

test('speech previews use audio duration, withhold fragments and preserve short complete answers', () => {
  const turns = new SpeechPhrases()
  for (let i = 0; i < 40; i++) assert.equal(turns.accept('the', false, 0), false)
  assert.equal(turns.accept('the', true, 0), false)
  assert.equal(turns.accept('yes', true, 0), true)
  assert.equal(turns.accept('stop now', true, 0), true)
  for (let i = 0; i < 25; i++) assert.equal(turns.accept('ready for the', false, 0), false)
  assert.equal(turns.accept('ready for the train', true, 0), true)
})
test('speech waits for recognition to catch up, deduplicates previews and forgets them on seek', () => {
  const turns = new SpeechPhrases()
  const phrase = 'we should be there in twenty minutes'
  for (let i = 0; i < 16; i++) assert.equal(turns.accept(phrase, false, 5), false)
  assert.equal(turns.accept(phrase, false, 0), true)
  for (let i = 0; i < 32; i++) assert.equal(turns.accept(phrase, false, 0), false)
  turns.reset()
  for (let i = 0; i < 7; i++) assert.equal(turns.accept(phrase, false, 0), false)
  assert.equal(turns.accept(phrase, false, 0), true)
  assert.equal(turns.accept('we should be there in thirty minutes', true, 0), true)
})

test('multi-language Vosk catalog is hash-pinned, size-pinned and resolves supported languages', () => {
  assert.ok(speechLangCodes.length >= 10)
  for (const code of speechLangCodes) {
    const model = speechModels[code]
    assert.ok(model.url.startsWith(speechModelHost))
    assert.ok(Number.isSafeInteger(model.size) && model.size > 1_000_000)
    assert.match(model.sha256, /^[0-9a-f]{64}$/)
  }
  assert.equal(resolveSpeechLang('auto', 'es'), 'es')
  assert.equal(resolveSpeechLang('auto', 'zh-CN'), 'zh-CN')
  assert.equal(resolveSpeechLang('es', 'en'), 'es')
  assert.equal(resolveSpeechLang('zh-CN', 'en'), 'zh-CN')
  assert.equal(resolveSpeechLang('zh-TW', 'en'), 'zh-CN')
  assert.equal(resolveSpeechLang('fr', 'en'), 'fr')
  assert.equal(resolveSpeechLang('ar', 'en'), undefined)
  assert.equal(normalizeSettings({ speechLang: 'de' }).speechLang, 'de')
  assert.equal(normalizeSettings({ speechLang: 'unsupported' }).speechLang, 'en')
})

test('script-aware speech phrases handle CJK without space splits and apply English stopwords only for English', () => {
  const zh = new SpeechPhrases('zh-CN')
  const zhPhrase = '今天天气非常好我们去公园'
  for (let i = 0; i < 7; i++) assert.equal(zh.accept(zhPhrase, false, 0), false)
  assert.equal(zh.accept(zhPhrase, false, 0), true)
  assert.equal(zh.accept('好的', true, 0), true)

  const ja = new SpeechPhrases('ja')
  const jaPhrase = '明日の朝に東京駅で会いましょう'
  for (let i = 0; i < 7; i++) assert.equal(ja.accept(jaPhrase, false, 0), false)
  assert.equal(ja.accept(jaPhrase, false, 0), true)
  assert.equal(ja.accept('はい', true, 0), true)

  assert.equal(trimSpeechText('今天 天气 很 好', 'zh-CN'), '今天天气很好')
  assert.equal(trimSpeechText('あ'.repeat(120), 'ja').length, 80)

  const es = new SpeechPhrases('es')
  const esPhrase = 'vamos todos a'
  for (let i = 0; i < 7; i++) assert.equal(es.accept(esPhrase, false, 0), false)
  assert.equal(es.accept(esPhrase, false, 0), true)
  assert.equal(es.accept('a', true, 0), true)
})

test('PcmResampler converts 48 kHz and 44.1 kHz audio cleanly to 16 kHz frames', () => {
  const r48 = new PcmResampler(48000, 16000, 4096)
  const frames48: Float32Array[] = []
  const chunk = new Float32Array(128)
  let sampleIdx = 0
  for (let block = 0; block < 200; block++) {
    for (let i = 0; i < chunk.length; i++) {
      chunk[i] = Math.sin((2 * Math.PI * 440 * sampleIdx++) / 48000) * 0.5
    }
    r48.push(chunk, (frame) => frames48.push(frame))
  }
  // 200 * 128 = 25600 samples at 48 kHz -> ~8533 samples at 16 kHz -> 2 full 4096-sample frames.
  assert.equal(frames48.length, 2)
  assert.equal(frames48[0].length, 4096)
  // Verify the resampled 440 Hz sine wave amplitude & phase match expected 16 kHz sine wave.
  for (const idx of [10, 500, 2000, 4095]) {
    const expected = Math.sin((2 * Math.PI * 440 * idx) / 16000) * 0.5 * 32768
    assert.ok(Math.abs(frames48[0][idx] - expected) < 60, `Mismatch at ${idx}`)
  }

  const r44 = new PcmResampler(44100, 16000, 4096)
  const frames44: Float32Array[] = []
  let idx44 = 0
  // 1 second of 44.1 kHz audio (~345 chunks of 128) -> ~16000 samples -> 3 full 4096 frames
  for (let block = 0; block < 345; block++) {
    for (let i = 0; i < chunk.length; i++) {
      chunk[i] = Math.sin((2 * Math.PI * 300 * idx44++) / 44100) * 0.4
    }
    r44.push(chunk, (frame) => frames44.push(frame))
  }
  assert.equal(frames44.length, 3)
  for (const idx of [100, 1000, 3000]) {
    const expected = Math.sin((2 * Math.PI * 300 * idx) / 16000) * 0.4 * 32768
    assert.ok(Math.abs(frames44[0][idx] - expected) < 80, `44.1k mismatch at ${idx}`)
  }

  r44.reset()
  const afterReset: Float32Array[] = []
  const pass = new PcmResampler(16000, 16000, 4096)
  pass.push(new Float32Array(4096).fill(0.25), (frame) => afterReset.push(frame))
  assert.equal(afterReset.length, 1)
  assert.equal(afterReset[0][0], 8192)
})

test('model byte verification and base64 chunk encoding enforce exact size and SHA-256', async () => {
  const payload = new Uint8Array(70_000)
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 31) & 255
  const decoded = base64ToBytes(bytesToBase64(payload))
  assert.deepEqual(decoded, payload)

  const hash = await sha256Hex(payload)
  const model: SpeechModel = {
    lang: 'en',
    file: 'test.tar.gz',
    url: speechModelHost + 'test.tar.gz',
    size: payload.byteLength,
    sha256: hash,
  }
  const ok = await verifyModelBytes(payload, model)
  assert.equal(ok.byteLength, payload.byteLength)

  const tampered = payload.slice()
  tampered[0] ^= 1
  await assert.rejects(() => verifyModelBytes(tampered, model), /speechModel/)
  await assert.rejects(() => verifyModelBytes(payload.slice(0, 100), model), /speechModel/)

  const seen: number[] = []
  const res = new Response(payload, { headers: { 'content-length': String(payload.byteLength) } })
  const verified = await verifyModelResponse(res, model, new AbortController().signal, (p) =>
    seen.push(p),
  )
  assert.equal(verified.byteLength, payload.byteLength)
  assert.equal(seen.at(-1), 100)

  const badLength = new Response(payload, { headers: { 'content-length': '123' } })
  await assert.rejects(
    () => verifyModelResponse(badLength, model, new AbortController().signal),
    /speechModel/,
  )
})

test('formatTranscript renders finalized session entries for one-click copy', () => {
  const output = formatTranscript([
    {
      id: 1,
      time: '00:12',
      original: 'Hello world',
      translation: '你好世界',
      lang: 'en',
      target: 'zh-CN',
    },
    {
      id: 2,
      time: '00:25',
      original: 'Same language',
      translation: 'Same language',
      lang: 'en',
      target: 'en',
    },
  ])
  assert.equal(output, '[00:12] Hello world\n你好世界\n\n[00:25] Same language')
})
