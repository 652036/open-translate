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
  assert.equal(header.match(/^\/\/ @connect\s+\*$/gm)?.length, 1)
  assert.doesNotMatch(header, /@(?:grant\s+unsafeWindow|require|resource)/)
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
  await page.locator('#one').filter({ hasText: '译文 Only a few' }).waitFor()
  await page.locator('nav p').filter({ hasText: '译文 Hidden navigation' }).waitFor()
  await page.locator('#rich .text').waitFor()
  assert.equal(await page.locator('#one [data-ot-concealed]').count(), 0)
  assert.equal(await page.locator('#rich [data-ot-concealed]').first().isVisible(), false)
  await ball.click({ button: 'right' })
  await screen('quick')
  const count = (await requests()).length
  await button('双语对照').click()
  await page.locator('#rich [data-ot-concealed]').waitFor({ state: 'detached' })
  await page.locator('#one .text').waitFor()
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

test('Touch tap translates and restores, long press and drag open settings without translating', async (t) => {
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
  assert.equal(await popup.count(), 0)
  await touch('touchEnd')
  await screen('quick')
  const configure = popup.getByTitle('配置翻译服务')
  assert.equal(await configure.innerText(), '设置')
  assert.ok((await configure.boundingBox()).height >= 40)
  await configure.tap()
  await screen('services')
  await button('关闭').tap()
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
test('Touch dock and panel keep their anchor as browser bars resize the page, including after a drag', async (t) => {
  const f = await fixture(t, { touch: true, width: 390, height: 830 })
  const { page, ball, popup, command, button, reload, ctx, requests } = f
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height })
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    )
  }
  const initial = await boxCenter(ball)
  for (const height of [742, 810, 830]) {
    await resize(390, height)
    assert.deepEqual(await boxCenter(ball), initial)
  }
  await command('翻译面板')
  await f.screen('quick')
  const top = (await popup.boundingBox()).y
  await resize(390, 742)
  assert.equal((await popup.boundingBox()).y, top)
  await checkFit(f)
  await button('关闭').tap()
  const cdp = await ctx.newCDPSession(page)
  const send = (type, point) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] })
  await send('touchStart', initial)
  await send('touchMove', { x: 20, y: 624 })
  await send('touchEnd')
  await f.screen('quick')
  await checkFit(f)
  await button('关闭').tap()
  const dragged = { x: 22, y: 624 }
  assert.deepEqual(await boxCenter(ball), dragged)
  await resize(390, 830)
  assert.deepEqual(await boxCenter(ball), dragged)
  await reload()
  assert.deepEqual(await boxCenter(ball), dragged)
  await resize(390, 380)
  assert.ok((await boxCenter(ball)).y <= 380 - 28)
  await resize(830, 390)
  assert.ok(Math.abs((await boxCenter(ball)).y - (624 / 742) * 390) <= 1)
  await resize(390, 774)
  assert.deepEqual(await boxCenter(ball), dragged)
  assert.deepEqual(await requests(), [])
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

test('Paragraph progress follows visible work without changing the original markup or layout on touch', async (t) => {
  const html =
    '<!doctype html><html lang=en><meta name=viewport content="width=device-width"><body><article>' +
    Array.from({ length: 6 }, (_, i) => '<p>Some readable text on line ' + i + '.</p>').join('') +
    '</article><div style="height:1500px"></div></body></html>'
  const { page, ball, output } = await fixture(t, { touch: true, width: 360, height: 720, html })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const progress = page.locator('[data-open-translate=progress]')
  const article = page.locator('article')
  const markup = await article.innerHTML()
  const dimensions = await article.boundingBox()
  await page.evaluate(() => {
    window.fixture.hold = true
  })
  await ball.tap()
  await progress.nth(3).waitFor()
  assert.equal(await progress.count(), 4)
  assert.equal(await article.innerHTML(), markup)
  assert.deepEqual(await article.boundingBox(), dimensions)
  const markers = await progress.evaluateAll((elements) =>
    elements.map((el) => ({
      top: el.getBoundingClientRect().top,
      left: el.getBoundingClientRect().left,
      passThrough: getComputedStyle(el).pointerEvents,
      animated: el.getAnimations().some((a) => a.playState === 'running'),
    })),
  )
  const lines = await article.locator('p').evaluateAll((paragraphs) =>
    paragraphs.map((p) => {
      const range = document.createRange()
      range.selectNodeContents(p)
      return range.getBoundingClientRect().toJSON()
    }),
  )
  for (const m of markers) {
    assert.equal(m.passThrough, 'none')
    assert.equal(m.animated, true)
    assert.ok(
      lines.some(
        (line) =>
          m.top >= line.top - 1 &&
          m.top < line.bottom &&
          m.left >= line.right &&
          m.left <= line.right + 6,
      ),
    )
  }
  await page.evaluate(() => scrollTo(0, 500))
  await page.locator('[data-open-translate=progress]:visible').first().waitFor({ state: 'hidden' })
  await page.evaluate(() => scrollTo(0, 0))
  await progress.nth(3).waitFor()
  await page.evaluate(() => window.fixture.release())
  await output.nth(5).waitFor()
  assert.equal(await progress.count(), 0)
  await ball.tap()
  await output.first().waitFor({ state: 'detached' })
  assert.equal(await article.innerHTML(), markup)
})

test('Progress stays inside a nested reading pane and clear of text on a full-width line', async (t) => {
  const html =
    '<html lang=en><meta name=viewport content="width=device-width">' +
    '<style>main{margin-top:260px;height:100px;overflow:auto}p{font:16px/22px monospace;margin:0}</style>' +
    '<main><article><p>Nearly full lines should stay clear</p></article><div style="height:600px"></div></main></html>'
  const { page, ball } = await fixture(t, { html, touch: true, width: 360, height: 700 })
  await page.evaluate(() => {
    window.fixture.hold = true
  })
  await ball.tap()
  const progress = page.locator('[data-open-translate=progress]')
  await progress.waitFor()
  const text = await page.locator('p').evaluate((p) => {
    const range = document.createRange()
    range.selectNodeContents(p)
    return range.getBoundingClientRect().toJSON()
  })
  const ring = await progress.boundingBox()
  assert.ok(ring.x >= text.right || ring.x + ring.width <= text.left)
  await page.locator('main').evaluate((pane) => pane.scrollTo(0, 160))
  await progress.waitFor({ state: 'hidden' })
  await page.locator('main').evaluate((pane) => pane.scrollTo(0, 0))
  await progress.waitFor()
  await ball.tap()
  await progress.waitFor({ state: 'detached' })
})

test('Progress respects reduced motion, clears after failure and stays absent on immediate results', async (t) => {
  const { page, ball, host, output, button } = await fixture(t, { csp: true })
  const progress = page.locator('[data-open-translate=progress]')
  await page.evaluate(() => Object.assign(window.fixture, { fail: 403, hold: true }))
  await ball.click()
  await progress.nth(2).waitFor()
  assert.equal(await progress.first().evaluate((el) => el.getAnimations().length), 0)
  await page.evaluate(() => window.fixture.release())
  await host.locator('.ot-flag').waitFor()
  await progress.first().waitFor({ state: 'detached' })
  await ball.click({ button: 'right' })
  await page.evaluate(() => {
    window.fixture.fail = 0
    window.fixture.progressSeen = false
    new MutationObserver((events) => {
      if (
        events.some((e) => Array.from(e.addedNodes).some((n) => n.dataset?.openTranslate === 'progress'))
      )
        window.fixture.progressSeen = true
    }).observe(document.documentElement, { childList: true })
  })
  await button('重试').click()
  await output.nth(2).waitFor()
  assert.equal(await page.evaluate(() => window.fixture.progressSeen), false)
})

