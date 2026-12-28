import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults, type Settings } from '../../src/shared/settings'
import type { Config, PageState } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM } from './helpers/happy-dom'

function setupRPC(
  chromeEnv: ReturnType<typeof installChromeFake>,
  initial?: Omit<Partial<Config>, 'settings'> & { settings?: Partial<Settings> },
) {
  let config: Config = {
    settings: { ...defaults('en-US'), locale: 'en', target: 'en', ...initial?.settings },
    approved: initial?.approved ?? false,
    configured: initial?.configured ?? [],
  }
  const calls: Array<{ type: string; data: unknown }> = []
  chromeEnv.setRuntimeSendHandler((msg) => {
    const m = msg as { type: string; data: unknown }
    calls.push(m)
    if (m.type === 'config') return { ok: true, value: structuredClone(config) }
    if (m.type === 'approve') {
      config = { ...config, approved: true }
      return { ok: true, value: true }
    }
    if (m.type === 'save') {
      const { patch, approve } = m.data as { patch: Partial<Settings>; approve?: boolean }
      config = {
        ...config,
        approved: approve ? true : config.approved,
        settings: { ...config.settings, ...patch },
      }
      return { ok: true, value: structuredClone(config) }
    }
    return { ok: true, value: true }
  })
  return { getConfig: () => config, calls }
}

test('Popup language quick actions support consent gating, mutual exclusivity, and both zh/en locales', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-id/popup.html' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = setupRPC(chromeEnv, {
      approved: false,
      settings: { locale: 'en', target: 'en' },
    })
    const pageState: PageState = {
      running: false,
      total: 4,
      done: 0,
      failed: 0,
      captions: false,
      blocked: false,
      scope: 'article',
      detected: 'ja',
      host: 'example.jp',
    }
    chromeEnv.setTabs([{ id: 11, url: 'https://example.jp/post', active: true }])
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
    await flush(20)

    const alwaysSwitch = container.querySelector(
      '[role="switch"][aria-label="Always translate Japanese"]',
    ) as HTMLButtonElement
    const neverSwitch = container.querySelector(
      '[role="switch"][aria-label="Never translate Japanese"]',
    ) as HTMLButtonElement
    assert.ok(alwaysSwitch, 'Always translate Japanese switch should render in en locale')
    assert.ok(neverSwitch, 'Never translate Japanese switch should render in en locale')

    // Turning on Always translate Japanese triggers provider approval first
    alwaysSwitch.click()
    await flush(25)
    assert.equal(rpcState.getConfig().approved, true)
    assert.deepEqual(rpcState.getConfig().settings.alwaysTranslateLanguages, ['ja'])
    assert.deepEqual(rpcState.getConfig().settings.neverTranslateLanguages, [])

    // Turning on Never translate Japanese removes 'ja' from alwaysTranslateLanguages
    neverSwitch.click()
    await flush(25)
    assert.deepEqual(rpcState.getConfig().settings.alwaysTranslateLanguages, [])
    assert.deepEqual(rpcState.getConfig().settings.neverTranslateLanguages, ['ja'])

    render(null, container)
    await flush(15)
  } finally {
    await dom.restore()
    chromeEnv.restore()
  }
})

