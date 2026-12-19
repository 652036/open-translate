import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { launch, setup, script } from './userscript-harness.mjs'

let browser
before(async () => {
  browser = await launch()
})
after(() => browser?.close())
async function fixture(t, options) {
  const result = await setup(browser, options)
  t.after(async () => {
    if (!t.passed)
      await result.page
        .screenshot({ path: `test-results/failed-script-${t.name.split(' ')[0]}.png` })
        .catch(() => {})
    await result.close()
  })
  return result
}
async function boxCenter(ball) {
  const { x, y, width, height } = await ball.boundingBox()
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
}
async function checkFit({ popup, page }) {
  const bounds = await popup.boundingBox()
  const size = page.viewportSize()
  assert.ok(
    bounds &&
      bounds.x >= 0 &&
      bounds.y >= 0 &&
      bounds.x + bounds.width <= size.width + 1 &&
      bounds.y + bounds.height <= size.height + 1,
    JSON.stringify(bounds),
  )
  const spill = await popup.locator('.ot-body').evaluate((node) => node.scrollWidth - node.clientWidth)
  assert.ok(
    spill <= 1,
    (await popup.getAttribute('data-screen')) + ' horizontally overflows by ' + spill + 'px',
  )
}

test('Metadata is self contained, reproducible and limited to manager APIs', async () => {
  const { version } = JSON.parse(await readFile('package.json', 'utf8'))
  assert.ok(script.startsWith('// ==UserScript==\n'))
  const header = script.split('// ==/UserScript==')[0]
  assert.equal(header.match(/@version\s+(\S+)/)[1], version)
  assert.match(header, /@noframes/)
  assert.match(header, /@connect\s+translate\.googleapis\.com/)
  assert.doesNotMatch(header, /@(?:connect\s+\*|grant\s+unsafeWindow|require|resource)/)
  assert.doesNotMatch(script, /\bchrome\.(storage|runtime|tabs|permissions)|\beval\(|\bnew Function\(/)
})

test('One-click bilingual mode on strict CSP, dynamic content, faithful restore and no page leakage', async (t) => {
  const { page, host, controls, ball, popup, output, requests } = await fixture(t, { csp: true })
  assert.equal(await controls.locator('.float').count(), 0)
  assert.equal(await controls.count(), 1)
  assert.equal(await host.count(), 1)
  assert.deepEqual(await boxCenter(ball), { x: 1258, y: 366 })
  const body = await page.locator('body').innerHTML()
  await page.evaluate(() => {
    window.original = document.querySelector('#rich a')
    window.original.addEventListener('click', (e) => {
      e.preventDefault()
      window.linkClicked = true
    })
    document.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, code: 'KeyA', bubbles: true }))
  })
  await ball.evaluate((b) => b.click())
  await ball.hover()
  await host
    .getByRole('tooltip')
    .getByText(/Google/)
    .waitFor()
  await host.getByRole('button', { name: '翻译面板' }).waitFor()
  assert.deepEqual(await requests(), [])
  assert.equal(await popup.count(), 0)
  await ball.click()
  await output.nth(2).waitFor()
  assert.equal(await popup.count(), 0)
  assert.equal(await ball.getAttribute('aria-pressed'), 'true')
  assert.match(await page.locator('#one .text').innerText(), /译文 Only a few/)
  const calls = await requests()
  assert.equal(calls.length, 3)
  for (const r of calls) {
    assert.equal(new URL(r.url).hostname, 'translate.googleapis.com')
    assert.equal(r.anonymous, true)
    assert.equal(r.redirect, 'error')
    assert.equal(r.target, 'zh-CN')
    assert.doesNotMatch(r.text, /Hidden|No translation|Never translate|Draft|Private|简体中文/)
  }
  await page.evaluate(() => {
    const extra = document.createElement('p')
    extra.id = 'extra'
    extra.textContent = 'Added later.'
    document.querySelector('article').append(extra)
  })
  await page.locator('#extra .text').waitFor()
  await ball.click()
  await output.first().waitFor({ state: 'detached' })
  await page.locator('#extra').evaluate((n) => n.remove())
  assert.equal(await page.locator('body').innerHTML(), body)
  await page.locator('#rich a').click()
  assert.equal(
    await page.evaluate(
      () => window.original === document.querySelector('#rich a') && window.linkClicked,
    ),
    true,
  )
  assert.equal(await page.title(), 'The Morning Train')
  assert.equal(
    await page.evaluate(
      () => location.hash + document.documentElement.lang + document.documentElement.dataset.theme,
    ),
    '#articleenfixture',
  )
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0)
  await page.evaluate(script)
  assert.equal(await host.count(), 1)
})

test('Hover tools, in-page display changes, language, smart scope, auto rule and reload', async (t) => {
  const f = await fixture(t)
  const { page, ball, host, popup, screen, output, button, reload, requests } = f
  await ball.hover()
  await host.getByRole('button', { name: '翻译面板' }).click()
  await screen('quick')
  await checkFit(f)
  assert.deepEqual(await requests(), [])
  await button('仅译文').click()
  await button('智能正文').click()
  await button(/翻译此页/).click()
  await output.nth(2).waitFor()
  await page.locator('nav .text').waitFor()
  assert.equal(await page.locator('#one [data-ot-concealed]').first().isVisible(), false)
  await ball.click({ button: 'right' })
  await screen('quick')
  const count = (await requests()).length
  await button('双语对照').click()
  await page.locator('#one [data-ot-concealed]').waitFor({ state: 'detached' })
  assert.equal((await requests()).length, count)
  await popup.locator('.pair select').last().selectOption('ja')
  await page.waitForFunction(() => window.fixture.requests.some((req) => req.target === 'ja'))
  await output.first().waitFor()
  await popup.getByRole('switch', { name: '总是翻译此网站' }).click()
  await reload()
  await output.nth(2).waitFor()
  assert.ok((await requests()).every((r) => r.target === 'ja'))
  await page.keyboard.press('Alt+a')
  await output.first().waitFor({ state: 'detached' })
  await page.keyboard.press('Alt+s')
  await screen('quick')
  await popup.getByRole('switch', { name: '总是翻译此网站' }).click()
  await reload()
  assert.equal(await ball.getAttribute('aria-pressed'), 'false')
  assert.deepEqual(await requests(), [])
})