test('Cancelling during translation ignores delayed manager callbacks, revocation and blocked sites stop work', async (t) => {
  const { page, ball, requests, output, reload, command, button, screen } = await fixture(t)
  await page.evaluate(() => Object.assign(window.fixture, { delay: 700, late: true }))
  await ball.click()
  await page.waitForFunction(() => window.fixture.requests.length === 3)
  await ball.and(page.locator('[aria-busy=true]')).waitFor()
  const progress = page.locator('[data-open-translate=progress]')
  await progress.nth(2).waitFor()
  await ball.click()
  await page.waitForFunction(() => window.fixture.cancelled > 0)
  assert.equal(await progress.count(), 0)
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

test('VPN interruptions resume with one request even without an online event', async (t) => {
  const paragraphs = Array.from(
    { length: 8 },
    (_, i) => `<p>Here is a separate sentence about the morning train on day ${i + 1}.</p>`,
  )
  const { page, ball, output, requests } = await fixture(t, {
    html: `<!doctype html><html lang="en"><body><article>${paragraphs.join('')}</article></body></html>`,
    touch: true,
    width: 390,
  })
  await page.evaluate(() => {
    const m = window.fixture
    m.fail = () => {
      if (m.requests.length <= 4) return 'network'
      if (m.requests.length === 5) m.hold = true
      return 200
    }
  })
  await ball.tap()
  await page.waitForFunction(() => window.fixture.held.size === 1)
  await page.waitForTimeout(120)
  assert.equal((await requests()).length, 5)
  assert.equal(await page.evaluate(() => window.fixture.release()), 1)
  await output.nth(7).waitFor()
  assert.equal((await requests()).length, 12)
  assert.equal(new Set((await requests()).map((r) => r.text)).size, 8)
})

test('Offline pages wait for connectivity, reuse successes and respect manual stop', async (t) => {
  const { page, ctx, ball, output, requests, host } = await fixture(t)
  await ctx.setOffline(true)
  await page.evaluate(() => {
    const m = window.fixture
    m.fail = () => (m.requests.length === 1 ? 'network' : 200)
  })
  await ball.click()
  await host.locator('.ot-flag').waitFor()
  await output.nth(1).waitFor()
  await page.waitForTimeout(2200)
  assert.equal((await requests()).length, 3)
  await ctx.setOffline(false)
  await output.nth(2).waitFor()
  const calls = await requests()
  assert.equal(calls.length, 4)
  assert.equal(calls[3].text, calls[0].text)
  await ball.click()
  await output.first().waitFor({ state: 'detached' })

  await ctx.setOffline(true)
  await page.evaluate(() => {
    window.fixture.fail = 'timeout'
    document.querySelector('#one').textContent = 'An uncached sentence for the cancellation test.'
  })
  await ball.click()
  await host.locator('.ot-flag').waitFor()
  await ball.click()
  const count = (await requests()).length
  await ctx.setOffline(false)
  await page.waitForTimeout(2200)
  assert.equal((await requests()).length, count)
  assert.equal(await output.count(), 0)
})

test('Manual retry after HTTP 403, manager redirects are rejected and output is text', async (t) => {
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
test('Cancelled and closed file imports cannot replace a newer document or send its predecessor', async (t) => {
  const { page, ball, popup, button, screen, requests } = await fixture(t)
  await ball.click({ button: 'right' })
  await button('文件').click()
  await screen('documents')
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer
    window.fixture.finishReads = []
    File.prototype.arrayBuffer = function () {
      if (!this.name.startsWith('slow-')) return read.call(this)
      return new Promise((resolve) => {
        window.fixture.finishReads.push(() => resolve(new TextEncoder().encode('Old draft.').buffer))
      })
    }
  })
  const picker = popup.locator('input[type=file]')
  const open = (name) =>
    picker.setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from('Next chapter.') })
  await open('slow-first.txt')
  await button('停止').click()
  await open('slow-second.txt')
  await button('停止').waitFor()
  await button('返回').click()
  await button('文件').click()
  await screen('documents')
  await open('current.txt')
  await popup.getByText('current.txt').waitFor()
  const count = await page.evaluate(async () => {
    for (const finish of window.fixture.finishReads) finish()
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    return window.fixture.finishReads.length
  })
  assert.equal(count, 2)
  assert.equal(await popup.getByText('current.txt').count(), 1)
  assert.equal((await requests()).length, 0)
  await button('翻译').click()
  await button('导出').waitFor()
  await page.waitForFunction(() => window.fixture.requests.length > 0)
  assert.deepEqual(
    (await requests()).map((item) => item.text),
    ['Next chapter.'],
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
  await page.evaluate(() => {
    window.fixture.response = JSON.stringify({ choices: [{ message: { content: '测试成功' } }] })
  })
  const submit = button('保存并测试')
  assert.equal(await popup.locator('.service-submit button').count(), 1)
  await submit.click()
  await popup.getByText('Hello, world! → 测试成功').waitFor()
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
  await page.evaluate(() => {
    window.fixture.fail = 401
  })
  await submit.click()
  await popup.getByText(/已保存并设为默认服务，测试失败。密钥无效/).waitFor()
  assert.equal((await stored()).vault.custom, undefined)
  assert.equal((await stored()).settings.provider, 'custom')
  assert.equal(
    (await stored()).settings.profiles.custom.url,
    'https://other.example/v1/chat/completions',
  )
  const [first, second] = await requests()
  assert.equal(first.headers.Authorization, 'Bearer ' + placeholder)
  assert.equal(second.headers.Authorization, undefined)
})

test('Touch model picker uses a draft key, keeps it out of the page and reuses it only at its saved address', async (t) => {
  const f = await fixture(t, { touch: true, width: 360, height: 700, csp: true })
  const { page, popup, command, screen, button, requests, reload } = f
  const address = 'https://catalog.example/proxy/v1'
  const key = 'synthetic-list-key'
  const chosen = 'fixture/reasoner:free'
  const models = Array.from({ length: 54 }, (_, i) => ({ id: 'model-' + i }))
  const respond = (data) =>
    page.evaluate((data) => {
      window.fixture.response = JSON.stringify(data)
    }, data)
  const stored = () =>
    page.evaluate(() => JSON.parse(window.fixture.values['ot.preferences.v1'] ?? '{}'))
  const open = async () => {
    await command('翻译服务与设置')
    await screen('services')
  }
  await open()
  await popup.getByLabel('翻译服务', { exact: true }).selectOption('custom')
  const endpoint = popup.locator('input[type=url]')
  await endpoint.fill(address)
  page.once('dialog', (d) => d.accept(key))
  await popup.locator('#api-key').tap()
  await respond({ data: [...models, { id: chosen }, { id: key }, { id: chosen }] })
  await button('拉取模型').evaluate((el) => el.click())
  assert.deepEqual(await requests(), [])
  await button('拉取模型').tap()
  await popup.getByText('已获取 55 个模型').waitFor()
  await checkFit(f)
  assert.equal((await stored()).vault?.custom, undefined)
  const [request] = await requests()
  assert.equal(request.method, 'GET')
  assert.equal(request.url, address + '/models')
  assert.equal(request.data, undefined)
  assert.equal(request.anonymous, true)
  assert.equal(request.redirect, 'error')
  assert.equal(request.headers.Authorization, 'Bearer ' + key)
  assert.ok(!(await popup.innerHTML()).includes(key))
  const list = popup.locator('select#service-model')
  assert.equal(await list.inputValue(), '')
  await popup.getByLabel('筛选模型').fill('nonexistent')
  assert.ok(await list.isDisabled())
  assert.equal(await list.locator('option').textContent(), '没有匹配的模型')
  await popup.getByLabel('筛选模型').fill('REASON')
  await popup.getByText('匹配 1 个模型').waitFor()
  assert.equal(await list.locator('option:enabled').count(), 1)
  await list.selectOption(chosen)
  await button('手动输入').tap()
  assert.equal(await popup.locator('input#service-model').inputValue(), chosen)
  await button('选择模型').tap()
  assert.equal(await list.inputValue(), chosen)
  await respond({ choices: [{ message: { content: '测试译文' } }] })
  await button('保存并测试').tap()
  await popup.getByText('Hello, world! → 测试译文').waitFor()
  const [, chat] = await requests()
  assert.equal(chat.url, address + '/chat/completions')
  assert.equal(chat.method, 'POST')
  assert.equal(chat.headers.Authorization, 'Bearer ' + key)
  assert.equal(JSON.parse(chat.data).model, chosen)
  assert.deepEqual((await stored()).vault.custom, { url: address, key })
  assert.equal((await stored()).settings.provider, 'custom')
  assert.equal((await stored()).settings.profiles.custom.model, chosen)
  // Re-testing the active service must make a fresh request, even with the translation cache enabled.
  await page.evaluate(() => {
    window.fixture.fail = 403
  })
  await button('保存并测试').tap()
  await popup.getByText(/已保存并设为默认服务，测试失败。服务拒绝访问/).waitFor()
  assert.equal((await requests()).length, 3)
  await reload()
  await open()
  let shown
  page.once('dialog', (d) => {
    shown = d.defaultValue()
    return d.dismiss()
  })
  await popup.locator('#api-key').tap()
  assert.equal(shown, key)
  await respond({ data: [{ id: chosen }] })
  await button('拉取模型').tap()
  await list.waitFor()
  assert.equal((await requests())[0].headers.Authorization, 'Bearer ' + key)
  await endpoint.fill('https://catalog.example/different/v1')
  await button('拉取模型').tap()
  await list.waitFor()
  assert.equal((await requests())[1].headers.Authorization, undefined)
  assert.deepEqual((await stored()).vault.custom, { url: address, key })
})

test('Changing endpoints cancels model discovery and ignores late results. Unsupported APIs keep manual entry', async (t) => {
  const { page, popup, command, screen, button, requests } = await fixture(t)
  await command('翻译服务与设置')
  await screen('services')
  await popup.getByLabel('翻译服务', { exact: true }).selectOption('custom')
  const endpoint = popup.locator('input[type=url]')
  await endpoint.fill('https://old.example/v1')
  await page.evaluate(() =>
    Object.assign(window.fixture, {
      hold: true,
      late: true,
      response: JSON.stringify({ data: ['stale'] }),
    }),
  )
  await button('拉取模型').click()
  await button('拉取中').waitFor()
  assert.ok(await button('保存并测试').isDisabled())
  await endpoint.fill('https://new.example/v1')
  await page.waitForFunction(() => window.fixture.cancelled === 1)
  assert.ok(await button('保存并测试').isEnabled())
  assert.equal(await page.evaluate(() => window.fixture.release()), 1)
  await page.evaluate(() => {
    window.fixture.fail = 404
  })
  await button('拉取模型').click()
  await popup.getByText(/手动输入模型名称/).waitFor()
  assert.equal(await popup.getByText('stale').count(), 0)
  const manual = popup.locator('input#service-model')
  await manual.fill('manual-model')
  await endpoint.fill('http://insecure.example/v1')
  await button('拉取模型').click()
  await popup.locator('[role=alert]').filter({ hasText: 'HTTPS' }).waitFor()
  assert.equal(await manual.inputValue(), 'manual-model')
  assert.equal((await requests()).length, 2)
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

const googleHundred = {
  'ot.preferences.v1': JSON.stringify({ settings: { minuteLimits: { google: 100 } } }),
}

test('Google minute limit survives reload. Restoring the page cancels queued requests', async (t) => {
  const { page, ball, requests, output, reload } = await fixture(t, {
    values: googleHundred,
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
    values: googleHundred,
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
  const first = await fixture(t, {
    values: googleHundred,
    html: '<article lang="en"><p>Read the first story.</p></article>',
  })
  const second = await fixture(t, {
    values: googleHundred,
    html: '<article lang="en"><p>Read another story.</p></article>',
  })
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
      values: {
        ...googleHundred,
        'ot.google.starts.v1.fixture': JSON.stringify({ starts: Array(97).fill(now - 59750) }),
      },
    })
    await fixtureTab.page.clock.setFixedTime(new Date(now))
    tabs.push(fixtureTab)
  }
  const count = () =>
    Array.from(tabStore.values()).reduce((n, page) => n + (page.google?.starts?.length ?? 0), 0)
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
    values: {
      ...googleHundred,
      'ot.google.starts.v1.other': JSON.stringify({ starts: Array(99).fill(now - 59750) }),
    },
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
      if (m.probes === 2 && record.google?.pending !== undefined && !m.denied) {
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

test('A 429 cooldown recorded in one userscript tab blocks a second tab until expiry', async (t) => {
  const html = '<article lang="en"><p>Rate limit check across tabs.</p></article>'
  const first = await fixture(t, { html })
  const second = await fixture(t, { html })
  const now = Date.now()
  for (const tab of [first, second]) await tab.page.clock.setFixedTime(new Date(now))
  await first.page.exposeFunction('replicateCooldown', async (key, value) => {
    await second.page.evaluate(
      ([key, value]) => window.fixture.remote(key, JSON.parse(value)),
      [key, value],
    )
  })
  await first.page.evaluate(() => {
    window.fixture.fail = 429
    window.fixture.responseHeaders = 'Retry-After: 20'
    const set = window.GM_setValue
    window.GM_setValue = (key, value) => {
      set(key, value)
      if (key === 'ot.cooldowns.v1') window.replicateCooldown(key, value)
    }
  })

  await first.ball.click()
  await first.host.locator('.ot-flag').waitFor()
  assert.equal((await first.requests()).length, 1)

  await second.page.waitForFunction(() => Boolean(window.fixture.values['ot.cooldowns.v1']))
  await second.ball.click()
  await second.host.locator('.ot-flag').waitFor()
  // Second tab must reject immediately from the shared cooldown without sending a request.
  assert.equal((await second.requests()).length, 0)

  await second.page.clock.setFixedTime(new Date(now + 20_000))
  await second.ball.click({ button: 'right' })
  await second.button('重试').click()
  await second.output.waitFor()
  assert.equal((await second.requests()).length, 1)
})

test('Switching between Google and Bing in one userscript tab preserves both providers in tabStore', async (t) => {
  const tabStore = new Map()
  const { page, ball, output, requests } = await fixture(t, {
    tabStore,
    html: '<article lang="en"><p id="line">Switch providers cleanly.</p></article>',
  })

  await ball.click()
  await output.waitFor()
  assert.equal((await requests()).length, 1)

  // Switch provider to Bing and translate fresh text in the same tab.
  await ball.click()
  await output.waitFor({ state: 'detached' })
  await page.evaluate(() => {
    const m = window.fixture
    const prefs = JSON.parse(m.values['ot.preferences.v1'] || '{}')
    prefs.settings = { ...(prefs.settings || {}), provider: 'bing' }
    m.remote('ot.preferences.v1', prefs)
    document.querySelector('#line').textContent = 'Translate with Bing too.'
  })
  await ball.click()
  await output.waitFor()
  assert.equal((await requests()).length, 2)

  const state = tabStore.get(page)
  assert.ok(state?.google?.key?.startsWith('ot.google.starts.v1.'))
  assert.equal(state?.google?.starts?.length, 1)
  assert.ok(state?.bing?.key?.startsWith('ot.bing.starts.v1.'))
  assert.equal(state?.bing?.starts?.length, 1)
})
const twitterUrl = 'https://x.com/north/status/1'
const xSettings = (settings) => ({ 'ot.preferences.v1': JSON.stringify({ settings }) })
const xResult = '[data-testid=tweetText]'
test('X linked comparison keeps the author, blank line, mention and original click handler on mobile', async (t) => {
  const html = `<html lang="en"><main><article>
    <div data-testid="User-Name">Taylor Reed @reader</div>
    <div data-testid="tweetText" lang="en" dir="auto" style="white-space:pre-wrap"><span>After using Gpt-5.2 Maple and Gemini Flash separately for a few times, I find that it's not Apple vs Microsoft.

But, It's Google vs Apple... is it not weird Anthropic? </span><a href="/fieldnotes"><span>@</span>fieldnotes</a></div>
  </article></main></html>`
  const { page, ball, requests, output } = await fixture(t, {
    url: twitterUrl,
    html,
    width: 360,
    height: 760,
    touch: true,
    values: xSettings({ provider: 'bing', mode: 'only' }),
  })
  const body = page.locator(xResult)
  const original = await page.locator('main').innerHTML()
  await body.locator('a').evaluate((el) => {
    window.originalMention = el
    el.addEventListener('click', (event) => {
      event.preventDefault()
      window.mentionTapped = true
    })
  })
  await ball.tap()
  await body.filter({ hasText: '我分别用了几次' }).waitFor()
  assert.equal(
    await body.innerText(),
    '我分别用了几次 GPT-5.2 Maple 和 Gemini Flash，发现现在的竞争已经不是“Apple 对 Microsoft”，\n\n而是“Google 对 Apple”。Anthropic 不觉得这有点奇怪吗？ @fieldnotes',
  )
  assert.equal(await body.getAttribute('data-ot-source'), '译自英语')
  assert.equal(await page.locator('[data-testid="User-Name"]').innerText(), 'Taylor Reed @reader')
  assert.equal(await output.count(), 0)
  assert.deepEqual(await requests(), [])
  await body.locator('a').tap()
  assert.equal(
    await body.locator('a').evaluate((el) => window.mentionTapped && el === window.originalMention),
    true,
  )
  await ball.tap()
  await body.filter({ hasText: 'After using' }).waitFor()
  assert.equal(await page.locator('main').innerHTML(), original)
})
test('X sources use Microsoft detection instead of the interface language and survive cached redraws', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: twitterUrl,
    html: '<html lang="en"><article><div data-testid="User-Name">A Reader</div><div data-testid="tweetText" dir="auto" lang="und">今日はいい天気です。</div></article></html>',
    width: 360,
    height: 780,
    touch: true,
    values: xSettings({ provider: 'bing', mode: 'only' }),
  })
  const body = page.locator(xResult)
  const original = await body.evaluate((el) => el.outerHTML)
  await page.evaluate(() => {
    window.fixture.response = JSON.stringify([
      {
        detectedLanguage: { language: 'ja', score: 1 },
        translations: [{ text: '今天天气真好。', to: 'zh-Hans' }],
      },
    ])
  })
  for (let i = 0; i < 2; i++) {
    await ball.tap()
    await page.locator('[data-ot-source="译自日语"]').waitFor()
    assert.equal(await page.locator('[data-ot-source]').count(), 1)
    assert.equal(await body.innerText(), '今天天气真好。')
    assert.deepEqual(
      await body.evaluate((el) => {
        const css = getComputedStyle(el, '::after')
        return [css.content, css.display, css.whiteSpace, css.pointerEvents]
      }),
      ['"译自日语"', 'inline-block', 'nowrap', 'none'],
    )
    await ball.tap()
    await body.filter({ hasText: '今日は' }).waitFor()
    assert.equal(await body.evaluate((el) => el.outerHTML), original)
  }
  assert.equal((await requests()).length, 1)
})
test('X source labels are per post, exclude unknowns, and follow recycled rows', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: twitterUrl,
    html: '<html lang="de"><article><div data-testid="tweetText" lang="fr-FR">Ceci est un test.</div><div role="link"><div data-testid="tweetText" lang="es">Buenas tardes.</div></div></article><article><div data-testid="tweetText">Unknown language.</div></article></html>',
    values: xSettings({ mode: 'dual' }),
  })
  await ball.click()
  const labels = page.locator('[data-ot-source]')
  await page.locator('[data-ot-source="译自法语"]').waitFor()
  await page.locator('[data-ot-source="译自西班牙语"]').waitFor()
  await page.locator('article').last().locator('.text').waitFor()
  assert.equal(await labels.count(), 2)
  await page
    .locator(xResult)
    .first()
    .evaluate((el) => {
      el.lang = 'ko'
      el.textContent = '좋은 아침이에요.'
    })
  await page.locator('[data-ot-source="译自韩语"]').waitFor()
  assert.equal(await page.locator('[data-ot-source="译自法语"]').count(), 0)
  assert.equal(await labels.count(), 2)
  assert.equal((await requests()).length, 4)
  await ball.click()
  await labels.first().waitFor({ state: 'detached' })
})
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
  assert.equal(await page.locator('main [data-ot-source="译自英语"]').count(), 3)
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
  const progress = page.locator('[data-open-translate=progress]')
  await progress.nth(1).waitFor()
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
  await progress.first().waitFor({ state: 'detached' })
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
async function selectWord(page, selector, word, last = false) {
  await page.locator(selector).evaluate(
    (node, { word, last }) => {
      const raw = node.firstChild
      const start = last ? raw.data.lastIndexOf(word) : raw.data.indexOf(word)
      getSelection().setBaseAndExtent(raw, start, raw, start + word.length)
    },
    { word, last },
  )
  await page.keyboard.press('Alt+q')
}

test('Senses distinguish repeated selections and neighbouring paragraphs, keeping context on device by default', async (t) => {
  const { page, ball, requests, controls, button } = await fixture(t, {
    html: `<html lang="en"><article>
      <section><p id="mixed">The river bank is steep. The bank approved a loan.</p></section>
      <section><p>A cash deposit was required.</p><p id="finance">Near the bank.</p></section>
      <section><p id="river">Near the bank.</p><p>A river runs through the valley.</p></section>
      <section><p hidden>The river is deep.</p><p id="neutral">Near the bank.</p></section>
      <section><p>The SQL schema refers to this <strong>table</strong>.</p></section>
      <section><p id="unknown">I saw the bat fly out of a cave.</p></section>
    </article></html>`,
  })
  let first = true
  const select = async (selector, word, expected, last = false) => {
    await selectWord(page, selector, word, last)
    if (first) {
      await button('同意并翻译').click()
      first = false
    }
    await controls.locator('.result').filter({ hasText: expected }).waitFor()
    await page.keyboard.press('Escape')
  }
  await select('#mixed', 'bank', '河岸')
  await select('#mixed', 'bank', '银行', true)
  await select('strong', 'table', '数据表')
  assert.deepEqual(await requests(), [])
  await select('#unknown', 'bat', '译文 bat')
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['bat'],
  )
  await ball.click()
  await page.locator('#finance .text').filter({ hasText: '银行' }).waitFor()
  await page.locator('#river .text').filter({ hasText: '河岸' }).waitFor()
  await page.locator('#neutral .text').filter({ hasText: 'Near the bank.' }).waitFor()
  const calls = (await requests()).map((r) => r.text)
  assert.equal(calls.filter((x) => x === 'Near the OTX0Q.').length, 2)
  assert.ok(!calls.some((x) => x.includes('deep') || (x.includes('deposit') && x.includes('Near the'))))
  await ball.click()
})

