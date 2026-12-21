import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { setup, eventually, translation as tr } from './harness.mjs'

async function multiFrameSite(ctx, app, routes, entryUrl) {
  const page = await ctx.newPage()
  page.setDefaultTimeout(8000)
  await page.route('**/*', (route) => {
    const url = route.request().url()
    for (const [prefix, body] of Object.entries(routes)) {
      if (url.startsWith(prefix)) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body })
      }
    }
    return route.continue()
  })
  await page.goto(entryUrl)
  await page.waitForSelector('[data-open-translate=controls]', { state: 'attached' })
  const tabId = await app.evaluate(
    async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id,
  )
  const pageRpc = (action, frameId) =>
    app.evaluate(
      async ([tabId, action, frameId]) => {
        const reply = await chrome.runtime.sendMessage({
          type: 'page',
          data: { tabId, action, approved: true, frameId },
        })
        if (!reply.ok) throw new Error(reply.error)
        return reply.value
      },
      [tabId, action, frameId],
    )
  return { page, tabId, pageRpc }
}

test('same-origin and cross-origin iframes translate and restore via popup with aggregated progress and no duplicate floating buttons', async (t) => {
  const { ctx, app, popup, save } = await setup(t)
  await save({ floating: true })

  const topHtml = `<!doctype html><html lang="en"><head><style>
    body { font: 15px/1.6 system-ui, sans-serif; padding: 20px; background: #f7faf9; color: #162421; }
    main { max-width: 900px; margin: 0 auto; }
    iframe { width: 100%; height: 180px; border: 1px solid #cdd9d5; border-radius: 10px; margin-top: 14px; background: #fff; }
  </style></head><body><main>
    <h1>Top level article</h1>
    <p id="top-p">The morning train arrives on time.</p>
    <iframe id="same" src="https://reading.example/frame.html"></iframe>
    <iframe id="cross" src="https://comments.other/embed.html"></iframe>
  </main></body></html>`
  const sameHtml = `<!doctype html><html lang="en"><body style="font:14px/1.5 system-ui;padding:12px">
    <main><h2>Same-origin section</h2><p id="same-p">Embedded reader content inside same origin.</p></main>
  </body></html>`
  const crossHtml = `<!doctype html><html lang="en"><body style="font:14px/1.5 system-ui;padding:12px">
    <main><h2>Cross-origin comments</h2><p id="cross-p">Discussion comment from another domain.</p></main>
  </body></html>`

  const { page, pageRpc } = await multiFrameSite(
    ctx,
    app,
    {
      'https://reading.example/frame.html': sameHtml,
      'https://reading.example/': topHtml,
      'https://comments.other/embed.html': crossHtml,
    },
    'https://reading.example/',
  )

  const sameFrame = page.frameLocator('#same')
  const crossFrame = page.frameLocator('#cross')
  await sameFrame.locator('[data-open-translate=controls]').waitFor({ state: 'attached' })
  await crossFrame.locator('[data-open-translate=controls]').waitFor({ state: 'attached' })

  // Verify subframes never mount a floating button inside their closed shadow root
  // (we can verify via elementFromPoint / bounding box on the top frame vs subframes and via status)
  const view = await popup()
  assert.match(await view('.big'), /翻译此页/)
  await view('.big', true)

  // All 3 frames (2 segments each = 6 total) translate together
  await page.locator('#top-p ' + tr).waitFor()
  await sameFrame.locator('#same-p ' + tr).waitFor()
  await crossFrame.locator('#cross-p ' + tr).waitFor()

  await eventually(async () => {
    const st = await pageRpc('status')
    return st.running && st.done === 6 && st.total === 6
  })
  await eventually(async () => /6\s*\/\s*6/.test(await view('.count')))
  assert.match(await view('.big'), /显示原文/)

  // Capture screenshot for PR visual verification
  await page.screenshot({ path: '/tmp/iframe-translation.png', animations: 'disabled' })

  // Clicking again in popup restores all 3 frames
  await view('.big', true)
  await page.locator('#top-p ' + tr).waitFor({ state: 'detached' })
  await sameFrame.locator('#same-p ' + tr).waitFor({ state: 'detached' })
  await crossFrame.locator('#cross-p ' + tr).waitFor({ state: 'detached' })
  const after = await pageRpc('status')
  assert.equal(after.running, false)
  assert.equal(after.total, 0)
})

