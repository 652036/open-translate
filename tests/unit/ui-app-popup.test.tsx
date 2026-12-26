import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults } from '../../src/shared/settings'
import type { Config, PageState } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM } from './helpers/happy-dom'

function setupUIRPC(chromeEnv: ReturnType<typeof installChromeFake>, initial?: Partial<Config>) {
  let config: Config = {
    settings: defaults('en-US'),
    approved: true,
    configured: [],
    ...initial,
  }
  const calls: Array<{ type: string; data: unknown }> = []
  let failConfig = false

  chromeEnv.setRuntimeSendHandler((msg) => {
    const m = msg as { type: string; data: unknown }
    calls.push(m)
    if (m.type === 'config') {
      if (failConfig) return { ok: false, error: 'unavailable' }
      return { ok: true, value: structuredClone(config) }
    }
    if (m.type === 'save') {
      const { patch, approve } = m.data as { patch: Partial<Config['settings']>; approve?: boolean }
      config = {
        ...config,
        settings: { ...config.settings, ...patch },
        approved: approve ? true : config.approved,
      }
      return { ok: true, value: structuredClone(config) }
    }
    if (m.type === 'approve') {
      config = { ...config, approved: true }
      return { ok: true, value: true }
    }
    if (m.type === 'rule') {
      const rule = m.data as Config['settings']['rules'][number]
      config = {
        ...config,
        settings: {
          ...config.settings,
          rules: [rule, ...config.settings.rules.filter((r) => r.domain !== rule.domain)],
        },
      }
      return { ok: true, value: structuredClone(config) }
    }
    if (m.type === 'items') return { ok: true, value: [] }
    if (m.type === 'translate') return { ok: true, value: { text: '你好世界' } }
    return { ok: true, value: true }
  })

  return {
    calls,
    getConfig: () => config,
    setFailConfig: (v: boolean) => {
      failConfig = v
    },
  }
}