test('Senses use the chosen sentence only after opt-in, redact protected spans and never return the entire sentence on damaged markers', async (t) => {
  const { page, controls, requests, button } = await fixture(t, {
    url: 'https://x.com/example/status/23',
    html: `<html lang="en"><article><div data-testid="User-Name">Private Author</div>
      <div data-testid="tweetText" id="first">Top secret. I saw the bat <span hidden>Secret</span>fly past <a href="/never">@never</a> a cave. Other secret.</div>
      <div data-testid="tweetText" id="second">The bat was made of wood.</div>
    </article></html>`,
    values: xSettings({ profiles: { google: { selectionContext: true } } }),
  })
  await page.evaluate(() => {
    window.fixture.answer = (text) =>
      text.includes('cave')
        ? '我看见⟦0⟧蝙蝠⟦1⟧飞过一个洞口。'
        : text.includes('wood')
          ? '标记丢失的整句'
          : '球棒'
  })
  await selectWord(page, '#first', 'bat')
  await button('同意并翻译').click()
  await controls.locator('.result').filter({ hasText: '蝙蝠' }).waitFor()
  assert.equal(await controls.locator('.result').innerText(), '蝙蝠')
  await page.keyboard.press('Escape')
  await selectWord(page, '#second', 'bat')
  await controls.locator('.result').filter({ hasText: '球棒' }).waitFor()
  assert.equal(await controls.locator('.result').innerText(), '球棒')
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['I saw the ⟦0⟧bat⟦1⟧ fly past a cave', 'The ⟦0⟧bat⟦1⟧ was made of wood', 'bat'],
  )
})

test('Senses choose model, taste and gas meanings within the same post and keep unrelated replies independent', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: twitterUrl,
    values: xSettings({ mode: 'only' }),
    html: `<html lang="en"><article><div id="model" data-testid="tweetText">Gemini Helium is my favourite model. Helium has GOOD taste.</div>
    <div id="meal" data-testid="tweetText">The soup has good taste.</div>
    <div id="science" data-testid="tweetText">Helium and neon are gases.</div>
    <div id="neutral" data-testid="tweetText">Is that the model?</div></article></html>`,
  })
  await page.evaluate(() => {
    window.fixture.answer = (text) =>
      text
        .replace(' is my favourite ', ' 是我最喜欢的')
        .replace(' has GOOD ', ' 很有')
        .replace('The soup has good ', '汤的')
        .replace('Helium and neon are gases.', '氦和氖是气体。')
        .replace('Is that the model?', '那是原句吗？')
  })
  await ball.click()
  await page.locator('#model').filter({ hasText: '品味' }).waitFor()
  await page.locator('#meal').filter({ hasText: '味道' }).waitFor()
  await page.locator('#science').filter({ hasText: '氦和氖' }).waitFor()
  await page.locator('#neutral').filter({ hasText: '那是原句吗' }).waitFor()
  assert.match(
    await page.locator('#model').innerText(),
    /Gemini Helium 是我最喜欢的模型.*Helium 很有品味/,
  )
  const payloads = (await requests()).map((r) => r.text)
  assert.equal(payloads.length, 4)
  assert.ok(payloads.includes('Is that the model?'))
  await ball.click()
  assert.equal(
    await page.locator('#model').innerText(),
    'Gemini Helium is my favourite model. Helium has GOOD taste.',
  )
})
test('Sites validate all 54 profiles in a browser and choose a substantial unlabeled article over side content', async (t) => {
  const para =
    'The team published its research on a method for studying how people read long documents in several languages. '
  const { page, ball, requests } = await fixture(t, {
    html: `<html lang=en><body>
    <div class="menu">Unrelated headline</div>
    <div id="post:story"><h1>Story title</h1>
    <p>First ${para.repeat(2)}</p><p>Second ${para.repeat(2)}</p><p>Third ${para.repeat(2)}</p></div>
    <div class="reader-comments"><p>Unrelated reply ${para.repeat(8)}</p></div>
    <form><p>Unrelated form content ${para.repeat(6)}</p></form>
    </body></html>`,
  })
  const profiles = JSON.parse(await readFile('third_party/immersive-translate/sites.json', 'utf8'))
  assert.equal(
    await page.evaluate((profiles) => {
      for (const { include, exclude } of profiles) {
        for (const selector of [...include, ...(exclude || [])]) document.querySelector(selector)
      }
      return profiles.length
    }, profiles),
    54,
  )
  const before = await page.locator('body').innerHTML()
  await ball.click()
  await page.locator('[id="post:story"] .text').nth(3).waitFor()
  assert.equal((await requests()).length, 4)
  assert.ok((await requests()).every((r) => !r.text.includes('Unrelated')))
  await ball.click()
  assert.equal(await page.locator('body').innerHTML(), before)
})
test('Sites limit feeds and mail to intended text and wait for content to load', async (t) => {
  for (const [url, fragment] of [
    [
      'https://github.com/demo/docs/issues/1',
      '<div class="markdown-body"><a class="author" href="/someone">Never Author</a><p id="source">A readable comment</p><pre>Never code</pre></div>',
    ],
    [
      'https://www.reddit.com/r/topic/',
      '<shreddit-post><h1 id="source">A readable comment</h1><a slot="authorName">Never name</a><time>Never time</time></shreddit-post>',
    ],
    [
      'https://discord.com/channels/a/b',
      '<div class="header-name">Never Name</div><div id="message-content-123"><span id="source">A readable comment</span></div>',
    ],
    [
      'https://www.facebook.com/home',
      '<div role="article"><h3>Never Username</h3><div data-ad-preview="message" id="source">A readable comment</div></div>',
    ],
    [
      'https://mail.google.com/mail/u/0/',
      '<div data-message-id="88"><div class="gH"><p>Never Name</p></div><table><tr><td>Never Header</td></tr></table><div class="a3s"><p id="source">A readable comment</p></div><div contenteditable="true"><p>Never Draft</p></div></div>',
    ],
    [
      'https://web.telegram.org/k/',
      '<div class="peer-title">Never User</div><div class="text-content" id="source">A readable comment</div>',
    ],
    [
      'https://company.slack.com/app/',
      '<div class="p-rich_text_section" id="source">A readable comment</div>',
    ],
    [
      'https://bsky.app/profile/x',
      '<div data-testid="profileHeaderDisplayName">Never Name</div><div data-testid="postText" id="source">A readable comment</div>',
    ],
    [
      'https://feed.example.net/home',
      '<div class="display-name">Never Author</div><div class="status__content__text" id="source">A readable comment</div>',
    ],
    [
      'https://alternative.example.net/post',
      '<div class="tweet-content" id="source">A readable comment</div>',
    ],
  ]) {
    const meta = url.includes('alternative.') ? '<meta property="og:site_name" content="Nitter">' : ''
    const mastodon = url.includes('feed.') ? 'id="mastodon"' : ''
    const f = await setup(browser, {
      url,
      html: `<html lang="en"><head>${meta}</head><body><main ${mastodon}><p>Never account details</p></main></body></html>`,
    })
    try {
      await f.ball.click()
      await f.page
        .locator('main')
        .evaluate((el, fragment) => el.insertAdjacentHTML('beforeend', fragment), fragment)
      await f.page
        .locator('[data-open-translate=translation] .text')
        .filter({ hasText: 'A readable' })
        .first()
        .waitFor()
      assert.deepEqual(
        (await f.requests()).map((r) => r.text),
        ['A readable comment'],
        url,
      )
      await f.ball.click()
      assert.equal(await f.page.locator('#source').textContent(), 'A readable comment')
    } finally {
      await f.close()
    }
  }
})
test('Sites preserve existing text boxes, paired line breaks and current edits in translation-only mode', async (t) => {
  const { page, requests, ball } = await fixture(t, {
    url: 'https://seekingalpha.com/article/1',
    values: xSettings({ mode: 'only' }),
    html: `<html lang="en"><div class="wsb_section" id="a" style="font:16px/22px sans-serif">First sentence<br>  <br>Second sentence</div>
    <div class="wsb_section" id="b">Single break<br>in a line<br>again.</div>
    <div>Skip me.</div></html>`,
  })
  const before = await page.locator('body').innerHTML()
  await page.evaluate(() => (window.originalBreaks = [...document.querySelectorAll('#a br')]))
  await ball.click()
  await page
    .locator('#a')
    .filter({ hasText: /译文 First sentence.*译文 Second sentence/ })
    .waitFor()
  await page.locator('#b .text').waitFor()
  assert.equal(await page.locator('#a span').count(), 0)
  assert.equal(
    await page.evaluate(() =>
      [...document.querySelectorAll('#a br')].every((n, i) => n === window.originalBreaks[i]),
    ),
    true,
  )
  assert.deepEqual((await requests()).map((r) => r.text).sort(), [
    'First sentence',
    'Second sentence',
    'Single break⟦0⟧in a line⟦1⟧again.',
  ])
  await ball.click()
  assert.equal(await page.locator('body').innerHTML(), before)
  await ball.click()
  await page.locator('#a').filter({ hasText: '译文 First' }).waitFor()
  await page.locator('#a').evaluate((el) => (el.firstChild.data = 'Updated content'))
  await page.locator('#a').filter({ hasText: '译文 Updated content' }).waitFor()
  await ball.click()
  assert.equal(await page.locator('#a').evaluate((el) => el.firstChild.data), 'Updated content')
})
test('Sites switch profile on client-side navigation and give custom inclusion and exclusion rules priority', async (t) => {
  const { ball, page, requests } = await fixture(t, {
    url: 'https://finance.yahoo.com/',
    html: '<html lang=en><main><h3 id=head>Story headline</h3><div role=article><p id=news>News body</p></div><p>Do not select</p></main></html>',
  })
  await ball.click()
  await page.locator('#head .text').waitFor()
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['Story headline'],
  )
  await page.evaluate(() => {
    history.pushState(null, '', '/news/article')
    document.querySelector('main').append(document.createElement('div'))
  })
  await page.locator('#news .text').waitFor()
  assert.equal(await page.locator('#head .text').count(), 0)
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['Story headline', 'News body'],
  )
  const other = await fixture(t, {
    url: 'https://github.com/user/repo',
    values: xSettings({
      rules: [{ domain: 'github.com', action: 'manual', include: '#custom', exclude: 'strong' }],
    }),
    html: '<html lang=en><main><div class=markdown-body>Never body</div><div id=custom>Personal selector<strong>Never secret</strong></div></main></html>',
  })
  await other.ball.click()
  await other.page.locator('#custom .text').waitFor()
  assert.deepEqual(
    (await other.requests()).map((r) => r.text),
    ['Personal selector'],
  )
})
test('Hover modifier previews the correct original text locally without moving the post or retriggering translation', async (t) => {
  const { page, controls, ball, requests } = await fixture(t, {
    html: `<html lang=en><main><article><div data-testid="User-Name">Never Name</div><div id="post" data-testid="tweetText" style="white-space:pre-wrap">Thanks <a href="/friend">@friend</a> for reading!

Have a good day.</div></article></main></html>`,
    url: twitterUrl,
    values: xSettings({ hover: true, hoverKey: 'Shift', mode: 'only' }),
  })
  const post = page.locator('#post')
  const source = await post.innerText()
  await page.evaluate(
    () =>
      (window.fixture.answer = (text) =>
        text
          .replace('Thanks', '谢谢')
          .replace('for reading!', '阅读！')
          .replace('Have a good day.', '祝你今天愉快。')),
  )
  await ball.click()
  await post.filter({ hasText: '谢谢' }).waitFor()
  const box = await post.boundingBox()
  const preview = controls.locator('.original')
  await page.keyboard.down('Alt')
  await post.hover()
  await page.waitForTimeout(410)
  assert.equal(await preview.count(), 0)
  await page.keyboard.up('Alt')
  await page.mouse.move(1, 1)
  await page.keyboard.down('Shift')
  await post.hover()
  await preview.waitFor()
  assert.equal(await preview.innerText(), source)
  assert.deepEqual(await post.boundingBox(), box)
  assert.equal((await requests()).length, 1)
  await page.keyboard.up('Shift')
  await preview.waitFor({ state: 'detached' })
  await page.keyboard.down('Shift')
  await page.locator('[data-testid=User-Name]').hover()
  await page.waitForTimeout(420)
  await page.keyboard.up('Shift')
  assert.equal((await requests()).length, 1)
  await ball.click()
  assert.equal(await post.innerText(), source)
})
test('Hover modifier supports Ctrl for a single paragraph, cancels pending hovers on release and skips drafts', async (t) => {
  const { page, controls, ball, requests, output } = await fixture(t, {
    values: xSettings({ hover: true, hoverKey: 'Control', mode: 'only' }),
  })
  await ball.click()
  await page.locator('#one').filter({ hasText: '译文 Only a few' }).waitFor()
  await output.waitFor()
  await ball.click()
  await output.first().waitFor({ state: 'detached' })
  await page.locator('#one').filter({ hasText: 'Only a few steps away.' }).waitFor()
  await page.keyboard.down('Control')
  await page.locator('#one').hover()
  await page.keyboard.up('Control')
  await page.waitForTimeout(390)
  assert.equal(await output.count(), 0)
  assert.equal(await page.locator('#one').innerText(), 'Only a few steps away.')
  await page.keyboard.down('Control')
  await page.locator('textarea').hover()
  await page.waitForTimeout(390)
  assert.equal(await output.count(), 0)
  await page.locator('#rich').hover()
  await output.waitFor()
  await page.keyboard.up('Control')
  assert.equal(await output.count(), 1)
  await page.mouse.move(1, 1)
  await page.keyboard.down('Control')
  await page.locator('#rich .text').hover()
  await controls.locator('.original').waitFor()
  assert.equal(await controls.locator('.original').innerText(), 'Follow the guide safely.')
  await page.keyboard.up('Control')
  assert.equal((await requests()).length, 3)
})
const readLines = Array.from(
  { length: 18 },
  (_, i) => 'Part ' + (i + 1) + ' An account of a trip to the mountains and the western coast.',
)
const readStyle = `<meta name=viewport content="width=device-width,initial-scale=1">
  <style>body{margin:0;font:16px/24px system-ui} main{padding:0 16px}p{margin:16px 0}html,main{scroll-behavior:smooth}</style>`
async function longArticle(t, pane = false, feed = false) {
  const f = await fixture(t, {
    url: feed ? 'https://x.com/home' : 'https://example.org/chapters',
    touch: true,
    width: 390,
    height: 762,
    values: xSettings({ mode: 'dual', scope: 'full' }),
    html: `<!doctype html><html lang=en>${readStyle}
      <style>${pane ? 'main{height:660px;overflow:auto;overflow-anchor:none}' : 'html{overflow-anchor:none}'}
      ${feed ? 'main{position:relative}p{position:absolute;left:16px;right:16px;margin:0}' : ''}</style>
      <main><article>${readLines.map((line, i) => '<p id="p' + i + '" ' + (feed ? 'data-testid="tweetText"' : '') + '>' + line + '</p>').join('')}</article></main></html>`,
  })
  await f.page.evaluate(
    ({ pane, feed }) => {
      window.readingPane = pane ? document.querySelector('main') : document.scrollingElement
      window.fixture.answer = (s) =>
        s.replace(
          /Part (\d+) [^.]+\./g,
          (_, n) => '段' + n + ' ' + '我们从山脚出发，天黑之前赶到了西边的海岸。'.repeat(6),
        )
      if (feed) {
        const entries = [...document.querySelectorAll('p')]
        const layout = () => {
          let y = 0
          for (const p of entries) {
            p.style.transform = 'translateY(' + y + 'px)'
            y += p.offsetHeight + 16
          }
          document.querySelector('article').style.height = y + 'px'
        }
        layout()
        const observer = new ResizeObserver(layout)
        for (const p of entries) observer.observe(p)
      }
    },
    { pane, feed },
  )
  return f
}

