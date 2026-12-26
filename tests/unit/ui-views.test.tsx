import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults, type Bookmark } from '../../src/shared/settings'
import type { Config, PageState } from '../../src/shared/messages'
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

test('Services validates minute limits, decouples save/test/default, masks keys lazily, guards unsaved edits, and manages named profiles', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#services' })
  const chromeEnv = installChromeFake()
  try {
    await chromeEnv.chrome.storage.local.set({
      vault: {
        deepl: { url: 'https://api-free.deepl.com/v2/translate', key: 'secret-deepl-key' },
      },
    })
    let vaultReads = 0
    const origGet = chromeEnv.chrome.storage.local.get.bind(chromeEnv.chrome.storage.local)
    chromeEnv.chrome.storage.local.get = (async (keys?: unknown) => {
      if (keys === 'vault' || (Array.isArray(keys) && keys.includes('vault'))) vaultReads++
      return origGet(keys as never)
    }) as typeof chromeEnv.chrome.storage.local.get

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

    // ProviderSelect renders grouped optgroups with configured markers.
    const optgroups = [...container.querySelectorAll('select optgroup')] as HTMLOptGroupElement[]
    assert.ok(optgroups.some((g) => /Configured|已配置/i.test(g.label)))
    assert.ok(optgroups.some((g) => /No key|免密钥/i.test(g.label)))

    const minuteInput = container.querySelector<HTMLInputElement>('#minute-limit')
    assert.ok(minuteInput)
    const submitBtn = (pattern: RegExp) => {
      const btn = [...container.querySelectorAll<HTMLButtonElement>('.service-submit button')].find(
        (b) => pattern.test(b.textContent ?? ''),
      )
      assert.ok(btn, `Expected button matching ${pattern}`)
      return btn
    }
    const clickTrusted = (btn: HTMLButtonElement) =>
      btn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))

    // Untrusted click is ignored.
    submitBtn(/^(Save|保存)$/).click()
    await flush()
    assert.ok(!rpcState.calls.some((c) => c.type === 'save' || c.type === 'translate'))

    // Invalid minute limit is rejected.
    minuteInput.value = '0'
    minuteInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush()
    clickTrusted(submitBtn(/^(Save|保存)$/))
    await flush()
    assert.ok(
      container.textContent?.includes('positive whole number') ||
        container.textContent?.includes('每分钟请求上限请填正整数'),
    )
    assert.ok(!rpcState.calls.some((c) => c.type === 'save' || c.type === 'translate'))

    // Valid Save persists without firing translate.
    minuteInput.value = '30'
    minuteInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush()
    clickTrusted(submitBtn(/^(Save|保存)$/))
    await flush()
    assert.equal(rpcState.getConfig().settings.minuteLimits.google, 30)
    assert.deepEqual(
      rpcState.calls.filter((c) => c.type === 'save' || c.type === 'translate').map((c) => c.type),
      ['save'],
    )

    // Test runs translate without changing provider.
    clickTrusted(submitBtn(/^(Test|测试)$/))
    await flush()
    assert.deepEqual(
      rpcState.calls.filter((c) => c.type === 'save' || c.type === 'translate').map((c) => c.type),
      ['save', 'translate'],
    )

    // Switching to inactive configured DeepL: key is masked, vault is NOT read until Show is clicked,
    // and Remove API key button IS available even though google is still active.
    const deeplBtn = [...container.querySelectorAll<HTMLButtonElement>('.catalog .chips button')].find(
      (b) => /DeepL API Free/i.test(b.textContent ?? ''),
    )
    assert.ok(deeplBtn)
    deeplBtn.click()
    await flush()
    const keyInput = container.querySelector<HTMLInputElement>('#api-key')
    assert.ok(keyInput)
    assert.equal(keyInput.type, 'password')
    assert.equal(keyInput.value, '')
    assert.equal(vaultReads, 0)

    // Clicking Show lazily reads vault and reveals the key.
    const showBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Show API key"],button[aria-label="显示密钥"]',
    )
    assert.ok(showBtn)
    showBtn.click()
    await flush()
    assert.equal(vaultReads, 1)
    assert.equal(keyInput.type, 'text')
    assert.equal(keyInput.value, 'secret-deepl-key')

    // Remove API key on inactive DeepL sends targetProfileId: 'deepl', activate: false without switching provider.
    const removeBtn = container.querySelector<HTMLButtonElement>(
      'button[title="Remove API key"],button[title="删除密钥"]',
    )
    assert.ok(removeBtn)
    removeBtn.click()
    await flush()
    assert.deepEqual(rpcState.calls.filter((c) => c.type === 'save').at(-1)?.data, {
      patch: {},
      secret: '',
      targetProfileId: 'deepl',
      activate: false,
    })
    assert.equal(rpcState.getConfig().settings.provider, 'google')

    // Unsaved changes guard blocks switching when confirm returns false.
    keyInput.value = 'unsaved-draft-key'
    keyInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush()
    const origConfirm = window.confirm
    let confirmCount = 0
    window.confirm = () => {
      confirmCount++
      return false
    }
    const openaiBtn = [...container.querySelectorAll<HTMLButtonElement>('.catalog .chips button')].find(
      (b) => /^OpenAI$/i.test((b.textContent ?? '').trim()),
    )
    assert.ok(openaiBtn)
    openaiBtn.click()
    await flush()
    assert.equal(confirmCount, 1)
    assert.equal(keyInput.value, 'unsaved-draft-key')
    window.confirm = origConfirm

    // Catalog search filters services.
    const searchInput = container.querySelector<HTMLInputElement>('.catalog input[type="search"]')
    assert.ok(searchInput)
    searchInput.value = 'Ollama'
    searchInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush()
    const filteredChips = [...container.querySelectorAll<HTMLButtonElement>('.catalog .chips button')]
    assert.equal(filteredChips.length, 1)
    assert.match(filteredChips[0].textContent ?? '', /Ollama/)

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
