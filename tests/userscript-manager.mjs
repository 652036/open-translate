/**
 * Optional live smoke test. Supply an unpacked copy of the official Tampermonkey
 * extension. A disposable Chrome for Testing profile installs our built file via
 * the manager's confirmation page. The default test sends synthetic fixtures to Google.
 * Pass --offline-x for a local X layout and intercepted translation requests.
 * With --offline-x, --speech-pack PATH tests recognition on a synthetic audio file.
 * Pass --live-microsoft to send just the synthetic post and subtitle to Microsoft.
 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { accessible } from './e2e/accessible.mjs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { resolve } from 'node:path'
import { readFile, mkdir } from 'node:fs/promises'

const offline = process.argv.includes('--offline-x')
const liveMicrosoft = process.argv.includes('--live-microsoft')
assert.ok(!(liveMicrosoft && offline), 'Choose a live or offline test, not both')
const path = process.env.TAMPERMONKEY_PATH
assert.ok(path, 'Set TAMPERMONKEY_PATH to an unpacked copy of Tampermonkey for Chrome.')
const ext = resolve(path)
const manifest = JSON.parse(await readFile(resolve(ext, 'manifest.json'), 'utf8'))
const file = await readFile('userscript/open-translate.user.js', 'utf8')
const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const server = createServer((req, res) => {
  if (req.url === '/open-translate.user.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
    return res.end(file)
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'none'; base-uri 'none'",
  })
  const content =
    req.url === '/install'
      ? '<a href="/open-translate.user.js">Install</a>'
      : '<article><p>Hello world</p></article>'
  res.end(
    '<!doctype html><html lang=en><head><title>Open Translate Test</title></head><body>' +
      content +
      '</body></html>',
  )
})
await mkdir('test-results', { recursive: true })
const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  locale: 'zh-CN',
  viewport: { width: 1280, height: 850 },
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [
    ...(offline
      ? [
          '--host-resolver-rules=MAP x.com ~NOTFOUND,MAP translate.googleapis.com ~NOTFOUND,MAP edge.microsoft.com ~NOTFOUND',
        ]
      : liveMicrosoft
        ? ['--host-resolver-rules=MAP x.com ~NOTFOUND,MAP translate.googleapis.com ~NOTFOUND']
        : []),
    '--disable-extensions-except=' + ext,
    '--load-extension=' + ext,
    '--lang=zh-CN',
  ],
})
ctx.setDefaultTimeout(10000)
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'))
  const id = new URL(sw.url()).host
  console.log(
    'Tampermonkey',
    manifest.version,
    'Chrome',
    ctx.browser().version(),
    'Open Translate',
    version,
  )
  const manage = await ctx.newPage()
  await manage.goto('chrome://extensions/?id=' + id)
  const permit = manage.getByRole('switch', { name: /Allow User Scripts|允许用户脚本/ })
  if (!(await permit.isChecked())) await permit.click()
  // A policy change reloads the extension's background worker.
  await delay(2000)
  assert.equal(await permit.isChecked(), true)
  const page = await ctx.newPage()
  await page.goto(url + '/install')
  await page.getByText('Install').click()
  // The installation UI can navigate an existing tab instead of opening one.
  const findConfirm = () =>
    ctx.pages().find((p) => p.url().startsWith('chrome-extension://' + id + '/ask.html'))
  for (let i = 0; i < 240 && !findConfirm(); i++) await delay(100)
  const confirm = findConfirm()
  assert.ok(confirm, 'Tampermonkey did not open the install confirmation.')
  // The manager renders the whole script before enabling installation.
  // Wait for that page separately so the close timer only covers the click.
  const install = confirm.getByRole('button', { name: /^(安装|Install)$/ }).first()
  await install.waitFor({ state: 'visible', timeout: 60000 })
  await Promise.all([confirm.waitForEvent('close'), install.click()])
  if (offline) {
    await checkTimeline()
    await checkReadingPosition()
    await checkProfile()
    await checkModernProfile()
    const index = process.argv.indexOf('--speech-pack')
    if (index !== -1) await checkAudio(process.argv[index + 1])
    await checkMicrosoft()
  } else if (liveMicrosoft) await checkMicrosoft()
  else await checkReader(url)
} finally {
  await ctx.close()
  server.close()
  server.closeAllConnections()
}

async function checkReader(url) {
  const article = await ctx.newPage()
  const errors = []
  article.on('pageerror', (e) => errors.push(e.message))
  const app = article.locator('[data-open-translate=userscript]')
  const output = article.locator('article [data-open-translate=translation] .text')
  await article.goto(url)
  await app.waitFor({ state: 'attached' })
  assert.equal(await app.getAttribute('data-ot-version'), version)
  assert.equal(await app.evaluate((el) => el.shadowRoot), null)
  assert.equal(await article.locator('[data-open-translate=controls]').count(), 1)
  assert.equal(await output.count(), 0)
  const before = await article.locator('body').innerHTML()
  const x = 1258,
    y = 366
  await article.mouse.move(x, y)
  await article.waitForTimeout(550)
  assert.equal(await output.count(), 0)
  await article.screenshot({ path: 'test-results/tm-hover.png' })
  await article.mouse.click(x, y)
  await output.waitFor({ state: 'visible', timeout: 25000 })
  const translated = await output.innerText()
  assert.match(translated, /[\u4e00-\u9fff]/)
  console.log('First click translated "Hello world" to', translated)
  await article.screenshot({ path: 'test-results/tm-result.png' })
  await article.mouse.click(x, y)
  await output.waitFor({ state: 'detached' })
  assert.equal(await article.locator('body').innerHTML(), before)
  console.log('Second click restored the original DOM')
  await article.evaluate(() => {
    document.querySelector('article').innerHTML =
      '<div data-testid="tweetText">Gemini 3.1 Nova + <div><a href="/DesignWorks"><span>@</span><b>Design</b>Works</a></div> official 3D asset (from their website) + iPad Pro running in mobile Safari + hand tracking</div>'
  })
  const original = await article.locator('article').innerHTML()
  await article.mouse.click(x, y)
  await output.waitFor({ state: 'visible', timeout: 25000 })
  const credit = await output.innerText()
  for (const word of ['Gemini 3.1 Nova', '@DesignWorks', 'iPad Pro', 'Safari'])
    assert.ok(credit.includes(word), credit)
  assert.match(credit, /[\u4e00-\u9fff]/)
  assert.doesNotMatch(credit, /OTX\d|⟦|⟧/)
  assert.equal(await output.locator('a').getAttribute('href'), url + '/DesignWorks')
  console.log('Linked demo credits:', credit)
  await article.mouse.click(x, y)
  await output.waitFor({ state: 'detached' })
  assert.equal(await article.locator('article').innerHTML(), original)
  await article.mouse.move(x, y)
  await article.mouse.down()
  await article.mouse.move(28, 590, { steps: 12 })
  await article.mouse.up()
  assert.equal(await output.count(), 0)
  await article.reload()
  await app.waitFor({ state: 'attached' })
  await article.mouse.click(22, 590)
  await output.waitFor({ state: 'visible', timeout: 25000 })
  assert.equal(await output.innerText(), translated)
  await article.keyboard.press('Alt+a')
  await output.waitFor({ state: 'detached' })
  await article.mouse.click(22, 590, { button: 'right' })
  await article.waitForTimeout(280)
  // Closed shadow roots still expose the host under a visible panel.
  const panelOpen = () =>
    article.evaluate(
      () => document.elementFromPoint(188, 500)?.getAttribute('data-open-translate') === 'userscript',
    )
  assert.ok(await panelOpen())
  await article.screenshot({ path: 'test-results/tm-panel.png' })
  assert.equal(await output.count(), 0)
  console.log('Drag, persistence, keyboard restore and context menu passed on a strict CSP page')
  await article.keyboard.press('Escape')
  assert.ok(!(await panelOpen()))
  await article.setViewportSize({ width: 375, height: 720 })
  const cdp = await ctx.newCDPSession(article)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  const finger = (type) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchStart' ? [{ x: 22, y: 500 }] : [],
    })
  await finger('touchStart')
  await article.waitForTimeout(750)
  await finger('touchEnd')
  assert.ok(await panelOpen())
  await article.screenshot({ path: 'test-results/tm-touch.png' })
  assert.equal(await output.count(), 0)
  await article.keyboard.press('Escape')
  await finger('touchStart')
  await finger('touchEnd')
  await output.waitFor({ state: 'visible' })
  await finger('touchStart')
  await finger('touchEnd')
  await output.waitFor({ state: 'detached' })
  assert.equal(await article.locator('body').innerHTML(), before)
  assert.deepEqual(errors, [])
  console.log('Long press, tap and restore passed with emulated touch and the real manager')
}

async function checkTimeline() {
  const html = await readFile('tests/fixtures/twitter.html', 'utf8')
  const calls = []
  await ctx.route('https://x.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: html,
      headers: {
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
      },
    }),
  )
  await ctx.route('https://translate.googleapis.com/**', async (route) => {
    const text = new URL(route.request().url()).searchParams.get('q')
    calls.push(text)
    console.log('synthetic transport', text)
    const answer = text
      .replace('Thanks', '谢谢')
      .replace('for the feedback!', '的反馈！')
      .replace('Where do you use it?', '你在哪里用它？')
      .replace('Can it replace the old one?', '它能代替旧款吗？')
      .replace('Here are my top three models.', '我最喜欢这三个模型。')
      .replace('(for brainstorming)', '（用于头脑风暴）')
      .replace('feels faster than', '感觉快于')
      .replace(' and ', ' 和 ')
    await route.fulfill({
      status: 200,
      json: [[[answer, text]]],
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  const article = await ctx.newPage()
  const errors = []
  article.on('pageerror', (e) => errors.push(e.message))
  const app = article.locator('[data-open-translate=userscript]')
  await article.setViewportSize({ width: 390, height: 850 })
  await article.goto('https://x.com/north/status/1')
  await app.waitFor({ state: 'attached' })
  assert.equal(await app.getAttribute('data-ot-version'), version)
  assert.equal(await app.evaluate((el) => el.shadowRoot), null)
  const main = article.locator('main')
  const before = await main.innerHTML()
  const author = article.locator('#post [data-testid=User-Name]')
  const identity = await author.evaluate((el) => el.outerHTML)
  const post = article.locator('#post [data-testid=tweetText]')
  const reply = article.locator('#reply .column > [data-testid=tweetText]')
  const dimensions = () =>
    reply.evaluate((el) => {
      const style = getComputedStyle(el)
      return [
        el.getBoundingClientRect().width,
        style.fontSize,
        style.lineHeight,
        style.letterSpacing,
        style.whiteSpace,
      ]
    })
  const initial = await dimensions()
  await main.evaluate((el) => (window.originalNodes = Array.from(el.querySelectorAll('*'))))
  const output = article.locator('article [data-open-translate=translation] .text')
  assert.equal(await output.count(), 0)
  await article.mouse.click(368, 366)
  await output.nth(2).waitFor({ state: 'visible' })
  console.log('Translated', await output.allInnerTexts())
  assert.equal(calls.length, 3)
  assert.doesNotMatch(
    calls.join(' '),
    /north|user|jamie|miller|rivers|Follow|18\.5|quotes|Views|Reply|Helium|Astra|Mythos/i,
  )
  assert.match(
    await output.first().innerText(),
    /1\. Gemini Helium\n2\. GPT 6\.3 Astra\n3\. Mythos 5\.2/,
  )
  assert.equal(await output.nth(1).locator('a').getAttribute('href'), 'https://x.com/north')
  assert.equal(await output.nth(2).innerText(), '你在哪里用它？\n它能代替旧款吗？')
  assert.equal(await article.locator('[data-ot-source="译自英语"]').count(), 3)
  await article.mouse.move(5, 4)
  await article.screenshot({ path: 'test-results/manager-x-dual.png', fullPage: true })
  await article.mouse.click(368, 366, { button: 'right' })
  await article.waitForTimeout(360)
  // The app has a closed shadow root. Click the visible translation-only
  // button in the 390 x 850 layout and observe changes in the host page.
  await article.mouse.click(268, 287)
  await output.first().waitFor({ state: 'detached' })
  await post.filter({ hasText: '我最喜欢' }).waitFor()
  assert.equal(await post.getAttribute('data-ot-source'), '译自英语')
  assert.equal(await author.evaluate((el) => el.outerHTML), identity)
  assert.deepEqual(await dimensions(), initial)
  assert.equal(
    await main.evaluate((el) =>
      [...el.querySelectorAll('*')].every((n, i) => n === window.originalNodes[i]),
    ),
    true,
  )
  assert.equal(await reply.locator('a').getAttribute('href'), '/north')
  assert.equal(await reply.innerText(), '谢谢 @north 的反馈！')
  assert.equal(calls.length, 3)
  await article.keyboard.press('Escape')
  await article.mouse.move(6, 6)
  await article.waitForTimeout(300)
  await article.screenshot({ path: 'test-results/manager-x-only.png', fullPage: true })
  const cdp = await ctx.newCDPSession(article)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 368, y: 366 }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await post.filter({ hasText: 'Here are my top three' }).waitFor()
  assert.equal(await article.locator('main').innerHTML(), before)
  assert.deepEqual(errors, [])
  console.log(
    'Both modes and touch restore passed for the installed userscript with local X and translation fixtures. Reply metrics:',
    initial,
  )
}

// Use the translation-only preference saved by checkTimeline. The whole post
// is a single text node, so keeping the post itself still would lose the line.
async function checkReadingPosition() {
  const page = await ctx.newPage()
  await page.setViewportSize({ width: 390, height: 850 })
  const url = 'https://x.com/field_notes/status/17'
  const source = Array.from(
    { length: 15 },
    (_, i) => 'Part ' + (i + 1) + ' We left the hills and walked down to the coast before nightfall.',
  ).join('\n\n')
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang=en><meta name=viewport content="width=device-width,initial-scale=1">
      <style>body{margin:0;padding:18px;background:black;color:white;font:17px/26px system-ui}
      [data-testid=tweetText]{white-space:pre-wrap}</style>
      <main><article><div data-testid=tweetText>${source}</div></article></main></html>`,
    }),
  )
  const pattern = 'https://translate.googleapis.com/**'
  let calls = 0
  const respond = async (route) => {
    const text = new URL(route.request().url()).searchParams.get('q')
    const answer = text.replace(
      /Part (\d+) We left [^.]+\./g,
      (_, n) =>
        '第' +
        n +
        '段 我们离开了那片起伏的山丘，沿着山坡上的小路一路向下，终于赶在天完全黑下来之前，步行抵达了海岸。',
    )
    calls++
    await route.fulfill({ json: [[[answer, text]]], headers: { 'access-control-allow-origin': '*' } })
  }
  await ctx.route(pattern, respond)
  try {
    await page.goto(url)
    await page.locator('[data-open-translate=userscript]').waitFor({ state: 'attached' })
    const post = page.locator('[data-testid=tweetText]')
    const top = (key) =>
      post.evaluate((el, key) => {
        const node = el.firstChild
        const i = node.textContent.indexOf(key)
        if (i < 0) throw Error('Missing paragraph ' + key)
        const range = new Range()
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        return range.getBoundingClientRect().top
      }, key)
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    const tap = async () => {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: 368, y: 366 }],
      })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    // At scrollY=0 we have the lowest possible screen position of the
    // original paragraph. Exercise both an exact restore and this limit.
    assert.equal(await page.evaluate(() => scrollY), 0)
    const limit = await top('Part 3 ')
    for (const target of [limit - 10, limit + 5]) {
      await tap()
      await post.filter({ hasText: '第3段' }).waitFor()
      await page.evaluate(
        (dy) => scrollBy({ top: dy, behavior: 'instant' }),
        (await top('第3段')) - target,
      )
      const y = await top('第3段')
      assert.ok(Math.abs(y - target) < 2)
      assert.ok(await page.evaluate(() => scrollY > 0))
      const sent = calls
      await tap()
      await post.filter({ hasText: 'Part 3 ' }).waitFor()
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      )
      const restored = await top('Part 3 ')
      const expected = Math.min(y, limit)
      assert.ok(Math.abs(expected - restored) < 2, 'Paragraph 3 moved from ' + y + ' to ' + restored)
      if (y > limit) assert.equal(await page.evaluate(() => scrollY), 0)
      assert.equal(await post.innerText(), source)
      assert.equal(calls, sent)
      console.log(
        'Installed script touch restore, paragraph 3',
        y,
        '→',
        restored,
        'px, expected',
        expected,
      )
    }
  } finally {
    await ctx.unroute(pattern, respond)
    await page.close()
  }
}

async function checkProfile() {
  const page = await ctx.newPage()
  await page.setViewportSize({ width: 390, height: 850 })
  const body = await readFile('tests/fixtures/twitter-profile.html', 'utf8')
  const calls = []
  await ctx.route('https://translate.googleapis.com/**', (route) => {
    calls.push(route.request().url())
    return route.abort()
  })
  await page.route('https://x.com/field_notes', (route) =>
    route.fulfill({
      body,
      contentType: 'text/html; charset=utf-8',
      headers: {
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
      },
    }),
  )
  await page.goto('https://x.com/field_notes')
  await page.locator('[data-open-translate=userscript]').waitFor({ state: 'attached' })
  const main = page.locator('main')
  const original = await main.innerHTML()
  await page.mouse.click(368, 366)
  await page.getByText('Perplexity 比 OpenAI 先上市，哈哈。', { exact: true }).waitFor()
  await page.getByText('- 抵制 Anthropic。', { exact: true }).waitFor()
  await page.getByText('2024年8月加入', { exact: true }).waitFor()
  assert.equal(await page.locator('#follow').innerText(), '关注')
  assert.equal(await page.locator('[data-testid=UserName]').innerText(), 'Field Notes\n@field_notes')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  await page.mouse.move(1, 1)
  await page.screenshot({ path: 'test-results/manager-profile.png', fullPage: true })
  await page.mouse.click(368, 366)
  await page.locator('#follow').filter({ hasText: 'Follow' }).waitFor()
  assert.equal(await main.innerHTML(), original)
  // Simulate a local React state update without reaching an account or the X API.
  const follow = page.locator('#follow')
  await follow.evaluate((button) => {
    button.addEventListener('click', () => {
      button.querySelector('span').firstChild.data = 'Following'
    })
  })
  await page.mouse.click(368, 366)
  await follow.filter({ hasText: /^关注$/ }).waitFor()
  await follow.click()
  await follow.filter({ hasText: /^已关注$/ }).waitFor()
  await page.mouse.click(368, 366)
  await follow.filter({ hasText: /^Following$/ }).waitFor()
  assert.deepEqual(calls, [])
  await page.close()
  console.log(
    'Installed script translated profile labels and two headlines offline, then restored all markup.',
  )
}

async function checkModernProfile() {
  const page = await ctx.newPage()
  const calls = []
  const body = await readFile('tests/fixtures/twitter-modern-profile.html', 'utf8')
  await ctx.route('https://translate.googleapis.com/**', (route) => {
    const raw = new URL(route.request().url()).searchParams.get('q')
    calls.push(raw)
    const answer = raw.replace('building tools for', '开发工具，服务于')
    return route.fulfill({
      json: [[[answer, raw]]],
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  await page.route('https://x.com/field_notes', (route) =>
    route.fulfill({ body, contentType: 'text/html; charset=utf-8' }),
  )
  await page.setViewportSize({ width: 390, height: 850 })
  await page.goto('https://x.com/field_notes')
  await page.locator('[data-open-translate=userscript]').waitFor({ state: 'attached' })
  const main = page.locator('main')
  const original = await main.innerHTML()
  await page.mouse.click(368, 366)
  await page.locator('#bio').filter({ hasText: '开发工具' }).waitFor()
  assert.match(
    await page.locator('#bio').innerText(),
    /@example_lab.*开发工具.*AI agents\nPreviously.*🧑‍💻/u,
  )
  assert.equal(await page.locator('a[href$="/about"]').innerText(), '2024年12月加入')
  assert.equal(calls.length, 1)
  assert.doesNotMatch(calls[0], /example_lab|Another Account|Field Notes|San Francisco|December/)
  await page.mouse.click(368, 366)
  await page.locator('a[href$="/about"]').filter({ hasText: 'Joined' }).waitFor()
  assert.equal(await main.innerHTML(), original)
  await page.close()
  console.log(
    'Installed userscript translated and restored the unmarked profile bio with a single mock request.',
  )
}

async function checkAudio(path) {
  const { audioHTML, prepareAudio, modelURL, translated } = await import('./speech-media.mjs')
  const page = await ctx.newPage()
  const model = await readFile(path)
  await page.setViewportSize({ width: 390, height: 850 })
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('Browser', msg.text().slice(0, 200))
  })
  const calls = []
  let loads = 0
  await ctx.route('https://translate.googleapis.com/**', (route) => {
    const text = new URL(route.request().url()).searchParams.get('q')
    calls.push(text)
    return route.fulfill({
      json: [[[text.includes('twenty minutes') ? translated : '正在识别', text]]],
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  await ctx.route(modelURL, (route) => {
    loads++
    assert.equal(route.request().method(), 'GET')
    return route.fulfill({
      body: model,
      contentType: 'application/gzip',
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  await page.route('https://x.com/north/status/34', (route) =>
    route.fulfill({
      body: audioHTML,
      contentType: 'text/html; charset=utf-8',
      headers: {
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; media-src blob:; worker-src blob:; connect-src https://ccoreilly.github.io; style-src 'unsafe-inline'; base-uri 'none'",
      },
    }),
  )
  await page.goto('https://x.com/north/status/34')
  await page.locator('[data-open-translate=userscript]').waitFor({ state: 'attached' })
  await prepareAudio(page)
  const ui = await accessible(page)
  await page.mouse.click(368, 366, { button: 'right' })
  await ui.click('switch', /声音翻译/)
  await ui.waitFor('StaticText', /41 MB/)
  assert.equal(loads, 0)
  await ui.click('button', /开始听译/)
  const host = page.locator('[data-open-translate=voice][data-state=listening]')
  await host.waitFor({ state: 'attached', timeout: 35000 })
  assert.equal(loads, 1)
  assert.deepEqual(calls, [])
  await page.locator('audio').evaluate((a) => a.play())
  await ui.waitFor('StaticText', /二十分钟/, 15000)
  assert.ok(
    calls.some((text) => /every morning.*twenty minutes/.test(text)),
    JSON.stringify(calls),
  )
  await page.screenshot({ path: 'test-results/manager-speech.png' })
  await ui.click('button', /停止声音翻译/)
  await page.locator('[data-open-translate=voice]').waitFor({ state: 'detached' })
  await page.close()
  console.log(
    'Installed userscript ran local speech recognition, displayed the test translation and stopped.',
  )
}

async function checkMicrosoft() {
  const page = await ctx.newPage()
  const errors = [],
    calls = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 390, height: 850 })
  await ctx.route('https://edge.microsoft.com/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const body = request.postDataJSON()
    const [text] = body
    calls.push({ method: request.method(), to: url.searchParams.get('to'), text })
    if (liveMicrosoft) {
      if (
        request.method() !== 'POST' ||
        url.pathname !== '/translate/translatetext' ||
        body.length !== 1 ||
        !['OTX0Q sends me OTX1Q every week.', 'Next stop is Central Station.'].includes(text)
      )
        return route.abort()
      return route.continue()
    }
    const reply = text.startsWith('Next stop') ? '下一站是中央车站。' : 'OTX0Q 每周都会发来 OTX1Q。'
    await route.fulfill({
      json: [
        {
          detectedLanguage: { language: 'en', score: 1 },
          translations: [{ text: reply, to: 'zh-Hans' }],
        },
      ],
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  await page.route('https://x.com/north/status/90', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html lang=en><meta name=viewport content="width=device-width,initial-scale=1"><style>body{color:white;background:black;margin:16px;font:18px/1.45 system-ui}video{display:block;width:100%;height:201px;background:#183948;border-radius:14px} [data-testid=videoPlayer]{position:relative;margin-top:1em} [data-testid=videoCaptions]{position:absolute;bottom:8px;left:50%;transform:translateX(-50%);white-space:nowrap;background:#000a;padding:0 7px}</style><main><article><h3 data-testid="User-Name">Field Notes @field_notes</h3><div data-testid="tweetText">Gemini Agent sends me insights every week.</div><div data-testid="videoPlayer"><video muted playsinline></video><span data-testid="videoCaptions">Next stop is Central Station.</span></div></article></main></html>',
    }),
  )
  await page.goto('https://x.com/north/status/90')
  await page.locator('[data-open-translate=userscript]').waitFor({ state: 'attached' })
  const ui = await accessible(page)
  const original = await page.locator('main').innerHTML()
  await page.mouse.click(368, 366, { button: 'right' })
  await ui.click('combobox', /^翻译服务$/)
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await ui.waitFor('StaticText', /Microsoft Translator/)
  await page.keyboard.press('Escape')
  assert.deepEqual(calls, [])
  await page.mouse.click(368, 366)
  const caption = page.locator('[data-open-translate=captions] div')
  const post = page.locator('[data-testid=tweetText]')
  if (liveMicrosoft) {
    const output = post.locator('[data-open-translate=translation] .text')
    await caption.waitFor({ timeout: 25000 })
    await output.waitFor({ timeout: 25000 })
    const translated = await output.innerText()
    assert.match(translated, /Gemini Agent/)
    assert.match(translated, /分析结果/)
    assert.doesNotMatch(translated, /OTX|经纪人|双子座|洞察力/)
    assert.match(await caption.innerText(), /\p{Script=Han}/u)
    console.log('Microsoft Translator', translated, await caption.innerText())
  } else {
    await caption.filter({ hasText: '下一站是中央车站。' }).waitFor()
    await post.filter({ hasText: 'Gemini Agent 每周都会发来分析结果。' }).waitFor()
  }
  const source = page.locator('[data-ot-source]')
  assert.equal(await source.count(), 1)
  assert.equal(await source.getAttribute('data-ot-source'), '译自英语')
  assert.equal(await page.locator('[data-open-translate=captions] [data-ot-source]').count(), 0)
  assert.equal(calls.length, 2)
  assert.ok(calls.every((call) => call.to === 'zh-Hans' && call.method === 'POST'))
  assert.ok(calls.every((call) => !/Gemini|Agent|insights|field_notes/.test(call.text)))
  const center = async (locator) => {
    const box = await locator.boundingBox()
    return box.x + box.width / 2
  }
  const videoCenter = await center(page.locator('video'))
  assert.ok(Math.abs((await center(caption)) - videoCenter) < 1)
  assert.ok(Math.abs((await center(page.locator('[data-testid=videoCaptions]'))) - videoCenter) < 1)
  await page.mouse.move(1, 1)
  await page.screenshot({
    path: liveMicrosoft
      ? 'test-results/manager-microsoft-live.png'
      : 'test-results/manager-microsoft.png',
  })
  await page.mouse.click(368, 366)
  await caption.waitFor({ state: 'detached' })
  assert.equal(await page.locator('main').innerHTML(), original)
  assert.deepEqual(errors, [])
  await page.close()
  console.log(
    'Installed script switched to Microsoft Translator, translated both post and caption via',
    liveMicrosoft ? 'the live service' : 'a mock POST',
    'and restored the original.',
  )
}