test('Reading position stays on the same paragraph through restyling and undo in a scroll pane', async (t) => {
  const { page, ball, button } = await longArticle(t, true)
  await ball.tap()
  await page.locator('#p2 .text').waitFor()
  const top = () => page.locator('#p2').evaluate((p) => p.getBoundingClientRect().top)
  await page.evaluate(() =>
    window.readingPane.scrollBy({
      top: document.querySelector('#p2').getBoundingClientRect().top - 115,
      behavior: 'instant',
    }),
  )
  const y = await top()
  assert.ok(Math.abs(y - 115) < 2, 'initial y=' + y)
  await ball.click({ button: 'right' })
  await button('仅译文').click()
  await page.locator('#p2').filter({ hasText: '段3' }).waitFor()
  assert.ok(Math.abs((await top()) - y) < 2, 'restyle moved the paragraph to ' + (await top()))
  await page.keyboard.press('Escape')
  await ball.tap()
  await page.locator('#p2').filter({ hasText: 'Part 3' }).waitFor()
  assert.ok(Math.abs((await top()) - y) < 2, 'restore moved the paragraph')
  assert.equal(await page.evaluate(() => scrollY), 0)
})

test('Reading position is measured at delivery time, including a scroll during pending responses', async (t) => {
  const { page, ball } = await longArticle(t)
  await page.evaluate(() => (window.fixture.hold = true))
  await ball.tap()
  await page.waitForFunction(() => window.fixture.held.size > 0)
  const start = await page.evaluate(() => {
    window.readingPane.scrollBy({
      top: document.querySelector('#p7').getBoundingClientRect().top - 210,
      behavior: 'instant',
    })
    const y = document.querySelector('#p7').getBoundingClientRect().top
    window.fixture.release()
    return y
  })
  assert.ok(Math.abs(start - 210) < 2, 'initial y=' + start)
  await page.locator('#p7 .text').waitFor()
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('p'))
      .slice(0, 8)
      .every((el) => el.querySelector('[data-open-translate=translation]')),
  )
  const top = () => page.locator('#p7').evaluate((p) => p.getBoundingClientRect().top)
  assert.ok(Math.abs((await top()) - 210) < 2, 'moved on delivery to ' + (await top()))
  await ball.tap()
  await page.locator('#p7 .text').waitFor({ state: 'detached' })
  assert.ok(Math.abs((await top()) - 210) < 2)
})

test('Reading position inside a single long original stays put when a bilingual copy arrives below', async (t) => {
  const { page, ball } = await fixture(t, {
    url: 'https://example.org/book',
    touch: true,
    width: 390,
    height: 762,
    values: xSettings({ mode: 'dual' }),
    html: `<!doctype html><html lang=en>${readStyle}<main><p id=page>${'Trees on the mountain gave us enough shade to keep walking. '.repeat(33)}</p></main></html>`,
  })
  await page.evaluate(() => {
    window.fixture.answer = (s) =>
      s.replaceAll(
        'Trees on the mountain gave us enough shade to keep walking.',
        '山上的树荫让我们能继续前行。',
      )
    window.fixture.hold = true
  })
  await ball.tap()
  await page.waitForFunction(() => window.fixture.held.size > 0)
  const y = await page.evaluate(() => {
    scrollTo({ top: 325, behavior: 'instant' })
    window.fixture.release()
    return scrollY
  })
  assert.equal(y, 325)
  await page.locator('#page .text').waitFor()
  assert.ok(
    Math.abs((await page.evaluate(() => scrollY)) - y) < 2,
    'adding a translation moved the source text',
  )
  await ball.tap()
  await page.locator('#page .text').waitFor({ state: 'detached' })
  assert.ok(
    Math.abs((await page.evaluate(() => scrollY)) - y) < 2,
    'removing a translation moved the source text',
  )
})

test('X keeps the same long post paragraph even when its translation is in a shadow tree', async (t) => {
  for (const mode of ['dual', 'only']) {
    const { page, ball } = await fixture(t, {
      url: twitterUrl,
      touch: true,
      width: 390,
      height: 762,
      values: xSettings({ mode }),
      html: `<!doctype html><html lang=en>${readStyle}<article><div data-testid=tweetText id=story style="white-space:pre-wrap">${readLines.join('\n\n')}</div></article></html>`,
    })
    await page.evaluate(() => {
      window.fixture.answer = (s) =>
        s.replace(
          /Part (\d+) [^.]+\./g,
          (_, n) => '段' + n + ' ' + '我们从山脚出发，天黑之前赶到了西边的海岸。'.repeat(6),
        )
      window.third = (key) => {
        const p = document.querySelector('#story')
        const root =
          p.querySelector('[data-open-translate=translation]')?.shadowRoot.querySelector('.text') ?? p
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const offset = n.textContent.indexOf(key)
          if (offset < 0) continue
          const r = new Range()
          r.setStart(n, offset)
          r.setEnd(n, offset + 1)
          return r.getBoundingClientRect().top
        }
      }
    })
    await ball.tap()
    await page.waitForFunction(() => window.third('段3 ') !== undefined)
    await page.evaluate(() => scrollBy({ top: window.third('段3 ') - 123, behavior: 'instant' }))
    await ball.tap()
    await page.waitForFunction(() => window.third('Part 3 ') !== undefined)
    const y = await page.evaluate(() => window.third('Part 3 '))
    assert.ok(Math.abs(y - 123) < 2, mode + ' ' + y)
    assert.equal(await page.locator('#story').innerText(), readLines.join('\n\n'))
  }
})

test('X follows a row when a virtual timeline recomputes its offset after undo', async (t) => {
  const { page, ball } = await longArticle(t, false, true)
  await ball.tap()
  await page.locator('#p2 .text').waitFor()
  await page.waitForFunction(() => document.querySelector('#p2').getBoundingClientRect().top > 320)
  await page.evaluate(() =>
    scrollBy({
      top: document.querySelector('#p2').getBoundingClientRect().top - 105,
      behavior: 'instant',
    }),
  )
  await ball.tap()
  await page.locator('#p2 .text').waitFor({ state: 'detached' })
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  const y = await page.locator('#p2').evaluate((el) => el.getBoundingClientRect().top)
  assert.ok(Math.abs(y - 105) < 2, 'row moved to ' + y)
})

test('X stops following timeline layout immediately when the reader starts scrolling', async (t) => {
  const { page, ball } = await longArticle(t, false, true)
  await ball.tap()
  await page.locator('#p2 .text').waitFor()
  await page.waitForFunction(() => document.querySelector('#p2').getBoundingClientRect().top > 320)
  await page.evaluate(() => {
    const p = document.querySelector('#p2')
    scrollBy({ top: p.getBoundingClientRect().top - 105, behavior: 'instant' })
    const observer = new MutationObserver(() => {
      if (p.querySelector('[data-open-translate=translation]')) return
      observer.disconnect()
      window.interruptedAt = scrollY
      window.dispatchEvent(new WheelEvent('wheel', { deltaY: 30 }))
    })
    observer.observe(p, { childList: true })
  })
  await ball.tap()
  await page.waitForFunction(() => window.interruptedAt > 0)
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  assert.equal(await page.evaluate(() => scrollY - window.interruptedAt), 0)
  assert.ok(
    await page.locator('#p2').evaluate((el) => el.getBoundingClientRect().top < 0),
    'a delayed layout change was expected',
  )
})

// Simulate a router that remembers pixels but reconstructs different-height rows.
// Leave the native history entries and scroll policy entirely under the site's control.
async function returnToList(t, { x = false, legacy = false, interrupt = false, replaced = false } = {}) {
  const { page, ball } = await fixture(t, {
    url: x ? 'https://x.com/home' : 'https://example.org/library',
    touch: true,
    width: 390,
    height: 762,
    values: xSettings({ mode: x ? 'only' : 'dual', scope: 'full' }),
    html: `<!doctype html><html lang=en>${readStyle}
      <style>html,main{overflow-anchor:none}article{padding:8px 0}
        ${x ? 'main{position:relative}article{width:100%;position:absolute;left:0}' : 'main{height:660px;overflow:auto}'}
      </style><main>${readLines
        .map(
          (line, i) =>
            `<article data-index="${i}"><a href="/reader/status/${100 + i}"><time>1h</time></a>
         <p ${x ? 'data-testid="tweetText"' : ''}>${x ? readLines[0] : line}</p></article>`,
        )
        .join('')}</main></html>`,
  })
  await page.evaluate(
    ({ x, legacy, interrupt, replaced }) => {
      if (legacy) Object.defineProperty(window, 'navigation', { value: undefined, configurable: true })
      history.replaceState({ list: true }, '', location.href)
      history.scrollRestoration = 'manual'
      const html = document.querySelector('main').outerHTML
      const pane = () => (x ? document.scrollingElement : document.querySelector('main'))
      let observer
      function layout() {
        if (!x) return
        const main = document.querySelector('main')
        const rows = [...main.querySelectorAll('article')]
        const arrange = () => {
          let y = main.querySelector('header')?.offsetHeight ?? 0
          for (const row of rows) {
            row.style.transform = 'translateY(' + y + 'px)'
            y += row.offsetHeight
          }
          main.style.height = y + 'px'
        }
        arrange()
        observer = new ResizeObserver(arrange)
        rows.forEach((row) => observer.observe(row))
      }
      layout()
      window.fixture.answer = (s) =>
        s.replace(/Part (\d+) [^.]+\./g, '译文$1 ' + '从山间出发，傍晚抵达西海岸。'.repeat(5))
      let saved = 0
      document.addEventListener('click', (event) => {
        const link = event.target.closest('a')
        if (!link) return
        event.preventDefault()
        saved = pane().scrollTop
        window.tappedAt = link.closest('article').getBoundingClientRect().top
        history.pushState({ detail: true }, '', link.href)
        observer?.disconnect()
        document.querySelector('main').outerHTML = '<main><p>Details about the trip.</p></main>'
        scrollTo({ top: 0, behavior: 'instant' })
      })
      window.addEventListener('popstate', () => {
        if (!history.state?.list) return
        document.querySelector('main').outerHTML = '<main></main>'
        if (interrupt) window.dispatchEvent(new WheelEvent('wheel', { deltaY: 70 }))
        setTimeout(() => {
          document.querySelector('main').outerHTML = html
          const main = document.querySelector('main')
          main.insertAdjacentHTML('afterbegin', '<header style="height:118px"></header>')
          layout()
          // Some routers retain the outgoing detail page at a nonzero
          // height. Its permalink must never override the actual list row.
          if (x)
            main.insertAdjacentHTML(
              'beforebegin',
              '<section aria-hidden="true" inert style="position:absolute;top:400px;visibility:hidden"><article><a href="/reader/status/104"><time>1h</time></a></article></section>',
            )
          if (replaced) main.querySelector('[data-index="4"] a').href = '/reader/status/900'
          pane().scrollTo({ top: interrupt || replaced ? 0 : saved, behavior: 'instant' })
          setTimeout(() => {
            if (x) main.querySelector('article').style.paddingTop = '62px'
            else main.querySelector('header').style.height = '166px'
            window.rebuilt = true
          }, 240)
        }, 60)
      })
    },
    { x, legacy, interrupt, replaced },
  )
  await ball.tap()
  const target = page.locator('[data-index="4"]')
  const ready = target.locator(x ? 'p' : '.text').filter({ hasText: '译文' })
  await ready.waitFor()
  // The text can arrive before the virtualizer has placed the preceding
  // rows. Scroll only after that initial layout, as a reader would.
  if (x) {
    await page.waitForFunction(() =>
      [...document.querySelectorAll('article p')]
        .slice(0, 5)
        .every((p) => p.textContent.includes('译文')),
    )
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
  }
  await page.evaluate((x) => {
    const pane = x ? document.scrollingElement : document.querySelector('main')
    const row = document.querySelector('[data-index="4"]')
    pane.scrollBy({ top: row.getBoundingClientRect().top - 123, behavior: 'instant' })
  }, x)
  const top = () => target.evaluate((row) => row.getBoundingClientRect().top)
  await target.locator('time').tap()
  await page.waitForURL('**/reader/status/104')
  // Fonts can settle between the scroll request and the actual tap. Compare
  // against what the site saw at the tap, not the earlier requested offset.
  const before = await page.evaluate(() => window.tappedAt)
  assert.ok(before > 0 && before < 400, 'initial position ' + before)
  assert.equal(await page.evaluate(() => scrollY), 0)
  await page.goBack()
  await page.waitForFunction(() => window.rebuilt)
  if (!interrupt && !replaced) await ready.waitFor()
  await page.waitForTimeout(240)
  assert.deepEqual(await page.evaluate(() => [history.state, history.scrollRestoration]), [
    { list: true },
    'manual',
  ])
  if (interrupt || replaced) assert.equal(await page.evaluate(() => scrollY), 0)
  else
    assert.ok(
      Math.abs((await top()) - before) < 2,
      'reader returned to ' + (await top()) + ' instead of ' + before,
    )
}

test('X returns to the same permalink after a virtual feed is rebuilt with identical texts', async (t) => {
  await returnToList(t, { x: true })
})

test('Reading position returns inside a replaced scroll pane without the Navigation API', async (t) => {
  await returnToList(t, { legacy: true })
})

test('X leaves the new scroll position alone if the user moves before rows return', async (t) => {
  await returnToList(t, { x: true, interrupt: true })
})

test('X skips a recycled row when the original permalink has left the timeline', async (t) => {
  await returnToList(t, { x: true, replaced: true })
})

test('A clicked list title restores its position when a cover image fills the reading area', async (t) => {
  const { page, ball } = await fixture(t, {
    url: 'https://example.org/essays',
    touch: true,
    width: 390,
    height: 762,
    values: xSettings({ mode: 'dual', scope: 'full' }),
    html: `<!doctype html><html lang=en>${readStyle}
      <style>html{overflow-anchor:none}main{padding-bottom:1200px}</style>
      <main><div id="cover" style="height:1040px"></div>
      <p><a href="/essays/mountains">A journey to the mountains</a></p></main></html>`,
  })
  await page.evaluate(() => {
    const main = document.querySelector('main')
    const list = main.innerHTML
    history.scrollRestoration = 'manual'
    document.addEventListener('click', (event) => {
      const link = event.target.closest('a')
      if (!link) return
      event.preventDefault()
      history.pushState({}, '', link.href)
      main.innerHTML = '<p>We followed a small path.</p>'
      scrollTo({ top: 0, behavior: 'instant' })
    })
    addEventListener('popstate', () => {
      main.innerHTML = list
      document.querySelector('#cover').style.height = '1190px'
      scrollTo({ top: 0, behavior: 'instant' })
    })
  })
  await ball.tap()
  const title = page.locator('main p')
  await title.locator('.text').waitFor()
  await page.evaluate(() => scrollTo({ top: 500, behavior: 'instant' }))
  assert.equal(await page.evaluate(() => document.elementFromPoint(195, 230).id), 'cover')
  const top = () => title.evaluate((el) => el.getBoundingClientRect().top)
  const before = await top()
  await title.locator('a').first().tap()
  await page.waitForURL('**/essays/mountains')
  await page.goBack()
  await title.locator('.text').waitFor()
  await page.waitForFunction(
    (y) => Math.abs(document.querySelector('main p').getBoundingClientRect().top - y) < 2,
    before,
  )
  assert.ok(Math.abs((await top()) - before) < 2)
})

