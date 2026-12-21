import assert from 'node:assert/strict'
import test from 'node:test'
import { setup as extension } from './harness.mjs'
import { accessible } from './accessible.mjs'
import { launch as launchBrowser, setup as userscript } from '../userscript-harness.mjs'

function silentWavDataUrl() {
  const samples = 1600
  const dataSize = samples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(16000, 24)
  buf.writeUInt32LE(32000, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  return 'data:audio/wav;base64,' + buf.toString('base64')
}

const wavUrl = silentWavDataUrl()

const playerHTML = () => `<!doctype html>
<html lang="es">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body { margin: 0; background: #0f1b20; color: #f1f5f9; font: 16px system-ui; }
  main { padding: 40px 24px; max-width: 560px; margin: 0 auto; }
  audio { display: block; width: 100%; margin-top: 200px; }
</style>
<main>
  <h1>Speech resilience test</h1>
  <audio id="player" controls src="${wavUrl}"></audio>
  <div style="height: 2200px"></div>
</main>
</html>`

test('extension supports multi-language speech settings, rejects unsupported languages, and bypasses strict page CSP', async (t) => {
  const { site, save, ctx, app, goto } = await extension(t)
  await save({ locale: 'zh', source: 'auto', speechLang: 'es', target: 'zh-CN' })

  // Verify default speech language selector in Settings UI
  await goto('settings')
  const select = app.getByLabel('默认声音识别语言')
  assert.equal(await select.inputValue(), 'es')
  await select.selectOption('zh-CN')
  assert.equal(await select.inputValue(), 'zh-CN')

  // Capture screenshot of settings page for visual verification
  await app.screenshot({ path: '/tmp/speech-settings.png' })

  // Unsupported explicit source language (Arabic) is rejected cleanly
  await save({ source: 'ar', target: 'zh-CN' })
  const { page: pageAr, command: cmdAr } = await site(playerHTML(), 'csp-ar.example')
  const uiAr = await accessible(pageAr)
  await cmdAr('voice')
  await uiAr.waitFor('StaticText', /暂无本机语音识别包/)

  // Supported non-English source language (Spanish) downloads via background even under connect-src 'none' CSP
  await save({ source: 'es', target: 'zh-CN' })
  const requestedUrls = []
  await ctx.route('https://ccoreilly.github.io/**', async (route) => {
    requestedUrls.push(route.request().url())
    await route.fulfill({
      status: 200,
      body: 'invalid-test-payload',
      headers: { 'access-control-allow-origin': '*' },
    })
  })

  const pageCsp = await ctx.newPage()
  await pageCsp.route('https://strict-csp.example/**', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      headers: { 'content-security-policy': "connect-src 'none'" },
      body: playerHTML(),
    }),
  )
  await pageCsp.goto('https://strict-csp.example/')
  await pageCsp.waitForSelector('[data-open-translate=controls]', { state: 'attached' })
  await pageCsp.bringToFront()
  const tabId = await app.evaluate(
    async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id,
  )
  assert.ok(tabId)
  const uiCsp = await accessible(pageCsp)
  await app.evaluate(
    ([tab]) => chrome.tabs.sendMessage(tab, { action: 'voice', approved: true }),
    [tabId],
  )
  await uiCsp.waitFor('StaticText', /34 MB/)
  await uiCsp.click('button', /开始听译/)
  // Background attempted the Spanish model fetch despite page connect-src 'none'
  await uiCsp.waitFor('StaticText', /语音识别包下载或校验失败/)
  assert.equal(requestedUrls.length, 1)
  assert.match(requestedUrls[0], /vosk-model-small-es-0\.3\.tar\.gz$/)
})

