import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setup, eventually } from './harness.mjs'

test('translate, star, review, search and export a spreadsheet-safe CSV', async (t) => {
  const { app, goto, rpc, calls } = await setup(t)
  await app.getByLabel('原文', { exact: true }).fill('=Hello')
  await app.getByLabel('原文', { exact: true }).press('Control+Enter')
  await app.locator('.translation').filter({ hasText: '译文 =Hello' }).waitFor()
  assert.equal(calls[0].text, '=Hello')
  await app.getByTitle('收藏译文').click()
  await eventually(async () => (await rpc('items')).length === 1)
  await goto('library')
  await app.locator('.saved').waitFor()
  await app.getByRole('button', { name: '卡片复习' }).click()
  await app.getByRole('button', { name: '显示译文' }).click()
  assert.equal(await app.locator('.study p').textContent(), '译文 =Hello')
  await app.getByRole('button', { name: '结束复习' }).click()
  await app.getByPlaceholder('搜索原文或译文').fill('missing')
  assert.equal(await app.locator('.saved').count(), 0)
  await app.getByPlaceholder('搜索原文或译文').fill('Hello')
  const [csv] = await Promise.all([
    app.waitForEvent('download'),
    app.getByRole('button', { name: 'CSV' }).click(),
  ])
  assert.match(await readFile(await csv.path(), 'utf8'), /"'=Hello"/)
  await app.getByTitle('移除收藏').click()
  await eventually(async () => (await rpc('items')).length === 0)
})
test('save and test a provider using a synthetic credential; key never appears in config or backup', async (t) => {
  const { ctx, app, goto, rpc } = await setup(t)
  const placeholder = 'test-value-no-real-token'
  let requests = 0
  await ctx.route('https://api.openai.com/**', async (route) => {
    const request = route.request()
    assert.equal(request.headers().authorization, 'Bearer ' + placeholder)
    assert.equal(request.method(), 'POST')
    assert.equal(request.postDataJSON().messages[1].content, 'Hello, world!')
    requests++
    await route.fulfill({ json: { choices: [{ message: { content: '你好，世界！' } }] } })
  })
  await goto('services?engine=openai')
  await app.locator('#api-key').fill(placeholder)
  await app.getByRole('button', { name: '保存并测试' }).click()
  await app.getByText('Hello, world! → 你好，世界！').waitFor()
  assert.equal(requests, 1)
  const config = await rpc('config')
  assert.equal(config.approved, true)
  assert.deepEqual(config.configured, ['openai'])
  assert.ok(!JSON.stringify(config).includes(placeholder))
  await goto('privacy')
  const [download] = await Promise.all([
    app.waitForEvent('download'),
    app.getByRole('button', { name: '导出' }).click(),
  ])
  const json = await readFile(await download.path(), 'utf8')
  assert.ok(!json.includes(placeholder))
  assert.equal(JSON.parse(json).preferences.profiles, undefined)
  await goto('services')
  app.once('dialog', (d) => d.accept())
  await app.getByTitle('删除密钥').click()
  await eventually(async () => (await rpc('config')).configured.length === 0)
})
test('glossary editor and import, site CSS validation, dark mode and UI language persist', async (t) => {
  const { app, goto, rpc } = await setup(t)
  await goto('glossary')
  await app.getByLabel('原词').fill('translate')
  await app.getByLabel('指定译法').fill('翻译')
  await app.locator('.term-form [type=submit]').click()
  await app.locator('.term-item').waitFor()
  await app.locator('input[accept=".json,.tsv,.txt"]').setInputFiles({
    name: 'terms.tsv',
    mimeType: 'text/plain',
    buffer: Buffer.from('Open Translate\t开译\tzh-CN'),
  })
  await eventually(async () => (await rpc('config')).settings.glossary.length === 2)
  await goto('sites')
  await app.getByPlaceholder('example.org / *.example.org').fill('news.example')
  await app.getByPlaceholder('.sidebar, .private').fill(':(')
  await app.getByRole('button', { name: '保存规则' }).click()
  await app.getByText('CSS 选择器无效').waitFor()
  assert.equal((await rpc('config')).settings.rules.length, 0)
  await app.getByPlaceholder('.sidebar, .private').fill('.private')
  await app.getByRole('button', { name: '保存规则' }).click()
  await eventually(async () => (await rpc('config')).settings.rules.length === 1)
  await goto('settings')
  await app.getByRole('button', { name: '深色' }).click()
  await app.getByRole('button', { name: 'English' }).click()
  await app.getByRole('heading', { name: 'Reading & controls' }).waitFor()
  await app.reload()
  await app.locator('html[lang=en][data-theme=dark]').waitFor()
})
test('all workspace routes fit narrow, tablet and desktop viewports', async (t) => {
  const { app, goto, save } = await setup(t)
  const overflow = []
  for (const locale of ['zh', 'en']) {
    await save({ locale }, false)
    await app.reload()
    for (const width of [360, 768, 1024, 1440]) {
      await app.setViewportSize({ width, height: 800 })
      for (const page of [
        'text',
        'documents',
        'privacy',
        'sites',
        'settings',
        'glossary',
        'library',
        'services',
      ]) {
        await goto(page)
        if (page === 'text' && width === 360) {
          const cta = await app.locator('.tool-footer .primary').boundingBox()
          assert.ok(cta && cta.y + cta.height <= 800, 'Translate button fits on a phone-sized viewport')
        }
        const actual = await app.evaluate(() => document.documentElement.scrollWidth)
        if (actual > width + 1) overflow.push({ page, locale, width, actual })
        if (width === 360 && locale === 'zh')
          await app.screenshot({ path: 'test-results/mobile-' + page + '.png' })
      }
    }
  }
  assert.deepEqual(overflow, [])
})
test('AI instructions are per-service, context is scoped to the workspace, bounded and stripped of URLs', async (t) => {
  const { app, ctx, goto, rpc, site } = await setup(t)
  const requests = []
  await ctx.route('https://api.openai.com/**', async (route) => {
    const body = route.request().postDataJSON()
    requests.push(body.messages)
    const text = body.messages[1].content
    const output =
      '测试译文' + requests.length + Array.from(text.matchAll(/⟦\d+⟧/g), (m) => m[0]).join('')
    await route.fulfill({ json: { choices: [{ message: { content: output } }] } })
  })
  await goto('services?engine=openai')
  await app.locator('#api-key').fill('synthetic')
  await app.getByLabel('额外翻译要求', { exact: false }).fill('Keep product names')
  const context = app.getByRole('switch', { name: '参考上一段' })
  assert.equal(await context.getAttribute('aria-checked'), 'false')
  await context.click()
  await app.getByRole('button', { name: '保存并测试' }).click()
  await eventually(async () => (await rpc('config')).settings.profiles.openai?.context)
  await app.getByText('Hello, world! → 测试译文1').waitFor()
  await goto('text')
  const area = app.getByLabel('原文', { exact: true })
  await area.fill(
    'Long '.repeat(114) + 'tail https://example.com/hidden user@example.org\nNext paragraph',
  )
  await area.press('Control+Enter')
  await app.locator('.translation').filter({ hasText: '测试译文3' }).waitFor()
  const data = JSON.parse(requests[2][1].content)
  assert.ok(requests.every((messages) => messages[0].content.includes('Keep product names')))
  assert.equal(data.text, 'Next paragraph')
  assert.ok(data.previous.length <= 480 && data.previous.endsWith('tail'))
  assert.ok(
    !JSON.stringify(requests).includes('example.com/hidden') &&
      !JSON.stringify(requests).includes('user@example.org'),
  )
  const { page, command } = await site(
    '<article><p>First public web paragraph</p><p>Second web paragraph</p></article>',
  )
  await command('start')
  await eventually(async () => (await page.locator('[data-open-translate=translation]').count()) === 2)
  assert.deepEqual(
    requests
      .slice(3)
      .map((m) => m[1].content)
      .sort(),
    ['First public web paragraph', 'Second web paragraph'],
  )
})
test('Web context only includes an eligible adjacent source, is scoped separately and excluded after revocation', async (t) => {
  const { app, ctx, goto, rpc, site, save } = await setup(t)
  const sent = []
  await ctx.route('https://api.openai.com/**', async (route) => {
    const body = route.request().postDataJSON()
    const content = body.messages[1].content
    const data = content.startsWith('{') ? JSON.parse(content) : { text: content }
    sent.push(data)
    const markers = Array.from(data.text.matchAll(/⟦\d+⟧/g), (m) => m[0]).join('')
    await route.fulfill({
      json: { choices: [{ message: { content: '译文' + sent.length + markers } }] },
    })
  })
  await goto('services?engine=openai')
  await app.locator('#api-key').fill('test-only')
  const toggle = app.getByRole('switch', { name: '网页上下文', exact: true })
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await toggle.click()
  await app.getByRole('button', { name: '保存并测试' }).click()
  await eventually(async () => (await rpc('config')).settings.profiles.openai?.pageContext)
  assert.equal((await rpc('config')).settings.profiles.openai?.context, undefined)
  await app.getByText('Hello, world! → 译文1').waitFor()
  const { page, command } = await site(`<html lang="en"><article>
    <section><h2>The harbour</h2><p>Docks near <a href="/private">the city</a>. @PrivateName <code>privateCode</code> <span style="display:none">secretHidden</span></p><p>It opens at nine.</p>
    <p hidden>not visible</p><p>First after hidden.</p></section>
    <section><p>Another section.</p><p lang="fr">Un autre sujet.</p></section>
  </article></html>`)
  await command('start')
  await eventually(async () => (await page.locator('[data-open-translate=translation]').count()) === 6)
  assert.equal(sent.find((s) => s.text.startsWith('Docks')).previous, 'The harbour')
  const context = sent.find((s) => s.text === 'It opens at nine.').previous
  assert.match(context, /Docks near the city/)
  for (const phrase of ['First after hidden.', 'Another section.', 'Un autre sujet.']) {
    assert.equal(sent.find((s) => s.text === phrase).previous, undefined)
  }
  assert.doesNotMatch(JSON.stringify(sent), /secretHidden|PrivateName|privateCode|not visible|\/private/)
  await command('stop')
  await save({ profiles: { openai: {} } })
  sent.length = 0
  await command('start')
  await eventually(async () => (await page.locator('[data-open-translate=translation]').count()) === 6)
  assert.ok(sent.length >= 6 && sent.every((s) => !s.previous))
})