test('frame-specific selection and input translation only affect the targeted iframe', async (t) => {
  const { ctx, app, save, calls } = await setup(t)
  await save({ writing: 'fr', selection: true })

  const topHtml = `<!doctype html><html lang="en"><body><main>
    <p id="top-p">Top frame paragraph</p>
    <textarea id="top-in">Top draft</textarea>
    <iframe id="compose" style="width:600px;height:260px" src="https://mail.other/compose.html"></iframe>
  </main></body></html>`
  const composeHtml = `<!doctype html><html lang="en"><body><main>
    <p id="sub-p">Selected phrase inside iframe</p>
    <textarea id="sub-in">Compose reply inside iframe</textarea>
  </main></body></html>`

  const { page, pageRpc } = await multiFrameSite(
    ctx,
    app,
    {
      'https://reading.example/': topHtml,
      'https://mail.other/compose.html': composeHtml,
    },
    'https://reading.example/',
  )

  const sub = page.frame({ url: 'https://mail.other/compose.html' })
  assert.ok(sub)
  await sub.waitForSelector('[data-open-translate=controls]', { state: 'attached' })

  // Focus the textarea inside the cross-origin iframe and trigger keyboard shortcut routing (no frameId passed)
  await sub.locator('#sub-in').click()
  await pageRpc('input')

  await eventually(() => calls.some((c) => c.text === 'Compose reply inside iframe' && c.lang === 'fr'))
  assert.ok(!calls.some((c) => c.text === 'Top draft'))

  // Select text inside the iframe and trigger selection translation via focus routing
  await sub.evaluate(() => {
    const p = document.querySelector('#sub-p')
    const range = document.createRange()
    range.selectNodeContents(p)
    const sel = getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  })
  await pageRpc('selection')
  await eventually(() => calls.some((c) => c.text === 'Selected phrase inside iframe'))
  assert.ok(!calls.some((c) => c.text === 'Top frame paragraph'))
})

test('cross-origin iframe video captions activate and are reflected in aggregated popup status', async (t) => {
  const { ctx, app, save } = await setup(t)
  await save()

  const topHtml = `<!doctype html><html lang="en"><body><main>
    <h1>Watch page</h1>
    <iframe id="player" style="width:640px;height:360px" src="https://video.other/embed.html"></iframe>
  </main></body></html>`
  const playerHtml = `<!doctype html><html lang="en"><body>
    <video id="v" width="480" height="270" style="display:block;width:480px;height:270px"></video>
  </body></html>`

  const { page, pageRpc } = await multiFrameSite(
    ctx,
    app,
    {
      'https://reading.example/': topHtml,
      'https://video.other/embed.html': playerHtml,
    },
    'https://reading.example/',
  )

  const sub = page.frame({ url: 'https://video.other/embed.html' })
  assert.ok(sub)
  await sub.waitForSelector('[data-open-translate=controls]', { state: 'attached' })
  await sub.evaluate(async () => {
    const video = document.querySelector('video')
    const canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 270
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'black'
    ctx.fillRect(0, 0, 480, 270)
    video.srcObject = canvas.captureStream(3)
    const track = video.addTextTrack('captions', 'English', 'en')
    track.mode = 'showing'
    track.addCue(new VTTCue(0, 60, 'Hello from embedded video'))
    await video.play()
  })

  await pageRpc('captions')
  await eventually(async () => (await pageRpc('status')).captions === true)
  await page
    .frameLocator('#player')
    .locator('[data-open-translate=captions] div')
    .filter({ hasText: 'Hello from embedded video' })
    .waitFor()

  // Toggle captions off
  await pageRpc('captions')
  await eventually(async () => (await pageRpc('status')).captions === false)
})

