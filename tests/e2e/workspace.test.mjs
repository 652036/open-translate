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
  let catalogs = 0
  await ctx.route('https://api.openai.com/**', async (route) => {
    const request = route.request()
    assert.equal(request.headers().authorization, 'Bearer ' + placeholder)
    if (request.method() === 'GET') {
      assert.equal(request.url(), 'https://api.openai.com/v1/models')
      assert.equal(request.postData(), null)
      catalogs++
      return route.fulfill({ json: { data: [{ id: 'fixture-new' }, { id: 'fixture-other' }] } })
    }
    assert.equal(request.method(), 'POST')
    assert.equal(request.postDataJSON().model, 'fixture-new')
    assert.equal(request.postDataJSON().messages[1].content, 'Hello, world!')
    requests++
    await route.fulfill({ json: { choices: [{ message: { content: '你好，世界！' } }] } })
  })
  await goto('services?engine=openai')
  assert.equal(await app.locator('.service-submit button').count(), 3)
  assert.equal(await app.locator('#api-key').getAttribute('type'), 'password')
  await app.locator('#api-key').fill(placeholder)
  await app.getByRole('button', { name: '拉取模型' }).click()
  await app.locator('select#service-model').selectOption('fixture-new')
  assert.equal(catalogs, 1)
  assert.equal(requests, 0)
  assert.deepEqual((await rpc('config')).configured, [])
  await app.getByRole('button', { name: '保存' }).click()
  await eventually(async () => (await rpc('config')).configured.includes('openai'))
  assert.equal((await rpc('config')).settings.provider, 'google')
  assert.equal(requests, 0)
  await app.getByRole('button', { name: '测试' }).click()
  await app.getByText('Hello, world! → 你好，世界！').waitFor()
  assert.equal(requests, 1)
  assert.equal((await rpc('config')).settings.provider, 'google')
  await app.getByRole('button', { name: '设为默认' }).click()
  await eventually(async () => (await rpc('config')).settings.provider === 'openai')
  const config = await rpc('config')
  assert.equal(config.approved, true)
  assert.equal(config.settings.provider, 'openai')
  assert.equal(config.settings.profiles.openai.model, 'fixture-new')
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
  assert.equal(await app.locator('#api-key').getAttribute('type'), 'password')
  assert.equal(await app.locator('#api-key').inputValue(), '')
  await app.getByRole('button', { name: '拉取模型' }).click()
  await app.locator('select#service-model').waitFor()
  assert.equal(await app.locator('select#service-model').inputValue(), 'fixture-new')
  assert.equal(catalogs, 2)
  await app.getByRole('button', { name: '显示密钥' }).click()
  await eventually(async () => (await app.locator('#api-key').inputValue()) === placeholder)
  assert.equal(await app.locator('#api-key').getAttribute('type'), 'text')
  app.once('dialog', (d) => d.accept())
  await app.getByTitle('删除密钥').click()
  await eventually(async () => (await rpc('config')).configured.length === 0)
  assert.equal(await app.locator('#api-key').inputValue(), '')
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
  await app.getByRole('button', { name: '设为默认' }).click()
  await eventually(async () => (await rpc('config')).settings.profiles.openai?.context)
  await app.getByRole('button', { name: '测试' }).click()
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
  await app.getByRole('button', { name: '设为默认' }).click()
  await eventually(async () => (await rpc('config')).settings.profiles.openai?.pageContext)
  assert.equal((await rpc('config')).settings.profiles.openai?.context, undefined)
  await app.getByRole('button', { name: '测试' }).click()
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
test('named custom profiles isolate credentials and inactive edits keep open translated tabs active', async (t) => {
  const { app, ctx, goto, rpc, site, save } = await setup(t)
  const hits = []
  await ctx.route('https://api.openai.com/**', async (route) => {
    hits.push({ host: 'work', auth: route.request().headers().authorization })
    await route.fulfill({ json: { choices: [{ message: { content: '工作译文' } }] } })
  })
  await ctx.route('https://openrouter.ai/**', async (route) => {
    hits.push({ host: 'personal', auth: route.request().headers().authorization })
    await route.fulfill({ json: { choices: [{ message: { content: '个人译文' } }] } })
  })
  await save({ provider: 'google' }, true)
  const { page, command } = await site(
    '<html lang="en"><article><p>Keep this tab translated while configuring another service.</p></article></html>',
  )
  await command('start')
  await eventually(async () => (await page.locator('[data-open-translate=translation]').count()) === 1)
  const initialConnection = (await rpc('config')).settings.connectionId

  await goto('services?engine=custom')
  await app.getByRole('button', { name: '新建配置' }).click()
  await app.getByLabel('配置名称').fill('Work Relay')
  await app.locator('input[type=url]').fill('https://api.openai.com/v1/chat/completions')
  await app.locator('#api-key').fill('work-secret')
  await app.getByRole('button', { name: '保存' }).click()
  await eventually(async () => (await rpc('config')).configured.length === 1)
  const afterWork = await rpc('config')
  const workId = afterWork.configured[0]
  assert.equal(afterWork.settings.provider, 'google')
  assert.equal(afterWork.settings.connectionId, initialConnection)
  assert.equal(afterWork.settings.profiles[workId].name, 'Work Relay')
  assert.equal(await page.locator('[data-open-translate=translation]').count(), 1)

  await app.getByRole('button', { name: '测试' }).click()
  await app.getByText('Hello, world! → 工作译文').waitFor()
  assert.equal((await rpc('config')).settings.provider, 'google')
  assert.deepEqual(hits[0], { host: 'work', auth: 'Bearer work-secret' })

  await app.getByRole('button', { name: '新建配置' }).click()
  await app.getByLabel('配置名称').fill('Personal Relay')
  await app.locator('input[type=url]').fill('https://openrouter.ai/api/v1/chat/completions')
  await app.locator('#api-key').fill('personal-secret')
  await app.getByRole('button', { name: '设为默认' }).click()
  await eventually(async () => (await rpc('config')).configured.length === 2)
  const afterPersonal = await rpc('config')
  const personalId = afterPersonal.settings.provider
  assert.notEqual(personalId, workId)
  assert.equal(afterPersonal.settings.profiles[personalId].name, 'Personal Relay')

  await app.getByRole('button', { name: '测试' }).click()
  await app.getByText('Hello, world! → 个人译文').waitFor()
  assert.deepEqual(hits[1], { host: 'personal', auth: 'Bearer personal-secret' })

  // Remove key from inactive Work Relay without switching active provider
  await app.getByLabel('翻译服务', { exact: true }).last().selectOption(workId)
  app.once('dialog', (d) => d.accept())
  await app.getByTitle('删除密钥').click()
  await eventually(async () => (await rpc('config')).configured.length === 1)
  assert.equal((await rpc('config')).settings.provider, personalId)
  assert.deepEqual((await rpc('config')).configured, [personalId])
})
