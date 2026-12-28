import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { endpoint, type EngineId } from '../../src/shared/catalog'
import { defaults } from '../../src/shared/settings'
import type { Config } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

function mountServicesRPC(chromeEnv: ReturnType<typeof installChromeFake>, initial?: Partial<Config>) {
  let config: Config = {
    settings: { ...defaults('en-US'), ...initial?.settings },
    approved: initial?.approved ?? true,
    configured: initial?.configured ?? ['openai'],
  }
  let failSave = false
  let failTranslate = false
  const calls: Array<{ type: string; data: unknown }> = []

  chromeEnv.setRuntimeSendHandler((msg) => {
    const m = msg as { type: string; data: unknown }
    calls.push(m)
    if (m.type === 'config') return { ok: true, value: structuredClone(config) }
    if (m.type === 'save') {
      if (failSave) return { ok: false, error: 'failed' }
      const { patch, approve, secret } = m.data as {
        patch: Partial<Config['settings']>
        approve?: boolean
        secret?: string
      }
      const nextSettings = { ...config.settings, ...patch }
      const configured = new Set(config.configured)
      if (secret === '') configured.delete(nextSettings.provider)
      else if (secret) configured.add(nextSettings.provider)
      config = {
        ...config,
        settings: nextSettings,
        approved: approve ? true : config.approved,
        configured: [...configured],
      }
      return { ok: true, value: structuredClone(config) }
    }
    if (m.type === 'translate') {
      if (failTranslate) return { ok: false, error: 'network' }
      return { ok: true, value: { text: '你好，世界！' } }
    }
    return { ok: true, value: true }
  })

  return {
    calls,
    getConfig: () => config,
    setFailSave: (v: boolean) => {
      failSave = v
    },
    setFailTranslate: (v: boolean) => {
      failTranslate = v
    },
  }
}

