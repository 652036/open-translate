import assert from 'node:assert/strict'
import test from 'node:test'
import { installGMFake } from './helpers/gm'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

test('Controller lifecycle, save auto-restart, focus/selection restore, shortcuts, polling, and dock caching', async () => {
  const gm = installGMFake({ hostname: 'example.com', language: 'en-US' })
  const dom = installHappyDOM({ url: 'https://example.com/article', width: 1024, height: 768 })
  const menuCommands: Array<{ label: string; fn: () => void }> = []
  const prevMenu = Object.getOwnPropertyDescriptor(globalThis, 'GM_registerMenuCommand')
  const prevScript = Object.getOwnPropertyDescriptor(globalThis, '__OT_SCRIPT__')
  const prevVersion = Object.getOwnPropertyDescriptor(globalThis, '__OT_VERSION__')
  const prevUpdate = Object.getOwnPropertyDescriptor(globalThis, '__OT_UPDATE__')
  const prevChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  const origSetTimeout = globalThis.setTimeout
  const spawnedTimers: ReturnType<typeof setTimeout>[] = []

  try {
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      const handle = origSetTimeout(...args)
      handle.unref?.()
      spawnedTimers.push(handle)
      return handle
    }) as typeof setTimeout
    gm.setRequestHandler((req) => {
      req.onerror()
    })
    Object.defineProperty(globalThis, 'GM_registerMenuCommand', {
      value: (label: string, fn: () => void) => {
        menuCommands.push({ label, fn })
      },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, '__OT_VERSION__', {
      value: '0.6.7',
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, '__OT_UPDATE__', {
      value: {
        version: '0.6.7',
        name: 'Open Translate',
        namespace: 'https://github.com/652036/open-translate',
        metaURL:
          'https://raw.githubusercontent.com/652036/open-translate/main/userscript/open-translate.meta.js',
        downloadURL:
          'https://raw.githubusercontent.com/652036/open-translate/main/userscript/open-translate.user.js',
      },
      configurable: true,
      writable: true,
    })
    // Ensure platform uses script bridge when mounting page inside Controller
    Object.defineProperty(globalThis, 'chrome', {
      value: {
        runtime: {
          id: 'userscript-test',
          async sendMessage(msg: { type: string; data: unknown }) {
            return { ok: true, value: await controller.runtime.send(msg as never) }
          },
        },
        i18n: {
          getUILanguage: () => 'en-US',
        },
      },
      configurable: true,
      writable: true,
    })

    document.body.innerHTML = `
      <main>
        <p id="para">Hello world from a readable userscript test page with enough words.</p>
        <input id="field" type="text" value="Hello userscript input" />
      </main>
    `

    const { Controller } = await import('../../src/userscript/controller')
    const host = document.createElement('div')
    const root = host.attachShadow({ mode: 'open' })
    const body = document.createElement('div')
    body.className = 'ot-body'
    const quick = document.createElement('div')
    quick.className = 'ot-quick'
    const bigBtn = document.createElement('button')
    bigBtn.className = 'big'
    quick.append(bigBtn)
    body.append(quick)
    root.append(body)
    document.documentElement.append(host)

    const controller = new Controller(host, root)
    let redraws = 0
    controller.redraw = () => {
      redraws++
    }

    const mounted = await controller.mount()
    assert.equal(mounted, true)
    assert.ok(controller.page)
    assert.equal(controller.visible, true)
    assert.equal(menuCommands.length, 7)

    // Toast & error notifications
    controller.toast('Saved notice')
    assert.deepEqual(controller.notice, { text: 'Saved notice', error: false })
    controller.error(new Error('blocked'))
    assert.equal(controller.notice?.error, true)

    // Open & close screens + focus/selection remembrance
    const field = document.getElementById('field') as HTMLInputElement
    field.getBoundingClientRect = () => new DOMRect(10, 10, 120, 24)
    field.focus()
    const para = document.getElementById('para')!
    const range = document.createRange()
    range.setStart(para.firstChild!, 0)
    range.setEnd(para.firstChild!, 11)
    range.getBoundingClientRect = () => new DOMRect(10, 40, 80, 20)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)

    controller.open('quick')
    assert.equal(controller.screen, 'quick')
    controller.close()
    assert.equal(controller.screen, undefined)

    // Direct run approves provider and starts page translation
    controller.run('toggle', true)
    await flush(20)
    assert.equal(controller.config.approved, true)
    assert.equal(controller.page.running, true)

    // Save with target change triggers auto-restart when previously running
    await controller.save({ target: 'ja' })
    await flush(20)
    assert.equal(controller.s.target, 'ja')
    assert.equal(controller.page.running, true)

    // Reload returns config
    const reloaded = await controller.reload()
    assert.equal(reloaded.settings.target, 'ja')

    // Run 'full' then toggle 'full' -> 'stop'
    controller.run('full', true)
    await flush(20)
    assert.equal(controller.page.scope, 'full')
    controller.run('full', true)
    await flush(20)
    assert.equal(controller.page.running, false)

    // Pinned panel stays open on toggle, closes on input/selection
    controller.open('more')
    controller.pinned = true
    controller.run('toggle', true)
    await flush(20)
    assert.equal(controller.screen, 'quick')
    controller.run('input', true)
    await flush(20)
    assert.equal(controller.screen, undefined)

    // Shortcuts: Alt+S opens quick, Escape closes, untrusted ignored
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', altKey: true, bubbles: true }))
    assert.equal(controller.screen, undefined)

    document.dispatchEvent(
      trustedEvent(new KeyboardEvent('keydown', { code: 'KeyS', altKey: true, bubbles: true })),
    )
    assert.equal(controller.screen, 'quick')

    document.dispatchEvent(trustedEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    assert.equal(controller.screen, undefined)

    // Custom shortcuts: bind mode to Alt+M and captions to Alt+C, clear panel
    await controller.save({
      shortcuts: { enabled: true, bindings: { mode: 'Alt+M', captions: 'Alt+C', panel: '' } },
    })
    await flush(15)
    // Cleared panel shortcut does not open quick panel
    document.dispatchEvent(
      trustedEvent(new KeyboardEvent('keydown', { code: 'KeyS', altKey: true, bubbles: true })),
    )
    assert.equal(controller.screen, undefined)

    // Mode shortcut toggles dual -> only
    assert.equal(controller.s.mode, 'dual')
    document.dispatchEvent(
      trustedEvent(new KeyboardEvent('keydown', { code: 'KeyM', altKey: true, bubbles: true })),
    )
    await flush(20)
    assert.equal(controller.s.mode, 'only')

    // Captions shortcut toggles captions
    document.dispatchEvent(
      trustedEvent(new KeyboardEvent('keydown', { code: 'KeyC', altKey: true, bubbles: true })),
    )
    await flush(20)
    assert.equal(controller.page.captions, true)

    // Global disable skips shortcuts
    await controller.save({
      shortcuts: { enabled: false, bindings: { mode: 'Alt+M' } },
    })
    await flush(15)
    document.dispatchEvent(
      trustedEvent(new KeyboardEvent('keydown', { code: 'KeyM', altKey: true, bubbles: true })),
    )
    await flush(15)
    assert.equal(controller.s.mode, 'only')

    // Per-site disable skips shortcuts even when globally enabled
    await controller.save({
      shortcuts: { enabled: true, bindings: { mode: 'Alt+M' } },
      rules: [{ domain: 'example.com', action: 'manual', disableShortcuts: true }],
    })
    await flush(15)
    document.dispatchEvent(
      trustedEvent(new KeyboardEvent('keydown', { code: 'KeyM', altKey: true, bubbles: true })),
    )
    await flush(15)
    assert.equal(controller.s.mode, 'only')

    // Restore defaults for remaining lifecycle assertions
    await controller.save({ shortcuts: { enabled: true, bindings: {} }, rules: [] })
    await flush(15)

    // Pointerdown outside closes unpinned screen
    controller.open('quick')
    document.body.dispatchEvent(trustedEvent(new PointerEvent('pointerdown', { bubbles: true })))
    assert.equal(controller.screen, undefined)

    // Dock options update & mobile coarse pointer viewport caching
    controller.updateDock({ side: 'left', y: 0.5 })
    assert.equal(controller.options.side, 'left')
    assert.equal(controller.dockCenter, 768 * 0.5)

    dom.setMediaMatches((q) => q === '(pointer: coarse)')
    dom.setViewport(390, 844)
    window.dispatchEvent(new Event('resize'))
    assert.equal(controller.height, 844)
    assert.equal(controller.dockCenter, 844 * 0.5)

    // Evict oldest cached width when >= 4 orientations recorded
    for (const [w, h] of [
      [400, 800],
      [410, 810],
      [420, 820],
      [430, 830],
    ]) {
      dom.setViewport(w, h)
      window.dispatchEvent(new Event('resize'))
    }
    assert.equal(controller.height, 830)

    // Remote dock update via GM_addValueChangeListener
    const { dockKey } = await import('../../src/userscript/runtime')
    gm.triggerRemoteValue(dockKey, JSON.stringify({ side: 'right', y: 0.25 }))
    assert.equal(controller.options.side, 'right')

    // Menu command: show floating button
    controller.temporary = true
    menuCommands[4].fn()
    await flush(10)
    assert.equal(controller.temporary, false)

    // Stop cleanly
    controller.run('stop', true)
    await flush(10)
    assert.ok(redraws > 0)
  } finally {
    for (const handle of spawnedTimers) clearTimeout(handle)
    globalThis.setTimeout = origSetTimeout
    if (prevMenu) Object.defineProperty(globalThis, 'GM_registerMenuCommand', prevMenu)
    else delete (globalThis as Record<string, unknown>).GM_registerMenuCommand
    if (prevScript) Object.defineProperty(globalThis, '__OT_SCRIPT__', prevScript)
    if (prevVersion) Object.defineProperty(globalThis, '__OT_VERSION__', prevVersion)
    else delete (globalThis as Record<string, unknown>).__OT_VERSION__
    if (prevUpdate) Object.defineProperty(globalThis, '__OT_UPDATE__', prevUpdate)
    else delete (globalThis as Record<string, unknown>).__OT_UPDATE__
    if (prevChrome) Object.defineProperty(globalThis, 'chrome', prevChrome)
    else delete (globalThis as Record<string, unknown>).chrome
    await dom.restore()
    gm.restore()
  }
})