test('X keeps every translated preview line visible and waits for native expansion', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: twitterUrl,
    touch: true,
    width: 390,
    height: 762,
    values: xSettings({ mode: 'dual', enhance: false }),
    html: `<!doctype html><html lang=en>${readStyle}
      <style>#excerpt{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
      #excerpt:not(.open) .rest{display:none}</style>
      <main><article><div id="excerpt" data-testid="tweetText"><span>Here are the first few lines.</span><span class="rest"> More of the story is now visible.</span></div>
      <button data-testid="tweet-text-show-more-link" aria-expanded="false">Show more</button></article></main>`,
  })
  const body = page.locator('#excerpt')
  const control = page.locator('article button')
  const old = await body.innerHTML()
  await page.evaluate(() => {
    window.fixture.answer = (s) =>
      s
        .replace('Here are the first few lines.', '这是已经加载的预览内容。'.repeat(6))
        .replace('More of the story is now visible.', '现在可以看到后面的正文。')
    const button = document.querySelector('article button')
    button.onclick = () => {
      button.setAttribute('aria-expanded', 'true')
      document.querySelector('#excerpt').classList.add('open')
    }
  })
  await ball.tap()
  await body.locator('.text').filter({ hasText: '这是已经加载的' }).waitFor()
  assert.equal(await control.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['Here are the first few lines.'],
  )
  const clipped = () => body.evaluate((el) => el.scrollHeight - el.clientHeight)
  assert.ok((await clipped()) <= 1, 'preview translation is clipped by ' + (await clipped()) + 'px')
  await control.tap()
  await body.locator('.text').filter({ hasText: '后面的正文' }).waitFor()
  assert.equal(await body.locator('.text').count(), 1)
  assert.equal(await control.innerText(), 'Show more')
  await ball.tap()
  assert.equal(await body.innerHTML(), old)
  assert.equal(await body.getAttribute('data-ot-unclamp'), null)
})

test('X replaces a pending collapsed preview after a class-only expansion in only mode', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: twitterUrl,
    values: xSettings({ mode: 'only', enhance: false }),
    html: `<!doctype html><html lang=en>${readStyle}<style>
      [data-testid=tweetText]{max-height:24px;overflow:hidden} .collapsed{display:none}</style>
      <main><article><div id="preview" data-testid="tweetText"><span>First sentence.</span><span class="collapsed"> Newly revealed ending.</span><span hidden>Private placeholder.</span></div>
      <button data-testid="tweet-text-show-more-link">Show more</button></article></main></html>`,
  })
  await page.evaluate(() => {
    Object.assign(window.fixture, {
      hold: true,
      late: true,
      answer: (s) =>
        s
          .replace('First sentence.', '开头的第一句。')
          .replace('Newly revealed ending.', '展开之后才能看到的结尾。'.repeat(4)),
    })
    document.querySelector('article button').onclick = () => {
      document.querySelector('.collapsed').classList.remove('collapsed')
      window.fixture.hold = false
    }
  })
  await ball.click()
  await page.waitForFunction(() => window.fixture.held.size === 1)
  await page.locator('article button').click()
  const preview = page.locator('#preview')
  await preview.locator('.text').filter({ hasText: '才能看到的结尾' }).waitFor()
  await page.evaluate(() => window.fixture.release())
  await page.waitForTimeout(160)
  assert.equal(await preview.locator('.text').count(), 1)
  assert.ok(await preview.evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['First sentence.', 'First sentence. Newly revealed ending.'],
  )
  await ball.click()
  assert.equal(await preview.getAttribute('data-ot-unclamp'), null)
  assert.equal(await preview.locator('span').nth(1).textContent(), ' Newly revealed ending.')
  assert.equal(await preview.locator('[data-ot-concealed]').count(), 0)
})

test('X article preview inside a clipped wrapper follows class-only expansion without exposing hidden text', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: twitterUrl,
    values: xSettings({ mode: 'dual', enhance: false }),
    html: `<!doctype html><html lang=en>${readStyle}<style>
       #box{max-height:28px;overflow:hidden;width:310px}
       #box:not(.open) .later{display:none} #box.open{max-height:none}
       </style><main><article>
       <div data-testid="twitterArticleRichTextView">
         <div id="box"><div data-block="true"><span>The long article starts here.</span><span class="later"> This is the newly released second half.</span><span aria-hidden="true">Private content.</span></div></div>
         <button data-testid="tweet-text-show-more-link">Show more</button>
       </div>
       <div id="media" style="overflow:hidden;max-height:25px"><div data-testid="tweetText">A second item.</div><img height="300" alt=""></div>
       </article></main></html>`,
  })
  const box = page.locator('#box')
  const button = page.locator('article button')
  await page.evaluate(() => {
    window.fixture.answer = (text) =>
      text
        .replace('The long article starts here.', '这是文章开头的内容。'.repeat(5))
        .replace('This is the newly released second half.', '这是新展开的后半部分。')
    document.querySelector('article button').onclick = () =>
      document.querySelector('#box').classList.add('open')
  })
  await ball.click()
  await box.locator('.text').filter({ hasText: '文章开头' }).waitFor()
  assert.ok(
    await box.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
    'wrapper crops translation',
  )
  assert.ok((await requests()).every((r) => !/second half|Private/.test(r.text)))
  await button.click()
  await box.locator('.text').filter({ hasText: '新展开的后半部分' }).waitFor()
  assert.equal(await box.locator('.text').count(), 1)
  assert.ok((await requests()).every((r) => !/Private/.test(r.text)))
  assert.equal(await page.locator('#media').getAttribute('data-ot-unclamp'), null)
  await ball.click()
  assert.equal(await page.locator('[data-ot-unclamp]').count(), 0)
  assert.equal(await box.getAttribute('class'), 'open')
  assert.equal(await button.innerText(), 'Show more')
})

test('X translates the end of a very long post with more than 500 line breaks', async (t) => {
  const source =
    'we set out along the river before the late afternoon rain.\n'.repeat(515) +
    'the final sentence is here.'
  const { page, ball } = await fixture(t, {
    url: twitterUrl,
    values: xSettings({ mode: 'dual', enhance: false }),
    html: `<!doctype html><html lang=en><main><article><div data-testid="tweetText" style="white-space:pre-wrap">${source}</div></article></main></html>`,
  })
  await page.evaluate(() => {
    window.fixture.answer = (s) =>
      s.replaceAll('river', '河流').replace('the final sentence is here.', '最后一句。')
  })
  await ball.click()
  const body = page.locator('[data-testid=tweetText]')
  const text = body.locator('.text')
  await text.filter({ hasText: '最后一句。' }).waitFor({ timeout: 20000 })
  assert.equal((await text.innerText()).split('河流').length - 1, 515)
  assert.equal(await text.locator('br').count(), 515)
  await ball.click()
  assert.equal(await body.textContent(), source)
})

test('X keeps measurement lines intact and limits slang hints to replies to the original post', async (t) => {
  const summary =
    'Is programming cooked?\n\nOn paper:\n~12% less energy than a Nova T2 (est)\nØ60 × 48 mm\nWe tested the motor and its CAN FD controller.'
  const echo = "It's quite cooked."
  const { page, ball, requests } = await fixture(t, {
    url: twitterUrl,
    width: 390,
    height: 824,
    touch: true,
    html: `<!doctype html><html lang=en><meta name=viewport content="width=device-width,initial-scale=1">
      <style>[data-testid=tweetText]{white-space:pre-wrap;line-height:22px}article{margin:16px}</style>
      <main data-testid="primaryColumn"><section aria-label="Timeline: Conversation">
        <article><a href="/north/status/1"><time>10h</time></a>
          <div data-testid="User-Name">North Design</div>
          <div data-testid="tweetText" id="subject">${summary}</div></article>
        <article data-in-reply-to-status-id="1"><div data-testid="tweetText" id="echo">${echo}</div></article>
        <article data-in-reply-to-status-id="1"><div data-testid="tweetText" id="measures">Power went from 48 to 52 W, weight from 1.35 to 1.14 kg.</div></article>
        <article data-in-reply-to-status-id="1"><div role="link"><div data-testid="tweetText" id="quote">${echo}</div></div></article>
        <article data-in-reply-to-status-id="6"><div data-testid="tweetText" id="elsewhere">${echo}</div></article>
        <article data-in-reply-to-status-id="1"><div data-testid="tweetText" id="food">The chicken is ready. ${echo}</div></article>
      </section></main></html>`,
    values: xSettings({ mode: 'only' }),
  })
  const original = await page.locator('main').innerHTML()
  await page.evaluate(() => {
    window.fixture.answer = (s) => {
      if (s.startsWith('Power went')) return '功率从 48 W 增至 52 W，重量从 1.35 kg 增至 1.14 kg。'
      if (s.includes('chicken')) return '鸡肉好了，已经熟透了。'
      if (s.startsWith('It')) return '已经熟透了。'
      // A web response leaves the comparison after its break token but
      // immediately before the real newline.
      return s
        .replace(/Estimated [^\n]+? (OTX\d+Q) (⟦\d+⟧)\n/, '预计能耗比 $1 $2 低约 12%\n')
        .replace(/We tested the motor and its (OTX\d+Q) controller./, '我们测试了电机及其 $1 控制器。')
    }
  })
  await ball.tap()
  for (const [id, part] of Object.entries({
    subject: '写代码这行是不是要凉了？',
    echo: '这下真的完了。',
    measures: '重量从 1.35 kg 降至 1.14 kg',
    quote: '已经熟透了。',
    elsewhere: '已经熟透了。',
    food: '鸡肉好了',
  }))
    await page
      .locator('#' + id)
      .filter({ hasText: part })
      .waitFor()
  assert.equal(
    await page.locator('#subject').innerText(),
    '写代码这行是不是要凉了？\n\n纸面参数：\n预计能耗比 Nova T2 低约 12%\nØ60 × 48 mm\n我们测试了电机及其 CAN FD 控制器。',
  )
  const sent = (await requests()).map((r) => r.text)
  assert.equal(sent.filter((s) => s.includes('energy')).length, 1)
  assert.doesNotMatch(sent.join(' '), /programming|Nova|North Design|CAN FD|Ø60/)
  assert.ok(sent.includes(echo))
  await ball.tap()
  await page.locator('#subject').filter({ hasText: 'Is programming' }).waitFor()
  assert.equal(await page.locator('main').innerHTML(), original)
})

test('X named models guide linked replies without sending other posts, crossing quotes or forcing chemistry terms', async (t) => {
  const question = 'What do you use helium for and does it replace neon?'
  const { page, ball, requests } = await fixture(t, {
    url: twitterUrl,
    html: `<html lang=en><main data-testid="primaryColumn">
      <section aria-label="Timeline: Conversation">
        <article><a href="/north/status/1"><time>Never time</time></a>
        <div data-testid="tweetText">Gemini Helium is a new model. Only in the parent.</div></article>
        <article data-in-reply-to-status-id="1"><a href="/ray/status/2"><time>Other time</time></a>
          <div data-testid="tweetText" id="response">${question}</div>
          <div role="link"><div data-testid="tweetText" id="quoted">${question}</div></div>
        </article>
        <article data-in-reply-to-status-id="22"><div data-testid="tweetText" id="another">${question}</div></article>
        <article><div data-testid="tweetText" id="chemical">Can helium replace neon in a gas discharge lamp?</div></article>
      </section>
      <article><div data-testid="tweetText" id="unrelated">${question}</div></article>
    </main></html>`,
    values: xSettings({ mode: 'only' }),
  })
  await page.evaluate(() => {
    window.fixture.answer = (text) => {
      if (text === 'What do you use OTX0Q for and does it replace OTX1Q?')
        return '你用 OTX0Q 做什么，它能替代 OTX1Q 吗？'
      if (text.includes('gas discharge')) return '氦气可以在放电灯中替代氖气吗？'
      if (text.includes('use helium')) return '普通语境，由服务判断'
      return text.replace('Only in the parent.', '仅在主帖。')
    }
  })
  await ball.click()
  await page.locator('#response').filter({ hasText: '你用 Helium 做什么，它能替代 Neon 吗？' }).waitFor()
  for (const id of ['quoted', 'another', 'unrelated'])
    await page
      .locator('#' + id)
      .filter({ hasText: '普通语境' })
      .waitFor()
  await page.locator('#chemical').filter({ hasText: '氦气可以' }).waitFor()
  const sent = (await requests()).map((r) => r.text)
  assert.equal(sent.filter((text) => text.includes('Only in the parent.')).length, 1)
  assert.doesNotMatch(sent.join(' '), /north|time|strong|replyingTo/)
  assert.ok(sent.includes('What do you use OTX0Q for and does it replace OTX1Q?'))
  await page.evaluate(() => {
    history.pushState(null, '', '/home')
    document.querySelector('main').append(document.createElement('div'))
  })
  await page.locator('#response').filter({ hasText: '普通语境' }).waitFor()
  await ball.click()
  assert.equal(await page.locator('#response').innerText(), question)
})

test('X profile controls and both company headlines stay local, keep layout and restore React updates', async (t) => {
  const html = await readFile('tests/fixtures/twitter-profile.html', 'utf8')
  const { page, ball, requests } = await fixture(t, {
    html,
    url: 'https://x.com/field_notes',
    values: xSettings({ mode: 'only' }),
    width: 390,
    height: 850,
    touch: true,
  })
  const profile = page.locator('main')
  const before = await profile.innerHTML()
  const labels = page.locator('[role=tab]')
  await page.evaluate(() => {
    window.followNode = document.querySelector('#follow')
    window.followNode.onclick = () =>
      (window.followNode.querySelector('span').firstChild.data = 'Following')
  })
  await ball.tap()
  await page.getByText('Perplexity 比 OpenAI 先上市，哈哈。', { exact: true }).waitFor()
  await page.getByText('- 抵制 Anthropic。', { exact: true }).waitFor()
  const content = await profile.innerText()
  for (const term of [
    '@field_notes',
    '@reader',
    '82 条帖子',
    '英国',
    '2024年8月加入',
    '65 正在关注',
    '47 位粉丝',
    '你关注的人都没有关注此账号',
    '私信',
    '获取认证',
    '你还没有通过认证',
    '让更多人看到你的内容',
  ])
    assert.ok(content.includes(term), term + ' in ' + content)
  assert.deepEqual(await labels.allInnerTexts(), ['帖子', '回复', '精选', '媒体'])
  assert.equal(
    await page.locator('[data-testid="User-Name"]').last().innerText(),
    'Avery Park @avery_demo',
  )
  assert.equal(await page.locator('#follow').innerText(), '关注')
  assert.equal(await page.locator('#follow').evaluate((el) => el === window.followNode), true)
  assert.deepEqual(await requests(), [])
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 850 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.ok(
      await page
        .locator('.social,.meta,[role=tablist],.actions')
        .evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth + 1)),
    )
  }
  await page.setViewportSize({ width: 390, height: 850 })
  await page.mouse.move(1, 1)
  await page.screenshot({ path: 'test-results/profile-zh.png', fullPage: true })
  await ball.tap()
  assert.equal(await profile.innerHTML(), before)
  await ball.tap()
  await page.locator('#follow').filter({ hasText: '关注' }).waitFor()
  await page.locator('#follow').tap()
  await page.locator('#follow').filter({ hasText: '已关注' }).waitFor()
  await page.evaluate(() => {
    document.querySelector('.social strong').textContent = '66'
    document
      .querySelector('.actions')
      .insertAdjacentHTML('beforeend', '<button id="late">Subscribe</button>')
  })
  await page.locator('#late').filter({ hasText: '订阅' }).waitFor()
  assert.equal(await page.locator('.social a').first().innerText(), '66 正在关注')
  await ball.tap()
  assert.equal(await page.locator('#follow').innerText(), 'Following')
  assert.equal(await page.locator('.social a').first().innerText(), '66 Following')
  assert.equal(await page.locator('#late').innerText(), 'Subscribe')
  assert.deepEqual(await requests(), [])
})

