import { describe, test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { installDOMFake, type FakeElement } from './helpers/dom'
import { normalizeSettings } from '../../src/shared/settings'
import { Overlay } from '../../src/content/overlay'

const baseSettings = () =>
  normalizeSettings({ target: 'zh-CN', source: 'en', mode: 'replace', floating: true }, 'en-US')

function shadowOf(overlay: Overlay) {
  const root = (overlay.host as unknown as FakeElement).shadowRoot
  assert.ok(root, 'expected shadow root on overlay host')
  return root
}

describe('Overlay element slots and lifecycle guards', () => {
  let dom: ReturnType<typeof installDOMFake>
  let savedChrome: PropertyDescriptor | undefined
  let sendMessageHandler: (msg: { type: string; data: unknown }) => Promise<unknown>

  beforeEach(() => {
    dom = installDOMFake({ hostname: 'example.com', pathname: '/article' })
    sendMessageHandler = async () => ({ ok: true, value: true })
    savedChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
    Object.defineProperty(globalThis, 'chrome', {
      value: {
        runtime: {
          sendMessage: (msg: { type: string; data: unknown }) => sendMessageHandler(msg),
        },
      },
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    dom.restore()
    if (savedChrome) Object.defineProperty(globalThis, 'chrome', savedChrome)
    else delete (globalThis as Record<string, unknown>).chrome
  })

  test('screenshot teardown via dismiss() clears capture and restores original() tooltips', () => {
    const overlay = new Overlay(baseSettings())
    const root = shadowOf(overlay)

    overlay.screenshot()
    assert.ok(root.querySelector('.capture'), 'capture overlay should be mounted')

    // Hover tooltips are suppressed while screenshot capture is active.
    overlay.original('Blocked while capturing', 40, 60)
    assert.equal(root.querySelector('.original'), null)

    overlay.dismiss()
    assert.equal(root.querySelector('.capture'), null, 'capture overlay should be removed on dismiss')

    overlay.original('Original paragraph', 40, 60)
    const tip = root.querySelector('.original')
    assert.ok(tip, 'original tooltip should render after screenshot dismiss')
    assert.equal(tip.textContent, 'Original paragraph')
  })

  test('screenshot teardown via pointerup clears capture, releases pointer capture, and restores original()', async () => {
    const overlay = new Overlay(baseSettings())
    const root = shadowOf(overlay)

    overlay.screenshot()
    const capture = root.querySelector('.capture')
    assert.ok(capture)

    capture.dispatchEvent({
      type: 'pointerdown',
      isTrusted: true,
      button: 0,
      clientX: 20,
      clientY: 20,
      pointerId: 7,
    })
    assert.equal(capture.hasPointerCapture(7), true)

    const box = capture.querySelector('div')
    assert.ok(box, 'selection box should be appended on pointerdown')
    box.getBoundingClientRect = () => ({
      x: 20,
      y: 20,
      width: 4,
      height: 4,
      top: 20,
      left: 20,
      right: 24,
      bottom: 24,
    })

    capture.dispatchEvent({
      type: 'pointermove',
      isTrusted: true,
      clientX: 24,
      clientY: 24,
      pointerId: 7,
    })
    capture.dispatchEvent({
      type: 'pointerup',
      isTrusted: true,
      clientX: 24,
      clientY: 24,
      pointerId: 7,
    })

    assert.equal(root.querySelector('.capture'), null, 'capture overlay should be removed on pointerup')
    assert.equal(capture.hasPointerCapture(7), false, 'pointer capture should be released on pointerup')

    overlay.original('Tooltip after pointerup', 50, 80)
    const tip = root.querySelector('.original')
    assert.ok(tip, 'original tooltip should render after screenshot pointerup')
    assert.equal(tip.textContent, 'Tooltip after pointerup')
  })

  test('pointercancel and lostpointercapture during active screenshot drag clean up and restore original()', () => {
    const overlay = new Overlay(baseSettings())
    const root = shadowOf(overlay)

    // 1. pointercancel during active drag
    overlay.screenshot()
    const capture1 = root.querySelector('.capture')
    assert.ok(capture1)
    capture1.dispatchEvent({
      type: 'pointerdown',
      isTrusted: true,
      button: 0,
      clientX: 10,
      clientY: 10,
      pointerId: 11,
    })
    assert.equal(capture1.hasPointerCapture(11), true)

    capture1.dispatchEvent({ type: 'pointercancel', pointerId: 11 })
    assert.equal(
      root.querySelector('.capture'),
      null,
      'capture overlay should be removed on pointercancel',
    )
    assert.equal(
      capture1.hasPointerCapture(11),
      false,
      'pointer capture should be released on pointercancel',
    )

    overlay.original('Recovered after pointercancel', 30, 40)
    assert.equal(root.querySelector('.original')?.textContent, 'Recovered after pointercancel')

    // 2. lostpointercapture during active drag
    overlay.screenshot()
    const capture2 = root.querySelector('.capture')
    assert.ok(capture2)
    capture2.dispatchEvent({
      type: 'pointerdown',
      isTrusted: true,
      button: 0,
      clientX: 15,
      clientY: 15,
      pointerId: 12,
    })
    capture2.dispatchEvent({ type: 'lostpointercapture', pointerId: 12 })
    assert.equal(
      root.querySelector('.capture'),
      null,
      'capture overlay should be removed on lostpointercapture',
    )

    overlay.original('Recovered after lostpointercapture', 30, 40)
    assert.equal(root.querySelector('.original')?.textContent, 'Recovered after lostpointercapture')
  })

  test('update() with floating: false detaches button and causes floatingRect() to return undefined', () => {
    const s = baseSettings()
    const overlay = new Overlay(s)
    const root = shadowOf(overlay)

    overlay.update({ ...s, floating: true }, false, () => {})
    assert.ok(root.querySelector('.float'), 'floating button should be mounted when enabled')
    assert.ok(overlay.floatingRect(), 'floatingRect() should return a rect when enabled')

    overlay.update({ ...s, floating: false }, false, () => {})
    assert.equal(root.querySelector('.float'), null, 'floating button should be detached when disabled')
    assert.equal(
      overlay.floatingRect(),
      undefined,
      'floatingRect() should return undefined when floating is disabled',
    )
  })

  test('dismissing an in-flight preview() before translate() rejects makes zero DOM mutations', async () => {
    const s = baseSettings()
    const overlay = new Overlay(s)
    const root = shadowOf(overlay)

    let rejectTranslate!: (err: Error) => void
    const cancelledGroups: string[] = []
    sendMessageHandler = (msg) => {
      if (msg.type === 'translate') {
        return new Promise((_, reject) => {
          rejectTranslate = reject
        })
      }
      if (msg.type === 'cancel') {
        cancelledGroups.push(String(msg.data))
      }
      return Promise.resolve({ ok: true, value: true })
    }

    const rect = new DOMRect(20, 30, 100, 20)
    const pending = overlay.preview('Hello world', rect)

    const panel = root.querySelector('.panel')
    assert.ok(panel, 'preview panel should be mounted')
    const resultEl = panel.querySelector('.result')
    const buttonsEl = panel.querySelector('.buttons')
    assert.ok(resultEl && buttonsEl)

    const initialText = resultEl.textContent
    const initialButtons = buttonsEl.childNodes.length
    const initialCssText = panel.style.cssText

    // Change viewport dimensions so any trailing position() call would alter inline styles.
    ;(globalThis as unknown as { innerWidth: number }).innerWidth = 40
    ;(globalThis as unknown as { innerHeight: number }).innerHeight = 40

    overlay.dismiss()
    assert.equal(panel.isConnected, false, 'panel should be detached after dismiss()')
    assert.equal(cancelledGroups.length, 1, 'dismiss() should cancel in-flight translation group')

    rejectTranslate(new Error('network'))
    await pending

    assert.equal(resultEl.textContent, initialText, 'detached panel result text must remain unchanged')
    assert.equal(
      buttonsEl.childNodes.length,
      initialButtons,
      'detached panel buttons must not receive retry/settings buttons',
    )
    assert.equal(
      panel.style.cssText,
      initialCssText,
      'detached panel inline styles must remain unchanged',
    )
  })

  test('toast timer and quick selection slot are cleared consistently', () => {
    const overlay = new Overlay(baseSettings())
    const root = shadowOf(overlay)

    let scheduledFn: (() => void) | undefined
    let clearedId: unknown
    const origSetTimeout = dom.window.setTimeout
    const origClearTimeout = globalThis.clearTimeout
    let nextId = 100
    dom.window.setTimeout = ((fn: () => void) => {
      scheduledFn = fn
      return ++nextId
    }) as unknown as typeof setTimeout
    globalThis.clearTimeout = ((id: unknown) => {
      clearedId = id
    }) as unknown as typeof clearTimeout

    try {
      overlay.info('First toast')
      assert.ok(root.querySelector('.toast'))
      const firstId = nextId

      // screenshot() clears toast and cancels its timer.
      overlay.screenshot()
      assert.equal(root.querySelector('.toast'), null)
      assert.equal(clearedId, firstId)

      // info() expiration clears toast slot.
      overlay.info('Second toast')
      assert.ok(root.querySelector('.toast'))
      scheduledFn?.()
      assert.equal(root.querySelector('.toast'), null)

      // selection() quick button is cleared on scroll and on dismiss().
      overlay.selection(new DOMRect(10, 20, 50, 20), () => {})
      assert.ok(root.querySelector('.quick'))
      dom.window.dispatchEvent({ type: 'scroll' })
      assert.equal(root.querySelector('.quick'), null)

      overlay.selection(new DOMRect(10, 20, 50, 20), () => {})
      assert.ok(root.querySelector('.quick'))
      overlay.dismiss()
      assert.equal(root.querySelector('.quick'), null)
    } finally {
      dom.window.setTimeout = origSetTimeout
      globalThis.clearTimeout = origClearTimeout
    }
  })
})