test('Provider, ErrorBoundary, and common UI controls render and handle state transitions', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = setupUIRPC(chromeEnv)
    const { Provider, ErrorBoundary, Toggle, Tabs, Pair, TextActions, Processing, useSession } =
      await import('../../src/ui/common')

    const container = document.createElement('div')
    document.body.append(container)

    try {
      // 1. Provider failure fallback
      rpcState.setFailConfig(true)
      render(
        <Provider>
          <div>Loaded</div>
        </Provider>,
        container,
      )
      await flush(30)
      assert.ok(container.querySelector('[role="alert"]'))
      render(null, container)
      await flush(10)

      // 2. Provider success + common controls + toast
      rpcState.setFailConfig(false)
      let toggledVal: boolean | undefined
      let selectedTab: string | undefined
      let pairChanged: [string, string] | undefined

      function Demo() {
        const { s, toast } = useSession()
        return (
          <div>
            <Toggle label="Enable" checked={false} onChange={(v) => (toggledVal = v)} />
            <Tabs
              label="Mode"
              value="dual"
              items={[
                ['dual', 'Bilingual'],
                ['only', 'Translation'],
              ]}
              onSelect={(v) => (selectedTab = v)}
            />
            <Pair
              source={s.source}
              target={s.target}
              detected="en"
              onChange={(src, dst) => (pairChanged = [src, dst])}
            />
            <TextActions original="Hello" result="你好" source="en" target="zh-CN" />
            <Processing provider="google" />
            <button id="toast-btn" onClick={() => toast('Done!')}>
              Toast
            </button>
          </div>
        )
      }

      render(
        <Provider>
          <Demo />
        </Provider>,
        container,
      )
      await flush(30)
      await flush(20)

      const sw = container.querySelector('[role="switch"]') as HTMLButtonElement
      assert.ok(sw)
      sw.click()
      assert.equal(toggledVal, true)

      const tabBtns = [...container.querySelectorAll('.tabs button')] as HTMLButtonElement[]
      tabBtns[1].click()
      assert.equal(selectedTab, 'only')

      const swapBtn = container.querySelector('.pair button') as HTMLButtonElement
      swapBtn.click()
      assert.ok(pairChanged)

      ;(container.querySelector('#toast-btn') as HTMLButtonElement).click()
      await flush(15)
      assert.equal(container.querySelector('[role="status"]')?.textContent?.includes('Done!'), true)

      render(null, container)
      await flush(10)

      // 3. ErrorBoundary catches render error and resets
      let shouldThrow = true
      let resetCalled = 0
      function Boom() {
        if (shouldThrow) throw new Error('render boom')
        return <div id="recovered">Recovered</div>
      }
      render(
        <ErrorBoundary
          onReset={() => {
            shouldThrow = false
            resetCalled++
          }}
        >
          <Boom />
        </ErrorBoundary>,
        container,
      )
      await flush(15)
      const alert = container.querySelector('[role="alert"]')
      assert.ok(alert)
      ;(alert.querySelector('button') as HTMLButtonElement).click()
      await flush(15)
      assert.equal(resetCalled, 1)
      assert.ok(container.querySelector('#recovered'))
    } finally {
      render(null, container)
      await flush(10)
    }
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('App navigates across workspace hashes, toggles mobile menu, and updates document title', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#text' })
  const chromeEnv = installChromeFake()
  try {
    setupUIRPC(chromeEnv)
    const { Provider } = await import('../../src/ui/common')
    const { App } = await import('../../src/ui/app')

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <App />
      </Provider>,
      container,
    )
    await flush(30)
    await flush(20)

    assert.ok(document.title.includes('Open Translate'))
    assert.equal(container.querySelector('a[aria-current="page"]')?.getAttribute('href'), '#text')

    // Toggle mobile drawer and close via scrim
    const navBtn = container.querySelector('.mobile-header button') as HTMLButtonElement
    navBtn.click()
    await flush()
    assert.ok(container.querySelector('.shell.mobile-open'))
    const scrim = container.querySelector('button.scrim') as HTMLButtonElement
    assert.ok(scrim)
    scrim.click()
    await flush()
    assert.equal(container.querySelector('.shell.mobile-open'), null)

    // Navigate through all pages via hashchange
    for (const hash of [
      '#documents',
      '#library',
      '#glossary',
      '#services',
      '#settings',
      '#sites',
      '#privacy',
      '#text',
    ]) {
      location.hash = hash
      window.dispatchEvent(new Event('hashchange'))
      await flush(15)
      assert.equal(container.querySelector('a[aria-current="page"]')?.getAttribute('href'), hash)
    }

    render(null, container)
    await flush(15)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Popup handles active tab state, translation toggle, site rules, captions, voice, PDF, and unavailable tabs', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/popup.html' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = setupUIRPC(chromeEnv, { approved: false })
    let pageState: PageState = {
      running: false,
      total: 10,
      done: 0,
      failed: 0,
      captions: false,
      voice: false,
      blocked: false,
      scope: 'article',
      detected: 'en',
      host: 'example.com',
    }
    chromeEnv.setTabs([{ id: 7, url: 'https://example.com/news', active: true }])
    chromeEnv.setTabSendHandler((_tabId, msg) => {
      const m = msg as { action: string }
      if (m.action === 'toggle') pageState = { ...pageState, running: !pageState.running, done: 5 }
      if (m.action === 'captions') pageState = { ...pageState, captions: !pageState.captions }
      if (m.action === 'voice') pageState = { ...pageState, voice: !pageState.voice }
      return structuredClone(pageState)
    })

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
    await flush(20)

    // Shows consent disclosure before approval
    assert.ok(container.querySelector('.fine'))

    // Click primary translate button -> approves provider and toggles page
    const primary = container.querySelector('button.primary.big') as HTMLButtonElement
    assert.equal(primary.disabled, false)
    primary.click()
    await flush(25)
    assert.equal(rpcState.getConfig().approved, true)
    assert.equal(pageState.running, true)

    // Mode tabs switch to 'only'
    const modeBtns = [...container.querySelectorAll('.mode-row button')] as HTMLButtonElement[]
    modeBtns[1].click()
    await flush(15)
    assert.equal(rpcState.getConfig().settings.mode, 'only')

    // Toggle site auto-translate, captions, and voice switches
    const switches = [...container.querySelectorAll('[role="switch"]')] as HTMLButtonElement[]
    assert.equal(switches.length, 3)
    switches[0].click()
    await flush(15)
    assert.ok(rpcState.calls.some((c) => c.type === 'rule'))

    switches[1].click()
    await flush(15)
    assert.equal(pageState.captions, true)

    switches[2].click()
    await flush(15)
    assert.equal(pageState.voice, true)
    assert.equal(dom.windowClosed, true)

    // Unmount and test PDF tab
    render(null, container)
    await flush(10)
    dom.setWindowClosed(false)
    chromeEnv.setTabs([{ id: 8, url: 'https://example.com/manual.pdf', active: true }])
    chromeEnv.setTabSendHandler(() => {
      throw new Error('no content script')
    })
    render(
      <Provider>
        <Popup />
      </Provider>,
      container,
    )
    await flush(30)
    await flush(20)
    const pdfBtn = container.querySelector('button.primary.big') as HTMLButtonElement
    assert.equal(pdfBtn.disabled, false)
    pdfBtn.click()
    await flush(20)
    assert.ok(rpcState.calls.some((c) => c.type === 'pdf'))

    // Unmount and test unavailable restricted tab
    render(null, container)
    await flush(10)
    chromeEnv.setTabs([{ id: 9, url: 'chrome://extensions', active: true }])
    render(
      <Provider>
        <Popup />
      </Provider>,
      container,
    )
    await flush(30)
    await flush(20)
    const unavailBtn = container.querySelector('button.primary.big') as HTMLButtonElement
    assert.equal(unavailBtn.disabled, true)
    render(null, container)
    await flush(10)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Popup opens native side panel with route handoff, falls back to tab, and honors workspaceTarget setting', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/popup.html' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = setupUIRPC(chromeEnv, { approved: true })
    chromeEnv.setTabs([{ id: 11, windowId: 3, url: 'https://example.com/article', active: true }])
    chromeEnv.enableSidePanel(true)

    const { Provider } = await import('../../src/ui/common')
    const { Popup } = await import('../../src/ui/popup')
    const { panelRouteKey } = await import('../../src/shared/panel')
    const container = document.createElement('div')
    document.body.append(container)

    render(
      <Provider>
        <Popup />
      </Provider>,
      container,
    )
    await flush(30)
    await flush(20)

    // Bottom launch button shows side panel label when supported and enabled
    const launchBtn = container.querySelector('button.open-app') as HTMLButtonElement
    assert.match(launchBtn.textContent ?? '', /Open side panel/)

    // Clicking Saved opens Chromium side panel for active window and publishes route
    const savedBtn = [...container.querySelectorAll('nav button')].find((b) =>
      b.textContent?.includes('Saved'),
    ) as HTMLButtonElement
    assert.ok(savedBtn)
    savedBtn.click()
    await flush(20)

    assert.deepEqual(chromeEnv.sidePanelOpens, [{ windowId: 3 }])
    const storedRoute = chromeEnv.sessionStore.get(panelRouteKey) as { page: string }
    assert.equal(storedRoute?.page, 'library')
    assert.equal(
      rpcState.calls.some((c) => c.type === 'open'),
      false,
    )
    assert.equal(dom.windowClosed, true)

    // If native side panel open fails, falls back to rpc('open') tab creation
    dom.setWindowClosed(false)
    chromeEnv.setSidePanelOpenError(new Error('gesture expired'))
    const textBtn = [...container.querySelectorAll('nav button')].find((b) =>
      b.textContent?.includes('Text'),
    ) as HTMLButtonElement
    textBtn.click()
    await flush(20)
    assert.ok(rpcState.calls.some((c) => c.type === 'open'))
    assert.equal(dom.windowClosed, true)

    // When workspaceTarget is 'tab', skips native side panel and opens tab directly
    render(null, container)
    await flush(10)
    chromeEnv.setSidePanelOpenError(null)
    chromeEnv.sidePanelOpens.length = 0
    rpcState.calls.length = 0
    dom.setWindowClosed(false)
    setupUIRPC(chromeEnv, {
      approved: true,
      settings: { ...defaults('en-US'), workspaceTarget: 'tab' },
    })
    render(
      <Provider>
        <Popup />
      </Provider>,
      container,
    )
    await flush(30)
    await flush(20)
    const tabLaunch = container.querySelector('button.open-app') as HTMLButtonElement
    assert.match(tabLaunch.textContent ?? '', /Open workspace/)
    tabLaunch.click()
    await flush(20)
    assert.equal(chromeEnv.sidePanelOpens.length, 0)
    assert.equal(dom.windowClosed, true)

    render(null, container)
    await flush(10)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('App in side panel routes in-place without losing state and pops out current route to full tab', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#text' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = setupUIRPC(chromeEnv)
    // Undefined current tab indicates native side panel / sidebar context
    chromeEnv.setCurrentTab(undefined)

    const { Provider } = await import('../../src/ui/common')
    const { App } = await import('../../src/ui/app')
    const { publishPanelRoute } = await import('../../src/shared/panel')

    const container = document.createElement('div')
    document.body.append(container)

    render(
      <Provider>
        <App />
      </Provider>,
      container,
    )
    await flush(30)
    await flush(20)

    // Enter text in TextPage to verify state is preserved across route switches
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    assert.ok(textarea)
    textarea.value = 'Unsaved draft in side panel'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await flush(15)

    // Pop-out button is present in compact header when inside side panel
    const popOutBtn = container.querySelector(
      '.mobile-header button[title="Open in full tab"]',
    ) as HTMLButtonElement
    assert.ok(popOutBtn)

    // Publishing a route switches view in-place without unmounting TextPage
    await publishPanelRoute('library')
    await flush(20)
    assert.equal(container.querySelector('a[aria-current="page"]')?.getAttribute('href'), '#library')

    // Click pop-out button -> opens current route (#library) in a full tab
    popOutBtn.click()
    await flush(20)
    const openCall = rpcState.calls.find((c) => c.type === 'open')
    assert.deepEqual(openCall?.data, { page: 'library', query: undefined })

    // Switch back to Text -> draft text is still preserved
    await publishPanelRoute('text')
    await flush(20)
    assert.equal(container.querySelector('a[aria-current="page"]')?.getAttribute('href'), '#text')
    assert.equal(
      (container.querySelector('textarea') as HTMLTextAreaElement).value,
      'Unsaved draft in side panel',
    )

    render(null, container)
    await flush(10)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})
