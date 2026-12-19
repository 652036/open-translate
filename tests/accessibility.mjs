import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import test from 'node:test'
import { setup } from './e2e/harness.mjs'

// Test-only injection into our own extension views. axe-core is never bundled.
test('workspace and popup axe checks in both themes and locales', async (t) => {
  const { app, goto, site, ctx, base, save } = await setup(t)
  const script = await readFile('node_modules/axe-core/axe.min.js', 'utf8')
  const result = {}
  async function check(page, key) {
    if (!(await page.evaluate(() => !!window.axe))) await page.evaluate(script)
    await page.evaluate(async () => {
      await document.fonts.ready
      await new Promise(requestAnimationFrame)
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => a instanceof CSSTransition)
          .map((a) => a.finished.catch(() => {})),
      )
    })
    const violations = await page.evaluate(async () => {
      const report = await window.axe.run({
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      })
      return report.violations.map((r) => ({
        id: r.id,
        detail: r.nodes.map((n) => ({ target: n.target, summary: n.failureSummary })),
      }))
    })
    if (violations.length) result[key] = violations
  }
  const { page } = await site('<article>Test site</article>')
  for (const locale of ['zh', 'en']) {
    for (const theme of ['light', 'dark']) {
      await save({ theme, locale })
      await app.bringToFront()
      await app.locator('html[data-theme="' + theme + '"][lang^="' + locale + '"]').waitFor()
      const id = locale + '/' + theme + '/'
      for (const route of [
        'text',
        'documents',
        'glossary',
        'library',
        'services?engine=openai',
        'privacy',
        'settings',
        'sites',
      ]) {
        await goto(route)
        await check(app, id + route)
      }
      await page.bringToFront()
      const [popup] = await Promise.all([
        ctx.waitForEvent('page'),
        app.evaluate((url) => chrome.tabs.create({ url, active: false }), base + 'popup.html'),
      ])
      await popup.setViewportSize({ width: 376, height: 620 })
      await popup.locator('.big:not(:disabled)').waitFor({ timeout: 6000 })
      await check(popup, id + 'popup')
      await popup.close()
    }
  }
  await writeFile('test-results/axe.json', JSON.stringify(result, null, 2))
  assert.deepEqual(Object.keys(result), [], 'See test-results/axe.json')
})