test('resilient capture handles 48 kHz resampling, off-screen pause/resume, slow-worker frame dropping, and transcript drawer', async () => {
  const browser = await launchBrowser()
  try {
    const fixture = await userscript(browser, {
      url: 'https://speech-resilience.example/watch',
      width: 480,
      height: 820,
      html: playerHTML(),
    })
    const { page, ball, popup, controls, requests } = fixture

    // Mock 48 kHz AudioContext (rejecting 16 kHz option), mock Worker, and mock cached model response
    await page.evaluate(async () => {
      const fakeModelSize = 34455485
      const fakeHash = 'd566afa64774e0f736c805556ad12f8b7c44e7b7ea4c0ed120014bb7cac7a6b9'

      const origDigest = crypto.subtle.digest.bind(crypto.subtle)
      crypto.subtle.digest = async (alg, data) => {
        if (alg === 'SHA-256' && data.byteLength === fakeModelSize) {
          const out = new Uint8Array(32)
          for (let i = 0; i < 32; i++) out[i] = parseInt(fakeHash.slice(i * 2, i * 2 + 2), 16)
          return out.buffer
        }
        return origDigest(alg, data)
      }

      const origFetch = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        if (url.includes('vosk-model-small-es-0.3.tar.gz')) {
          return new Response(new Uint8Array(fakeModelSize), {
            status: 200,
            headers: { 'content-length': String(fakeModelSize) },
          })
        }
        return origFetch(input, init)
      }

      const handlers = { processor: null, worker: null, workerFrames: 0 }
      window.__speechTest = handlers
      window.AudioContext = class FakeAudioContext {
        constructor(opts) {
          if (opts?.sampleRate === 16000) throw new DOMException('NotSupportedError')
          this.sampleRate = 48000
          this.destination = {}
        }
        async resume() {}
        async close() {}
        createMediaStreamSource() {
          return { connect: (next) => next }
        }
        createGain() {
          return { gain: { value: 1 }, connect: (next) => next }
        }
        createScriptProcessor() {
          const node = {
            onaudioprocess: null,
            connect: (next) => next,
            disconnect() {},
          }
          handlers.processor = node
          return node
        }
      }

      window.Worker = class FakeWorker {
        constructor() {
          handlers.worker = this
          setTimeout(() => this.onmessage?.({ data: { boot: true } }), 0)
        }
        postMessage(msg) {
          if (msg.model) {
            setTimeout(() => this.onmessage?.({ data: { ready: true } }), 0)
          } else if (msg.samples) {
            handlers.workerFrames++
            handlers.lastEpoch = msg.epoch
            handlers.lastSampleLen = msg.samples.length
          }
        }
        terminate() {}
      }

      const a = document.querySelector('audio')
      Object.defineProperty(a, 'paused', { get: () => false, configurable: true })
      Object.defineProperty(a, 'ended', { get: () => false, configurable: true })
      Object.defineProperty(a, 'currentTime', { get: () => 12, configurable: true })
      const fakeTrack = Object.assign(new EventTarget(), { readyState: 'live', stop() {} })
      a.captureStream = () => ({
        getVideoTracks: () => [],
        getAudioTracks: () => [fakeTrack],
        getTracks: () => [fakeTrack],
      })
      window.MediaStream = class FakeMediaStream {
        constructor(tracks) {
          this._tracks = tracks
        }
        getTracks() {
          return this._tracks
        }
      }

      window.__copied = ''
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            window.__copied = text
          },
        },
        configurable: true,
      })

      window.fixture.answer = (text) => (text.includes('buenos días') ? '大家早上好' : '我们明天见')
    })

    // Select Spanish source language in quick panel and start audio translation
    await ball.click({ button: 'right' })
    await popup.locator('select').first().selectOption('es')
    await popup.getByRole('switch', { name: '声音翻译' }).click()
    await controls.getByText(/34 MB/).waitFor()
    await controls.getByRole('button', { name: '开始听译' }).click()

    const overlay = page.locator('[data-open-translate=voice]')
    await overlay.waitFor({ state: 'attached' })
    await page.waitForFunction(() => !!window.__speechTest.processor?.onaudioprocess)

    // 1. Feed 48 kHz audio (4 * 4096 = 16384 samples -> 1 resampled 4096-sample 16 kHz frame)
    await page.evaluate(() => {
      const proc = window.__speechTest.processor
      const buf = new Float32Array(4096).fill(0.1)
      const ev = { inputBuffer: { getChannelData: () => buf } }
      for (let i = 0; i < 4; i++) proc.onaudioprocess(ev)
    })
    assert.equal(await page.evaluate(() => window.__speechTest.lastSampleLen), 4096)
    assert.ok((await page.evaluate(() => window.__speechTest.workerFrames)) >= 1)

    // 2. Simulate slow recognition worker (>= 16 outstanding frames): must drop frames & show lag, NOT abort!
    await page.evaluate(() => {
      const proc = window.__speechTest.processor
      const buf = new Float32Array(4096).fill(0.05)
      const ev = { inputBuffer: { getChannelData: () => buf } }
      for (let i = 0; i < 70; i++) proc.onaudioprocess(ev)
    })
    assert.equal(await overlay.getAttribute('data-lag'), 'true')
    assert.equal(await page.evaluate(() => window.__speechTest.workerFrames), 16)

    // Worker catches up and emits a finalized Spanish utterance
    await page.evaluate(() => {
      const { worker, lastEpoch } = window.__speechTest
      for (let i = 0; i < 15; i++)
        worker.onmessage({ data: { text: '', final: false, epoch: lastEpoch } })
      worker.onmessage({
        data: { text: 'buenos días a todos', final: true, epoch: lastEpoch },
      })
    })
    await overlay.getByText('大家早上好').waitFor()
    assert.equal(await overlay.getAttribute('data-lag'), null)

    // Verify source language sent to translation queue was Spanish ('es')
    const jobs = await requests()
    assert.ok(
      jobs.some((j) => j.text.includes('buenos días') && new URL(j.url).searchParams.get('sl') === 'es'),
    )

    // 3. Scroll player off screen -> pauses without terminating! Scroll back -> resumes!
    await page.evaluate(() => window.scrollTo(0, 1500))
    await page.waitForFunction(
      () =>
        document.querySelector('[data-open-translate=voice]')?.getAttribute('data-state') === 'paused',
    )
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForFunction(() => {
      const st = document.querySelector('[data-open-translate=voice]')?.getAttribute('data-state')
      return st === 'listening' || st === 'caption'
    })

    // 4. Open transcript drawer, verify finalized utterance is present, capture screenshot, and test one-click Copy!
    await overlay.getByRole('button', { name: '会话记录' }).click()
    await overlay
      .getByText(/buenos días a todos/)
      .first()
      .waitFor()
    await page.screenshot({ path: '/tmp/speech-transcript-drawer.png' })
    await overlay.getByRole('button', { name: '复制' }).click()
    const copied = await page.evaluate(() => window.__copied)
    assert.match(copied, /\[00:12\] buenos días a todos\n大家早上好/)

    // 5. Stop clears overlay and session history
    await overlay.getByRole('button', { name: '停止声音翻译' }).click()
    await overlay.waitFor({ state: 'detached' })

    await fixture.close()
  } finally {
    await browser.close()
  }
})