test('Controller remote preference sync preserves workspaces and pinned panels while closing stale prompts, transient screens, and blocked hosts', async () => {
  const gm = installGMFake({ hostname: 'example.com', language: 'en-US' })
  const dom = installHappyDOM({ url: 'https://example.com/article', width: 1024, height: 768 })
  const prevMenu = Object.getOwnPropertyDescriptor(globalThis, 'GM_registerMenuCommand')
  const prevScript = Object.getOwnPropertyDescriptor(globalThis, '__OT_SCRIPT__')
  const prevVersion = Object.getOwnPropertyDescriptor(globalThis, '__OT_VERSION__')
  const prevUpdate = Object.getOwnPropertyDescriptor(globalThis, '__OT_UPDATE__')
  const prevChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  const origSetTimeout = globalThis.setTimeout
  const spawnedTimers: ReturnType<typeof setTimeout>[] = []

  try {
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      const handle = origSetTimeout(...args)
      if (typeof args[1] === 'number' && args[1] >= 1000) handle.unref?.()
      spawnedTimers.push(handle)
      return handle
    }) as typeof setTimeout
    gm.setRequestHandler((req) => {
      queueMicrotask(() =>
        req.onload({
          status: 200,
          finalUrl: req.url,
          responseText: JSON.stringify([[['译文', 'Hello']], null, 'en']),
        }),
      )
    })
    Object.defineProperty(globalThis, 'GM_registerMenuCommand', {
      value: () => {},
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, '__OT_VERSION__', {
      value: '0.7.4',
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, '__OT_UPDATE__', {
      value: {
        version: '0.7.4',
        name: 'Open Translate',
        namespace: 'https://github.com/652036/open-translate',
        metaURL:
          'https://raw.githubusercontent.com/652036/open-translate/main/userscript/open-translate.meta.js',
        downloadURL:
          'https://raw.githubusercontent.com/652036/open-translate/main/userscript/open-translate.user.js',
      },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'chrome', {
      value: {
        runtime: {
          id: 'userscript-test',
          async sendMessage(msg: { type: string; data: unknown }) {
            return { ok: true, value: await controller.runtime.send(msg as never) }
          },
        },
        i18n: {
          getUILanguage: () => 'en-US',
        },
      },
      configurable: true,
      writable: true,
    })

    document.body.innerHTML = `
      <main>
        <p id="para">Hello world from a readable userscript test page with enough words.</p>
      </main>
    `

    const { Controller } = await import('../../src/userscript/controller')
    const host = document.createElement('div')
    const root = host.attachShadow({ mode: 'open' })
    const body = document.createElement('div')
    body.className = 'ot-body'
    root.append(body)
    document.documentElement.append(host)

    const controller = new Controller(host, root)
    let redraws = 0
    controller.redraw = () => {
      redraws++
    }
    assert.equal(await controller.mount(), true)

    // Seed stored preferences with an initial local save.
    await controller.save({ theme: 'system', locale: 'en', mode: 'dual', floating: true })
    await flush(15)

    const prefsKey = 'ot.preferences.v1'
    const pushRemote = (patch: Record<string, unknown>, extra?: Record<string, unknown>) => {
      const current = JSON.parse(gm.values.get(prefsKey)!)
      const next = {
        ...current,
        ...extra,
        settings: { ...current.settings, ...patch },
      }
      gm.triggerRemoteValue(prefsKey, JSON.stringify(next))
    }

    // 1) 'documents' stays open on unrelated remote preference changes and redraws with new settings.
    controller.open('documents')
    const beforeDocRedraws = redraws
    pushRemote({
      theme: 'dark',
      locale: 'zh',
      floating: false,
      mode: 'only',
      shortcuts: { enabled: false, bindings: {} },
    })
    await flush(15)
    assert.equal(controller.screen, 'documents')
    assert.equal(controller.s.theme, 'dark')
    assert.equal(controller.s.locale, 'zh')
    assert.equal(controller.s.floating, false)
    assert.equal(controller.s.mode, 'only')
    assert.ok(redraws > beforeDocRedraws)

    // 2) 'text' stays open on remote updates and window focus refresh.
    controller.open('text')
    pushRemote({ theme: 'light', mode: 'dual' })
    await flush(15)
    assert.equal(controller.screen, 'text')
    assert.equal(controller.s.theme, 'light')

    // Simulate another tab writing storage without listener delivery, then tab focus refreshing.
    const storedBeforeFocus = JSON.parse(gm.values.get(prefsKey)!)
    storedBeforeFocus.settings.locale = 'en'
    gm.values.set(prefsKey, JSON.stringify(storedBeforeFocus))
    window.dispatchEvent(new Event('focus'))
    await flush(15)
    assert.equal(controller.screen, 'text')
    assert.equal(controller.s.locale, 'en')

    // 3) Pinned screens stay open and remain pinned across remote preference updates.
    for (const screen of ['quick', 'more', 'ball', 'settings'] as const) {
      controller.open(screen)
      controller.pinned = true
      pushRemote({ theme: controller.s.theme === 'dark' ? 'light' : 'dark' })
      await flush(15)
      assert.equal(controller.screen, screen, `pinned ${screen} should remain open`)
      assert.equal(controller.pinned, true, `pinned ${screen} should stay pinned`)
    }
    controller.close()

    // 4) 'allow' consent prompt closes and clears prompt on remote updates (unpinned and pinned).
    let accepted = 0
    controller.prompt = () => {
      accepted++
    }
    controller.open('allow')
    assert.equal(controller.screen, 'allow')
    assert.ok(controller.prompt)
    pushRemote({ provider: 'bing' }, { approved: '' })
    await flush(15)
    assert.equal(controller.screen, undefined)
    assert.equal(controller.prompt, undefined)
    assert.equal(accepted, 0)

    controller.pinned = true
    controller.prompt = () => {
      accepted++
    }
    controller.open('allow')
    pushRemote({ provider: 'google' })
    await flush(15)
    assert.equal(controller.screen, undefined)
    assert.equal(controller.prompt, undefined)
    assert.equal(controller.pinned, false)
    assert.equal(accepted, 0)

    // 5) Unpinned transient screens close on remote updates.
    let modeToggle: 'dual' | 'only' = 'only'
    for (const screen of ['quick', 'more', 'hide', 'ball'] as const) {
      controller.open(screen)
      assert.equal(controller.pinned, false)
      pushRemote({ mode: modeToggle })
      modeToggle = modeToggle === 'dual' ? 'only' : 'dual'
      await flush(15)
      assert.equal(controller.screen, undefined, `unpinned ${screen} should close on remote update`)
    }

    // 6) Adding a 'never' rule for the active hostname closes any screen and stops page translation.
    controller.run('toggle', true)
    await flush(20)
    assert.equal(controller.page.running, true)

    for (const [screen, pinned] of [
      ['documents', false],
      ['text', false],
      ['quick', true],
    ] as const) {
      pushRemote({ rules: [] })
      await flush(15)
      controller.run('start', true)
      await flush(20)
      assert.equal(controller.page.running, true)
      controller.open(screen)
      controller.pinned = pinned

      pushRemote({ rules: [{ domain: 'example.com', action: 'never' }] })
      await flush(20)
      assert.equal(controller.screen, undefined, `${screen} should close when host is blocked`)
      assert.equal(controller.pinned, false)
      assert.equal(controller.page.blocked, true)
      assert.equal(controller.page.running, false)
    }
  } finally {
    for (const handle of spawnedTimers) clearTimeout(handle)
    globalThis.setTimeout = origSetTimeout
    if (prevMenu) Object.defineProperty(globalThis, 'GM_registerMenuCommand', prevMenu)
    else delete (globalThis as Record<string, unknown>).GM_registerMenuCommand
    if (prevScript) Object.defineProperty(globalThis, '__OT_SCRIPT__', prevScript)
    if (prevVersion) Object.defineProperty(globalThis, '__OT_VERSION__', prevVersion)
    else delete (globalThis as Record<string, unknown>).__OT_VERSION__
    if (prevUpdate) Object.defineProperty(globalThis, '__OT_UPDATE__', prevUpdate)
    else delete (globalThis as Record<string, unknown>).__OT_UPDATE__
    if (prevChrome) Object.defineProperty(globalThis, 'chrome', prevChrome)
    else delete (globalThis as Record<string, unknown>).chrome
    await dom.restore()
    gm.restore()
  }
})
