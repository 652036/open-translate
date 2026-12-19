import assert from 'node:assert/strict'
import { firefox } from 'playwright'
import { setup } from './userscript-harness.mjs'
// This exercises the engine with a simulated manager, not a Firefox add-on install.
const browser = await firefox.launch({ headless: true })
try {
  const { ball, host, screen, output, requests, button, popup, page, close } = await setup(browser, {
    csp: true,
  })
  console.log('Firefox', browser.version(), 'offline manager fixture')
  page.setDefaultTimeout(10000)
  assert.equal((await requests()).length, 0)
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
  await output.nth(2).waitFor()
  await page.keyboard.press('Alt+a')
  await output.first().waitFor({ state: 'detached' })
  assert.equal(await page.locator('article [data-ot-concealed]').count(), 0)
  assert.equal(await popup.count(), 0)
  console.log('Restore, only mode and keyboard OK')
  await close()
} finally {
  await browser.close()
}