test('Dragging to the other edge persists and hiding/restoring respects page, site and global scopes', async (t) => {
  const { page, ball, host, button, screen, reload, command, output, requests } = await fixture(t)
  const initial = await boxCenter(ball)
  await page.mouse.move(initial.x, initial.y)
  await page.mouse.down()
  await page.mouse.move(12, 744, { steps: 8 })
  await page.mouse.up()
  await reload()
  const moved = await boxCenter(ball)
  assert.equal(moved.x, 22)
  assert.ok(Math.abs(moved.y - 744) <= 1)
  assert.deepEqual(await requests(), [])
  const hide = async (label) => {
    await ball.hover()
    await host.getByRole('button', { name: '隐藏悬浮球' }).click()
    await screen('hide')
    await button(label).click()
    await ball.waitFor({ state: 'detached' })
  }
  await hide('仅本页隐藏')
  await reload()
  await ball.waitFor()
  await hide('在此网站隐藏')
  await reload()
  assert.equal(await ball.count(), 0)
  await page.keyboard.press('Alt+a')
  await screen('allow')
  await button('同意并翻译').click()
  await output.first().waitFor()
  await page.keyboard.press('Alt+a')
  await output.first().waitFor({ state: 'detached' })
  await command('显示悬浮球')
  await hide('在所有网站隐藏')
  await reload()
  assert.equal(await ball.count(), 0)
  await command('显示悬浮球')
  await ball.waitFor()
  await ball.click({ button: 'right' })
  await button('更多').click()
  await button('悬浮球设置').click()
  await button('面板').click()
  await button('右').click()
  await button('关闭').click()
  await reload()
  assert.equal((await boxCenter(ball)).x, 1258)
  assert.equal(await ball.getAttribute('aria-keyshortcuts'), 'Alt+S')
  assert.equal(await ball.getAttribute('aria-description'), null)
  await ball.click()
  await screen('quick')
  assert.deepEqual(await requests(), [])
})

test('Touch tap translates and restores, long press opens controls, mobile drag does not translate', async (t) => {
  const f = await fixture(t, { touch: true, width: 360, height: 700 })
  const { page, ball, popup, screen, ctx, requests, output, button, reload } = f
  const point = await boxCenter(ball)
  await ball.tap()
  await output.nth(2).waitFor()
  assert.equal(await popup.count(), 0)
  await ball.tap()
  await output.first().waitFor({ state: 'detached' })
  const sent = (await requests()).length
  const cdp = await ctx.newCDPSession(page)
  const touch = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] })
  await touch('touchStart', point)
  await screen('quick')
  await touch('touchEnd')
  await page.waitForTimeout(220)
  await checkFit(f)
  await button('关闭').tap()
  await touch('touchStart', point)
  await touch('touchMove', { x: 44, y: 600 })
  await touch('touchEnd')
  assert.equal((await requests()).length, sent)
  await ball.tap()
  await output.first().waitFor()
  await ball.tap()
  await output.first().waitFor({ state: 'detached' })
  await reload()
  assert.deepEqual(await boxCenter(ball), { x: 22, y: 600 })
  await ball.tap()
  await output.first().waitFor()
})
test('Pinning the side panel, Alt+S and Alt+W keep the page usable', async (t) => {
  const { ball, page, host, popup, screen, button, output, requests } = await fixture(t)
  await ball.hover()
  await host.getByRole('button', { name: '翻译面板' }).hover()
  await screen('quick')
  await button('固定面板').click()
  await page.locator('h1').click()
  await button('取消固定').waitFor()
  assert.deepEqual(await requests(), [])
  await button(/翻译此页/).click()
  await output.nth(2).waitFor()
  assert.equal(await popup.isVisible(), true)
  await button(/显示原文/).click()
  await output.first().waitFor({ state: 'detached' })
  await button('取消固定').click()
  await page.locator('h1').click()
  await popup.waitFor({ state: 'detached' })
  await page.keyboard.press('Alt+s')
  await screen('quick')
  await page.keyboard.press('Alt+s')
  await popup.waitFor({ state: 'detached' })
  await page.keyboard.press('Alt+w')
  await page.locator('nav .text').waitFor()
  await page.keyboard.press('Alt+w')
  await output.first().waitFor({ state: 'detached' })
})

test('Cancelling during translation ignores delayed manager callbacks, revocation and blocked sites stop work', async (t) => {
  const { page, ball, requests, output, reload, command, button, screen } = await fixture(t)
  await page.evaluate(() => Object.assign(window.fixture, { delay: 700, late: true }))
  await ball.click()
  await page.waitForFunction(() => window.fixture.requests.length === 3)
  await ball.and(page.locator('[aria-busy=true]')).waitFor()
  await ball.click()
  await page.waitForFunction(() => window.fixture.cancelled > 0)
  await page.waitForTimeout(760)
  assert.equal(await output.count(), 0)
  await page.evaluate(() => (window.fixture.delay = 5))
  await ball.click()
  await output.nth(2).waitFor()
  await page.evaluate(() => {
    const m = window.fixture
    const value = JSON.parse(m.values['ot.preferences.v1'])
    value.approved = ''
    m.remote('ot.preferences.v1', value)
  })
  await output.first().waitFor({ state: 'detached' })
  await page.evaluate(() => {
    const m = window.fixture
    const value = JSON.parse(m.values['ot.preferences.v1'])
    value.settings.rules = [{ action: 'never', domain: location.hostname }]
    m.remote('ot.preferences.v1', value)
  })
  await ball.waitFor({ state: 'detached' })
  await reload()
  await command('翻译网页 / 显示原文')
  await page.keyboard.press('Alt+a')
  await page.keyboard.press('Alt+s')
  await screen('quick')
  assert.deepEqual(await requests(), [])
  await button('在此网站恢复翻译').click()
  await ball.waitFor()
  assert.deepEqual(await requests(), [])
})

