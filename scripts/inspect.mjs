import { launch } from '../tests/e2e/browser.mjs'
const { ctx, app, base, rpc, errors } = await launch()
try {
  console.log('loaded', base, (await rpc('config')).settings.locale)
  await rpc('save', { patch: { locale: 'zh', target: 'zh-CN', theme: 'light' } })
  await app.reload()
  for (const route of process.argv.slice(2).length
    ? process.argv.slice(2)
    : ['text', 'documents', 'settings', 'sites', 'services', 'glossary', 'library', 'privacy']) {
    await app.goto(base + 'app.html#' + route)
    await app.waitForSelector('main h1:visible')
    await app.evaluate(() => document.fonts.ready)
    console.log(route, await app.locator('main h1:visible').first().innerText())
    await app.screenshot({ path: 'test-results/' + route + '.png' })
  }
  const popup = await ctx.newPage()
  await popup.setViewportSize({ width: 376, height: 600 })
  await popup.goto(base + 'popup.html')
  await popup.waitForSelector('.popup')
  await popup.screenshot({ path: 'test-results/popup.png' })
  console.log('errors', errors)
} finally {
  await ctx.close()
}