test('X profile follower notes translate locally and preserve names, links, avatars and updated text', async (t) => {
  const html = `<html lang=en><meta name=viewport content="width=device-width"><main>
    <div data-testid="UserName"><h1>Followed by Friends</h1>@field_notes</div>
    <a href="/field_notes/following">6 Following</a>
    <a href="/field_notes/verified_followers">5,906 Followers</a>
    <p id="flat">Followed by Morgan O'Neil</p>
    <div id="plural">Followed by Riley, Taylor, and 12 others you follow</div>
    <a id="mutual" href="/field_notes/followers_you_follow"><img alt="profile photo"><span dir="ltr"><span>Followed by </span><strong>Jordan Lee</strong></span></a>
    <div id="split"><span>Followed by </span><a href="/first">Avery Park</a><span>, </span><b>Sam 👋</b><span>, and </span><span>1 other you follow</span></div>
    <div id="pair">Followed by <a href="/second">Jo</a> and <a href="/third">June</a></div>
    <div id="fragment"><span>Followed by </span><a href="/co">And Company, Inc.</a><span> and </span><b>29</b><span> others you follow</span></div>
    <a id="other" href="/other/followers_you_follow">Followed by Someone</a>
    <div data-testid="UserCell">Followed by Other User</div>
    <aside>Followed by A Recommendation</aside>
    <div role="feed"><p>Followed by A Feed Author</p></div>
    <div data-testid="dmDrawer">Followed by Private User</div>
  </main></html>`
  for (const tw of [false, true]) {
    const { page, ball, requests } = await fixture(t, {
      html,
      url: 'https://x.com/field_notes',
      touch: true,
      width: 390,
      height: 800,
      values: xSettings({ target: tw ? 'zh-TW' : 'zh-CN', mode: tw ? 'dual' : 'only' }),
    })
    const main = page.locator('main')
    const original = await main.innerHTML()
    const ending = tw ? ' 也追蹤了此帳號' : ' 也关注了此账号'
    await page.evaluate(() => {
      window.nameLink = document.querySelector('#split a')
      window.photo = document.querySelector('#mutual img')
      window.nameLink.onclick = (e) => {
        e.preventDefault()
        window.openedName = true
      }
    })
    await ball.tap()
    await page
      .locator('#flat')
      .filter({ hasText: "Morgan O'Neil" + ending })
      .waitFor()
    assert.equal(await page.locator('#mutual').innerText(), 'Jordan Lee' + ending)
    assert.equal(await page.locator('#mutual > span').innerText(), 'Jordan Lee' + ending)
    assert.equal(await page.locator('#pair').innerText(), 'Jo 和 June' + ending)
    const extra = tw ? '你追蹤的另外 ' : '你关注的另外 '
    assert.equal(
      await page.locator('#fragment').innerText(),
      'And Company, Inc. 和 ' + extra + '29 人' + ending,
    )
    assert.equal(
      await page.locator('#plural').innerText(),
      'Riley、Taylor 和 ' + extra + '12 人' + ending,
    )
    assert.equal(
      await page.locator('#split').innerText(),
      'Avery Park、Sam 👋 和 ' + extra + '1 人' + ending,
    )
    assert.equal(await page.locator('#split a').innerText(), 'Avery Park')
    assert.ok(await page.evaluate(() => document.querySelector('#mutual img') === window.photo))
    await page.locator('#split a').tap()
    assert.ok(
      await page.evaluate(
        () => window.openedName && window.nameLink === document.querySelector('#split a'),
      ),
    )
    for (const selector of [
      'h1',
      '#other',
      '[data-testid=UserCell]',
      'aside',
      '[role=feed]',
      '[data-testid=dmDrawer]',
    ])
      assert.match(await page.locator(selector).innerText(), /^Followed by /)
    await ball.tap()
    assert.equal(await main.innerHTML(), original)
    await ball.tap()
    const row = page.locator('#mutual')
    await row.filter({ hasText: 'Jordan Lee' + ending }).waitFor()
    await row.locator('strong').evaluate((el) => {
      el.firstChild.data = 'Next Name'
    })
    await page.locator('#flat').evaluate((el) => {
      el.firstChild.data = 'Followed by Another Name'
    })
    await page
      .locator('#flat')
      .filter({ hasText: 'Another Name' + ending })
      .waitFor()
    assert.equal(await row.innerText(), 'Next Name' + ending)
    await ball.tap()
    assert.equal(await row.innerText(), 'Followed by Next Name')
    assert.equal(await page.locator('#flat').innerText(), 'Followed by Another Name')
    assert.deepEqual(await requests(), [])
  }
})

test('X modern profile translates just the linked multiline bio, keeps the same nodes and restores it', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    html: await readFile('tests/fixtures/twitter-modern-profile.html', 'utf8'),
    url: 'https://x.com/field_notes',
    values: xSettings({ mode: 'only', provider: 'bing' }),
    width: 390,
    height: 830,
    touch: true,
  })
  const main = page.locator('main')
  const bio = page.locator('#bio')
  const before = await main.innerHTML()
  const identity = await page.locator('#identity').innerHTML()
  await page.evaluate(() => {
    window.bioLink = document.querySelector('#bio a')
    window.bioLink.onclick = (e) => {
      e.preventDefault()
      window.clicked = true
    }
    window.fixture.answer = (text) =>
      text
        .replace('Co-founder & CTO at', '联合创始人兼 CTO')
        .replace('building tools for', '开发工具，服务于')
        .replace('Previously in game development | I love hackathons', '曾从事游戏开发 | 热爱黑客松')
  })
  await ball.tap()
  await bio.filter({ hasText: '热爱黑客松' }).waitFor()
  assert.equal(
    await bio.innerText(),
    '联合创始人兼 CTO @example_lab (YC W24), 开发工具，服务于 AI agents\n曾从事游戏开发 | 热爱黑客松 🧑‍💻',
  )
  assert.equal(await page.locator('#identity').innerHTML(), identity)
  assert.equal(await page.locator('a[href$="/about"]').innerText(), '2024年12月加入')
  assert.equal(await page.locator('a[href$="/following"]').innerText(), '103 正在关注')
  assert.equal(await page.locator('#bio a').evaluate((el) => el === window.bioLink), true)
  await page.locator('#bio a').tap()
  assert.ok(await page.evaluate(() => window.clicked))
  const calls = await requests()
  assert.equal(calls.length, 1)
  assert.match(calls[0].text, /Co-founder.*\nPreviously/)
  assert.doesNotMatch(
    calls[0].text,
    /example_lab|Field Notes|San Francisco|December|example\.org|Another Account|AI agents/,
  )
  assert.equal(await main.locator('[data-ot-concealed],[data-open-translate]').count(), 0)
  await ball.tap()
  assert.equal(await main.innerHTML(), before)
})

test('X modern profile follows late metadata, navigation, edits and removal while a request is pending', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: 'https://mobile.twitter.com/home',
    values: xSettings({ mode: 'only', cache: false, enhance: false }),
    html: '<html lang=en><main><header><div><h1>Public Name</h1><span>@field_notes</span></div><div dir=auto class="whitespace-pre-wrap text-body" id=bio>Sharing the news</div><a id=meta href="/other/about">Joined June 2023</a></header></main></html>',
  })
  const bio = page.locator('#bio')
  await ball.click()
  await page.evaluate(() => {
    history.pushState({}, '', '/field_notes/media')
    document.querySelector('main').append(document.createElement('br'))
  })
  await page.waitForTimeout(220)
  assert.deepEqual(await requests(), [])
  await page.locator('#meta').evaluate((a) => (a.href = '/field_notes/about'))
  await bio.filter({ hasText: '译文 Sharing' }).waitFor()
  assert.equal(await page.locator('#meta').innerText(), 'Joined June 2023')
  await bio.evaluate((el) => {
    window.fixture.hold = true
    el.firstChild.data = 'Working on trains'
  })
  await page.waitForFunction(() => window.fixture.held.size > 0)
  await page.evaluate(() => {
    history.pushState({}, '', '/field_notes/status/121')
    document.querySelector('main').append(document.createElement('br'))
  })
  await page.waitForFunction(() => window.fixture.cancelled > 0)
  await page.evaluate(() => {
    window.fixture.release()
    document.querySelector('#bio').textContent = 'Account from another screen'
  })
  await page.waitForTimeout(220)
  assert.equal(await bio.innerText(), 'Account from another screen')
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['Sharing the news', 'Working on trains'],
  )
  await ball.click()
})

test('X profile permits named descriptions in clickable headers without exposing metadata or private areas', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: 'https://x.com/field_notes',
    values: xSettings({
      mode: 'only',
      rules: [{ domain: 'x.com', action: 'manual', include: '.allowed', exclude: '.blocked' }],
    }),
    html: '<html lang=en><main><header><div data-testid=UserName>Private Name</div><div data-testid=UserProfileHeader_Items><div role=button class=allowed><div data-testid=UserDescription id=bio><span>Building cloud tools</span><button>Hidden control</button></div></div><div data-testid=UserLocation>Test City</div></div></header><div data-testid=UserDescription>Outside rules</div></main></html>',
  })
  await ball.click()
  const bio = page.locator('#bio')
  await bio.filter({ hasText: '译文' }).waitFor()
  assert.equal(await bio.locator('button').innerText(), 'Hidden control')
  for (const [attr, val] of [
    ['class', 'blocked'],
    ['translate', 'no'],
    ['contenteditable', 'true'],
    ['aria-hidden', 'true'],
  ]) {
    await bio.evaluate(
      (el, [name, value]) => {
        for (const key of ['class', 'translate', 'contenteditable', 'aria-hidden'])
          el.removeAttribute(key)
        el.setAttribute(name, value)
        el.firstElementChild.textContent = 'Excluded ' + name
      },
      [attr, val],
    )
    await page.waitForTimeout(210)
  }
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['Building cloud tools'],
  )
  await ball.click()
})

test('X profile labels follow route and scope, leaving account names, feed and private widgets untouched', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: 'https://x.com/home',
    values: xSettings({
      scope: 'full',
      rules: [{ domain: 'x.com', action: 'manual', exclude: '.private' }],
    }),
    html: '<html lang="en"><main data-testid="primaryColumn"><div data-testid="UserName">Get verified</div><div data-testid="UserDescription" lang="en">Sharing my research</div><button id="action">Follow</button><div class="private"><button>Message</button></div><article><button>Follow</button></article><button hidden>Follow</button><div contenteditable><button>Follow</button></div></main></html>',
  })
  await ball.click()
  await page.locator('[data-testid=UserDescription]').filter({ hasText: '译文' }).waitFor()
  const follow = page.locator('#action')
  assert.equal(await follow.innerText(), 'Follow')
  const navigate = (path) =>
    page.evaluate((p) => {
      history.pushState(null, '', p)
      document.querySelector('main').append(document.createElement('br'))
    }, path)
  await navigate('/field_notes/media')
  await follow.filter({ hasText: '关注' }).waitFor()
  assert.equal(await page.locator('[data-testid=UserName]').innerText(), 'Get verified')
  assert.equal(await page.locator('.private').innerText(), 'Message')
  assert.deepEqual(
    await page.locator('article button,button[hidden],[contenteditable] button').allTextContents(),
    ['Follow', 'Follow', 'Follow'],
  )
  await navigate('/field_notes/status/1')
  await follow.filter({ hasText: 'Follow' }).waitFor()
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    ['Sharing my research'],
  )
  await ball.click()
})

test('X video captions follow one playing player and keep sense hints local to that player', async (t) => {
  const { page, ball, popup, requests } = await fixture(t, {
    url: twitterUrl,
    width: 390,
    height: 850,
    values: xSettings({ rules: [{ domain: 'x.com', action: 'manual', exclude: '.private' }] }),
    html: `<html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
   <style>body{margin:0}video{display:block;width:100%;height:218px;background:#000}</style>
   <div data-testid="videoComponent"><video id="a"></video><span data-testid="videoCaptions" id="first">Paused video</span></div>
   <div data-testid="videoPlayer"><video id="b"></video><span data-testid="videoCaption" id="second">A new language model<span hidden> Ignore this</span><b class="private">Do not send</b></span></div>
   <span data-testid="videoCaptions">Orphan caption</span>
   <div data-testid="dmMessage"><div data-testid="videoPlayer"><video></video><div data-testid="videoCaptions">Secret</div></div></div>
   <div data-testid="tweetText"><span class="ytp-caption-segment">Not a caption</span></div></html>`,
  })
  await page.evaluate(() => {
    window.playing = 'b'
    for (const el of document.querySelectorAll('video'))
      Object.defineProperty(el, 'paused', { get: () => el.id !== window.playing })
    window.fixture.answer = (text) => (text === 'It has good OTX0Q.' ? '它很有 OTX0Q。' : '译文 ' + text)
  })
  await ball.click({ button: 'right' })
  await popup.getByRole('switch', { name: '双语字幕' }).click()
  const overlay = page.locator('[data-open-translate=captions] div')
  await overlay.filter({ hasText: '译文 A new language model' }).waitFor()
  const set = async (id, txt) =>
    page.locator('#' + id).evaluate((n, t) => {
      n.textContent = t
    }, txt)
  await set('second', 'It has good taste.')
  await overlay.filter({ hasText: '它很有品味。' }).waitFor()
  const firstY = (await overlay.boundingBox()).y
  const control = await ball.boundingBox()
  const area = await page.locator('[data-open-translate=captions]').boundingBox()
  assert.ok(
    area.x + area.width < control.x ||
      area.y > control.y + control.height ||
      area.y + area.height < control.y,
  )
  await set('first', 'It has good taste.')
  await page.evaluate(() => (window.playing = 'a'))
  await overlay.filter({ hasText: '译文 It has good taste.' }).waitFor()
  assert.ok((await overlay.boundingBox()).y < firstY - 100)
  await set('first', 'This is an AI system.')
  await overlay.filter({ hasText: 'This is an AI system.' }).waitFor()
  await page.evaluate(() => {
    document.querySelector('#a').dispatchEvent(new Event('seeking'))
    document.querySelector('#first').textContent = 'It has great taste.'
  })
  await overlay.filter({ hasText: '译文 It has great taste.' }).waitFor()
  await page.evaluate(() => history.pushState(null, '', '/i/messages/12'))
  await overlay.waitFor({ state: 'detached' })
  assert.deepEqual(
    (await requests()).map((r) => r.text),
    [
      'A new language model',
      'It has good OTX0Q.',
      'It has good taste.',
      'This is an AI system.',
      'It has great taste.',
    ],
  )
})