test('Retry works after network failure, manager redirects are rejected and output is text', async (t) => {
  const { page, ball, button, popup, output, host } = await fixture(t)
  await page.evaluate(() => (window.fixture.fail = 403))
  await ball.click()
  await host.locator('.ot-flag').waitFor()
  assert.equal(await output.count(), 0)
  await ball.click({ button: 'right' })
  await popup.locator('.ot-warning').waitFor()
  await page.evaluate(() =>
    Object.assign(window.fixture, { fail: 0, response: JSON.stringify([[['<b>Text only</b>']]]) }),
  )
  await button('重试').click()
  await output.first().waitFor()
  assert.equal(await page.locator('#one .text').innerText(), '<b>Text only</b>')
  assert.equal(await page.locator('#one .text b').count(), 0)
  await ball.click()
  await page.evaluate(() => {
    window.fixture.redirect = 'https://elsewhere.example/'
    document.querySelector('#one').textContent = 'Fresh uncached text.'
  })
  await ball.click()
  await host.locator('.ot-flag').waitFor()
  assert.equal(await page.locator('#one .text').count(), 0)
})

test('Selection, input and pin-free menu commands preserve focus and require explicit replacement', async (t) => {
  const { ball, page, command, controls, requests, button, output } = await fixture(t)
  await ball.click()
  await output.nth(2).waitFor()
  await ball.click()
  await page.locator('#one').evaluate((el) => getSelection().selectAllChildren(el))
  await page.keyboard.press('Alt+q')
  await controls.locator('.result').filter({ hasText: '译文' }).waitFor()
  await controls.getByRole('button', { name: '收藏' }).click()
  await controls.getByRole('button', { name: '已收藏' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#one').evaluate((el) => getSelection().selectAllChildren(el))
  await ball.click({ button: 'right' })
  await button('更多').click()
  await button(/翻译选中文字/).click()
  await controls.locator('.result').filter({ hasText: '译文' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('textarea').focus()
  await ball.hover()
  await page.getByRole('button', { name: '翻译面板' }).click()
  await button('更多').click()
  await button(/输入翻译/).click()
  const replace = controls.getByRole('button', { name: '替换原文' })
  await replace.waitFor()
  assert.equal(await page.locator('textarea').inputValue(), 'Draft letter')
  await replace.click()
  assert.equal(await page.locator('textarea').inputValue(), '译文 Draft letter')
  await page.locator('input[type=password]').focus()
  await page.keyboard.press('Alt+i')
  await controls.locator('.toast').waitFor()
  assert.ok(!(await requests()).some((r) => r.text.includes('Private')))
  await command('翻译面板')
  await button('收藏').click()
  await page.locator('.ot-dialog').getByText('Only a few steps away.', { exact: true }).waitFor()
})

test('Captions follow showing text and stop when switched off', async (t) => {
  const { page, ball, popup, screen, requests } = await fixture(t, {
    html: '<html lang=en><body><div class="ytp-caption-window-container"><span class="ytp-caption-segment">First caption</span></div></body></html>',
  })
  await ball.click({ button: 'right' })
  const captions = popup.getByRole('switch', { name: '双语字幕' })
  await captions.click()
  const subtitle = page.locator('[data-open-translate=captions] div')
  await subtitle.filter({ hasText: '译文 First caption' }).waitFor()
  await page.locator('.ytp-caption-segment').evaluate((el) => (el.textContent = 'Next caption'))
  await subtitle.filter({ hasText: '译文 Next caption' }).waitFor()
  await ball.click({ button: 'right' })
  await screen('quick')
  await captions.click()
  await subtitle.waitFor({ state: 'detached' })
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['First caption', 'Next caption'],
  )
})
test('Text and subtitle files work in the side panel without changing host navigation', async (t) => {
  const { page, ball, popup, button, screen, requests } = await fixture(t)
  const start = page.url()
  await ball.click({ button: 'right' })
  await button('文本').click()
  await screen('text')
  await popup.getByLabel('原文', { exact: true }).fill('Test a word')
  await page.locator('article h1').click({ position: { x: 16, y: 8 } })
  await screen('text')
  await popup.locator('button.primary').click()
  await popup.locator('.translation').filter({ hasText: '译文 Test a word' }).waitFor()
  await button('返回').click()
  await button('文件').click()
  await screen('documents')
  await popup.locator('input[type=file]').setInputFiles({
    name: 'demo.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from(
      '1\n00:00:00,120 --> 00:00:03,000\nThe first tram glides through quiet streets.\n\n',
    ),
  })
  await popup.getByText('demo.srt').waitFor()
  assert.equal((await requests()).length, 1)
  await button('翻译').click()
  await page.locator('article h1').click({ position: { x: 16, y: 8 } })
  await screen('documents')
  const downloading = page.waitForEvent('download')
  await button('导出').click()
  const file = await downloading
  assert.equal(file.suggestedFilename(), 'demo.bilingual.srt')
  const result = await readFile(await file.path(), 'utf8')
  assert.match(result, /00:00:00,120 --> 00:00:03,000/)
  assert.match(result, /The first tram glides through quiet streets./)
  assert.match(result, /第一辆电车驶过安静的街道/)
  assert.equal(page.url(), start)
  assert.equal((await requests()).length, 2)
})

test('Custom endpoint key stays out of page inputs, is scoped to its URL and is removed on change', async (t) => {
  const { page, popup, command, screen, button, requests } = await fixture(t)
  const placeholder = 'fixture-only-credential'
  await command('翻译服务与设置')
  await screen('services')
  await popup.getByLabel('翻译服务', { exact: true }).selectOption('custom')
  const endpoint = popup.locator('input[type=url]')
  await endpoint.fill('https://service.example/v1/chat/completions')
  page.once('dialog', (d) => d.accept(placeholder))
  await popup.locator('#api-key').click()
  await button('启用服务').click()
  const stored = () => page.evaluate(() => JSON.parse(window.fixture.values['ot.preferences.v1']))
  assert.equal((await stored()).vault.custom.key, placeholder)
  assert.equal((await stored()).vault.custom.url, 'https://service.example/v1/chat/completions')
  page.once('dialog', (d) => d.accept('unsaved-' + placeholder))
  await popup.locator('#api-key').click()
  assert.equal(
    await page.evaluate(
      (marker) =>
        [
          document.documentElement.innerHTML,
          document.querySelector('[data-open-translate=userscript]').shadowRoot.innerHTML,
          ...Array.from(
            document
              .querySelector('[data-open-translate=userscript]')
              .shadowRoot.querySelectorAll('input,textarea'),
            (n) => n.value,
          ),
          ...Object.values(localStorage),
        ].some((value) => value.includes(marker)),
      placeholder,
    ),
    false,
  )
  await endpoint.fill('https://other.example/v1/chat/completions')
  await button('启用服务').click()
  assert.equal((await stored()).vault.custom, undefined)
  assert.deepEqual(await requests(), [])
})

test('Responsive Chinese and English layouts fit a narrow screen and keep advanced pages accessible', async (t) => {
  for (const locale of ['zh-CN', 'en-US']) {
    const f = await fixture(t, { width: 320, height: 520, locale })
    const { ball, page, screen, popup, button, requests } = f
    const zh = locale === 'zh-CN'
    await ball.click({ button: 'right' })
    await screen('quick')
    await checkFit(f)
    const back = button(zh ? '返回' : 'Back')
    for (const [name, screenId] of [
      [zh ? '文本' : 'Text', 'text'],
      [zh ? '文件' : 'Files', 'documents'],
      [zh ? '收藏' : 'Saved', 'library'],
    ]) {
      await button(name).click()
      await screen(screenId)
      await checkFit(f)
      await back.click()
    }
    for (const [name, id] of [
      ['翻译服务', 'services'],
      ['术语库', 'glossary'],
      ['阅读与交互', 'settings'],
      ['悬浮球设置', 'ball'],
      ['站点规则', 'sites'],
      ['隐私与数据', 'privacy'],
      ['隐藏悬浮球', 'hide'],
    ]) {
      await button(zh ? '更多' : 'More').click()
      await screen('more')
      await checkFit(f)
      const nav = popup.locator('.ot-list button')
      const index =
        ['services', 'glossary', 'settings', 'ball', 'sites', 'privacy', 'hide'].indexOf(id) + 3
      if (zh) assert.equal(await nav.nth(index).innerText(), name)
      await nav.nth(index).click()
      await screen(id)
      await checkFit(f)
      await back.click()
    }
    assert.deepEqual(await requests(), [])
    await page.keyboard.press('Escape')
    await popup.waitFor({ state: 'detached' })
  }
})
test('Accessibility of the dock and main panel in both languages and color schemes', async (t) => {
  const axe = await readFile('node_modules/axe-core/axe.min.js', 'utf8')
  const failures = []
  for (const locale of ['zh-CN', 'en-US']) {
    const { page, ball, screen, button, host } = await fixture(t, { locale })
    await page.evaluate(axe)
    async function check(name) {
      const result = await host.evaluate(async (root) => {
        const report = await window.axe.run(root, {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
        })
        return report.violations.map((r) => ({
          id: r.id,
          nodes: r.nodes.map((n) => [n.target, n.failureSummary]),
        }))
      })
      if (result.length) failures.push({ locale, name, result })
    }
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme })
      await ball.hover()
      await host.getByRole('tooltip').waitFor()
      await check(colorScheme + ' dock')
      await ball.click({ button: 'right' })
      await screen('quick')
      await check(colorScheme + ' panel')
      await button(locale === 'zh-CN' ? '更多' : 'More').click()
      await screen('more')
      await check(colorScheme + ' menu')
      await page.keyboard.press('Escape')
      await page.mouse.move(5, 5)
    }
  }
  assert.deepEqual(failures, [])
})
test('Social posts translate once across nested divs, preserve linked handles and update dynamically', async (t) => {
  const html = `<html lang="en"><body><article>
    <div data-testid="tweetText"><span>Gemini 3.1 Nova +
    </span><div style="display:inline"><div style="display:contents"><a href="/DesignWorks"><span>@</span><b>Design</b><span id="last">Works</span><span style="display:none">Private account note</span></a></div></div>
    <span>official 3D asset (from their website) + iPad Pro running in mobile Safari + hand tracking</span></div>
    <div data-testid="UserDescription">@Studio + #ArtWork</div>
  </article></body></html>`
  const { page, ball, output, requests } = await fixture(t, { html })
  const before = await page.locator('article').innerHTML()
  await page.evaluate(() => {
    window.fixture.answer = () =>
      'OTX0Q + 来自 @OTX1Q 官方网站的 3D 资源 + 在 OTX2Q 上的 Safari 中运行 + 手部追踪'
  })
  await ball.click()
  await output.first().waitFor()
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ["OTX0Q + 3D asset from @OTX1Q's official website + running in Safari on OTX2Q + hand tracking"],
  )
  assert.equal(await output.count(), 1)
  assert.equal(
    await output.innerText(),
    'Gemini 3.1 Nova + 来自 @DesignWorks 官方网站的 3D 资源 + 在 iPad Pro 上的 Safari 中运行 + 手部追踪',
  )
  assert.equal(await output.locator('a').getAttribute('href'), 'https://fieldnotes.example/DesignWorks')
  assert.equal(await output.locator('a').getAttribute('rel'), 'noopener noreferrer')
  await page.locator('#last').evaluate((el) => {
    el.textContent = 'Lab'
  })
  await output.getByText('@DesignLab', { exact: true }).waitFor()
  assert.equal(await output.count(), 1)
  assert.ok((await requests()).every((r) => !r.text.includes('Private')))
  await ball.click()
  await output.first().waitFor({ state: 'detached' })
  assert.equal(await page.locator('article').innerHTML(), before.replace('>Works<', '>Lab<'))
})

