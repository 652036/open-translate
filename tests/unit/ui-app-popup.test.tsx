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

test('Popup renders style, conditional AI tone, configure-service button, and per-site style override', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/popup.html' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = setupUIRPC(chromeEnv, {
      approved: true,
      configured: ['openai'],
      settings: {
        ...defaults('en-US'),
        provider: 'google',
        style: 'line',
        tone: 'natural',
      },
    })
    const pageState: PageState = {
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
    chromeEnv.setTabs([{ id: 7, url: 'https://example.com/article', active: true }])
    chromeEnv.setTabSendHandler(() => structuredClone(pageState))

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

    // Non-LLM provider (google): style selector present with 5 options, tone selector hidden
    const styleSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Translation style"]',
    )
    assert.ok(styleSelect)
    assert.equal(styleSelect.options.length, 5)
    assert.equal(styleSelect.value, 'line')
    assert.equal(container.querySelector('select[aria-label="Tone"]'), null)

    // Changing style saves globally when no site rule override exists
    styleSelect.value = 'underline'
    styleSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(rpcState.getConfig().settings.style, 'underline')

    // Configure-service button opens app.html#services?engine=google and closes popup
    const configBtn = container.querySelector<HTMLButtonElement>('button.configure-service')
    assert.ok(configBtn)
    configBtn.click()
    await flush(15)
    assert.equal(
      chromeEnv.createdTabs.at(-1)?.url,
      'chrome-extension://test-extension-id/app.html#services?engine=google',
    )
    assert.equal(dom.windowClosed, true)

    // Switch to LLM provider (openai): tone selector appears and saves tone; configure button targets openai
    dom.setWindowClosed(false)
    const providerSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Translation service"]',
    )
    assert.ok(providerSelect)
    providerSelect.value = 'openai'
    providerSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(20)

    const toneSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Tone"]')
    assert.ok(toneSelect)
    assert.equal(toneSelect.options.length, 4)
    assert.equal(toneSelect.value, 'natural')
    toneSelect.value = 'concise'
    toneSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(rpcState.getConfig().settings.tone, 'concise')

    configBtn.click()
    await flush(15)
    assert.equal(
      chromeEnv.createdTabs.at(-1)?.url,
      'chrome-extension://test-extension-id/app.html#services?engine=openai',
    )
    assert.equal(dom.windowClosed, true)

    // Per-site style override: displays rule.style and updates rule.style without changing global style
    render(null, container)
    await chrome.runtime.sendMessage({
      type: 'save',
      data: {
        patch: {
          rules: [{ domain: 'example.com', action: 'manual', style: 'blur' }],
        },
      },
    })
    render(
      <Provider>
        <Popup />
      </Provider>,
      container,
    )
    await flush(30)
    const ruleStyleSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Translation style"]',
    )!
    assert.equal(ruleStyleSelect.value, 'blur')
    ruleStyleSelect.value = 'tint'
    ruleStyleSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(rpcState.getConfig().settings.style, 'underline')
    assert.equal(
      rpcState.getConfig().settings.rules.find((r) => r.domain === 'example.com')?.style,
      'tint',
    )

    render(null, container)
    await flush(10)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Language renders Recent and All languages optgroups in both en and zh locales and records recent choices', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/popup.html' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = setupUIRPC(chromeEnv, {
      settings: {
        ...defaults('en-US'),
        locale: 'en',
        source: 'auto',
        target: 'en',
        recentLanguages: [],
      },
    })
    const { Provider, Pair, useSession } = await import('../../src/ui/common')
    function Harness() {
      const { s, save } = useSession()
      return (
        <Pair
          source={s.source}
          target={s.target}
          onChange={(source, target) => void save({ source, target })}
        />
      )
    }

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <Harness />
      </Provider>,
      container,
    )
    await flush(25)

    const sourceSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Source language"]',
    )!
    const targetSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Target language"]',
    )!

    // Initially only the All languages optgroup is rendered when recentLanguages is empty
    assert.equal(targetSelect.querySelectorAll('optgroup').length, 1)
    assert.equal(targetSelect.querySelector('optgroup')?.getAttribute('label'), 'All languages')

    // Pick 7 distinct languages -> recentLanguages keeps 6 most recent in order
    for (const code of ['ja', 'fr', 'de', 'es', 'ko', 'zh-CN', 'it']) {
      targetSelect.value = code
      targetSelect.dispatchEvent(new Event('change', { bubbles: true }))
      await flush(15)
    }
    assert.deepEqual(rpcState.getConfig().settings.recentLanguages, [
      'it',
      'zh-CN',
      'ko',
      'es',
      'de',
      'fr',
    ])

    // Selecting 'auto' on source does not pollute recentLanguages
    sourceSelect.value = 'auto'
    sourceSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(rpcState.getConfig().settings.recentLanguages.includes('auto' as never), false)

    // English locale optgroup labels
    const enGroups = [...targetSelect.querySelectorAll('optgroup')]
    assert.equal(enGroups.length, 2)
    assert.equal(enGroups[0].getAttribute('label'), 'Recent')
    assert.equal(enGroups[0].querySelectorAll('option').length, 6)
    assert.equal(enGroups[1].getAttribute('label'), 'All languages')
    assert.equal(enGroups[1].querySelectorAll('option').length, 60)

    // Chinese locale optgroup labels
    render(null, container)
    await chrome.runtime.sendMessage({ type: 'save', data: { patch: { locale: 'zh' } } })
    render(
      <Provider>
        <Harness />
      </Provider>,
      container,
    )
    await flush(25)
    const zhGroups = [...container.querySelectorAll('select[aria-label="目标语言"] optgroup')]
    assert.equal(zhGroups.length, 2)
    assert.equal(zhGroups[0].getAttribute('label'), '最近使用')
    assert.equal(zhGroups[1].getAttribute('label'), '全部语言')

    render(null, container)
    await flush(10)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})