test('Services loads bound key from chrome.storage.local vault and handles vault read errors', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#services' })
  const chromeEnv = installChromeFake()
  const container = document.createElement('div')
  document.body.append(container)
  try {
    const openaiUrl = endpoint('openai')
    chromeEnv.localStore.set('vault', { openai: { url: openaiUrl, key: 'sk-bound-secret' } })
    mountServicesRPC(chromeEnv, { configured: ['openai'] })

    const { Provider } = await import('../../src/ui/common')
    const { Services } = await import('../../src/ui/services')

    render(
      <Provider>
        <Services requested="openai" />
      </Provider>,
      container,
    )
    await flush(30)

    const keyInput = container.querySelector<HTMLInputElement>('#api-key')
    assert.ok(keyInput)
    assert.equal(keyInput.value, 'sk-bound-secret')

    // Now simulate chrome.storage.local.get('vault') rejection
    render(null, container)
    await flush(15)
    chromeEnv.setLocalGetError(new Error('storage offline'))
    render(
      <Provider>
        <Services requested="openai" />
      </Provider>,
      container,
    )
    await flush(30)

    const alert = container.querySelector('[role="alert"]')
    assert.ok(alert)
    assert.ok(alert.textContent && alert.textContent.length > 0)
  } finally {
    render(null, container)
    await flush(15)
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Services validates missing model, custom endpoint reset/validation, partial failure after save, forget, tone, and context toggles', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#services' })
  const chromeEnv = installChromeFake()
  const container = document.createElement('div')
  document.body.append(container)
  try {
    const rpcState = mountServicesRPC(chromeEnv, {
      settings: { ...defaults('en-US'), provider: 'openai' },
      configured: ['openai'],
    })
    const { Provider } = await import('../../src/ui/common')
    const { Services } = await import('../../src/ui/services')

    render(
      <Provider>
        <Services requested="openai" />
      </Provider>,
      container,
    )
    await flush(30)

    const saveBtn = () => container.querySelector<HTMLButtonElement>('button.primary[aria-busy]')!
    const clickSave = () =>
      saveBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))

    // 1. Missing model validation fails before calling save
    const modelInput = container.querySelector<HTMLInputElement>('#service-model')!
    assert.ok(modelInput)
    modelInput.value = '   '
    modelInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    clickSave()
    await flush(20)
    assert.ok(container.querySelector('[role="alert"]'))
    assert.equal(rpcState.calls.filter((c) => c.type === 'save').length, 0)

    // Restore model, enter guide, toggle tone + context switches, then test partial failure after save
    modelInput.value = 'gpt-4o-mini'
    modelInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)

    const toneSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Tone"]')!
    assert.ok(toneSelect)
    toneSelect.value = 'academic'
    toneSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(rpcState.getConfig().settings.tone, 'academic')

    const guideInput = container.querySelector<HTMLInputElement>('input[maxlength="500"]')!
    assert.ok(guideInput)
    guideInput.value = 'Keep product names'
    guideInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)

    // Toggle all 3 context switches (Previous paragraph, Web page, Selection)
    const switches = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')]
    assert.equal(switches.length, 3)
    for (const sw of switches) sw.click()
    await flush(15)

    // Enter API key and force translate failure after save succeeds
    const apiKeyInput = container.querySelector<HTMLInputElement>('#api-key')!
    apiKeyInput.value = 'sk-test-123'
    apiKeyInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)

    rpcState.setFailTranslate(true)
    clickSave()
    await flush(30)

    const partialAlert = container.querySelector('[role="alert"]')
    assert.ok(partialAlert?.textContent?.includes('Saved as the default service. Test failed.'))
    const savedProfile = rpcState.getConfig().settings.profiles.openai
    assert.equal(savedProfile?.model, 'gpt-4o-mini')
    assert.equal(savedProfile?.guide, 'Keep product names')
    assert.equal(savedProfile?.context, true)
    assert.equal(savedProfile?.pageContext, true)
    assert.equal(savedProfile?.selectionContext, true)

    // 2. Forget key: cancel confirm does nothing; confirm with save error shows toast; confirm success removes key
    const removeBtn = () => container.querySelector<HTMLButtonElement>('button[title="Remove API key"]')
    assert.ok(removeBtn())
    dom.setConfirmResult(false)
    const savesBefore = rpcState.calls.filter((c) => c.type === 'save').length
    removeBtn()!.click()
    await flush(15)
    assert.equal(rpcState.calls.filter((c) => c.type === 'save').length, savesBefore)

    dom.setConfirmResult(true)
    rpcState.setFailSave(true)
    removeBtn()!.click()
    await flush(20)
    assert.ok(container.querySelector('.notice.danger'))

    rpcState.setFailSave(false)
    removeBtn()!.click()
    await flush(20)
    assert.ok(container.querySelector('.notice')?.textContent?.includes('Key removed'))

    // 3. Custom endpoint: changing URL resets unsaved key, failure, and result; invalid URL blocked
    const customChip = [...container.querySelectorAll<HTMLButtonElement>('.catalog button')].find((b) =>
      /OpenAI Compatible/i.test(b.textContent ?? ''),
    )!
    assert.ok(customChip)
    customChip.click()
    await flush(20)

    const urlInput = container.querySelector<HTMLInputElement>('input[type="url"]')!
    const customKey = container.querySelector<HTMLInputElement>('#api-key')!
    assert.ok(urlInput)
    assert.ok(customKey)
    customKey.value = 'sk-unsaved-custom'
    customKey.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)
    assert.equal(customKey.value, 'sk-unsaved-custom')

    // Changing URL must clear unsaved token
    urlInput.value = 'http://evil.example.com/v1'
    urlInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)
    assert.equal(container.querySelector<HTMLInputElement>('#api-key')!.value, '')

    // Saving with invalid non-HTTPS/non-loopback endpoint fails grantService
    clickSave()
    await flush(20)
    assert.ok(container.querySelector('[role="alert"]'))

    // 4. Microsoft region input
    const providerSelect = container.querySelector<HTMLSelectElement>('section.card .row select')!
    assert.ok(providerSelect)
    providerSelect.value = 'microsoft'
    providerSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(20)
    const regionInput = container.querySelector<HTMLInputElement>('input[placeholder="eastasia"]')!
    assert.ok(regionInput)
    regionInput.value = 'westus2'
    regionInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)
    rpcState.setFailTranslate(false)
    clickSave()
    await flush(25)
    assert.equal(rpcState.getConfig().settings.profiles.microsoft?.region, 'westus2')
    assert.ok(container.querySelector('[role="status"]')?.textContent?.includes('你好，世界！'))
  } finally {
    render(null, container)
    await flush(15)
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Services renders distinct explanations for every provider category including native support states', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#services' })
  const chromeEnv = installChromeFake()
  const container = document.createElement('div')
  document.body.append(container)
  const prevTranslator = Object.getOwnPropertyDescriptor(globalThis, 'Translator')
  try {
    mountServicesRPC(chromeEnv)
    const { Provider } = await import('../../src/ui/common')
    const { Services } = await import('../../src/ui/services')

    const expectedSnippets: Array<[EngineId, string]> = [
      ['native', 'does not support the Translator API'],
      ['google', 'unofficial web endpoint'],
      ['bing', 'Edge web endpoint'],
      ['mymemory', '500 bytes'],
      ['custom', '/chat/completions'],
      ['libre', 'HTTPS or loopback endpoint'],
      ['qwenMt', 'Qwen-MT'],
      ['doubao', 'Ark inference endpoint'],
      ['github', 'Models read access'],
      ['microsoft', 'Azure resource'],
      ['openai', 'Bring your own API key'],
    ]

    for (const [engineId, snippet] of expectedSnippets) {
      render(
        <Provider>
          <Services requested={engineId} />
        </Provider>,
        container,
      )
      await flush(20)
      const calloutText = container.querySelector('.callout p')?.textContent ?? ''
      assert.ok(
        calloutText.includes(snippet),
        `expected ${engineId} explanation "${calloutText}" to include "${snippet}"`,
      )
      if (engineId === 'native') {
        assert.equal(container.querySelector<HTMLButtonElement>('button.primary')!.disabled, true)
      }
      render(null, container)
      await flush(10)
    }

    // Now test native when Translator API is supported
    Object.defineProperty(globalThis, 'Translator', {
      value: { availability: async () => 'available', create: async () => ({}) },
      configurable: true,
      writable: true,
    })
    render(
      <Provider>
        <Services requested="native" />
      </Provider>,
      container,
    )
    await flush(20)
    assert.ok(container.querySelector('.callout p')?.textContent?.includes('runs on this device'))
    assert.equal(container.querySelector<HTMLButtonElement>('button.primary')!.disabled, false)
  } finally {
    render(null, container)
    await flush(15)
    if (prevTranslator) Object.defineProperty(globalThis, 'Translator', prevTranslator)
    else delete (globalThis as Record<string, unknown>).Translator
    chromeEnv.restore()
    await dom.restore()
  }
})