test('Enhancements switch retranslates active Google pages, persists and avoids local lookups over the network', async (t) => {
  const f = await fixture(t, {
    html: '<html lang="en"><article><p role="button">Go Back</p></article></html>',
  })
  const { ball, output, popup, requests, screen, reload } = f
  await ball.click()
  await output.filter({ hasText: '返回' }).waitFor()
  assert.deepEqual(await requests(), [])
  await ball.click({ button: 'right' })
  await screen('quick')
  const toggle = popup.getByRole('switch', { name: '增强翻译' })
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await toggle.click()
  await output.filter({ hasText: '译文 Go Back' }).waitFor()
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['Go Back'],
  )
  await reload()
  await ball.click({ button: 'right' })
  await screen('quick')
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await checkFit(f)
})
test('Page context in the manager stays out of other sections and excludes hidden source', async (t) => {
  const url = 'https://api.openai.com/v1/chat/completions'
  const values = {
    'ot.preferences.v1': JSON.stringify({
      settings: { provider: 'openai', profiles: { openai: { pageContext: true } } },
      approved: JSON.stringify(['openai', url]),
      vault: { openai: { url, key: 'test-only' } },
    }),
  }
  const html =
    '<html lang="en"><article><section><p>The river bank.<span hidden>passcode</span></p><p>Water washed over it.</p></section><section><p>Time for a walk.</p></section></article>'
  const { page, output, ball, requests } = await fixture(t, { values, html })
  await page.evaluate(() => {
    window.fixture.response = JSON.stringify({ choices: [{ message: { content: '测试译文' } }] })
  })
  await ball.click()
  await output.nth(2).waitFor()
  const sent = (await requests()).map((req) => JSON.parse(req.data).messages[1].content)
  assert.ok(sent.includes('The river bank.'))
  assert.ok(sent.includes('Time for a walk.'))
  assert.deepEqual(JSON.parse(sent.find((text) => text.startsWith('{'))), {
    previous: 'The river bank.',
    text: 'Water washed over it.',
  })
  assert.doesNotMatch(JSON.stringify(sent), /passcode/)
})

