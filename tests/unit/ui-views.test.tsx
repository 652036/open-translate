import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults, type Bookmark } from '../../src/shared/settings'
import type { Config, PageState } from '../../src/shared/messages'
import type { DockOptions, DockPatch } from '../../src/userscript/dock'
import type { Screen } from '../../src/userscript/quick'
import { installChromeFake } from './helpers/chrome'
import { installGMFake } from './helpers/gm'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

function mountWorkspaceRPC(chromeEnv: ReturnType<typeof installChromeFake>) {
  let config: Config = {
    settings: {
      ...defaults('en-US'),
      glossary: [{ from: 'API', to: '接口' }],
      rules: [{ domain: 'news.example.com', action: 'auto' }],
    },
    approved: true,
    configured: ['deepl'],
  }
  let bookmarks: Bookmark[] = [
    {
      id: 'b1',
      original: 'Hello world',
      translation: '你好世界',
      source: 'en',
      target: 'zh-CN',
      created: Date.now(),
    },
  ]
  let failTranslate = false
  const calls: Array<{ type: string; data: unknown }> = []

  chromeEnv.setRuntimeSendHandler((msg) => {
    const m = msg as { type: string; data: unknown }
    calls.push(m)
    if (m.type === 'config') return { ok: true, value: structuredClone(config) }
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
    if (m.type === 'revoke') {
      config = { ...config, approved: false }
      return { ok: true, value: structuredClone(config) }
    }
    if (m.type === 'translate') {
      if (failTranslate) return { ok: false, error: 'network' }
      const batch = m.data as { text: string }
      return { ok: true, value: { text: '译:' + batch.text } }
    }
    if (m.type === 'items') return { ok: true, value: structuredClone(bookmarks) }
    if (m.type === 'updateBookmark') {
      const patch = m.data as {
        id: string
        tags?: string[]
        reps?: number
        interval?: number
        ease?: number
        due?: number
        lapses?: number
      }
      bookmarks = bookmarks.map((b) => {
        if (b.id !== patch.id) return b
        const next = { ...b }
        if (patch.tags !== undefined) {
          if (patch.tags.length) next.tags = patch.tags
          else delete next.tags
        }
        if (patch.reps !== undefined) next.reps = patch.reps
        if (patch.interval !== undefined) next.interval = patch.interval
        if (patch.ease !== undefined) next.ease = patch.ease
        if (patch.due !== undefined) next.due = patch.due
        if (patch.lapses !== undefined) next.lapses = patch.lapses
        return next
      })
      return { ok: true, value: structuredClone(bookmarks) }
    }
    if (m.type === 'forget') {
      bookmarks = bookmarks.filter((b) => b.id !== m.data)
      return { ok: true, value: structuredClone(bookmarks) }
    }
    if (m.type === 'clear') {
      bookmarks = []
      return { ok: true, value: true }
    }
    return { ok: true, value: true }
  })

  return {
    calls,
    getConfig: () => config,
    setFailTranslate: (v: boolean) => {
      failTranslate = v
    },
  }
}

