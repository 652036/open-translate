import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { setup, eventually, translation as tr } from './harness.mjs'

const samplePage = `<!doctype html><html lang="en"><head><title>Dock fixture</title></head><body>
<main>
  <h1>Floating dock test</h1>
  <p id="p1">First paragraph for floating button testing.</p>
  <p id="p2">Second paragraph for live status indicators.</p>
</main>
</body></html>`

test('floating button drags past 7px, snaps to edge without translating, and persists across reloads', async (t) => {
  const { site, save, rpc, calls } = await setup(t)
  await save()
  const { page } = await site(samplePage)
  const size = page.viewportSize()
  const startX = size.width - 18
  const startY = Math.round(size.height * 0.43)

  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(60, 620, { steps: 12 })
  await page.mouse.up()

  await eventually(async () => (await rpc('config')).settings.dock.side === 'left')
  const after = (await rpc('config')).settings.dock
  assert.equal(after.side, 'left')
  assert.ok(after.y > 0.55 && after.y < 0.75, 'expected saved y near 0.65, got ' + after.y)
  assert.equal(calls.length, 0, 'dragging must not trigger translation')

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-open-translate=controls]').waitFor({ state: 'attached' })
  const leftY = Math.round(size.height * after.y)
  await page.mouse.click(18, leftY)
  await page.locator('#p1 ' + tr).waitFor()
  assert.ok(calls.length >= 1, 'clicking the snapped left-edge button starts translation')
})

test('hover quick tools open settings, saved translations, and Hide popover with all three hide actions', async (t) => {
  const { ctx, site, save, rpc, base } = await setup(t)
  await save({
    dock: {
      side: 'right',
      y: 0.43,
      opacity: 70,
      small: false,
      click: 'translate',
      hidden: ['other.example'],
    },
  })
  const { page } = await site(samplePage)
  const size = page.viewportSize()
  const ballX = size.width - 18
  const ballY = Math.round(size.height * 0.43)

  // Hover button to reveal quick tools: on right edge, flex-direction: row-reverse places
  // [settings (closest to ball), library (middle), hide (leftmost)]
  await page.mouse.move(ballX, ballY)
  await delay(120)

  // Settings quick tool (first tool button to the left of the 44px ball)
  const [settingsTab] = await Promise.all([
    ctx.waitForEvent('page'),
    page.mouse.click(size.width - 66, ballY),
  ])
  await settingsTab.waitForLoadState('domcontentloaded')
  assert.equal(settingsTab.url(), base + 'app.html#settings')
  await settingsTab.close()

  // Saved translations quick tool (middle tool button)
  await page.bringToFront()
  await page.mouse.move(ballX, ballY)
  await delay(120)
  const [libraryTab] = await Promise.all([
    ctx.waitForEvent('page'),
    page.mouse.click(size.width - 98, ballY),
  ])
  await libraryTab.waitForLoadState('domcontentloaded')
  assert.equal(libraryTab.url(), base + 'app.html#library')
  await libraryTab.close()

  // Right-click opens settings
  await page.bringToFront()
  const [ctxTab] = await Promise.all([
    ctx.waitForEvent('page'),
    page.mouse.click(ballX, ballY, { button: 'right' }),
  ])
  await ctxTab.waitForLoadState('domcontentloaded')
  assert.equal(ctxTab.url(), base + 'app.html#settings')
  await ctxTab.close()

  // Hide quick tool (leftmost tool button) -> Hide until refresh
  await page.bringToFront()
  await page.mouse.move(ballX, ballY)
  await delay(120)
  await page.mouse.click(size.width - 130, ballY)
  await delay(100)
  // First option inside Hide popover ("Hide until refresh")
  const popX = size.width - 130
  await page.mouse.click(popX, ballY + 82)
  await delay(100)
  const afterTemp = (await rpc('config')).settings
  assert.equal(afterTemp.floating, true)
  assert.deepEqual(afterTemp.dock.hidden, ['other.example'])

  // Reload restores the button, then test Hide on this site
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-open-translate=controls]').waitFor({ state: 'attached' })
  await page.mouse.move(ballX, ballY)
  await delay(120)
  await page.mouse.click(size.width - 130, ballY)
  await delay(100)
  // Second option inside Hide popover ("Hide on this site")
  await page.mouse.click(popX, ballY + 122)
  await eventually(async () => (await rpc('config')).settings.dock.hidden.includes('reading.example'))
  assert.deepEqual((await rpc('config')).settings.dock.hidden, ['other.example', 'reading.example'])

  // Clear hidden sites so button reappears, then test Hide everywhere
  await save({
    dock: {
      side: 'right',
      y: 0.43,
      opacity: 70,
      small: false,
      click: 'translate',
      hidden: [],
    },
  })
  await delay(150)
  await page.mouse.move(ballX, ballY)
  await delay(120)
  await page.mouse.click(size.width - 130, ballY)
  await delay(100)
  // Third option inside Hide popover ("Hide everywhere")
  await page.mouse.click(popX, ballY + 162)
  await eventually(async () => (await rpc('config')).settings.floating === false)
})