test('Google minute limit survives reload. Restoring the page cancels queued requests', async (t) => {
  const { page, ball, requests, output, reload } = await fixture(t, {
    html: '<html lang="en"><body><article><p>The first example.</p><p>A second paragraph.</p></article></body></html>',
  })
  const now = Date.now()
  await page.clock.setFixedTime(new Date(now))
  await page.evaluate(
    (now) =>
      window.fixture.remote('ot.google.starts.v1.fixture', { starts: Array(99).fill(now - 59750) }),
    now,
  )
  await ball.click()
  await output.first().waitFor()
  await page.waitForTimeout(320)
  assert.equal((await requests()).length, 1)
  const times = await page.evaluate(() =>
    Object.entries(window.fixture.values)
      .filter(([key]) => key.startsWith('ot.google.starts.v1.'))
      .flatMap(([, value]) => JSON.parse(value).starts),
  )
  assert.equal(times.length, 100)
  assert.ok(times.every(Number.isSafeInteger))
  await ball.click()
  await output.first().waitFor({ state: 'detached' })
  await page.clock.setFixedTime(new Date(now + 300))
  await page.waitForTimeout(320)
  assert.equal((await requests()).length, 1)
  // Simulate 99 recent requests from another tab, then recreate the document.
  await page.evaluate(
    (now) =>
      window.fixture.remote('ot.google.starts.v1.fixture', { starts: Array(99).fill(now - 59450) }),
    now,
  )
  await reload()
  await ball.click()
  await page.waitForTimeout(380)
  assert.equal((await requests()).length, 0)
  await page.clock.setFixedTime(new Date(now + 550))
  await output.nth(1).waitFor()
  assert.equal(
    await page.evaluate(() => window.fixture.values['ot.google.starts.v1.fixture']),
    undefined,
  )
  assert.equal((await requests()).length, 2)
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0)
})

test('Google queued subtitles discard expired cues and resume with the current line', async (t) => {
  const { page, ball, popup, requests } = await fixture(t, {
    html: '<html lang=en><body><div class="ytp-caption-segment">Expired line</div></body></html>',
  })
  const now = Date.now()
  await page.clock.setFixedTime(new Date(now))
  await page.evaluate(
    (now) =>
      window.fixture.remote('ot.google.starts.v1.fixture', { starts: Array(100).fill(now - 59750) }),
    now,
  )
  await ball.click({ button: 'right' })
  await popup.getByRole('switch', { name: '双语字幕' }).click()
  await page.waitForTimeout(520)
  await page.locator('.ytp-caption-segment').evaluate((el) => (el.textContent = 'Current line'))
  await page.waitForTimeout(520)
  assert.equal((await requests()).length, 0)
  await page.clock.setFixedTime(new Date(now + 250))
  await page.locator('[data-open-translate=captions] div').filter({ hasText: 'Current line' }).waitFor()
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['Current line'],
  )
})

test('Google tabs settle simultaneous claims on the last slot, even with delayed manager updates', async (t) => {
  const first = await fixture(t, { html: '<article lang="en"><p>Read the first story.</p></article>' })
  const second = await fixture(t, { html: '<article lang="en"><p>Read another story.</p></article>' })
  const now = Date.now()
  for (const [sender, receiver] of [
    [first, second],
    [second, first],
  ]) {
    await sender.page.clock.setFixedTime(new Date(now))
    await sender.page.exposeFunction('replicate', async (key, value) => {
      await receiver.page.evaluate(
        ([key, value]) => {
          if (value === null) delete window.fixture.values[key]
          else window.fixture.remote(key, JSON.parse(value))
        },
        [key, value],
      )
    })
    await sender.page.evaluate((now) => {
      window.fixture.remote('ot.google.starts.v1.fixture', { starts: Array(99).fill(now - 59750) })
      const set = GM_setValue
      const remove = GM_deleteValue
      window.GM_setValue = (key, value) => {
        set(key, value)
        if (key.startsWith('ot.google.starts.v1.')) setTimeout(() => window.replicate(key, value), 20)
      }
      window.GM_deleteValue = (key) => {
        remove(key)
        if (key.startsWith('ot.google.starts.v1.')) setTimeout(() => window.replicate(key, null), 20)
      }
    }, now)
  }
  await Promise.all([first.ball.click(), second.ball.click()])
  await Promise.race([first.output.waitFor(), second.output.waitFor()])
  await first.page.waitForTimeout(420)
  assert.equal((await first.requests()).length + (await second.requests()).length, 1)
  for (const { page } of [first, second]) await page.clock.setFixedTime(new Date(now + 250))
  await Promise.all([first.output.waitFor(), second.output.waitFor()])
  await first.page.waitForTimeout(80)
  assert.equal((await first.requests()).length, 1)
  assert.equal((await second.requests()).length, 1)
})

