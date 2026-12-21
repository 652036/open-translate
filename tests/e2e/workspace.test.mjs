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

test('v2 backup export with bookmarks, import review modal (merge/replace & opt-ins), and v1 compatibility', async (t) => {
  const { app, goto, rpc, save } = await setup(t)
  await save({
    hover: true,
    hoverKey: 'Shift',
    tripleSpace: true,
    subtitles: true,
    pageCaptions: false,
    captionPreload: false,
    minuteLimits: { google: 33, bing: 12 },
    rules: [{ domain: 'auto.example', action: 'auto', captionSelector: '.active-cue' }],
    glossary: [{ from: 'Open Translate', to: '开译', target: 'zh-CN' }],
  })
  await rpc('add', {
    original: 'Good morning',
    translation: '早上好',
    source: 'en',
    target: 'zh-CN',
  })

  await goto('privacy')
  await app.getByRole('switch', { name: '导出时包含已收藏译文' }).click()
  const [download] = await Promise.all([
    app.waitForEvent('download'),
    app.getByRole('button', { name: '导出' }).click(),
  ])
  const exportedText = await readFile(await download.path(), 'utf8')
  const exported = JSON.parse(exportedText)
  assert.equal(exported.version, 2)
  assert.equal(exported.bookmarks.length, 1)
  assert.equal(exported.preferences.hover, true)
  assert.equal(exported.preferences.minuteLimits.google, 33)

  // Reset local state to different values and add a local rule, glossary term, and bookmark
  await save({
    hover: false,
    hoverKey: 'Alt',
    tripleSpace: false,
    subtitles: false,
    pageCaptions: true,
    captionPreload: true,
    minuteLimits: { google: 5 },
    rules: [{ domain: 'local.example', action: 'never' }],
    glossary: [{ from: 'LocalOnly', to: '本地', target: 'zh-CN' }],
  })
  await rpc('importBookmarks', {
    items: [{ original: 'Local phrase', translation: '本地短语', source: 'en', target: 'zh-CN' }],
    mode: 'replace',
  })

  // Import in default Merge mode with opt-ins unchecked
  await app.locator('input[accept=".json"]').setInputFiles({
    name: 'open-translate-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(exportedText),
  })
  const dialog = app.getByRole('dialog', { name: '确认导入备份' })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await dialog.waitFor({ state: 'detached' })

  const mergedConfig = await rpc('config')
  assert.equal(mergedConfig.settings.hover, false)
  assert.equal(mergedConfig.settings.minuteLimits.google, 5)
  assert.equal(mergedConfig.settings.rules.length, 2)
  assert.equal(mergedConfig.settings.rules.find((r) => r.domain === 'auto.example')?.action, 'manual')
  assert.equal(
    mergedConfig.settings.rules.find((r) => r.domain === 'auto.example')?.captionSelector,
    undefined,
  )
  assert.equal(mergedConfig.settings.glossary.length, 2)
  assert.equal((await rpc('items')).length, 2)

  // Now import again with Replace mode and BOTH opt-in checkboxes checked
  await app.locator('input[accept=".json"]').setInputFiles({
    name: 'open-translate-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(exportedText),
  })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: '替换全部' }).click()
  await dialog.getByLabel('恢复触发、字幕与频率限制设置', { exact: false }).check()
  await dialog.getByLabel('保留自动翻译规则与字幕选择器', { exact: false }).check()
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await dialog.waitFor({ state: 'detached' })

  const restoredConfig = await rpc('config')
  assert.equal(restoredConfig.settings.hover, true)
  assert.equal(restoredConfig.settings.hoverKey, 'Shift')
  assert.equal(restoredConfig.settings.tripleSpace, true)
  assert.equal(restoredConfig.settings.subtitles, true)
  assert.equal(restoredConfig.settings.pageCaptions, false)
  assert.equal(restoredConfig.settings.captionPreload, false)
  assert.deepEqual(restoredConfig.settings.minuteLimits, { google: 33, bing: 12 })
  assert.equal(restoredConfig.settings.rules.length, 1)
  assert.equal(restoredConfig.settings.rules[0].action, 'auto')
  assert.equal(restoredConfig.settings.rules[0].captionSelector, '.active-cue')
  assert.equal((await rpc('items')).length, 1)

  // Verify v1 backup file still imports cleanly
  const v1 = JSON.stringify({
    version: 1,
    preferences: { glossary: [{ from: 'Legacy', to: '旧版' }] },
  })
  await app.locator('input[accept=".json"]').setInputFiles({
    name: 'v1.json',
    mimeType: 'application/json',
    buffer: Buffer.from(v1),
  })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal((await rpc('config')).settings.glossary.length, 2)
})