test('Audio translation is opt-in, checks its model, and declines ambiguous or changed players', async (t) => {
  const { page, ball, popup, controls, requests } = await fixture(t, {
    url: twitterUrl,
    width: 390,
    height: 850,
    html: '<html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><video id="first" controls></video><video id="second" controls></video></html>',
  })
  let loads = 0
  await page.route('https://ccoreilly.github.io/**', async (route) => {
    loads++
    await route.fulfill({
      status: 200,
      body: 'corrupt',
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  await page.evaluate(() => {
    window.captured = 0
    for (const media of document.querySelectorAll('video')) {
      Object.defineProperty(media, 'currentSrc', {
        get: () => media.dataset.src || 'blob:https://x.com/' + media.id,
      })
      media.captureStream = () => {
        window.captured++
      }
    }
  })
  const open = async () => {
    await ball.click({ button: 'right' })
    await popup.getByRole('switch', { name: '声音翻译' }).click()
  }
  const accept = controls.getByRole('button', { name: '开始听译' })
  await open()
  await controls.getByText(/只播放一个可见/).waitFor()
  await page.locator('#second').evaluate((v) => (v.hidden = true))
  await open()
  await controls.getByText(/41 MB.*Google/).waitFor()
  await controls.getByRole('button', { name: '取消' }).click()
  await open()
  await page.locator('#first').evaluate((v) => (v.dataset.src = 'blob:https://x.com/changed'))
  await accept.click()
  assert.equal(loads, 0)
  assert.equal(await page.locator('[data-open-translate=voice]').count(), 0)
  await open()
  await accept.click()
  await controls.getByText(/英语识别包下载或校验失败/).waitFor()
  assert.equal(loads, 1)
  assert.equal(await page.evaluate(() => window.captured), 0)
  assert.deepEqual(await requests(), [])
  assert.equal(await page.locator('[data-open-translate=voice]').count(), 0)
})

test('X profiles handle split dates, quotes and counts without treating headings or unrelated accounts as labels', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: 'https://mobile.twitter.com/Demo_Reader/with_replies',
    values: xSettings({ target: 'zh-TW' }),
    html: `<html lang=en><main data-testid=primaryColumn>
    <header><h2>Get verified</h2><div><span>37</span> posts</div></header>
    <div data-testid=UserName><strong>Follow</strong> @Demo_Reader</div>
    <div data-testid=UserProfileHeader_Items><span data-testid=UserLocation>UK</span><span data-testid=UserJoinDate><span>Joined</span> <span>March 2023</span></span></div>
    <a href="/demo_reader/verified_followers">1.2K Followers</a>
    <a href="/other/following">23 Following</a>
    <button data-testid=DMButton>Message</button>
    <p>Not followed by anyone you're following</p>
    <div>@reader, you aren't verified yet</div>
    <p>Get verified like @Demo_Reader to stand out and get boosted reach.</p>
    <div role=navigation><div role=tablist><a role=tab>Replies</a></div></div>
    <div data-testid="UserCell"><button>Follow</button></div>
    <div data-testid="dmDrawer"><button>Message</button></div>
  </main></html>`,
  })
  const main = page.locator('main')
  const original = await main.innerHTML()
  await ball.click()
  await page.getByText('回覆', { exact: true }).waitFor()
  const content = await main.innerText()
  for (const term of [
    'Get verified',
    '37 則貼文',
    'Follow @Demo_Reader',
    '英國',
    '加入時間 2023年3月',
    '1.2K 位跟隨者',
    '23 Following',
    '私訊',
    '你追蹤的人都沒有追蹤此帳號',
    '@reader，你還沒有通過認證',
    '像 @Demo_Reader 一樣取得認證',
  ])
    assert.ok(content.includes(term), term + ' in ' + content)
  assert.equal(await page.locator('[data-testid=UserCell]').innerText(), 'Follow')
  assert.equal(await page.locator('[data-testid=dmDrawer]').innerText(), 'Message')
  await ball.click()
  assert.equal(await main.innerHTML(), original)
  assert.deepEqual(await requests(), [])
})

test('Microsoft Translator is separate from Azure, with persistent optional per-service minute limits', async (t) => {
  const { page, ball, popup, command, screen, button, reload, requests, output } = await fixture(t, {
    width: 390,
    height: 780,
    html: '<html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><article><p>We use Gemini Agent to review reports.</p></article></html>',
  })
  const settings = () =>
    page.evaluate(() => JSON.parse(window.fixture.values['ot.preferences.v1']).settings)
  const service = popup.getByLabel('翻译服务', { exact: true })
  const field = popup.locator('#minute-limit')
  const save = button('保存并测试')
  await command('翻译服务与设置')
  await screen('services')
  assert.equal(await field.inputValue(), '')
  assert.match(await popup.locator('#minute-limit-note').textContent(), /1\.05 秒最多 20 次/)
  await field.fill('13')
  await save.click()
  await popup.getByText(/Hello, world! →/).waitFor()
  assert.deepEqual((await settings()).minuteLimits, { google: 13 })
  await service.selectOption('microsoft')
  assert.equal(await field.count(), 0)
  assert.ok(await popup.locator('#api-key').count())
  await service.selectOption('bing')
  assert.match(await popup.locator('#minute-limit-note').textContent(), /1\.25 秒最多 20 次/)
  assert.equal(await field.inputValue(), '')
  assert.equal(await popup.locator('#api-key').count(), 0)
  await checkFit({ page, popup })
  for (const value of ['0', '-2', '1.5', '1e2', '9007199254740992']) {
    await field.fill(value)
    await save.click()
    await popup.getByText(/每分钟请求上限请填正整数/).waitFor()
    assert.equal((await settings()).provider, 'google')
  }
  await field.fill('17')
  await save.click()
  await popup.getByText(/Hello, world! →/).waitFor()
  assert.deepEqual((await settings()).minuteLimits, { google: 13, bing: 17 })
  assert.equal((await settings()).provider, 'bing')
  assert.deepEqual(
    (await requests()).map((r) => [new URL(r.url).hostname, r.text]),
    [
      ['translate.googleapis.com', 'Hello, world!'],
      ['edge.microsoft.com', 'Hello, world!'],
    ],
  )
  await reload()
  await ball.click()
  await output.filter({ hasText: 'Gemini Agent' }).waitFor()
  const traffic = await requests()
  assert.equal(traffic.length, 1)
  const [request] = traffic
  assert.equal(new URL(request.url).hostname, 'edge.microsoft.com')
  assert.equal(request.method, 'POST')
  assert.equal(request.target, 'zh-Hans')
  assert.ok(request.anonymous)
  assert.doesNotMatch(request.data, /Gemini|Agent/)
  assert.deepEqual(JSON.parse(request.data), [request.text])
  assert.doesNotMatch(JSON.stringify(request.headers), /authorization|subscription-key/i)
  await command('翻译服务与设置')
  await screen('services')
  assert.equal(await field.inputValue(), '17')
  await field.fill('')
  await save.click()
  assert.deepEqual((await settings()).minuteLimits, { google: 13 })
  await service.selectOption('google')
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-open-translate=userscript]')
        .shadowRoot.querySelector('#minute-limit')?.value === '13',
  )
  await field.fill('')
  await save.click()
  assert.deepEqual((await settings()).minuteLimits, {})
})

test('Centered subtitles follow the player on either dock side, rotation and fullscreen', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: twitterUrl,
    width: 390,
    height: 850,
    touch: true,
    html: `<!doctype html><html lang=en><meta name="viewport" content="width=device-width, initial-scale=1">
      <style>
        body{margin:0;text-align:left}
        #player{position:absolute;left:16px;right:16px;top:210px;height:220px}
        video{display:block;width:100%;height:100%}
        [data-testid=videoCaptions]{position:absolute;bottom:6px;left:50%;transform:translateX(-50%);width:128px;line-height:26px;text-align:center}
        @media (orientation:landscape){#player{left:14px;right:34%;top:0;height:100%}}
        #player:fullscreen{inset:0;width:100%;height:100%}
      </style>
      <div id="player" data-testid="videoPlayer"><video muted playsinline></video>
        <span data-testid="videoCaptions">A test of caption alignment.</span>
      </div></html>`,
  })
  await page.evaluate(() => {
    window.fixture.answer = () => '请在下一站下车换乘开往市中心方向的下一班列车。'
    Object.defineProperty(document.querySelector('video'), 'paused', { value: false })
  })
  const source = page.locator('[data-testid=videoCaptions]')
  const original = await source.evaluate((el) => el.outerHTML)
  await ball.tap()
  const host = page.locator('[data-open-translate=captions]')
  const line = host.locator('div')
  await line.filter({ hasText: '下一站' }).waitFor()
  async function centered(multiple = false) {
    await page.waitForFunction(() => {
      const box = document.querySelector('[data-open-translate=captions]')?.getBoundingClientRect()
      const video = document.querySelector('video').getBoundingClientRect()
      return box && Math.abs(box.left + box.right - video.left - video.right) < 2
    })
    const video = await page.locator('video').boundingBox()
    const expected = video.x + video.width / 2
    const background = await line.boundingBox()
    assert.ok(Math.abs(background.x + background.width / 2 - expected) < 1)
    const originalBox = await source.boundingBox()
    assert.ok(originalBox.height >= 52)
    assert.ok(background.y + background.height + 5 <= originalBox.y)
    const fragments = await line.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return Array.from(range.getClientRects(), (r) => ({ left: r.left, right: r.right }))
    })
    assert.ok(fragments.length >= (multiple ? 2 : 1))
    for (const r of fragments) {
      assert.ok(Math.abs((r.left + r.right) / 2 - expected) < 1, JSON.stringify({ r, expected }))
      assert.ok(r.left >= video.x && r.right <= video.x + video.width)
    }
    assert.equal(await source.evaluate((el) => el.outerHTML), original)
  }
  await centered(true)
  const point = await boxCenter(ball)
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(24, point.y, { steps: 8 })
  await page.mouse.up()
  await page.waitForFunction(() => {
    const root = document.querySelector('[data-open-translate=userscript]').shadowRoot
    const dock = root.querySelector('.ot-ball').getBoundingClientRect()
    const box = document.querySelector('[data-open-translate=captions]')?.getBoundingClientRect()
    return dock.left < 2 && box?.left > dock.right && box.bottom > dock.top
  })
  await centered(true)
  const area = await host.boundingBox()
  assert.ok(area.x > (await ball.boundingBox()).width)
  await page.setViewportSize({ width: 844, height: 390 })
  await centered()
  await page.locator('#player').evaluate((el) => el.requestFullscreen())
  await page.locator('#player [data-open-translate=captions]').waitFor()
  await centered()
  await page.evaluate(() => document.exitFullscreen())
  await centered()
  assert.equal((await requests()).length, 1)
})

test('X inline captions scroll with the video without translating again or changing the row', async (t) => {
  const { page, ball, requests } = await fixture(t, {
    url: 'https://x.com/home',
    width: 390,
    height: 824,
    touch: true,
    values: xSettings({ cache: false }),
    html: `<!doctype html><html lang=en><meta name=viewport content="width=device-width,initial-scale=1">
      <style>body{margin:0} main{height:824px;overflow:auto} article{padding:460px 13px 1200px}
      section{position:relative;overflow:hidden;border:1px solid}
      video{display:block;width:100%;height:200px}
      span{position:absolute;bottom:6px;left:40px}
      .plain section,.plain span{position:static}</style>
      <main><article><section data-testid=videoComponent><div data-testid=videoPlayer>
        <video muted playsinline></video><span data-testid=videoCaptions>Keep watching the sky.</span>
      </div></section></article></main></html>`,
  })
  const original = await page.locator('article').innerHTML()
  await page.evaluate(() => {
    Object.defineProperty(document.querySelector('video'), 'paused', { value: false })
  })
  await ball.tap()
  const host = page.locator('[data-open-translate=captions]')
  await host.locator('div').filter({ hasText: 'Keep watching' }).waitFor()
  for (const plain of [false, true]) {
    // The native path has a positioned parent. The fallback has neither a
    // usable containing block nor a window-level scroll event.
    if (plain) await page.locator('main').evaluate((node) => node.classList.add('plain'))
    await page.waitForFunction((plain) => {
      const host = document.querySelector('[data-open-translate=captions]')
      return host && getComputedStyle(host).position === (plain ? 'fixed' : 'absolute')
    }, plain)
    const stats = await host.evaluate(async (node) => {
      const video = document.querySelector('video')
      const scroller = document.querySelector('main')
      const gap = () => node.getBoundingClientRect().bottom - video.getBoundingClientRect().top
      const start = gap()
      const width = node.getBoundingClientRect().width
      let drift = 0
      let writes = 0
      const observer = new MutationObserver((list) => (writes += list.length))
      observer.observe(node, { attributes: true, attributeFilter: ['style'] })
      for (let i = 0; i <= 32; i++) {
        scroller.scrollTop = Math.min(i, 32 - i) * 29
        await new Promise((resolve) => requestAnimationFrame(resolve))
        drift = Math.max(
          drift,
          Math.abs(gap() - start),
          Math.abs(node.getBoundingClientRect().width - width),
        )
      }
      observer.disconnect()
      return { drift, writes, connected: node.isConnected }
    })
    assert.ok(stats.connected && stats.drift <= 1, JSON.stringify(stats))
    if (!plain) assert.equal(stats.writes, 0)
  }
  assert.equal((await requests()).length, 1)
  await ball.tap()
  await host.waitFor({ state: 'detached' })
  assert.equal(await page.locator('article').innerHTML(), original)
})

test('A single mobile tap links X video captions, restores the page and respects manual off', async (t) => {
  const { page, ball, popup, requests } = await fixture(t, {
    url: twitterUrl,
    width: 390,
    height: 776,
    touch: true,
    values: xSettings({ mode: 'only', cache: false }),
    html: '<html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><article><div data-testid="tweetText">Watch the film.</div><div data-testid="videoPlayer"></div></article><div data-testid="dmMessage"><div data-testid="videoPlayer"><video></video><span data-testid="videoCaption">Private text</span></div></div></html>',
  })
  await page.evaluate(() => {
    window.audioStarts = 0
    HTMLMediaElement.prototype.captureStream = () => {
      window.audioStarts++
      throw Error('unexpected capture')
    }
  })
  await ball.tap()
  await page.locator('article [data-testid=videoPlayer]').evaluate((el) => {
    el.innerHTML =
      '<video muted playsinline></video><span data-testid="videoCaptions">Only visible captions.</span>'
    const v = el.querySelector('video')
    Object.defineProperty(v, 'paused', { value: false })
    v.dispatchEvent(new Event('playing'))
  })
  const overlay = page.locator('[data-open-translate=captions] div')
  await overlay.filter({ hasText: '译文 Only visible captions.' }).waitFor()
  const source = page.locator('[data-testid=videoCaptions]')
  assert.equal(await source.textContent(), 'Only visible captions.')
  await ball.tap()
  await overlay.waitFor({ state: 'detached' })
  await source.evaluate((el) => (el.textContent = 'While stopped.'))
  await page.waitForTimeout(280)
  assert.deepEqual((await requests()).map((r) => r.text).sort(), [
    'Only visible captions.',
    'Watch the film.',
  ])
  await ball.tap()
  await overlay.filter({ hasText: 'While stopped.' }).waitFor()
  await ball.click({ button: 'right' })
  const toggle = popup.getByRole('switch', { name: '双语字幕' })
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await toggle.click()
  await overlay.waitFor({ state: 'detached' })
  await ball.tap()
  await source.evaluate((el) => (el.textContent = 'Manual opt out.'))
  await ball.tap()
  await page.waitForTimeout(370)
  assert.ok(!(await requests()).some((r) => /Private|opt out/.test(r.text)))
  assert.equal(await page.evaluate(() => window.audioStarts), 0)
  await ball.click({ button: 'right' })
  await toggle.click()
  await overlay.filter({ hasText: 'Manual opt out.' }).waitFor()
  await ball.tap()
  await source.evaluate((el) => (el.textContent = 'Kept enabled.'))
  await overlay.filter({ hasText: 'Kept enabled.' }).waitFor()
})