test('Google asks the manager for live counts when per-page GM values have not synchronized', async (t) => {
  const now = Date.now()
  const tabStore = new Map()
  const tabs = []
  for (let i = 0; i < 3; i++) {
    const fixtureTab = await fixture(t, {
      tabStore,
      html:
        '<article lang="en"><p>Opening paragraph ' +
        i +
        '</p><p>Final paragraph ' +
        i +
        '</p></article>',
      values: { 'ot.google.starts.v1.fixture': JSON.stringify({ starts: Array(97).fill(now - 59750) }) },
    })
    await fixtureTab.page.clock.setFixedTime(new Date(now))
    tabs.push(fixtureTab)
  }
  const count = () =>
    Array.from(tabStore.values()).reduce((n, page) => n + (page.starts?.length ?? 0), 0)
  await Promise.all(tabs.map((tab) => tab.ball.click()))
  const end = Date.now() + 6000
  while (count() < 3 && Date.now() < end) await tabs[0].page.waitForTimeout(60)
  await tabs[0].page.waitForTimeout(300)
  assert.equal(count(), 3)
  assert.equal((await Promise.all(tabs.map((tab) => tab.requests()))).flat().length, 3)
  await Promise.all(tabs.map((tab) => tab.page.clock.setFixedTime(new Date(now + 250))))
  await Promise.all(tabs.map((tab) => tab.output.nth(1).waitFor()))
  assert.equal(count(), 6)
  for (const { page } of tabs) {
    const keys = await page.evaluate(() =>
      GM_listValues().filter(
        (name) => name.startsWith('ot.google.starts.v1.') && name !== 'ot.google.starts.v1.fixture',
      ),
    )
    // No notification of another page's GM_setValue was delivered in this fixture.
    assert.equal(keys.length, 1)
  }
})

test('Closing an active tab retains its last Google request until it ages out', async (t) => {
  const now = Date.now()
  const tabStore = new Map()
  const html = '<article lang="en"><p>Reading in another tab.</p></article>'
  const first = await fixture(t, {
    tabStore,
    html,
    values: { 'ot.google.starts.v1.other': JSON.stringify({ starts: Array(99).fill(now - 59750) }) },
  })
  await first.page.clock.setFixedTime(new Date(now))
  await first.ball.click()
  await first.output.waitFor()
  const values = await first.page.evaluate(() => window.fixture.values)
  await first.page.close()
  assert.equal(tabStore.size, 0)
  const next = await fixture(t, { tabStore, html, values })
  await next.page.clock.setFixedTime(new Date(now))
  await next.ball.click()
  await next.page.waitForTimeout(360)
  assert.equal((await next.requests()).length, 0)
  await next.page.clock.setFixedTime(new Date(now + 250))
  await next.output.waitFor()
  assert.equal((await next.requests()).length, 1)
})

test('A slow or missing manager acknowledgement never enables the cached fallback', async (t) => {
  const tabStore = new Map()
  const { page, ball, output, requests } = await fixture(t, {
    tabStore,
    html: '<article lang="en"><p>This request must wait.</p></article>',
  })
  await page.evaluate(() => {
    const read = window.GM_getTabs
    const save = window.GM_saveTab
    const m = window.fixture
    m.probes = 0
    m.allow = false
    window.GM_getTabs = (callback) => {
      m.probes++
      if (m.probes === 1) return // Timeout, then an empty reply and a temporary error.
      if (m.probes === 3) throw Error('busy')
      if (!m.allow) return callback({})
      return read(callback)
    }
    window.GM_saveTab = (record) => {
      if (m.probes === 2 && record.pending !== undefined && !m.denied) {
        m.denied = true
        throw Error('paused')
      }
      return save(record)
    }
  })
  await ball.click()
  await page.waitForFunction(() => window.fixture.probes >= 4, null, { timeout: 16000 })
  assert.equal((await requests()).length, 0)
  assert.ok(await page.evaluate(() => window.fixture.denied))
  await page.evaluate(() => (window.fixture.allow = true))
  await output.waitFor()
  assert.equal((await requests()).length, 1)
})
const twitterUrl = 'https://x.com/north/status/1'
const xSettings = (settings) => ({ 'ot.preferences.v1': JSON.stringify({ settings }) })
const xResult = '[data-testid=tweetText]'
test('X mobile full-page translation leaves names, stats and controls intact and preserves lists and quotes', async (t) => {
  const html = await readFile('tests/fixtures/twitter.html', 'utf8')
  const { page, ball, requests, output } = await fixture(t, {
    url: twitterUrl,
    html,
    width: 360,
    height: 800,
    touch: true,
    values: xSettings({ scope: 'full', mode: 'only' }),
  })
  const before = await page.locator('main').innerHTML()
  const names = await page
    .locator('[data-testid="User-Name"]')
    .evaluateAll((nodes) => nodes.map((el) => el.outerHTML))
  const metrics = () =>
    page.locator(xResult).evaluateAll((nodes) =>
      nodes.map((el) => {
        const style = getComputedStyle(el)
        const box = el.getBoundingClientRect()
        return [
          box.x,
          box.width,
          style.fontSize,
          style.lineHeight,
          style.margin,
          style.padding,
          style.letterSpacing,
          style.whiteSpace,
          style.fontFamily,
        ]
      }),
    )
  const layout = await metrics()
  await page.evaluate(() => {
    window.nativeNodes = [...document.querySelectorAll('main *')]
    window.nativeLink = document.querySelector('#reply [data-testid=tweetText] a')
    window.nativeLink.addEventListener('click', (e) => {
      window.originalClick = true
      e.preventDefault()
      e.stopPropagation()
    })
    window.fixture.answer = (text) =>
      text
        .replace(/\s+/g, ' ')
        .replace('Here are my top three models.', '我最喜欢的三个模型。')
        .replace('Thanks', '谢谢')
        .replace('for the feedback!', '的反馈！')
        .replace('Where do you use it?', '你在哪里用它？')
        .replace('Can it replace the old one?', '它能替代旧款吗？')
  })
  await ball.tap()
  await page.locator(xResult).filter({ hasText: '我最喜欢' }).waitFor()
  await page.locator(xResult).filter({ hasText: '谢谢' }).waitFor()
  await page.locator(xResult).filter({ hasText: '你在哪里' }).waitFor()
  assert.equal(await output.count(), 0, 'only mode should not insert extra translation nodes')
  assert.deepEqual(await metrics(), layout)
  assert.equal(
    await page.evaluate(() =>
      [...document.querySelectorAll('main *')].every((n, i) => n === window.nativeNodes[i]),
    ),
    true,
  )
  const sent = (await requests()).map((r) => r.text)
  assert.equal(sent.length, 3)
  assert.doesNotMatch(
    sent.join(' '),
    /Jamie|North|Ray|Rivers|June|Miller|north|june|rivers|18\.5K|Post|Follow|16h|Views|View quotes|Reply/,
  )
  assert.ok(sent.some((text) => text.includes('\n1.') && text.includes('\n2.') && text.includes('\n3.')))
  const body = page.locator('#post ' + xResult)
  assert.match(
    await body.innerText(),
    /我最喜欢的三个模型。\n\n1\. Gemini Helium\n2\. GPT 6\.3 Astra\n3\. Mythos 5\.2/,
  )
  const quote = page.locator('#quote ' + xResult)
  assert.equal(await quote.innerText(), '你在哪里用它？\n它能替代旧款吗？')
  assert.ok(
    (await quote.boundingBox()).height > 36,
    'both lines should be visible outside the one-line clamp',
  )
  assert.deepEqual(
    await page
      .locator('[data-testid="User-Name"]')
      .evaluateAll((nodes) => nodes.map((el) => el.outerHTML)),
    names,
  )
  assert.equal(await page.locator('main [data-ot-concealed]').count(), 0)
  assert.equal(await page.locator('#reply ' + xResult + ' a').getAttribute('href'), '/north')
  await page.locator('#reply ' + xResult + ' a').tap()
  assert.equal(
    await page.evaluate(
      () =>
        window.originalClick &&
        window.nativeLink === document.querySelector('#reply [data-testid=tweetText] a'),
    ),
    true,
  )
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 800 })
    const bounds = await page.locator(xResult).evaluateAll((nodes) =>
      nodes.map((el) => {
        const r = el.getBoundingClientRect()
        const name = el.parentElement.querySelector('[data-testid=User-Name]')
        return [
          r.top >= name.getBoundingClientRect().bottom,
          r.right <= innerWidth,
          el.scrollWidth <= el.clientWidth + 1,
        ]
      }),
    )
    assert.ok(bounds.flat().every(Boolean), JSON.stringify({ width, bounds }))
  }
  await ball.tap()
  await page
    .locator('#post ' + xResult)
    .filter({ hasText: 'Here are my top' })
    .waitFor()
  assert.equal(await page.locator('main').innerHTML(), before)
})