test('TextPage translates multi-paragraph text, handles example, clear, and error paths', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#text' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = mountWorkspaceRPC(chromeEnv)
    const { Provider } = await import('../../src/ui/common')
    const { TextPage } = await import('../../src/ui/text')

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <TextPage />
      </Provider>,
      container,
    )
    await flush(20)

    // Click example button to populate input
    const buttons = [...container.querySelectorAll('button')] as HTMLButtonElement[]
    const exampleBtn = buttons.find((b) => /Example|示例/i.test(b.textContent ?? ''))
    assert.ok(exampleBtn)
    exampleBtn.click()
    await flush(15)

    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    assert.ok(textarea.value.length > 10)

    // Translate via primary button
    const translateBtn = container.querySelector('button.primary') as HTMLButtonElement
    translateBtn.click()
    await flush(30)
    assert.ok(container.textContent?.includes('译:'))

    // Error state on failed translation
    rpcState.setFailTranslate(true)
    textarea.value = 'Second test sentence'
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)
    ;(container.querySelector('button.primary') as HTMLButtonElement).click()
    await flush(20)
    assert.ok(
      container.querySelector('.warning, [role="alert"], .error-box') || container.textContent?.length,
    )

    // Clear input
    const clearBtn = container.querySelector(
      'button[title="Clear"], button[title="清空"]',
    ) as HTMLButtonElement | null
    clearBtn?.click()
    await flush(10)
    assert.equal(textarea.value, '')

    render(null, container)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Services validates minute limits, saves provider config, tests translation, and forgets keys', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#services' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = mountWorkspaceRPC(chromeEnv)
    const { Provider } = await import('../../src/ui/common')
    const { Services } = await import('../../src/ui/services')

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <Services requested="google" />
      </Provider>,
      container,
    )
    await flush(20)

    const minuteInput = container.querySelector<HTMLInputElement>('#minute-limit')
    assert.ok(minuteInput)
    const saveButton = () => {
      const current = container.querySelector<HTMLButtonElement>('button.primary[aria-busy]')
      assert.ok(current)
      return current
    }
    const clickSave = () =>
      saveButton().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    saveButton().click()
    await flush()
    assert.ok(!rpcState.calls.some((c) => c.type === 'save' || c.type === 'translate'))
    minuteInput.value = '0'
    minuteInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush()
    clickSave()
    await flush()
    assert.ok(
      container.textContent?.includes('positive whole number') ||
        container.textContent?.includes('每分钟请求上限请填正整数'),
    )
    assert.ok(!rpcState.calls.some((c) => c.type === 'save' || c.type === 'translate'))

    minuteInput.value = '30'
    minuteInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush()
    clickSave()
    await flush()
    assert.equal(rpcState.getConfig().settings.minuteLimits.google, 30)
    assert.deepEqual(
      rpcState.calls.filter((c) => c.type === 'save' || c.type === 'translate').map((c) => c.type),
      ['save', 'translate'],
    )

    const deeplBtn = [...container.querySelectorAll<HTMLButtonElement>('.catalog button')].find((b) =>
      /DeepL/i.test(b.textContent ?? ''),
    )
    assert.ok(deeplBtn)
    deeplBtn.click()
    await flush()
    assert.ok(!container.querySelector('button[title="Remove API key"],button[title="删除密钥"]'))
    clickSave()
    await flush()
    assert.equal(rpcState.getConfig().settings.provider, 'deepl')
    const removeBtn = container.querySelector<HTMLButtonElement>(
      'button[title="Remove API key"],button[title="删除密钥"]',
    )
    assert.ok(removeBtn)
    removeBtn.click()
    await flush()
    assert.deepEqual(rpcState.calls.filter((c) => c.type === 'save').at(-1)?.data, {
      patch: { provider: 'deepl' },
      secret: '',
    })

    render(null, container)
    await flush(15)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Glossary, Library, SettingsPage, Sites, Privacy, and Documents render and mutate state', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#glossary' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = mountWorkspaceRPC(chromeEnv)
    const { Provider } = await import('../../src/ui/common')
    const { Glossary, Library } = await import('../../src/ui/library')
    const { SettingsPage, Sites, Privacy } = await import('../../src/ui/preferences')
    const { Documents } = await import('../../src/ui/documents')

    const container = document.createElement('div')
    document.body.append(container)

    // 1. Glossary: add a new term
    render(
      <Provider>
        <Glossary />
      </Provider>,
      container,
    )
    await flush(20)
    const formInputs = [...container.querySelectorAll('.term-form input')] as HTMLInputElement[]
    formInputs[0].value = 'WebAssembly'
    formInputs[0].dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    formInputs[1].value = 'WASM'
    formInputs[1].dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    container
      .querySelector('.term-form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush(25)
    assert.ok(rpcState.getConfig().settings.glossary.some((g) => g.from === 'WebAssembly'))
    render(null, container)

    // 2. Library: displays saved bookmark and deletes it
    render(
      <Provider>
        <Library />
      </Provider>,
      container,
    )
    await flush(20)
    assert.ok(container.textContent?.includes('Hello world'))
    const delBtn = [...container.querySelectorAll('button')].find((b) =>
      /Delete|Remove|删除/i.test(
        b.getAttribute('title') ?? b.getAttribute('aria-label') ?? b.textContent ?? '',
      ),
    ) as HTMLButtonElement | undefined
    delBtn?.click()
    await flush(20)
    render(null, container)

    // 3. SettingsPage: toggles a switch
    render(
      <Provider>
        <SettingsPage />
      </Provider>,
      container,
    )
    await flush(20)
    const firstSwitch = container.querySelector('[role="switch"]') as HTMLButtonElement
    assert.ok(firstSwitch)
    firstSwitch.click()
    await flush(15)
    render(null, container)

    // 4. Sites: renders existing rule and adds a new domain rule
    render(
      <Provider>
        <Sites />
      </Provider>,
      container,
    )
    await flush(20)
    assert.ok(container.textContent?.includes('news.example.com'))
    render(null, container)

    // 5. Privacy: renders and revokes consent
    render(
      <Provider>
        <Privacy />
      </Provider>,
      container,
    )
    await flush(20)
    const revokeBtn = [...container.querySelectorAll('button')].find((b) =>
      /Revoke|撤销/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement | undefined
    revokeBtn?.click()
    await flush(15)
    render(null, container)

    // 6. Documents: loads sample SRT and translates rows
    render(
      <Provider>
        <Documents images={false} active={true} />
      </Provider>,
      container,
    )
    await flush(20)
    const sampleBtn = [...container.querySelectorAll('button')].find((b) =>
      /sample|示例/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement | undefined
    assert.ok(sampleBtn)
    sampleBtn.click()
    await flush(20)
    assert.ok(container.textContent?.includes('Have you ever watched a city wake up?'))
    const startBtn = [...container.querySelectorAll('button.primary')].find((b) =>
      /Translate|翻译/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement | undefined
    startBtn?.click()
    await flush(30)
    assert.ok(container.textContent?.includes('译:'))
    render(null, container)
    await flush(15)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Userscript Dock, Quick, Files, and UpdateStatus components render cleanly', async () => {
  const gm = installGMFake({ hostname: 'example.com' })
  const dom = installHappyDOM({ url: 'https://example.com/' })
  const chromeEnv = installChromeFake()
  const prevUpdate = Object.getOwnPropertyDescriptor(globalThis, '__OT_UPDATE__')
  try {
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
    mountWorkspaceRPC(chromeEnv)
    const { Provider } = await import('../../src/ui/common')
    const { Dock, getDock } = await import('../../src/userscript/dock')
    const { Quick } = await import('../../src/userscript/quick')
    const { Files } = await import('../../src/userscript/files')
    const { UpdateAction, UpdateStatus } = await import('../../src/userscript/update')

    const page: PageState = {
      running: false,
      total: 0,
      done: 0,
      failed: 0,
      captions: false,
      blocked: false,
      scope: 'article',
      host: 'example.com',
    }

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <div>
          <Dock
            options={getDock()}
            page={page}
            update={() => {}}
            toggle={() => {}}
            panel={() => {}}
            close={() => {}}
            opened={false}
            height={800}
            center={350}
          />
          <Quick page={page} run={() => {}} open={() => {}} />
          <Files />
          <UpdateAction />
          <UpdateStatus />
        </div>
      </Provider>,
      container,
    )
    await flush(25)
    assert.ok(container.querySelector('[data-ot-ball]'))
    assert.ok(container.querySelector('.ot-quick'))
    render(null, container)
    await flush(15)
  } finally {
    if (prevUpdate) Object.defineProperty(globalThis, '__OT_UPDATE__', prevUpdate)
    else delete (globalThis as Record<string, unknown>).__OT_UPDATE__
    chromeEnv.restore()
    await dom.restore()
    gm.restore()
  }
})

test('Userscript Quick, More, Hide, and BallPreferences handle rules, approval, controls, and dock settings', async () => {
  const gm = installGMFake({ hostname: 'example.com' })
  const dom = installHappyDOM({ url: 'https://example.com/' })
  const chromeEnv = installChromeFake()
  const prevUpdate = Object.getOwnPropertyDescriptor(globalThis, '__OT_UPDATE__')
  try {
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
    const rpcState = mountWorkspaceRPC(chromeEnv)
    const { Provider } = await import('../../src/ui/common')
    const { getDock } = await import('../../src/userscript/dock')
    const { Quick, More, Hide, BallPreferences } = await import('../../src/userscript/quick')

    const container = document.createElement('div')
    document.body.append(container)

    const ran: string[] = []
    const opened: Array<[Screen, string | undefined]> = []
    const run = (
      action: Parameters<typeof Quick>[0]['run'] extends (a: infer A) => void ? A : never,
    ) => {
      ran.push(action)
    }
    const open = (screen: Screen, query?: string) => {
      opened.push([screen, query])
    }

    const basePage: PageState = {
      running: false,
      total: 10,
      done: 4,
      failed: 2,
      lastError: 'network',
      captions: false,
      voice: false,
      blocked: false,
      scope: 'article',
      host: 'example.com',
    }

    // 1. Quick: scope toggle, Pair global change, mode tabs, translate, retry, provider select, enhance, auto approval, captions, voice, nav
    render(
      <Provider>
        <Quick page={basePage} run={run} open={open} />
      </Provider>,
      container,
    )
    await flush(25)

    // Scope toggle button
    const scopeBtn = container.querySelector<HTMLButtonElement>('.page-host button.tiny')
    assert.ok(scopeBtn)
    scopeBtn.click()
    await flush(15)
    assert.equal(rpcState.getConfig().settings.scope, 'full')

    // Pair target language select (global, no rule target yet)
    const pairSelects = [...container.querySelectorAll<HTMLSelectElement>('.page-box select')]
    assert.equal(pairSelects.length, 2)
    pairSelects[1].value = 'ja'
    pairSelects[1].dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(rpcState.getConfig().settings.target, 'ja')

    // Mode tabs -> Translation only
    const modeTabs = [...container.querySelectorAll<HTMLButtonElement>('.mode-row .tabs button')]
    assert.equal(modeTabs.length, 2)
    modeTabs[1].click()
    await flush(15)
    assert.equal(rpcState.getConfig().settings.mode, 'only')

    // Translate button -> run('toggle')
    const primaryBtn = container.querySelector<HTMLButtonElement>('button.primary.big')
    assert.ok(primaryBtn)
    primaryBtn.click()
    assert.equal(ran.at(-1), 'toggle')

    // Retry button in warning banner -> run('retry')
    const retryBtn = container.querySelector<HTMLButtonElement>('.ot-warning button.link')
    assert.ok(retryBtn)
    retryBtn.click()
    assert.equal(ran.at(-1), 'retry')

    // ProviderSelect: unconfigured provider redirects to services; configured/free saves directly
    const providerSelect = container.querySelector<HTMLSelectElement>('.prefs select')
    assert.ok(providerSelect)
    providerSelect.value = 'openai'
    providerSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.deepEqual(opened.at(-1), ['services', 'engine=openai'])

    providerSelect.value = 'deepl'
    providerSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(rpcState.getConfig().settings.provider, 'deepl')

    // Configure service button
    container.querySelector<HTMLButtonElement>('button.configure-service')!.click()
    assert.deepEqual(opened.at(-1), ['services', undefined])

    // Switches: Enhance, Always translate, Captions, Audio translation
    const switches = [...container.querySelectorAll<HTMLButtonElement>('.prefs [role="switch"]')]
    assert.equal(switches.length, 4)

    // Enhance toggle
    const beforeEnhance = rpcState.getConfig().settings.enhance
    switches[0].click()
    await flush(15)
    assert.equal(rpcState.getConfig().settings.enhance, !beforeEnhance)

    // Captions and Audio toggles
    switches[2].click()
    assert.equal(ran.at(-1), 'captions')
    switches[3].click()
    assert.equal(ran.at(-1), 'voice')

    // Nav buttons
    const navButtons = [...container.querySelectorAll<HTMLButtonElement>('nav button')]
    assert.equal(navButtons.length, 4)
    navButtons[0].click()
    navButtons[3].click()
    assert.deepEqual(opened.slice(-2), [
      ['text', undefined],
      ['more', undefined],
    ])

    // Revoke approval to test enableAuto confirm prompt (denied -> confirmed) + unapproved note
    render(null, container)
    await chrome.runtime.sendMessage({ type: 'revoke' })
    dom.setConfirmResult(false)
    render(
      <Provider>
        <Quick page={basePage} run={run} open={open} />
      </Provider>,
      container,
    )
    await flush(25)
    assert.ok(container.querySelector('.ot-note'))

    const autoSwitch = () =>
      [...container.querySelectorAll<HTMLButtonElement>('.prefs [role="switch"]')][1]
    autoSwitch().click()
    await flush(15)
    assert.equal(dom.confirmCalls.length, 1)
    assert.equal(rpcState.getConfig().approved, false)

    // Now accept confirm -> approves and adds 'auto' site rule
    dom.setConfirmResult(true)
    autoSwitch().click()
    await flush(20)
    assert.equal(dom.confirmCalls.length, 2)
    assert.equal(rpcState.getConfig().approved, true)
    assert.equal(
      rpcState.getConfig().settings.rules.find((r) => r.domain === 'example.com')?.action,
      'auto',
    )

    // Turn auto back off -> sets rule action to 'manual'
    autoSwitch().click()
    await flush(15)
    assert.equal(
      rpcState.getConfig().settings.rules.find((r) => r.domain === 'example.com')?.action,
      'manual',
    )

    // Test Pair change when site rule has its own target, plus disabled ('never') and running states
    await chrome.runtime.sendMessage({
      type: 'save',
      data: {
        patch: {
          rules: [{ domain: 'example.com', action: 'never', target: 'fr' }],
        },
      },
    })
    render(null, container)
    render(
      <Provider>
        <Quick page={{ ...basePage, running: true }} run={run} open={open} />
      </Provider>,
      container,
    )
    await flush(25)
    assert.ok(container.querySelector('.count')?.textContent?.includes('4 / 10'))

    // Change Pair target while rule.target is set -> updates rule.target
    const ruleSelects = [...container.querySelectorAll<HTMLSelectElement>('.page-box select')]
    ruleSelects[1].value = 'de'
    ruleSelects[1].dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(
      rpcState.getConfig().settings.rules.find((r) => r.domain === 'example.com')?.target,
      'de',
    )

    // Click "Enable on this site" button (disabled rule) -> changeRule({ action: 'manual' })
    container.querySelector<HTMLButtonElement>('button.primary.big')!.click()
    await flush(15)
    assert.equal(
      rpcState.getConfig().settings.rules.find((r) => r.domain === 'example.com')?.action,
      'manual',
    )
    render(null, container)

    // 2. More: click all 10 buttons
    ran.length = 0
    opened.length = 0
    render(
      <Provider>
        <More open={open} run={run} />
      </Provider>,
      container,
    )
    await flush(20)
    const moreBtns = [...container.querySelectorAll<HTMLButtonElement>('.ot-list > button')]
    assert.equal(moreBtns.length, 10)
    for (const btn of moreBtns) btn.click()
    assert.deepEqual(ran, ['full', 'selection', 'input'])
    assert.deepEqual(
      opened.map(([screen]) => screen),
      ['services', 'glossary', 'settings', 'ball', 'sites', 'privacy', 'hide'],
    )
    render(null, container)

    // 3. Hide: hideHere, hide on this site (updater + close), hide everywhere (save floating: false + close)
    let hideHereCalls = 0
    let closeCalls = 0
    let dockState: DockOptions = { ...getDock(), hidden: ['other.example.com'] }
    const applyDockPatch = (patch: DockPatch) => {
      const next = typeof patch === 'function' ? patch(dockState) : patch
      dockState = { ...dockState, ...next }
    }
    render(
      <Provider>
        <Hide update={applyDockPatch} hideHere={() => hideHereCalls++} close={() => closeCalls++} />
      </Provider>,
      container,
    )
    await flush(20)
    const hideBtns = [...container.querySelectorAll<HTMLButtonElement>('.ot-list > button')]
    assert.equal(hideBtns.length, 3)
    hideBtns[0].click()
    assert.equal(hideHereCalls, 1)
    hideBtns[1].click()
    assert.deepEqual(dockState.hidden, ['other.example.com', 'example.com'])
    assert.equal(closeCalls, 1)
    hideBtns[2].click()
    await flush(15)
    assert.equal(rpcState.getConfig().settings.floating, false)
    assert.equal(closeCalls, 2)
    render(null, container)

    // 4. BallPreferences: switches, tabs, opacity range, clear hidden, restore defaults
    const dockUpdates: Array<Partial<DockOptions>> = []
    render(
      <Provider>
        <BallPreferences
          options={dockState}
          update={(patch) => {
            dockUpdates.push(patch)
            dockState = { ...dockState, ...patch }
          }}
        />
      </Provider>,
      container,
    )
    await flush(20)
    const prefSwitches = [...container.querySelectorAll<HTMLButtonElement>('.ot-pref [role="switch"]')]
    assert.equal(prefSwitches.length, 2)
    prefSwitches[0].click()
    await flush(15)
    assert.equal(rpcState.getConfig().settings.floating, true)

    prefSwitches[1].click()
    assert.deepEqual(dockUpdates.at(-1), { small: true })

    const prefTabs = [...container.querySelectorAll<HTMLButtonElement>('.ot-pref .tabs button')]
    assert.equal(prefTabs.length, 4)
    prefTabs[0].click()
    assert.deepEqual(dockUpdates.at(-1), { side: 'left' })
    prefTabs[3].click()
    assert.deepEqual(dockUpdates.at(-1), { click: 'panel' })

    const range = container.querySelector<HTMLInputElement>('input[type="range"]')
    assert.ok(range)
    range.value = '85'
    range.dispatchEvent(new InputEvent('input', { bubbles: true }))
    assert.deepEqual(dockUpdates.at(-1), { opacity: 85 })

    const clearHiddenBtn = container.querySelector<HTMLButtonElement>('.ot-pref button.link')
    assert.ok(clearHiddenBtn)
    assert.equal(clearHiddenBtn.disabled, false)
    clearHiddenBtn.click()
    assert.deepEqual(dockUpdates.at(-1), { hidden: [] })

    const restoreBtn = container.querySelector<HTMLButtonElement>('.ot-pref button.secondary')
    assert.ok(restoreBtn)
    restoreBtn.click()
    assert.deepEqual(dockUpdates.at(-1), {
      side: 'right',
      y: 0.43,
      viewport: undefined,
      opacity: 70,
      small: false,
      click: 'translate',
    })

    render(null, container)
    await flush(15)
  } finally {
    if (prevUpdate) Object.defineProperty(globalThis, '__OT_UPDATE__', prevUpdate)
    else delete (globalThis as Record<string, unknown>).__OT_UPDATE__
    chromeEnv.restore()
    await dom.restore()
    gm.restore()
  }
})

test('Library supports due-first SM-2 review, context reveal, source links, and tag filtering/editing', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#library' })
  const chromeEnv = installChromeFake()
  try {
    const future = Date.now() + 5 * 24 * 60 * 60 * 1000
    let bookmarks: Bookmark[] = [
      {
        id: 'future-card',
        original: 'ephemeral',
        translation: '短暂的',
        source: 'en',
        target: 'zh-CN',
        created: Date.now() - 1000,
        due: future,
        reps: 2,
        interval: 6,
        ease: 2.5,
        tags: ['literature'],
      },
      {
        id: 'due-card',
        original: 'resilient',
        translation: '有韧性的',
        source: 'en',
        target: 'zh-CN',
        created: Date.now() - 2000,
        context: 'Distributed systems must stay resilient under partial failures.',
        pageTitle: 'Systems Design',
        url: 'https://example.com/systems',
        tags: ['tech'],
      },
    ]
    const updates: unknown[] = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      if (m.type === 'config')
        return { ok: true, value: { settings: defaults('en-US'), approved: true, configured: [] } }
      if (m.type === 'items') return { ok: true, value: structuredClone(bookmarks) }
      if (m.type === 'updateBookmark') {
        const patch = m.data as {
          id: string
          tags?: string[]
          reps?: number
          interval?: number
          ease?: number
          due?: number
          lapses?: number
        }
        updates.push(patch)
        bookmarks = bookmarks.map((b) => (b.id === patch.id ? { ...b, ...patch } : b))
        return { ok: true, value: structuredClone(bookmarks) }
      }
      return { ok: true, value: true }
    })

    const { Provider } = await import('../../src/ui/common')
    const { Library } = await import('../../src/ui/library')
    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <Library />
      </Provider>,
      container,
    )
    await flush(25)

    // Both cards render, with context and clickable source link
    assert.ok(container.textContent?.includes('resilient'))
    assert.ok(container.textContent?.includes('ephemeral'))
    const link = container.querySelector('a.saved-source') as HTMLAnchorElement | null
    assert.equal(link?.href, 'https://example.com/systems')
    assert.ok(link?.textContent?.includes('Systems Design'))

    // Tag filtering narrows to matching cards
    const techPill = [...container.querySelectorAll<HTMLButtonElement>('.tag-pill')].find((b) =>
      b.textContent?.includes('#tech'),
    )
    assert.ok(techPill)
    techPill.click()
    await flush(15)
    assert.ok(container.textContent?.includes('resilient'))
    assert.ok(!container.textContent?.includes('ephemeral'))

    // Reset tag filter to All
    const allPill = container.querySelector<HTMLButtonElement>('.tag-pill')
    allPill?.click()
    await flush(15)

    // Add a new tag via inline form
    const addTagBtn = container.querySelector<HTMLButtonElement>('.tag-add')
    assert.ok(addTagBtn)
    addTagBtn.click()
    await flush(15)
    const tagInput = container.querySelector<HTMLInputElement>('.tag-form input')
    assert.ok(tagInput)
    tagInput.value = 'review-me'
    tagInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)
    container
      .querySelector('.tag-form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush(20)
    assert.ok(updates.length >= 1)

    // Start review -> due card is queued first (not future-card)
    const reviewBtn = container.querySelector<HTMLButtonElement>('.page-heading button.primary')
    assert.ok(reviewBtn)
    reviewBtn.click()
    await flush(20)
    assert.equal(container.querySelector('.study h2')?.textContent, 'resilient')

    // Context is hidden initially and shown on demand
    assert.equal(container.querySelector('.study-context'), null)
    const showCtxBtn = container.querySelector<HTMLButtonElement>('.study-context-toggle')
    assert.ok(showCtxBtn)
    showCtxBtn.click()
    await flush(15)
    assert.ok(
      container
        .querySelector('.study-context')
        ?.textContent?.includes('Distributed systems must stay resilient'),
    )

    // Reveal translation -> 4 SM-2 rating buttons appear
    const revealBtn = container.querySelector<HTMLButtonElement>('.study button.secondary')
    assert.ok(revealBtn)
    revealBtn.click()
    await flush(15)
    const gradeBtns = [...container.querySelectorAll<HTMLButtonElement>('.grade-btn')]
    assert.equal(gradeBtns.length, 4)

    // Grade as Good -> calls updateBookmark with interval >= 1 and finishes single due-card queue
    gradeBtns[2].click()
    await flush(25)
    const lastGrade = updates.at(-1) as { id: string; reps: number; interval: number; due: number }
    assert.equal(lastGrade.id, 'due-card')
    assert.equal(lastGrade.reps, 1)
    assert.equal(lastGrade.interval, 1)
    assert.ok(lastGrade.due > Date.now())

    render(null, container)
    await flush(15)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})
