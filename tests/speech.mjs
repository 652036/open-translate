/** Local integration test. No provider or model download. Requires ffmpeg with flite. */
import { audioHTML, prepareAudio, modelURL, translated } from './speech-media.mjs'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { launch, setup } from './userscript-harness.mjs'
import { accessible } from './e2e/accessible.mjs'
import { setup as extension } from './e2e/harness.mjs'
import test from 'node:test'
if (!process.argv[2]) throw new Error('Supply a local vosk-model-small-en-us-0.15.tar.gz archive')
const model = await readFile(process.argv[2])
test('userscript audio translation uses real local recognition and synthetic audio', async () => {
  const browser = await launch()
  try {
    const fixture = await setup(browser, {
      url: 'https://x.com/north/status/34',
      width: 390,
      height: 850,
      touch: true,
      html: audioHTML,
    })
    const { page, requests, ball, popup, controls } = fixture
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.log('Browser', msg.text().slice(0, 170))
    })
    const urls = []
    await page.route('https://ccoreilly.github.io/**', async (route) => {
      const req = route.request()
      assert.equal(req.method(), 'GET')
      assert.equal(req.url(), modelURL)
      assert.equal(req.headers()['referer'], undefined)
      urls.push(req.url())
      await route.fulfill({
        body: model,
        contentType: 'application/gzip',
        headers: { 'access-control-allow-origin': '*' },
      })
    })
    await prepareAudio(page)
    await page.evaluate((translation) => {
      const audio = document.querySelector('audio')
      window.voiceCalls = []
      AudioContext.prototype.createScriptProcessor = () => {
        throw new Error('The fixture supports AudioWorklet')
      }
      const capture = audio.captureStream.bind(audio)
      audio.captureStream = () => {
        window.tracks = capture()
        window.voiceCalls.push('element')
        return window.tracks
      }
      navigator.mediaDevices.getUserMedia = () => {
        window.voiceCalls.push('device')
        throw new Error('No microphone')
      }
      navigator.mediaDevices.getDisplayMedia = () => {
        window.voiceCalls.push('tab')
        throw new Error('No tab capture')
      }
      window.fixture.answer = (text) => (text.includes('twenty minutes') ? translation : '正在识别')
    }, translated)
    const open = async () => {
      await ball.click({ button: 'right' })
      await popup.getByRole('switch', { name: '声音翻译' }).click()
      await controls.getByText('开始听译').click()
    }
    const overlay = page.locator('[data-open-translate=voice]')
    await open()
    await overlay.getByText(/请播放媒体/).waitFor({ timeout: 35000 })
    assert.equal(urls.length, 1)
    assert.deepEqual(await requests(), [])
    await page.locator('audio').evaluate((a) => a.play())
    // Keep the UI thread occupied for more than two 256 ms input blocks.
    // The worklet must preserve the samples queued during this render.
    await page.waitForFunction(() => document.querySelector('audio').currentTime > 1.1)
    await page.evaluate(() => {
      const end = performance.now() + 560
      while (performance.now() < end) document.body.getBoundingClientRect()
    })
    await overlay.getByText(/twenty minutes/).waitFor({ timeout: 14000 })
    await overlay.getByText(translated, { exact: false }).waitFor()
    const result = await overlay.locator('div').innerText()
    assert.match(result, /every morning.*twenty minutes/)
    assert.ok(result.includes(translated))
    console.log('Live audio', result)
    await page.screenshot({ path: 'test-results/voice-zh.png' })
    const rows = overlay.locator('div > span[lang]')
    assert.deepEqual(await rows.evaluateAll((els) => els.map((el) => el.lang)), ['en', 'zh-CN'])
    const dock = await ball.boundingBox()
    const line = await overlay.boundingBox()
    const audio = await page.locator('audio').boundingBox()
    assert.ok(Math.abs(line.x + line.width / 2 - audio.x - audio.width / 2) < 1)
    assert.ok(
      await rows.evaluateAll((els) => els.every((el) => getComputedStyle(el).textAlign === 'center')),
    )
    assert.ok(
      line.x + line.width < dock.x || line.y > dock.y + dock.height || line.y + line.height < dock.y,
    )
    const jobs = await requests()
    assert.ok(
      jobs.some((j) => j.text.includes('every morning') && j.text.includes('twenty minutes')),
      JSON.stringify(jobs.map((j) => j.text)),
    )
    assert.ok(jobs.length <= 5)
    assert.ok(jobs.every((j) => j.text.split(' ').length >= 3))
    assert.ok(jobs.every((j) => j.method === 'GET' && !j.data))
    assert.deepEqual(await page.evaluate(() => window.voiceCalls), ['element'])
    await page.locator('audio').evaluate((a) => {
      a.pause()
      a.currentTime = 0
    })
    await rows.first().waitFor({ state: 'detached' })
    assert.equal(await overlay.getAttribute('data-state'), 'listening')
    await overlay.getByRole('button', { name: '停止声音翻译' }).click()
    await overlay.waitFor({ state: 'detached' })
    assert.ok(
      await page.evaluate(() => window.tracks.getTracks().every((t) => t.readyState === 'ended')),
    )
    await page.locator('audio').evaluate((a) => a.pause())
    await open()
    await overlay.getByText(/请播放媒体/).waitFor({ timeout: 35000 })
    assert.equal(urls.length, 1, 'model should be checked and reused from cache')
    await page.evaluate(() => {
      history.pushState(null, '', '/home')
    })
    await overlay.waitFor({ state: 'detached' })
    await fixture.close()
    console.log(
      'On-device recognition, translation queue, track disposal, cache and route cleanup passed.',
    )
  } finally {
    await browser.close()
  }
})
test('extension confirms one player, recognises audio and stops when approval is revoked', async (t) => {
  const { site, save, ctx, calls, stub, rpc } = await extension(t)
  await save()
  let loads = 0
  await ctx.route(modelURL, (route) => {
    loads++
    return route.fulfill({
      body: model,
      contentType: 'application/gzip',
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  const { page, command } = await site(audioHTML)
  stub((text) => (text.includes('twenty minutes') ? translated : '正在识别'))
  await page.setViewportSize({ width: 390, height: 850 })
  await prepareAudio(page)
  const ui = await accessible(page)
  assert.equal((await command('status')).voice, false)
  await command('voice')
  await ui.waitFor('StaticText', /41 MB/)
  assert.equal(loads, 0)
  await ui.click('button', /开始听译/)
  const host = page.locator('[data-open-translate=voice]')
  await page
    .locator('[data-open-translate=voice][data-state=listening]')
    .waitFor({ state: 'attached', timeout: 35000 })
  assert.equal(loads, 1)
  assert.equal((await command('status')).voice, true)
  await page.locator('audio').evaluate((a) => a.play())
  await ui.waitFor('StaticText', /二十分钟/, 15000)
  assert.ok(calls.some((c) => c.text.includes('every morning') && c.text.includes('twenty minutes')))
  await page.screenshot({ path: 'test-results/extension-speech.png' })
  await rpc('revoke')
  await host.waitFor({ state: 'detached' })
  assert.equal((await command('status')).voice, false)
})