test('X smart mode waits for the feed and keeps linked names, tickers, emoji and native expansion private', async (t) => {
  const { page, ball, requests, output } = await fixture(t, {
    url: 'https://mobile.twitter.com/home',
    html: '<html lang="en"><main><header>Post</header><div data-testid="User-Name">Early Author</div><nav>Messages</nav></main></html>',
    values: xSettings({ enhance: false }),
  })
  await ball.click()
  await page.waitForTimeout(250)
  assert.equal((await requests()).length, 0)
  await page.locator('main').evaluate((el) => {
    el.insertAdjacentHTML(
      'beforeend',
      `<article data-testid="tweet" role="link">
       <div data-testid="User-Name">Late Author <span>@LateName</span> · 5h</div>
       <div data-testid="tweetText" lang="en"><span>Read </span><a href="/demo"><b>June</b> Lee</a> <a href="/user"><span>@</span><span>user</span></a> @studio #AI $NVDA <img alt="👩🏽‍💻"> <a href="https://t.co/short"><span aria-hidden="true">https://</span>example.net/…</a><div><button data-testid="tweet-text-show-more-link">Show more</button></div></div>
       <div data-testid="tweetText" lang="zh">新消息 @LongUserName #CreativeCoding $AMD</div>
       <div data-testid="tweetText"><a href="/only">@only</a> #New $TSLA</div>
       <div contenteditable="true"><div data-testid="tweetText">My draft</div></div>
       <div data-testid="DMDrawer"><div data-testid="tweetText">Private message</div></div>
       <div role="group"><span>98 Views</span> Reply</div></article>`,
    )
  })
  await output.first().waitFor()
  assert.equal((await requests()).length, 1)
  assert.equal((await requests())[0].text.replace(/⟦\d+⟧/g, '').trim(), 'Read')
  assert.equal(await output.innerText(), '译文 Read June Lee @user @studio #AI $NVDA 👩🏽‍💻 example.net/…')
  assert.deepEqual(await output.locator('a').evaluateAll((links) => links.map((a) => a.href)), [
    'https://mobile.twitter.com/demo',
    'https://mobile.twitter.com/user',
    'https://t.co/short',
  ])
  const clicked = await output
    .locator('a')
    .first()
    .evaluate((link) => {
      let bubbled = false
      document.querySelector('article').addEventListener(
        'click',
        () => {
          bubbled = true
        },
        { once: true },
      )
      link.addEventListener('click', (e) => e.preventDefault(), { once: true })
      link.click()
      return bubbled
    })
  assert.equal(clicked, false, 'a translated link must not open its enclosing post')
  await page
    .locator('a[href="/user"]')
    .first()
    .evaluate((el) => (el.href = '/renamed'))
  await output.locator('a[href$="/renamed"]').waitFor()
  await page.locator('img').evaluate((el) => (el.alt = '🇩🇪'))
  await output.filter({ hasText: '🇩🇪' }).waitFor()
  assert.equal(await output.count(), 1)
  await ball.click()
  await output.first().waitFor({ state: 'detached' })
  assert.equal(await page.locator('button').first().innerText(), 'Show more')
})
test('X recycled rows discard late results and expansion survives only mode without duplicate output', async (t) => {
  const html = `<html lang="en"><main><article id="live">
  <div data-testid="User-Name">First author · <time>10h</time></div>
  <div id="body" data-testid="tweetText"><span>Old text</span></div>
  </article><article id="removed"><div data-testid="tweetText">Removed text</div></article></main></html>`
  const { page, ball, output, requests } = await fixture(t, {
    url: twitterUrl,
    html,
    values: xSettings({ mode: 'only' }),
  })
  await page.evaluate(() => Object.assign(window.fixture, { delay: 800, late: true }))
  await ball.click()
  await page.waitForFunction(() => window.fixture.requests.length === 2)
  await page.evaluate(() => {
    window.fixture.delay = 5
    document.querySelector('#removed').remove()
    const text = document.querySelector('#body')
    text.innerHTML =
      '<div><span>New intro</span><button data-testid="tweet-text-show-more-link">Show more</button></div>'
    text.querySelector('button').onclick = () => (text.innerHTML = '<span>New intro expanded.</span>')
    document.querySelector('time').textContent = '9h'
  })
  await page.waitForFunction(() => window.fixture.cancelled === 2)
  const body = page.locator('#body')
  await body.filter({ hasText: '译文 New intro' }).waitFor()
  assert.ok(await page.locator('#body span').isVisible())
  await page.locator('#body button').click()
  await body.filter({ hasText: '译文 New intro expanded.' }).waitFor()
  await page.waitForTimeout(850)
  assert.equal(await output.count(), 0)
  assert.equal(await body.innerText(), '译文 New intro expanded.')
  await page.locator('time').evaluate((el) => (el.textContent = '8h'))
  await body.evaluate((el) => (el.firstElementChild.firstChild.data = 'New intro expanded.'))
  await body.filter({ hasText: '译文 New intro expanded.' }).waitFor()
  assert.deepEqual((await requests()).map((r) => r.text).sort(), [
    'New intro',
    'New intro expanded.',
    'Old text',
    'Removed text',
  ])
  await page.locator('#body').evaluate((el) => el.setAttribute('data-testid', 'User-Name'))
  await body.getByText('New intro expanded.', { exact: true }).waitFor()
  assert.ok(await page.locator('#body').isVisible())
  await ball.click()
  assert.equal(await page.locator('main [data-ot-concealed]').count(), 0)
  assert.equal(await page.locator('#body').innerHTML(), '<span>New intro expanded.</span>')
})
test('X modern posts retain whitespace and DOM identity across live edits and ignore unknown page chrome', async (t) => {
  const classes = 'text-primary whitespace-pre-wrap text-body'
  const html = `<html lang="en"><main data-navigation-stop><article>
    <header><div class="${classes}" dir="auto">Author Name</div></header>
    <div id="modern" dir="auto" class="${classes}" style="font:16px/22px sans-serif; white-space:pre-wrap"><span>First line

  - The next line
\t- Last line</span></div>
    <div data-testid="sidebarColumn"><div data-testid="tweetText">Do not send this</div></div>
    <div data-testid="socialContext">Someone reposted</div>
    <div data-testid="User-Name"><div class="${classes}" dir="auto">New User</div></div>
    <div data-testid="longformRichTextComponent"><div data-block="true"><p id="rich">Long post</p></div></div>
    <div data-slot="embedded-tweet-frame"><article><div class="${classes}" dir="auto" id="embed">Embedded post</div></article></div>
    </article></main></html>`
  const { page, ball, output, requests } = await fixture(t, {
    url: 'https://pro.x.com/home',
    html,
    values: xSettings({ mode: 'only' }),
  })
  await page.evaluate(() => {
    window.sourceNode = document.querySelector('#modern span').firstChild
    window.fixture.answer = (text) =>
      text
        .replace('First line', '第一行')
        .replace('The next line', '下一行')
        .replace('Last line', '最后一行')
        .replace('Fresh post', '新帖子')
        .replace('Long post', '长文')
        .replace('Live addition', '新内容')
        .replace('Embedded post', '引用帖')
  })
  await ball.click()
  await page.getByText('第一行', { exact: false }).waitFor()
  await page.getByText('长文', { exact: true }).waitFor()
  await page.getByText('引用帖', { exact: true }).waitFor()
  assert.equal(await page.locator('#modern').textContent(), '第一行\n\n  - 下一行\n\t- 最后一行')
  assert.equal(await output.count(), 0)
  assert.equal((await requests()).length, 3)
  await page.evaluate(() => {
    window.sourceNode.data = 'Fresh post'
    document.querySelector('#rich').firstChild.data = 'Live addition'
  })
  await page.getByText('新帖子', { exact: true }).waitFor()
  await page.getByText('新内容', { exact: true }).waitFor()
  assert.equal(
    await page.evaluate(() => window.sourceNode === document.querySelector('#modern span').firstChild),
    true,
  )
  await ball.click()
  assert.equal(await page.locator('#modern').textContent(), 'Fresh post')
  assert.equal(await page.locator('#rich').textContent(), 'Live addition')
  assert.equal(await page.locator('#embed').textContent(), 'Embedded post')
  assert.equal((await requests()).length, 5)
})