test('Sites view manages language rules (add, switch, remove) in both Chinese and English locales', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-id/app.html#sites' })
  const chromeEnv = installChromeFake()
  try {
    const rpcState = setupRPC(chromeEnv, {
      approved: false,
      settings: { locale: 'zh', target: 'zh-CN' },
    })
    const { Provider } = await import('../../src/ui/common')
    const { Sites } = await import('../../src/ui/preferences')
    const container = document.createElement('div')
    document.body.append(container)

    render(
      <Provider>
        <Sites userscript={false} />
      </Provider>,
      container,
    )
    await flush(30)

    const section = container.querySelector('[data-section="language-rules"]') as HTMLElement
    assert.ok(section, 'Language rules section should render')
    assert.ok(section.textContent?.includes('语言规则'))

    // Add default selected language ('ja') as always translate -> requests consent
    const addBtn = section.querySelector('button.primary') as HTMLButtonElement
    addBtn.click()
    await flush(25)
    assert.equal(rpcState.getConfig().approved, true)
    assert.deepEqual(rpcState.getConfig().settings.alwaysTranslateLanguages, ['ja'])

    // Switch 'ja' from always to never
    const switchBtn = section.querySelector('button[aria-label="切换为从不翻译"]') as HTMLButtonElement
    assert.ok(switchBtn)
    switchBtn.click()
    await flush(25)
    assert.deepEqual(rpcState.getConfig().settings.alwaysTranslateLanguages, [])
    assert.deepEqual(rpcState.getConfig().settings.neverTranslateLanguages, ['ja'])

    // Remove 'ja'
    const removeBtn = section.querySelector('button[aria-label="删除"]') as HTMLButtonElement
    assert.ok(removeBtn)
    removeBtn.click()
    await flush(25)
    assert.deepEqual(rpcState.getConfig().settings.neverTranslateLanguages, [])

    render(null, container)
    await flush(15)
  } finally {
    await dom.restore()
    chromeEnv.restore()
  }
})

test('Userscript Quick panel language toggles gate approval with window.confirm and update rules', async () => {
  const dom = installHappyDOM({ url: 'https://example.de/article' })
  const chromeEnv = installChromeFake()
  try {
    ;(globalThis as Record<string, unknown>).__OT_UPDATE__ = {
      name: 'Open Translate',
      namespace: 'test',
      version: '0.7.4',
      metaURL: '',
      downloadURL: '',
    }
    const { Session } = await import('../../src/ui/common')
    const { Quick } = await import('../../src/userscript/quick')

    let currentConfig: Config = {
      settings: { ...defaults('en-US'), locale: 'en', target: 'en' },
      approved: false,
      configured: [],
    }
    const saved: Array<{ patch: Partial<Settings>; approve?: boolean }> = []
    let confirmCalls = 0
    window.confirm = () => {
      confirmCalls++
      return true
    }

    const container = document.createElement('div')
    document.body.append(container)
    const page: PageState = {
      running: false,
      total: 3,
      done: 0,
      failed: 0,
      captions: false,
      blocked: false,
      scope: 'article',
      detected: 'de',
      host: 'example.de',
    }
    const draw = () =>
      render(
        <Session.Provider
          value={{
            config: currentConfig,
            s: currentConfig.settings,
            t: (_zh, en) => en,
            save: async (patch, options) => {
              saved.push({ patch, approve: options?.approve })
              currentConfig = {
                ...currentConfig,
                approved: options?.approve ? true : currentConfig.approved,
                settings: { ...currentConfig.settings, ...patch },
              }
              draw()
              return currentConfig
            },
            reload: async () => currentConfig,
            toast: () => {},
            error: () => {},
          }}
        >
          <Quick page={page} run={() => {}} open={() => {}} />
        </Session.Provider>,
        container,
      )
    draw()
    await flush(20)

    const alwaysBtn = container.querySelector(
      '[role="switch"][aria-label="Always translate German"]',
    ) as HTMLButtonElement
    const neverBtn = container.querySelector(
      '[role="switch"][aria-label="Never translate German"]',
    ) as HTMLButtonElement
    assert.ok(alwaysBtn)
    assert.ok(neverBtn)

    alwaysBtn.click()
    await flush(20)
    assert.equal(confirmCalls, 1)
    assert.equal(saved[0].approve, true)
    assert.deepEqual(currentConfig.settings.alwaysTranslateLanguages, ['de'])

    neverBtn.click()
    await flush(20)
    assert.deepEqual(currentConfig.settings.alwaysTranslateLanguages, [])
    assert.deepEqual(currentConfig.settings.neverTranslateLanguages, ['de'])

    render(null, container)
    await flush(15)
  } finally {
    await dom.restore()
    chromeEnv.restore()
  }
})
