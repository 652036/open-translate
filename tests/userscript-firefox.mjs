import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { firefox } from 'playwright'
import { setup } from './userscript-harness.mjs'
// This exercises the engine with a simulated manager, not a Firefox add-on install.
const browser = await firefox.launch({
  executablePath: process.env.FIREFOX_PATH,
  headless: true,
})
try {
  const { ball, host, screen, output, requests, button, popup, page, close } = await setup(browser, {
    csp: true,
  })
  console.log('Firefox', browser.version(), 'offline manager fixture')
  page.setDefaultTimeout(10000)
  assert.equal((await requests()).length, 0)
  const article = page.locator('article')
  const before = await article.innerHTML()
  await ball.hover()
  await host.getByRole('button', { name: '翻译面板' }).waitFor()
  await ball.click()
  await output.nth(2).waitFor()
  assert.equal((await requests()).length, 3)
  console.log('First click OK')
  await ball.click()
  await output.first().waitFor({ state: 'detached' })
  await page.keyboard.press('Alt+s')
  await screen('quick')
  await button('仅译文').click()
  await button(/翻译此页/).click()
  // Plain text is replaced in place. Only the paragraph with a link needs a wrapper.
  await article.locator('h1').filter({ hasText: '译文 The morning train' }).waitFor()
  await article.locator('#one').filter({ hasText: '译文 Only a few steps away.' }).waitFor()
  await article.locator('#rich .text').filter({ hasText: '译文 Follow' }).waitFor()
  assert.equal(await output.count(), 1)
  assert.equal(
    await article.locator('#rich .text a').getAttribute('href'),
    new URL('/guide', page.url()).href,
  )
  await page.keyboard.press('Alt+a')
  await output.first().waitFor({ state: 'detached' })
  assert.equal(await page.locator('article [data-ot-concealed]').count(), 0)
  assert.equal(await article.innerHTML(), before)
  assert.equal(await popup.count(), 0)
  console.log('Restore, only mode and keyboard OK')
  await close()
  const x = await setup(browser, {
    html: await readFile('tests/fixtures/twitter.html', 'utf8'),
    url: 'https://twitter.com/home',
    width: 390,
    height: 850,
    values: { 'ot.preferences.v1': JSON.stringify({ settings: { mode: 'only', scope: 'full' } }) },
  })
  const original = await x.page.locator('main').innerHTML()
  await x.ball.click()
  const bodies = x.page.locator('[data-testid=tweetText]')
  await bodies.filter({ hasText: '译文' }).nth(2).waitFor()
  assert.equal(await x.output.count(), 0)
  assert.equal((await x.requests()).length, 3)
  assert.equal(await x.page.locator('[data-testid="User-Name"] [data-open-translate]').count(), 0)
  assert.match(
    await bodies.first().innerText(),
    /1\. Gemini Helium\n2\. GPT 6\.3 Astra\n3\. Mythos 5\.2/,
  )
  assert.equal(await bodies.nth(1).locator('a').innerText(), '@north')
  await x.ball.click()
  await bodies.filter({ hasText: '译文' }).first().waitFor({ state: 'detached' })
  assert.equal(await x.page.locator('main').innerHTML(), original)
  console.log('X mobile post, author protection, list, reply, quote and restore OK')
  await x.close()
} finally {
  await browser.close()
}