test('X mixed spans fall back inside the text box and a damaged response leaves the post legible', async (t) => {
  const html = `<html lang="en"><article>
    <div id="mixed" style="font-size:17px;line-height:25px;letter-spacing:.3px" data-testid="tweetText"><span>A very </span><span>long demo </span><a href="/desk">@desk</a></div>
    <div id="broken" data-testid="tweetText">Unsafe translation <a href="/demo">@demo</a> test</div>
  </article></html>`
  const { page, ball, output, requests } = await fixture(t, {
    url: twitterUrl,
    html,
    values: xSettings({ mode: 'only' }),
  })
  const before = await page.locator('article').innerHTML()
  await page.evaluate(
    () =>
      (window.fixture.answer = (text) =>
        text.startsWith('A very') ? text.replace('A very long demo', '长演示') : '错误⟦988⟧'),
  )
  await ball.click()
  await output.first().waitFor()
  await page.waitForFunction(() => window.fixture.requests.length >= 3)
  assert.equal(await output.count(), 1)
  const host = page.locator('#mixed > [data-open-translate=translation]')
  assert.deepEqual(
    await host.evaluate((el) => {
      const css = getComputedStyle(el)
      return [css.display, css.fontSize, css.lineHeight, css.letterSpacing]
    }),
    ['inline', '17px', '25px', '0.3px'],
  )
  assert.equal(await output.innerText(), '长演示 @desk')
  assert.equal(await page.locator('#broken').innerText(), 'Unsafe translation @demo test')
  assert.doesNotMatch((await requests()).map((r) => r.text).join(' '), /@desk|@demo/)
  await ball.click()
  await output.first().waitFor({ state: 'detached' })
  assert.equal(await page.locator('article').innerHTML(), before)
})