test('SettingsPage shows draggable button copy and edits dock size, side, click action, opacity, hidden sites and defaults', async (t) => {
  const { app, goto, save, rpc, site, ctx, base } = await setup(t)
  await save({
    dock: {
      side: 'right',
      y: 0.43,
      opacity: 70,
      small: false,
      click: 'translate',
      hidden: ['hidden.example'],
    },
  })
  await goto('settings')
  await app.getByText('在网页侧边显示翻译开关，拖动可调整位置。').waitFor()
  await app.getByText('悬浮按钮外观').waitFor()

  const card = app.locator('section.card', { hasText: '悬浮按钮外观' })
  await card.getByRole('switch', { name: '小号悬浮球' }).click()
  await card.getByRole('button', { name: '左', exact: true }).click()
  await card.getByRole('button', { name: '设置', exact: true }).click()
  await card.getByRole('slider', { name: '不透明度' }).fill('90')
  await card.getByRole('slider', { name: '不透明度' }).dispatchEvent('change')

  await eventually(async () => {
    const d = (await rpc('config')).settings.dock
    return d.small === true && d.side === 'left' && d.click === 'panel' && d.opacity === 90
  })

  // Verify click='panel' opens settings on left click
  const { page } = await site(samplePage)
  const size = page.viewportSize()
  const [opened] = await Promise.all([
    ctx.waitForEvent('page'),
    page.mouse.click(14, Math.round(size.height * 0.43)),
  ])
  await opened.waitForLoadState('domcontentloaded')
  assert.equal(opened.url(), base + 'app.html#settings')
  await opened.close()

  // Clear hidden sites and restore defaults
  await app.bringToFront()
  await app.getByText('隐藏网站 · 1').waitFor()
  await app.getByRole('button', { name: '清空' }).click()
  await eventually(async () => (await rpc('config')).settings.dock.hidden.length === 0)
  await app.getByText('隐藏网站 · 0').waitFor()

  await app.getByRole('button', { name: '恢复默认' }).click()
  await eventually(async () => {
    const d = (await rpc('config')).settings.dock
    return (
      d.side === 'right' &&
      d.y === 0.43 &&
      d.opacity === 70 &&
      d.small === false &&
      d.click === 'translate'
    )
  })
})

test('live busy and error states update the floating button during page translation', async (t) => {
  const { site, save, stub, calls } = await setup(t)
  await save()
  let release
  const pending = new Promise((resolve) => {
    release = resolve
  })
  stub(async () => {
    await pending
    return 401
  })
  const { page, command } = await site(samplePage)
  const size = page.viewportSize()
  await page.mouse.click(size.width - 18, Math.round(size.height * 0.43))
  await eventually(() => calls.length >= 1)
  assert.equal((await command('status')).busy, true)
  await delay(200)
  release()
  await eventually(async () => (await command('status')).failed >= 1)
  assert.equal((await command('status')).busy, false)
})