test('Reader leaves disabled player, custom and meeting caption regions alone', async (t) => {
  for (const [host, selector, settings] of [
    ['notes.example', 'class="dplayer-subtitle"', { pageCaptions: false }],
    [
      'notes.example',
      'class="dplayer-subtitle"',
      { rules: [{ domain: 'notes.example', action: 'manual', include: 'p:first-child' }] },
    ],
    [
      'notes.example',
      'id="conference"',
      { rules: [{ domain: 'notes.example', action: 'manual', captionSelector: '#conference' }] },
    ],
    ['meet.google.com', 'class="iOzk7"', {}],
  ]) {
    const { page, ball, requests, output } = await fixture(t, {
      url: 'https://' + host + '/video',
      values: xSettings({ ...settings, scope: 'full' }),
      html:
        '<article lang="en"><p>Read the article.</p><div><video></video><p ' +
        selector +
        '>This caption stays private.</p></div></article>',
    })
    await ball.click()
    await output.first().waitFor()
    await page.waitForTimeout(350)
    assert.deepEqual(
      (await requests()).map((r) => r.text),
      ['Read the article.'],
    )
    assert.equal(await page.locator('[data-open-translate=captions]').count(), 0)
  }
})

async function timedPlayer(t, settings = {}, options = {}) {
  const f = await fixture(t, {
    url: twitterUrl,
    width: 390,
    height: 780,
    values: xSettings({ cache: false, ...settings }),
    html: '<article><div data-testid="videoPlayer"><video muted playsinline></video></div></article>',
  })
  await f.page.evaluate(({ hold = false, paused = false, duration = 60, mode = 'showing' }) => {
    window.fixture.hold = hold
    const video = document.querySelector('video')
    const track = Object.assign(new EventTarget(), {
      mode,
      kind: 'subtitles',
      language: 'en',
      cues: [
        new VTTCue(1, 2, 'First line.'),
        new VTTCue(2, 3, 'Second line.'),
        new VTTCue(4, 5, 'Third line.'),
        new VTTCue(6, 7, 'Fourth line.'),
        new VTTCue(18, 19, 'Distant line.'),
        new VTTCue(26, 28, 'After seeking.'),
      ],
    })
    const controls = (window.playback = {
      video,
      track,
      time: 0,
      paused,
      duration,
      tick(t) {
        controls.time = t
        track.dispatchEvent(new Event('cuechange'))
      },
      seek(t) {
        video.dispatchEvent(new Event('seeking'))
        controls.tick(t)
        video.dispatchEvent(new Event('seeked'))
      },
    })
    Object.defineProperty(track, 'activeCues', {
      get: () => track.cues.filter((c) => c.startTime <= controls.time && c.endTime > controls.time),
    })
    const tracks = Object.assign([track], { addEventListener() {}, removeEventListener() {} })
    Object.defineProperties(video, {
      currentTime: { get: () => controls.time },
      duration: { get: () => controls.duration },
      paused: { get: () => controls.paused },
      textTracks: { value: tracks },
    })
  }, options)
  const overlay = f.page.locator('[data-open-translate=captions] div')
  const tick = (time) => f.page.evaluate((time) => window.playback.tick(time), time)
  const starts = async () => (await f.requests()).map((r) => r.text)
  const sent = (text) =>
    f.page.waitForFunction((text) => window.fixture.requests.some((r) => r.text === text), text)
  await f.ball.click()
  return { ...f, overlay, tick, starts, sent }
}

test('Only the next three timed captions are prefetched, reused in flight and painted when active', async (t) => {
  const { page, overlay, tick, starts, sent } = await timedPlayer(t, {}, { hold: true })
  await sent('Second line.')
  assert.deepEqual(await starts(), ['First line.', 'Second line.'])
  assert.equal(await overlay.count(), 0)
  await tick(1.25)
  await sent('Third line.')
  assert.equal(await page.evaluate(() => window.fixture.release()), 3)
  await overlay.filter({ hasText: 'First line.' }).waitFor()
  await sent('Fourth line.')
  assert.deepEqual(await starts(), ['First line.', 'Second line.', 'Third line.', 'Fourth line.'])
  await tick(2.3)
  await overlay.filter({ hasText: 'Second line.' }).waitFor()
  await tick(3.4)
  await overlay.waitFor({ state: 'detached' })
  await page.evaluate(() => (window.playback.track.cues[2].text = 'Edited caption.'))
  await tick(4.1)
  await overlay.filter({ hasText: 'Edited caption.' }).waitFor()
  assert.deepEqual(await starts(), [
    'First line.',
    'Second line.',
    'Third line.',
    'Fourth line.',
    'Edited caption.',
  ])
  await page.evaluate(() => window.playback.seek(26.3))
  await overlay.filter({ hasText: 'After seeking.' }).waitFor()
  assert.ok(!(await starts()).includes('Distant line.'))
})

test('Scrubbing or restoring cancels queued previews, even if the provider delivers an old response late', async (t) => {
  const { page, ball, overlay, starts } = await timedPlayer(t, {}, { hold: true })
  // Keep both requests open until the player cancels them, even on slow hosts.
  const pendingPair = () => page.waitForFunction(() => window.fixture.held.size === 2)
  const deliverLatePair = async (count) => {
    await page.waitForFunction((n) => window.fixture.cancelled === n, count)
    assert.equal(await page.evaluate(() => window.fixture.release()), 2)
    await page.evaluate(() => new Promise(requestAnimationFrame))
  }
  await pendingPair()
  await page.evaluate(() => {
    window.fixture.late = true
    window.fixture.hold = false
    window.playback.seek(26.5)
  })
  await overlay.filter({ hasText: 'After seeking.' }).waitFor()
  await deliverLatePair(2)
  assert.match(await overlay.textContent(), /After seeking/)
  await page.evaluate(() => {
    window.fixture.hold = true
    window.playback.seek(17)
  })
  await pendingPair()
  assert.deepEqual((await starts()).slice(-2), ['Distant line.', 'After seeking.'])
  await ball.click()
  await deliverLatePair(4)
  assert.equal(await overlay.count(), 0)
  assert.equal((await starts()).length, 5)
})

test('No lookahead while paused, on live or hidden tracks, or when disabled', async (t) => {
  for (const [settings, options] of [
    [{ captionPreload: false }, {}],
    [{}, { paused: true }],
    [{}, { duration: Infinity }],
    [{}, { mode: 'hidden' }],
  ]) {
    const { page, overlay, starts, tick } = await timedPlayer(t, settings, options)
    await page.waitForTimeout(240)
    assert.deepEqual(await starts(), [])
    await tick(1.25)
    if (options.mode === 'hidden') {
      await page.waitForTimeout(320)
      assert.equal(await overlay.count(), 0)
      assert.deepEqual(await starts(), [])
      continue
    }
    await overlay.filter({ hasText: 'First line.' }).waitFor()
    await page.waitForTimeout(230)
    assert.deepEqual(await starts(), ['First line.'])
  }
})

test('Userscript update controls work on mobile, follow the pinned URL and stay separate from translations', async (t) => {
  const f = await fixture(t, { width: 320, height: 640, touch: true, csp: true })
  const { page, popup, command, ball, button, requests, reload } = f
  const meta = await readFile('userscript/open-translate.meta.js', 'utf8')
  const newer = meta.replace(/(@version\s+)[\d.]+/, '$1' + '99.12.3')
  const target = meta.match(/@downloadURL\s+(\S+)/)[1]
  const descriptor = meta.match(/@updateURL\s+(\S+)/)[1]
  assert.deepEqual(await requests(), [])
  await page.evaluate((value) => {
    window.fixture.response = value
    window.open = (...args) => (window.fixture.opened = args)
  }, newer)
  await command('检查脚本更新')
  const install = button(/安装更新.*99\.12\.3/)
  await install.waitFor()
  await checkFit(f)
  const calls = await requests()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, descriptor)
  assert.equal(calls[0].anonymous, true)
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[0].data, undefined)
  await install.evaluate((el) => el.click())
  assert.equal(await page.evaluate(() => window.fixture.opened), undefined)
  await install.click()
  assert.deepEqual(await page.evaluate(() => window.fixture.opened), [
    target,
    '_blank',
    'noopener,noreferrer',
  ])
  await reload()
  await ball.click({ button: 'right' })
  await install.waitFor()
  assert.deepEqual(await requests(), [])
  await checkFit(f)
  await button('更多').click()
  const check = button(/检查脚本更新/)
  await check.evaluate((b) => b.click())
  assert.deepEqual(await requests(), [])
  await page.evaluate(() => {
    window.fixture.response = '<html>Sign in</html>'
  })
  await check.click()
  await popup.getByText(/检查失败，请确认油猴能连接 GitHub。/).waitFor()
  await checkFit(f)
  await page.evaluate((value) => {
    window.fixture.response = value
  }, meta)
  await check.click()
  await popup.getByText(/已是最新版本/).waitFor()
  assert.equal(await install.count(), 0)
  assert.equal((await requests()).length, 2)
  await checkFit(f)
})

test('Rolling DOM captions keep overlay mounted with zero cancellations and clear immediately when empty', async (t) => {
  const { page, ball, popup, requests } = await fixture(t, {
    url: 'https://www.youtube.com/watch?v=live1',
    html: '<html lang=en><body><div class="html5-video-player"><video muted playsinline style="width:640px;height:360px"></video><div class="ytp-caption-window-container"><span class="ytp-caption-segment"></span></div></div></body></html>',
  })
  await ball.click({ button: 'right' })
  await popup.getByRole('switch', { name: '双语字幕' }).click()
  await page.evaluate(() => {
    window.fixture.delay = 350
    window.captionStats = { seen: false, blanks: 0, updates: [] }
    const check = () => {
      const host = document.querySelector('[data-open-translate=captions]')
      const text = host?.shadowRoot?.textContent ?? ''
      if (host && text) {
        window.captionStats.seen = true
        if (window.captionStats.updates.at(-1) !== text) window.captionStats.updates.push(text)
      } else if (window.captionStats.seen) {
        window.captionStats.blanks++
      }
      if (!window.captionStats.stop) requestAnimationFrame(check)
    }
    check()
  })
  const words = [
    'Today',
    'we',
    'are',
    'testing',
    'rolling',
    'live',
    'captions',
    'without',
    'any',
    'flickering',
    'issues',
  ]
  for (let i = 0; i < words.length; i++) {
    const text = words.slice(0, i + 1).join(' ')
    await page.locator('.ytp-caption-segment').evaluate((el, value) => {
      el.textContent = value
    }, text)
    if (i < words.length - 1) await page.waitForTimeout(250)
  }
  const subtitle = page.locator('[data-open-translate=captions] div')
  await subtitle.filter({ hasText: '译文 ' + words.join(' ') }).waitFor()
  const stats = await page.evaluate(() => {
    window.captionStats.stop = true
    return {
      blanks: window.captionStats.blanks,
      updates: window.captionStats.updates,
      cancelled: window.fixture.cancelled,
    }
  })
  assert.equal(stats.blanks, 0)
  assert.equal(stats.cancelled, 0)
  assert.ok(stats.updates.length >= 2, 'Expected progressive updates: ' + JSON.stringify(stats.updates))
  assert.ok((await requests()).length < words.length)

  await page.locator('.ytp-caption-segment').evaluate((el) => {
    el.textContent = ''
  })
  await subtitle.waitFor({ state: 'detached' })
})

test('Remote preference sync preserves documents, text, and pinned panels while closing allow, unpinned screens, and blocked hosts', async (t) => {
  const { page, host, ball, popup, output, screen, button } = await fixture(t)
  const remotePatch = (patch, extra = {}) =>
    page.evaluate(
      ({ patch, extra }) => {
        const m = window.fixture
        const current = JSON.parse(m.values['ot.preferences.v1'] || '{}')
        const next = {
          ...current,
          ...extra,
          settings: { ...(current.settings || {}), ...patch },
        }
        m.remote('ot.preferences.v1', next)
      },
      { patch, extra },
    )

  // 1) Open documents workspace, load file, translate, edit manually, then sync unrelated remote prefs.
  await ball.click({ button: 'right' })
  await screen('quick')
  await button('文件').click()
  await screen('documents')
  await popup.locator('input[type=file]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('The morning train arrives on time.\n'),
  })
  await popup.getByText('notes.txt').waitFor()
  await button('翻译').click()
  const editor = popup.locator('textarea')
  await page.waitForFunction(() => {
    const el = document
      .querySelector('[data-open-translate=userscript]')
      ?.shadowRoot?.querySelector('textarea')
    return Boolean(el && el.value.includes('译文'))
  })
  await editor.fill('自定义校对译文')
  await remotePatch({ theme: 'dark', mode: 'only' })
  await screen('documents')
  assert.equal(await host.locator('.ot-app').getAttribute('data-theme'), 'dark')
  assert.equal(await editor.inputValue(), '自定义校对译文')

  // 2) Open text workspace, translate to build history, then sync remote prefs + focus refresh.
  await button('返回').click()
  await screen('quick')
  await button('文本').click()
  await screen('text')
  await popup.locator('textarea').fill('Hello cross-tab sync')
  await popup.locator('button.primary').click()
  await popup.locator('.translation').filter({ hasText: '译文 Hello cross-tab sync' }).waitFor()
  await remotePatch({ theme: 'light', mode: 'dual' })
  await page.evaluate(() => {
    const m = window.fixture
    const current = JSON.parse(m.values['ot.preferences.v1'] || '{}')
    current.settings = { ...(current.settings || {}), floating: true, mode: 'only' }
    m.values['ot.preferences.v1'] = JSON.stringify(current)
    window.dispatchEvent(new Event('focus'))
  })
  await screen('text')
  assert.equal(await popup.locator('textarea').inputValue(), 'Hello cross-tab sync')
  await popup.locator('.translation').filter({ hasText: '译文 Hello cross-tab sync' }).waitFor()

  // 3) Pinned quick panel remains open and pinned across remote preference updates.
  await button('返回').click()
  await screen('quick')
  const pin = popup.locator('.ot-pin')
  await pin.click()
  assert.equal(await pin.getAttribute('aria-pressed'), 'true')
  await remotePatch({ theme: 'dark' })
  await screen('quick')
  assert.equal(await pin.getAttribute('aria-pressed'), 'true')

  // 4) Unpinned quick panel closes on remote preference updates.
  await pin.click()
  assert.equal(await pin.getAttribute('aria-pressed'), 'false')
  await remotePatch({ theme: 'light' })
  await popup.waitFor({ state: 'detached' })

  // 5) 'allow' consent prompt closes on remote preference updates.
  await remotePatch({}, { approved: '' })
  await page.keyboard.press('Alt+a')
  await screen('allow')
  await remotePatch({ provider: 'bing' })
  await popup.waitFor({ state: 'detached' })

  // 6) Remote 'never' rule for active hostname closes open documents workspace and stops page translation.
  await remotePatch({ provider: 'google' })
  await ball.click()
  await output.first().waitFor()
  await ball.click({ button: 'right' })
  await screen('quick')
  await button('文件').click()
  await screen('documents')
  await page.evaluate(() => {
    const m = window.fixture
    const current = JSON.parse(m.values['ot.preferences.v1'] || '{}')
    current.settings = {
      ...(current.settings || {}),
      rules: [{ action: 'never', domain: location.hostname }],
    }
    m.remote('ot.preferences.v1', current)
  })
  await popup.waitFor({ state: 'detached' })
  await output.first().waitFor({ state: 'detached' })
})