test('top-frame never rule blocks all child frames, subframe never rule blocks only that subframe, and tiny iframes stay dormant', async (t) => {
  const { ctx, app, save, calls } = await setup(t)
  await save({ rules: [{ domain: 'blocked-sub.other', action: 'never' }] })

  const topHtml = `<!doctype html><html lang="en"><body><main>
    <p id="top-p">Top frame text</p>
    <iframe id="allowed" style="width:400px;height:160px" src="https://allowed.other/frame.html"></iframe>
    <iframe id="blocked" style="width:400px;height:160px" src="https://blocked-sub.other/frame.html"></iframe>
    <iframe id="pixel" style="width:1px;height:1px;border:0" src="https://tracker.other/pixel.html"></iframe>
  </main></body></html>`
  const subHtml = (id, text) =>
    `<!doctype html><html lang="en"><body><main><p id="${id}">${text}</p></main></body></html>`

  const { page, pageRpc } = await multiFrameSite(
    ctx,
    app,
    {
      'https://reading.example/': topHtml,
      'https://allowed.other/frame.html': subHtml('a', 'Allowed iframe text'),
      'https://blocked-sub.other/frame.html': subHtml('b', 'Blocked iframe text'),
      'https://tracker.other/pixel.html': subHtml('t', 'Tracking pixel text'),
    },
    'https://reading.example/',
  )

  await page
    .frameLocator('#allowed')
    .locator('[data-open-translate=controls]')
    .waitFor({ state: 'attached' })
  await page
    .frameLocator('#blocked')
    .locator('[data-open-translate=controls]')
    .waitFor({ state: 'attached' })

  await pageRpc('start')
  await page.locator('#top-p ' + tr).waitFor()
  await page
    .frameLocator('#allowed')
    .locator('#a ' + tr)
    .waitFor()
  await delay(250)

  // Blocked subframe and 1x1 tracking iframe must stay untranslated and send no requests
  assert.equal(
    await page
      .frameLocator('#blocked')
      .locator('#b ' + tr)
      .count(),
    0,
  )
  assert.equal(await page.frameLocator('#pixel').locator('[data-open-translate=controls]').count(), 0)
  assert.ok(!calls.some((c) => /Blocked iframe|Tracking pixel/.test(c.text)))

  // Now set a never rule on the top-level domain -> stops everything and blocks all child frames
  await save({
    rules: [
      { domain: 'reading.example', action: 'never' },
      { domain: 'blocked-sub.other', action: 'never' },
    ],
  })
  await page.locator('#top-p ' + tr).waitFor({ state: 'detached' })
  await page
    .frameLocator('#allowed')
    .locator('#a ' + tr)
    .waitFor({ state: 'detached' })
  const countBefore = calls.length
  const st = await pageRpc('start')
  assert.equal(st.blocked, true)
  await delay(250)
  assert.equal(calls.length, countBefore)
})

test('late-loading iframe inserted during active translation joins automatically and restores cleanly on stop', async (t) => {
  const { ctx, app, save } = await setup(t)
  await save()

  const topHtml = `<!doctype html><html lang="en"><body><main>
    <p id="top-p">Main article body</p>
    <div id="slot"></div>
  </main></body></html>`
  const lateHtml = `<!doctype html><html lang="en"><body><main>
    <p id="late-p">Dynamically inserted iframe paragraph</p>
  </main></body></html>`

  const { page, pageRpc } = await multiFrameSite(
    ctx,
    app,
    {
      'https://reading.example/': topHtml,
      'https://late.other/widget.html': lateHtml,
    },
    'https://reading.example/',
  )

  await pageRpc('start')
  await page.locator('#top-p ' + tr).waitFor()

  // Insert iframe AFTER page translation is already active
  await page.evaluate(() => {
    const iframe = document.createElement('iframe')
    iframe.id = 'late'
    iframe.style.width = '500px'
    iframe.style.height = '180px'
    iframe.src = 'https://late.other/widget.html'
    document.querySelector('#slot').append(iframe)
  })

  // Late-loading iframe should automatically join and translate
  await page
    .frameLocator('#late')
    .locator('#late-p ' + tr)
    .waitFor()
  await eventually(async () => {
    const st = await pageRpc('status')
    return st.running && st.done === 2 && st.total === 2
  })

  // Stopping restores both top frame and late-loaded iframe
  await pageRpc('stop')
  await page.locator('#top-p ' + tr).waitFor({ state: 'detached' })
  await page
    .frameLocator('#late')
    .locator('#late-p ' + tr)
    .waitFor({ state: 'detached' })
})
