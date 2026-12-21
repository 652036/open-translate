import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { setup, eventually, translation } from '../tests/e2e/harness.mjs'
import assert from 'node:assert/strict'
import {
  launch,
  captureMicrosoft,
  captureTwitter,
  captureUserscript,
} from '../tests/userscript-harness.mjs'

const browser = await launch()
try {
  await captureUserscript(browser, 'docs/screenshots')
  await captureTwitter(browser, 'docs/screenshots')
  await captureMicrosoft(browser, 'docs/screenshots')
} finally {
  await browser.close()
}
if (process.argv.includes('--userscript')) process.exit(0)

const live = process.argv.includes('--live')
const preset = 'tests/fixtures/demonstration.json'
const samples = live ? {} : JSON.parse(await readFile(preset, 'utf8'))
const path = (name) => 'docs/screenshots/' + name + '.png'
await mkdir('docs/screenshots', { recursive: true })
let teardown
const { app, site, save, stub, ctx, base, goto } = await setup({
  after: (fn) => {
    teardown = fn
  },
})
try {
  const { request } = live ? await import('../src/background/provider.ts') : {}
  stub(async (text) => {
    if (samples[text]) return samples[text]
    if (!live) throw new Error('Missing demo translation: ' + text)
    const translated = await request({
      provider: 'google',
      source: 'auto',
      target: 'zh-CN',
      tone: 'natural',
      text,
    })
    console.log(text, '→', translated)
    samples[text] = translated
    return translated
  })
  await save({ style: 'line', scale: 92 })
  const html = await readFile('tests/fixtures/article.html', 'utf8')
  const { page, command } = await site(html, 'fieldnotes.example')
  await page.setViewportSize({ width: 1216, height: 850 })
  const [popup] = await Promise.all([
    ctx.waitForEvent('page'),
    app.evaluate((url) => chrome.tabs.create({ url, active: false }), base + 'popup.html'),
  ])
  await popup.setViewportSize({ width: 376, height: 620 })
  await popup.locator('.big:not(:disabled)').waitFor({ timeout: 5000 })
  await popup.locator('main.popup').screenshot({ path: path('popup'), animations: 'disabled' })
  await popup.close()
  await page.bringToFront()
  await command('start')
  await eventually(async () => (await page.locator(translation).count()) === 4, 30000)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: path('reading'), animations: 'disabled', fullPage: true })
  await app.bringToFront()
  await app.setViewportSize({ width: 1320, height: 815 })
  await goto('text')
  await app.getByText('试试例句').click()
  await app.getByLabel('原文', { exact: true }).press('Control+Enter')
  await app.locator('.translation:not(.placeholder)').waitFor({ timeout: 20000 })
  await app.locator('.pane-footer [title="收藏译文"]').waitFor()
  await app.locator('h1:visible').click()
  await app.evaluate(() => document.fonts.ready)
  await app.screenshot({ path: path('workspace'), animations: 'disabled' })
  await app.setViewportSize({ width: 360, height: 800 })
  const box = await app.locator('.tool-footer button.primary').boundingBox()
  console.log('Mobile CTA', box)
  assert.ok(box && box.y + box.height <= 800)
  await app.screenshot({ path: 'test-results/mobile-done.png' })
  await app.setViewportSize({ width: 1320, height: 815 })
  await app.setViewportSize({ width: 1320, height: 1040 })
  await goto('documents')
  await app.getByText('打开字幕示例').click()
  await app.locator('.doc-run button.primary').click()
  await app.waitForFunction(
    () => document.querySelectorAll('.doc-row .translated').length === 3,
    undefined,
    { timeout: 30000 },
  )
  await app.locator('.notice').waitFor({ state: 'detached' })
  await app.screenshot({ path: path('captions'), animations: 'disabled', fullPage: true })
  console.log('Rendered', Object.keys(samples).length, 'sample segments')
} finally {
  if (live && Object.keys(samples).length)
    await writeFile(preset, JSON.stringify(samples, null, 2) + '\n')
  await teardown()
}
