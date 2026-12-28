import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults } from '../../src/shared/settings'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

test('Overlay renders Shadow DOM controls, enforces trusted clicks, and handles dismissal', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/article' })
  const chromeEnv = installChromeFake()
  try {
    const rpcCalls: Array<{ type: string; data: unknown }> = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      rpcCalls.push(m)
      if (m.type === 'translate') return { ok: true, value: { text: '你好世界' } }
      if (m.type === 'capture') return { ok: true, value: 'data:image/png;base64,AAA' }
      return { ok: true, value: true }
    })

    const { Overlay } = await import('../../src/content/overlay')
    const settings = defaults('en-US')
    const overlay = new Overlay(settings)
    const root = dom.closedRoots.get(overlay.host)
    assert.ok(root, 'closed shadow root should be attached')
    assert.equal(overlay.host.dataset.openTranslate, 'controls')

    // Floating button update & trusted-event enforcement
    let toggled = 0
    overlay.update({ ...settings, floating: true, theme: 'dark' }, false, () => {
      toggled++
    })
    const floatBtn = root.querySelector('button.float') as HTMLButtonElement | null
    assert.ok(floatBtn)
    assert.ok(overlay.floatingRect())

    // Untrusted click must be ignored
    floatBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    assert.equal(toggled, 0)

    // Trusted click triggers toggle
    floatBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(toggled, 1)

    // Running state styling & floating=false removal
    overlay.update({ ...settings, floating: true }, true, () => {})
    assert.ok(root.querySelector('button.float.on'))
    overlay.update({ ...settings, floating: false }, false, () => {})
    assert.equal(root.querySelector('button.float'), null)

    // Toast info & error
    overlay.info('Hello toast')
    assert.equal(root.querySelector('.toast')?.textContent, 'Hello toast')
    overlay.error(new Error('blocked'))
    assert.ok(root.querySelector('.toast')?.textContent?.length)

    // Original tooltip & hideOriginal
    overlay.original('Original sentence', 50, 60)
    assert.equal(root.querySelector('.original')?.textContent, 'Original sentence')
    overlay.hideOriginal()
    assert.equal(root.querySelector('.original'), null)

    // Selection quick button & scroll dismissal
    let openedSelection = 0
    overlay.selection(new DOMRect(10, 20, 40, 20), () => {
      openedSelection++
    })
    const quickBtn = root.querySelector('button.quick') as HTMLButtonElement
    assert.ok(quickBtn)
    quickBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(openedSelection, 1)
    window.dispatchEvent(new Event('scroll'))
    assert.equal(root.querySelector('button.quick'), null)

    // Consent dialog: accept and choose service
    let accepted = 0
    overlay.consent(() => {
      accepted++
    })
    const consentButtons = [...root.querySelectorAll('.panel .buttons button')] as HTMLButtonElement[]
    assert.equal(consentButtons.length, 2)
    // Original tooltip should be suppressed while panel is open
    overlay.original('Ignored while panel open', 10, 10)
    assert.equal(root.querySelector('.original'), null)
    consentButtons[0].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(accepted, 1)
    assert.equal(root.querySelector('.panel'), null)

    overlay.consent(() => {})
    const serviceBtn = root.querySelectorAll('.panel .buttons button')[1] as HTMLButtonElement
    serviceBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.ok(rpcCalls.some((c) => c.type === 'open'))

    // Voice prompt dialog: accept & Escape dismissal
    let voiceAccepted = 0
    overlay.voicePrompt(() => {
      voiceAccepted++
    })
    assert.ok(root.querySelector('.panel'))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    assert.equal(root.querySelector('.panel'), null)

    overlay.voicePrompt(() => {
      voiceAccepted++
    })
    const startVoiceBtn = root.querySelector('.panel .buttons button.primary') as HTMLButtonElement
    startVoiceBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(voiceAccepted, 1)

    // Pointerdown outside host dismisses panel
    overlay.consent(() => {})
    assert.ok(root.querySelector('.panel'))
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    assert.equal(root.querySelector('.panel'), null)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Overlay preview handles translation success, copy, save, draft replace, speech, and retry on error', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/' })
  const chromeEnv = installChromeFake()
  const prevClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const prevSpeech = Object.getOwnPropertyDescriptor(globalThis, 'speechSynthesis')
  const prevUtterance = Object.getOwnPropertyDescriptor(globalThis, 'SpeechSynthesisUtterance')
  try {
    let failTranslate = false
    let failSave = false
    let clipboardFail = false
    const copied: string[] = []
    const spoken: string[] = []
    const rpcCalls: Array<{ type: string; data: unknown }> = []

    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      rpcCalls.push(m)
      if (m.type === 'translate') {
        if (failTranslate) return { ok: false, error: 'network' }
        return { ok: true, value: { text: 'Translated result' } }
      }
      if (m.type === 'add') {
        if (failSave) return { ok: false, error: 'storage' }
        return { ok: true, value: true }
      }
      return { ok: true, value: true }
    })

    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(text: string) {
          if (clipboardFail) throw new Error('denied')
          copied.push(text)
        },
      },
      configurable: true,
    })
    const fakeSpeech = {
      cancel() {},
      speak(u: { text: string }) {
        spoken.push(u.text)
      },
    }
    Object.defineProperty(globalThis, 'speechSynthesis', {
      value: fakeSpeech,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(window, 'speechSynthesis', {
      value: fakeSpeech,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
      value: class SpeechSynthesisUtterance {
        lang = ''
        constructor(public text: string) {}
      },
      configurable: true,
      writable: true,
    })

    const { Overlay } = await import('../../src/content/overlay')
    const overlay = new Overlay(defaults('en-US'))
    const root = dom.closedRoots.get(overlay.host)!

    let applyResult = true
    const applied: string[] = []
    const draft = {
      text: 'Hello draft',
      rect: new DOMRect(10, 10, 100, 30),
      apply(value: string) {
        applied.push(value)
        return applyResult
      },
    }

    await overlay.preview('Hello draft', draft.rect, draft)
    assert.equal(root.querySelector('.result')?.textContent, 'Translated result')

    const btns = [...root.querySelectorAll('.panel .buttons button')] as HTMLButtonElement[]
    // [Replace, Copy, Save, Listen]
    assert.equal(btns.length, 4)

    // Copy success & failure
    btns[1].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush()
    assert.deepEqual(copied, ['Translated result'])
    clipboardFail = true
    btns[1].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush()
    assert.ok(root.querySelector('.toast'))

    // Save success & failure
    btns[2].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush()
    assert.ok(rpcCalls.some((c) => c.type === 'add'))
    failSave = true
    btns[2].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush()

    // Listen
    btns[3].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.deepEqual(spoken, ['Translated result'])

    // Draft replace failure then success
    applyResult = false
    btns[0].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.ok(root.querySelector('.panel'))
    applyResult = true
    btns[0].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(root.querySelector('.panel'), null)
    assert.deepEqual(applied, ['Translated result', 'Translated result'])

    // Error state -> Retry & Settings
    failTranslate = true
    await overlay.preview('Hello', new DOMRect(0, 0, 50, 20))
    const errBtns = [...root.querySelectorAll('.panel .buttons button')] as HTMLButtonElement[]
    assert.equal(errBtns.length, 2)
    failTranslate = false
    errBtns[0].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush()
    assert.equal(root.querySelector('.result')?.textContent, 'Translated result')
  } finally {
    if (prevClipboard) Object.defineProperty(navigator, 'clipboard', prevClipboard)
    if (prevSpeech) Object.defineProperty(globalThis, 'speechSynthesis', prevSpeech)
    else delete (globalThis as Record<string, unknown>).speechSynthesis
    if (prevUtterance) Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', prevUtterance)
    else delete (globalThis as Record<string, unknown>).SpeechSynthesisUtterance
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Overlay screenshot drags selection box, crops canvas, and sends image via RPC', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/', width: 800, height: 600 })
  const chromeEnv = installChromeFake()
  const prevImage = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  try {
    const sentImages: string[] = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      if (m.type === 'capture') return { ok: true, value: 'data:image/png;base64,MOCK' }
      if (m.type === 'sendImage') {
        sentImages.push(String(m.data))
        return { ok: true, value: true }
      }
      return { ok: true, value: true }
    })

    // Stub Image & canvas 2d context
    Object.defineProperty(globalThis, 'Image', {
      value: class FakeImage {
        src = ''
        width = 1600
        height = 1200
        async decode() {}
      },
      configurable: true,
      writable: true,
    })
    const origCreateElement = document.createElement.bind(document)
    document.createElement = ((tag: string) => {
      const el = origCreateElement(tag)
      if (tag.toLowerCase() === 'canvas') {
        Object.assign(el, {
          getContext: () => ({ drawImage() {} }),
          toDataURL: () => 'data:image/png;base64,CROPPED',
        })
      }
      return el
    }) as typeof document.createElement

    const { Overlay } = await import('../../src/content/overlay')
    const overlay = new Overlay(defaults('en-US'))
    overlay.update({ ...defaults('en-US'), floating: true }, false, () => {})
    const root = dom.closedRoots.get(overlay.host)!

    overlay.screenshot()
    const capture = root.querySelector('.capture') as HTMLElement
    assert.ok(capture)

    // Untrusted pointerdown ignored
    capture.onpointerdown?.(new PointerEvent('pointerdown', { clientX: 10, clientY: 10, button: 0 }))
    assert.equal(capture.querySelector('div'), null)

    // Trusted drag
    capture.onpointerdown?.(
      trustedEvent(
        new PointerEvent('pointerdown', { clientX: 20, clientY: 30, button: 0, pointerId: 1 }),
      ),
    )
    capture.onpointermove?.(new PointerEvent('pointermove', { clientX: 120, clientY: 130 }))
    const box = capture.querySelector('div') as HTMLElement
    assert.ok(box)
    box.getBoundingClientRect = () => new DOMRect(20, 30, 100, 100)

    await capture.onpointerup?.(
      trustedEvent(new PointerEvent('pointerup', { clientX: 120, clientY: 130 })),
    )
    await flush(10)
    assert.deepEqual(sentImages, ['data:image/png;base64,CROPPED'])
  } finally {
    if (prevImage) Object.defineProperty(globalThis, 'Image', prevImage)
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Overlay status HUD renders progress, network retry, auto-hide, and pinned error actions', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/article' })
  const chromeEnv = installChromeFake()
  const origSetTimeout = window.setTimeout
  const origClearTimeout = window.clearTimeout
  const scheduled = new Map<number, { fn: () => void; delay: number }>()
  let nextId = 1
  try {
    window.setTimeout = ((fn: TimerHandler, delay = 0) => {
      const id = nextId++
      scheduled.set(id, { fn: fn as () => void, delay })
      return id
    }) as typeof window.setTimeout
    window.clearTimeout = ((id?: number) => {
      if (id !== undefined) scheduled.delete(id)
    }) as typeof window.clearTimeout

    const { Overlay } = await import('../../src/content/overlay')
    const settings = { ...defaults('en-US'), floating: false }
    const overlay = new Overlay(settings)
    const root = dom.closedRoots.get(overlay.host)!

    let retries = 0
    let settingsOpens = 0
    const actions = {
      retry: () => {
        retries++
      },
      settings: () => {
        settingsOpens++
      },
    }

    // Active progress renders even when floating button is hidden (externalControl/userscript)
    overlay.update(settings, true, () => {})
    assert.equal(root.querySelector('button.float'), null)
    overlay.hud({ running: true, busy: true, done: 3, total: 10, failed: 0, paused: false }, actions)
    const activeHud = root.querySelector('.hud') as HTMLElement | null
    assert.ok(activeHud)
    assert.equal(activeHud.dataset.hudState, 'active')
    assert.ok(activeHud.textContent?.includes('3 / 10'))
    assert.ok(root.querySelector('.wrap.has-hud'))

    // Automatic network backoff shows subtle retrying status without manual error controls
    overlay.hud(
      {
        running: true,
        busy: false,
        done: 3,
        total: 10,
        failed: 1,
        lastError: 'networkRetry',
        paused: 'network',
      },
      actions,
    )
    const retryHud = root.querySelector('.hud') as HTMLElement | null
    assert.equal(retryHud?.dataset.hudState, 'retrying')
    assert.ok(retryHud?.textContent?.includes('3 / 10'))
    assert.equal(retryHud?.querySelectorAll('button').length, 0)

    // Clean completion schedules auto-hide timer and removes HUD when timer fires
    overlay.hud({ running: true, busy: false, done: 10, total: 10, failed: 0, paused: false }, actions)
    assert.equal(root.querySelector<HTMLElement>('.hud')?.dataset.hudState, 'done')
    assert.equal(scheduled.size, 1)
    const [hideEntry] = [...scheduled.values()]
    assert.ok(hideEntry.delay > 0 && hideEntry.delay < 3800)
    hideEntry.fn()
    assert.equal(root.querySelector('.hud'), null)

    // Rate limit (http:429) stays pinned with NO auto-hide timer, Retry + Dismiss, no Settings
    scheduled.clear()
    overlay.hud(
      {
        running: true,
        busy: false,
        done: 4,
        total: 10,
        failed: 6,
        lastError: 'http:429',
        paused: 'manual',
      },
      actions,
    )
    assert.equal(scheduled.size, 0, 'pinned error HUD must not schedule auto-hide')
    const rateHud = root.querySelector('.hud.error') as HTMLElement | null
    assert.ok(rateHud)
    assert.equal(rateHud.getAttribute('role'), 'alert')
    assert.ok(rateHud.textContent?.includes('limiting requests'))
    assert.ok(rateHud.textContent?.includes('6 failed'))
    const rateButtons = [...rateHud.querySelectorAll('button')] as HTMLButtonElement[]
    assert.equal(rateButtons.length, 2, 'should render Dismiss and Retry without Settings for 429')

    // Overlay.dismiss() (page click / Escape) must NOT clear pinned HUD
    overlay.dismiss()
    assert.ok(root.querySelector('.hud.error'))

    // Untrusted click on Retry is ignored; trusted click invokes retry()
    const retryBtn = rateButtons.find((b) => b.textContent === 'Retry')!
    retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    assert.equal(retries, 0)
    retryBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(retries, 1)

    // Auth/key/permission errors render Settings button wired to settings()
    for (const code of ['http:401', 'http:403', 'key', 'permission']) {
      overlay.hud(
        {
          running: true,
          busy: false,
          done: 2,
          total: 5,
          failed: 3,
          lastError: code,
          paused: 'manual',
        },
        actions,
      )
      const settingsBtn = [...root.querySelectorAll('.hud.error button')].find(
        (b) => b.textContent === 'Settings',
      ) as HTMLButtonElement | undefined
      assert.ok(settingsBtn, `Settings button should appear for ${code}`)
    }
    const settingsBtn = [...root.querySelectorAll('.hud.error button')].find(
      (b) => b.textContent === 'Settings',
    ) as HTMLButtonElement
    settingsBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(settingsOpens, 1)

    // Dismiss button hides HUD until a new error reveals it or reader restarts
    const dismissBtn = root.querySelector('.hud.error button.close') as HTMLButtonElement
    dismissBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(root.querySelector('.hud'), null)
    overlay.hud(
      {
        running: true,
        busy: false,
        done: 2,
        total: 5,
        failed: 3,
        lastError: 'permission',
        paused: 'manual',
      },
      actions,
    )
    assert.equal(root.querySelector('.hud'), null)
    overlay.hud(
      {
        running: true,
        busy: false,
        done: 2,
        total: 5,
        failed: 3,
        lastError: 'permission',
        paused: 'manual',
      },
      { ...actions, revealError: true },
    )
    assert.ok(root.querySelector('.hud.error'))

    // Stopping clears HUD
    overlay.hud({ running: false, busy: false, done: 0, total: 0, failed: 0, paused: false }, actions)
    assert.equal(root.querySelector('.hud'), null)
  } finally {
    window.setTimeout = origSetTimeout
    window.clearTimeout = origClearTimeout
    chromeEnv.restore()
    await dom.restore()
  }
})
