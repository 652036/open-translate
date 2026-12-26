import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults } from '../../src/shared/settings'
import type { Config, PageState } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

function mountRPC(chromeEnv: ReturnType<typeof installChromeFake>, initial?: Partial<Config>) {
  let config: Config = {
    settings: defaults('en-US'),
    approved: true,
    configured: [],
    ...initial,
  }
  chromeEnv.setRuntimeSendHandler((msg) => {
    const m = msg as { type: string; data: unknown }
    if (m.type === 'config') return { ok: true, value: structuredClone(config) }
    if (m.type === 'commands') return { ok: true, value: {} }
    if (m.type === 'save') {
      const { patch } = m.data as { patch: Partial<Config['settings']> }
      config = { ...config, settings: { ...config.settings, ...patch } }
      return { ok: true, value: structuredClone(config) }
    }
    return { ok: true, value: true }
  })
  return { getConfig: () => config }
}

test('Popup syncs live toggle command binding and omits kbd when unbound', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/popup.html' })
  const chromeEnv = installChromeFake()
  try {
    mountRPC(chromeEnv)
    chromeEnv.setTabs([{ id: 1, url: 'https://example.com/article', active: true, windowId: 1 }])
    chromeEnv.setTabSendHandler((): PageState => ({
      running: false,
      total: 0,
      done: 0,
      failed: 0,
      captions: false,
      blocked: false,
      scope: 'article',
      host: 'example.com',
    }))
    chromeEnv.setCommands([{ name: 'toggle', shortcut: 'Ctrl+Shift+T', description: 'Toggle' }])

    const { Provider } = await import('../../src/ui/common')
    const { Popup } = await import('../../src/ui/popup')
    const container = document.createElement('div')
    document.body.append(container)

    render(
      <Provider>
        <Popup />
      </Provider>,
      container,
    )
    await flush(30)
    await flush(30)
    assert.equal(container.querySelector('button.primary.big kbd')?.textContent, 'Ctrl Shift T')

    // Clearing the toggle command removes the <kbd> badge on focus refresh.
    chromeEnv.setCommands([{ name: 'toggle', shortcut: '', description: 'Toggle' }])
    window.dispatchEvent(new Event('focus'))
    await flush(30)
    assert.equal(container.querySelector('button.primary.big kbd'), null)

    render(null, container)
    await flush(20)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Extension SettingsPage lists all 7 commands with live bindings and launches Chromium/Firefox shortcut settings', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#settings' })
  const chromeEnv = installChromeFake()
  const prevBrowser = Object.getOwnPropertyDescriptor(globalThis, 'browser')
  try {
    mountRPC(chromeEnv)
    chromeEnv.setCommands([
      { name: 'toggle', shortcut: 'Alt+A', description: 'Toggle' },
      { name: 'full', shortcut: 'Alt+W', description: 'Full' },
      { name: 'selection', shortcut: 'Alt+Q', description: 'Selection' },
      { name: 'input', shortcut: 'Alt+I', description: 'Input' },
      { name: 'captions', shortcut: 'Alt+C', description: 'Captions' },
      { name: 'screenshot', shortcut: '', description: 'Screenshot' },
      { name: 'mode', shortcut: '', description: 'Mode' },
    ])

    const { Provider } = await import('../../src/ui/common')
    const { SettingsPage } = await import('../../src/ui/preferences')
    const container = document.createElement('div')
    document.body.append(container)

    render(
      <Provider>
        <SettingsPage userscript={false} />
      </Provider>,
      container,
    )
    await flush(30)
    await flush(30)

    const card = container.querySelector('.shortcuts')!
    const rows = [...card.querySelectorAll('.row')]
    assert.equal(rows.length, 7)
    assert.ok(card.textContent?.includes('Toggle bilingual captions'))
    assert.ok(card.textContent?.includes('Translate screenshot'))
    assert.ok(card.textContent?.includes('Toggle bilingual / translation-only'))
    assert.ok(card.textContent?.includes('Not set'))

    // Chromium shortcut settings launcher opens chrome://extensions/shortcuts.
    const launchBtn = [...card.querySelectorAll('button')].find((b) =>
      /Manage browser shortcuts/i.test(b.textContent ?? ''),
    )
    assert.ok(launchBtn)
    launchBtn.click()
    await flush(15)
    assert.equal(chromeEnv.createdTabs.at(-1)?.url, 'chrome://extensions/shortcuts')

    // Firefox browser.commands.openShortcutSettings() takes precedence when available.
    let firefoxOpened = 0
    Object.defineProperty(globalThis, 'browser', {
      value: {
        commands: {
          async openShortcutSettings() {
            firefoxOpened++
          },
        },
      },
      configurable: true,
      writable: true,
    })
    launchBtn.click()
    await flush(15)
    assert.equal(firefoxOpened, 1)

    render(null, container)
    await flush(10)
  } finally {
    if (prevBrowser) Object.defineProperty(globalThis, 'browser', prevBrowser)
    else delete (globalThis as Record<string, unknown>).browser
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Userscript SettingsPage supports recording, rejecting invalid/reserved keys, clearing, resetting, and global/per-site disable', async () => {
  const dom = installHappyDOM({ url: 'https://example.org/article' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = mountRPC(chromeEnv)
    const { Provider } = await import('../../src/ui/common')
    const { SettingsPage } = await import('../../src/ui/preferences')
    const container = document.createElement('div')
    document.body.append(container)

    render(
      <Provider>
        <SettingsPage userscript={true} />
      </Provider>,
      container,
    )
    await flush(30)
    await flush(30)

    const card = container.querySelector('.shortcuts')!
    // 2 toggles (global + current site) + 7 actions = 9 rows
    const rows = [...card.querySelectorAll('.row')]
    assert.equal(rows.length, 9)

    // Record custom shortcut for captions (5th action row -> index 6)
    const captionsRow = rows[6]
    const rebindBtn = captionsRow.querySelector('button') as HTMLButtonElement
    rebindBtn.click()
    await flush(15)
    assert.ok(captionsRow.textContent?.includes('Press shortcut'))

    // Unmodified key is rejected
    window.dispatchEvent(
      trustedEvent(new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', bubbles: true })),
    )
    await flush(15)
    assert.equal(rpcState.getConfig().settings.shortcuts.bindings.captions, undefined)

    // Browser-reserved Ctrl+T is rejected
    window.dispatchEvent(
      trustedEvent(
        new KeyboardEvent('keydown', { key: 't', code: 'KeyT', ctrlKey: true, bubbles: true }),
      ),
    )
    await flush(15)
    assert.equal(rpcState.getConfig().settings.shortcuts.bindings.captions, undefined)

    // Valid Alt+C is accepted and saved
    window.dispatchEvent(
      trustedEvent(
        new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', altKey: true, bubbles: true }),
      ),
    )
    await flush(20)
    assert.equal(rpcState.getConfig().settings.shortcuts.bindings.captions, 'Alt+C')

    // Clear the captions binding
    const clearBtn = captionsRow.querySelector(
      'button[aria-label="Clear shortcut"]',
    ) as HTMLButtonElement
    assert.ok(clearBtn)
    clearBtn.click()
    await flush(20)
    assert.equal(rpcState.getConfig().settings.shortcuts.bindings.captions, '')

    // Toggle global shortcuts off
    const globalSwitch = rows[0].querySelector('[role="switch"]') as HTMLButtonElement
    globalSwitch.click()
    await flush(20)
    assert.equal(rpcState.getConfig().settings.shortcuts.enabled, false)

    // Toggle per-site disable on
    const siteSwitch = rows[1].querySelector('[role="switch"]') as HTMLButtonElement
    siteSwitch.click()
    await flush(20)
    assert.equal(
      rpcState.getConfig().settings.rules.find((r) => r.domain === 'example.org')?.disableShortcuts,
      true,
    )

    // Reset defaults restores enabled=true and clears custom bindings
    const resetBtn = [...card.querySelectorAll('button')].find((b) =>
      /Reset defaults/i.test(b.textContent ?? ''),
    )
    assert.ok(resetBtn)
    resetBtn.click()
    await flush(20)
    assert.deepEqual(rpcState.getConfig().settings.shortcuts, { enabled: true, bindings: {} })

    render(null, container)
    await flush(10)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Overlay tooltip and page noText toast reflect live browser commands or omit when unbound', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/empty' })
  const chromeEnv = installChromeFake()
  try {
    let currentCommands: Record<string, string> = { toggle: 'Ctrl+Shift+A', full: 'Ctrl+Shift+W' }
    let config: Config = {
      settings: { ...defaults('en-US'), floating: true },
      approved: true,
      configured: [],
    }
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string }
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      if (m.type === 'commands') return { ok: true, value: structuredClone(currentCommands) }
      return { ok: true, value: true }
    })

    document.body.innerHTML = '<main></main>'
    const { mountPage } = await import('../../src/content/page')
    const action = await mountPage()
    assert.ok(action)
    await flush(20)

    const host = document.querySelector('[data-open-translate="controls"]') as HTMLElement | null
    assert.ok(host)
    const shadowRoot = dom.closedRoots.get(host)
    assert.ok(shadowRoot)

    // Floating button title reflects live toggle binding
    const floatBtn = () => shadowRoot.querySelector('button.float') as HTMLButtonElement | null
    assert.equal(floatBtn()?.title, 'Translate page · Ctrl+Shift+A')

    // Trigger toggle on empty page -> noText toast mentions live full binding
    await action('toggle')
    await flush(20)
    assert.ok(shadowRoot.querySelector('.toast')?.textContent?.includes('Ctrl+Shift+W'))

    // Clear both bindings -> floating button omits suffix and noText toast omits key hint
    await action('stop')
    currentCommands = {}
    await action('settings')
    await flush(20)
    assert.equal(floatBtn()?.title, 'Translate page')

    await action('toggle')
    await flush(20)
    const toastText = shadowRoot.querySelector('.toast')?.textContent ?? ''
    assert.ok(toastText.includes('switch to full-page translation'))
    assert.ok(!toastText.includes('Alt+W'))

    // Mode action updates display mode and shows toast
    config = { ...config, settings: { ...config.settings, mode: 'only' } }
    await action('mode')
    await flush(15)
    assert.ok(shadowRoot.querySelector('.toast')?.textContent?.includes('translation-only'))
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})
