/**
 * Optional live smoke test. Supply an unpacked copy of the official Tampermonkey
 * extension. A disposable Chrome for Testing profile installs our built file via
 * the manager's confirmation page. Only fixed synthetic fixtures go to Google.
 */
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { resolve } from 'node:path'
import { readFile, mkdir } from 'node:fs/promises'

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
  args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext, '--lang=zh-CN'],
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
  await delay(1200)
  assert.equal(await permit.isChecked(), true)
  const page = await ctx.newPage()
  await page.goto(url + '/install')
  await page.getByText('Install').click()
  // The installation UI can navigate an existing tab instead of opening one.
  const findConfirm = () =>
    ctx.pages().find((p) => p.url().startsWith('chrome-extension://' + id + '/ask.html'))
  for (let i = 0; i < 125 && !findConfirm(); i++) await delay(100)
  const confirm = findConfirm()
  assert.ok(confirm, 'Tampermonkey did not open the install confirmation.')
  const closed = confirm.waitForEvent('close')
  await confirm
    .getByRole('button', { name: /^(安装|Install)$/ })
    .first()
    .click()
  await closed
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
} finally {
  await ctx.close()
  server.close()
  server.closeAllConnections()
}