test('glossary language filter, TSV round-trip, bulk delete, and library JSON import/edit/promote/flashcards', async (t) => {
  const { app, goto, rpc, save } = await setup(t)
  await save({
    glossary: [
      { from: 'Cat', to: '猫', target: 'zh-CN' },
      { from: 'Dog', to: '犬', target: 'ja' },
      { from: 'Brand', to: 'Brand' },
    ],
  })
  await goto('glossary')
  await app.getByLabel('按目标语言筛选').selectOption('ja')
  assert.equal(await app.locator('.term-item').count(), 1)

  const [tsvDownload] = await Promise.all([
    app.waitForEvent('download'),
    app.getByRole('button', { name: 'TSV' }).click(),
  ])
  const tsvText = await readFile(await tsvDownload.path(), 'utf8')
  assert.equal(tsvText.trim(), 'Dog\t犬\tja')

  // Bulk delete filtered (ja) term with confirmation
  await app.getByRole('button', { name: '删除匹配项' }).click()
  const delDialog = app.getByRole('dialog', { name: '删除匹配的术语' })
  await delDialog.waitFor()
  await delDialog.getByRole('button', { name: '确认删除' }).click()
  await delDialog.waitFor({ state: 'detached' })
  assert.equal((await rpc('config')).settings.glossary.length, 2)

  // Re-import the exported TSV cleanly
  await app.locator('input[accept=".json,.tsv,.txt"]').setInputFiles({
    name: 'glossary.tsv',
    mimeType: 'text/tab-separated-values',
    buffer: Buffer.from(tsvText),
  })
  await eventually(async () => (await rpc('config')).settings.glossary.length === 3)

  // Saved translations: JSON import, JSON export, inline edit, glossary promotion, flashcards
  await goto('library')
  const sampleBookmarks = [
    { original: 'Alpha', translation: '阿尔法', source: 'en', target: 'zh-CN', created: 1000 },
    { original: 'Beta', translation: '贝塔', source: 'en', target: 'zh-CN', created: 2000 },
  ]
  await app.locator('input[accept=".json"]').setInputFiles({
    name: 'saved.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(sampleBookmarks)),
  })
  const importDialog = app.getByRole('dialog', { name: '导入已收藏译文' })
  await importDialog.waitFor()
  await importDialog.getByRole('button', { name: '确认导入' }).click()
  await importDialog.waitFor({ state: 'detached' })
  await eventually(async () => (await app.locator('.saved').count()) === 2)

  // Export JSON
  const [jsonDownload] = await Promise.all([
    app.waitForEvent('download'),
    app.getByRole('button', { name: 'JSON' }).click(),
  ])
  const exportedSaved = JSON.parse(await readFile(await jsonDownload.path(), 'utf8'))
  assert.equal(exportedSaved.length, 2)

  // Inline edit first saved card
  await app.locator('.saved').first().getByTitle('编辑收藏').click()
  await app.locator('.saved-edit textarea').nth(1).fill('贝塔（已编辑）')
  await app.locator('.saved-edit').getByRole('button', { name: '保存' }).click()
  await app.locator('.saved').first().getByText('贝塔（已编辑）').waitFor()

  // Promote first saved card to glossary
  await app.locator('.saved').first().getByTitle('加入术语库').click()
  await eventually(async () =>
    (await rpc('config')).settings.glossary.some((g) => g.from === 'Beta' && g.to === '贝塔（已编辑）'),
  )

  // Flashcards: shuffle, next, previous, speech buttons
  await app.getByRole('button', { name: '卡片复习' }).click()
  await app.locator('.study').waitFor()
  const shuffleBtn = app.getByRole('button', { name: '随机顺序' })
  assert.equal(await shuffleBtn.getAttribute('aria-pressed'), 'false')
  await shuffleBtn.click()
  assert.equal(await shuffleBtn.getAttribute('aria-pressed'), 'true')
  assert.equal(await app.getByRole('button', { name: '上一张' }).isDisabled(), true)
  await app.getByTitle('朗读原文').waitFor()
  await app.getByRole('button', { name: '显示译文' }).click()
  await app.getByTitle('朗读译文').waitFor()
  await app.getByRole('button', { name: '下一张' }).click()
  await app.locator('.study-bar small').filter({ hasText: '2 / 2' }).waitFor()
  await app.getByRole('button', { name: '上一张' }).click()
  await app.locator('.study-bar small').filter({ hasText: '1 / 2' }).waitFor()
})
