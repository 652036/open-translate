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
    let cancelCount = 0
    let pauseCount = 0
    let resumeCount = 0
    const spokenUtterances: Array<{ text: string; lang: string }> = []
    const fakeSpeech = {
      getVoices: () => [],
      cancel() {
        cancelCount++
      },
      pause() {
        pauseCount++
      },
      resume() {
        resumeCount++
      },
      speak(u: { text: string; lang: string }) {
        spoken.push(u.text)
        spokenUtterances.push(u)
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
        rate = 1
        pitch = 1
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
    // [Replace, Copy, Save, Listen original, Listen translation, Pause (hidden)]
    assert.equal(btns.length, 6)
    assert.equal(btns[5].hidden, true)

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

    // Listen original -> Pause -> Resume -> Stop
    btns[3].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(10)
    assert.deepEqual(spoken, ['Hello draft'])
    assert.ok(spokenUtterances[0].lang.length > 0)
    assert.equal(btns[3].getAttribute('aria-pressed'), 'true')
    assert.equal(btns[5].hidden, false)
    btns[5].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(pauseCount, 1)
    btns[5].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(resumeCount, 1)
    btns[3].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(btns[3].getAttribute('aria-pressed'), 'false')
    assert.equal(btns[5].hidden, true)

    // Listen translation, then dismiss via draft replace cancels active speech
    btns[4].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(10)
    assert.deepEqual(spoken, ['Hello draft', 'Translated result'])
    assert.equal(btns[4].getAttribute('aria-pressed'), 'true')

    // Draft replace failure then success (success dismisses panel and cancels speech)
    applyResult = false
    btns[0].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.ok(root.querySelector('.panel'))
    const cancelsBeforeDismiss = cancelCount
    applyResult = true
    btns[0].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(root.querySelector('.panel'), null)
    assert.ok(cancelCount > cancelsBeforeDismiss)
    assert.deepEqual(applied, ['Translated result', 'Translated result'])

    // Escape dismiss cancels active overlay speech
    await overlay.preview('こんにちは世界', new DOMRect(0, 0, 50, 20))
    const cardBtns = [...root.querySelectorAll('.panel .buttons button')] as HTMLButtonElement[]
    // [Copy, Save, Listen original, Listen translation, Pause]
    cardBtns[2].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(10)
    assert.equal(spokenUtterances.at(-1)?.lang, 'ja')
    const cancelsBeforeEsc = cancelCount
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    assert.equal(root.querySelector('.panel'), null)
    assert.ok(cancelCount > cancelsBeforeEsc)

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