test('Site Rules pre-fills domain and path, shows built-in profile status, saves overrides, and strips provider on export', async (t) => {
  const { app, goto, rpc } = await setup(t)
  await goto('sites?domain=github.com&path=/org/repo/issues/1')
  assert.equal(await app.getByPlaceholder('example.org / *.example.org').inputValue(), 'github.com')
  assert.equal(await app.getByPlaceholder('/docs').inputValue(), '/org/repo/issues/1')
  await app
    .locator('.callout')
    .filter({ hasText: /内置站点适配已启用|Built-in site profile active/ })
    .waitFor()
  await app.locator('.card').getByLabel('翻译服务').selectOption('bing')
  await app.getByLabel('显示模式').selectOption('only')
  await app.getByLabel('翻译范围').selectOption('full')
  await app.getByRole('button', { name: '保存规则' }).click()
  await eventually(async () => (await rpc('config')).settings.rules.length === 1)
  const [rule] = (await rpc('config')).settings.rules
  assert.equal(rule.domain, 'github.com')
  assert.equal(rule.path, '/org/repo/issues/1')
  assert.equal(rule.provider, 'bing')
  assert.equal(rule.mode, 'only')
  assert.equal(rule.scope, 'full')
  await goto('privacy')
  const [download] = await Promise.all([
    app.waitForEvent('download'),
    app.getByRole('button', { name: '导出' }).click(),
  ])
  const exported = JSON.parse(await readFile(await download.path(), 'utf8'))
  assert.equal(exported.preferences.rules[0].path, '/org/repo/issues/1')
  assert.equal(exported.preferences.rules[0].provider, undefined)
})
