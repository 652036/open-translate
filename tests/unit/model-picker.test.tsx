import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults } from '../../src/shared/settings'
import type { Config } from '../../src/shared/messages'
import type { EngineId } from '../../src/shared/catalog'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

function mountConfigRPC(
  chromeEnv: ReturnType<typeof installChromeFake>,
  overrides: Partial<Config['settings']> = {},
) {
  const config: Config = {
    settings: {
      ...defaults('en-US'),
      ...overrides,
    },
    approved: true,
    configured: ['openai'],
  }
  chromeEnv.setRuntimeSendHandler((msg) => {
    const m = msg as { type: string }
    if (m.type === 'config') return { ok: true, value: structuredClone(config) }
    return { ok: true, value: true }
  })
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

test('grantService validates endpoints and requests host permissions only for custom/optional engines', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#services' })
  const chromeEnv = installChromeFake()
  try {
    const { grantService, serviceError } = await import('../../src/ui/model-picker')

    // Built-in non-optional engine skips endpoint/permission checks
    await grantService('google', 'not-a-url')

    // Custom/optional engine rejects invalid endpoints
    await assert.rejects(() => grantService('custom', 'http://evil.example.com/v1'), /endpoint/)
    await assert.rejects(() => grantService('custom', 'ftp://localhost:11434/v1'), /endpoint/)

    // Permission denial rejects with 'permission'
    chromeEnv.setAllowPermissionRequest(false)
    await assert.rejects(
      () => grantService('custom', 'https://api.example.com/v1/chat/completions'),
      /permission/,
    )

    // Permission grant succeeds and records origin
    chromeEnv.setAllowPermissionRequest(true)
    await grantService('custom', 'https://api.example.com/v1/chat/completions')
    assert.equal(await chrome.permissions.contains({ origins: ['https://api.example.com/*'] }), true)

    // serviceError formats localized errors
    assert.match(serviceError(new Error('network'), 'custom', 'en'), /network|connect|reach/i)
    assert.match(serviceError(new Error('permission'), 'custom', 'zh'), /权限|授权/)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('ModelPicker handles manual input, errors, 404/405 fallback, search filter (>12), selection, and abort cleanup', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#services' })
  const chromeEnv = installChromeFake()
  const origFetch = globalThis.fetch
  const container = document.createElement('div')
  document.body.append(container)
  try {
    mountConfigRPC(chromeEnv)
    const { useCallback, useState } = await import('preact/hooks')
    const { Provider } = await import('../../src/ui/common')
    const { ModelPicker } = await import('../../src/ui/model-picker')

    const changes: string[] = []
    const loadingStates: boolean[] = []

    function Harness({
      id = 'custom' as EngineId,
      url = 'https://api.example.com/v1/chat/completions',
      draft = '',
      initialModel = 'gpt-4o-mini',
      disabled = false,
    }: {
      id?: EngineId
      url?: string
      draft?: string
      initialModel?: string
      disabled?: boolean
    }) {
      const [model, setModel] = useState(initialModel)
      const [fetching, setFetching] = useState(false)
      const onChange = useCallback((v: string) => {
        changes.push(v)
        setModel(v)
      }, [])
      const onLoading = useCallback((v: boolean) => {
        loadingStates.push(v)
        setFetching(v)
      }, [])
      return (
        <Provider>
          <ModelPicker
            id={id}
            url={url}
            draft={draft}
            credential={() => 'sk-test'}
            model={model}
            change={onChange}
            disabled={disabled}
            fetching={fetching}
            loading={onLoading}
          />
        </Provider>
      )
    }

    const renderHarness = (props: Parameters<typeof Harness>[0] = {}) =>
      render(<Harness {...props} />, container)

    // 1. Manual input + untrusted click ignored
    let fetchCalls = 0
    globalThis.fetch = (async () => {
      fetchCalls++
      return jsonResponse({ data: [{ id: 'gpt-4.1' }] })
    }) as typeof fetch

    renderHarness({ initialModel: '' })
    await flush(25)

    const manualInput = container.querySelector<HTMLInputElement>('#service-model')
    assert.ok(manualInput)
    manualInput.value = 'custom-model'
    manualInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)
    assert.equal(changes.at(-1), 'custom-model')

    const fetchBtn = () => container.querySelector<HTMLButtonElement>('button.model-fetch')!
    // Untrusted click does not trigger fetch
    fetchBtn().click()
    await flush(10)
    assert.equal(fetchCalls, 0)

    // 2. Invalid endpoint shows error alert
    renderHarness({ url: 'http://insecure.example.com/v1', initialModel: '' })
    await flush(15)
    fetchBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(20)
    assert.ok(container.querySelector('[role="alert"]'))
    assert.equal(fetchCalls, 0)

    // 3. Permission denied shows error alert
    chromeEnv.setAllowPermissionRequest(false)
    renderHarness({ url: 'https://api.example.com/v1/chat/completions', initialModel: '' })
    await flush(15)
    fetchBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(20)
    assert.ok(container.querySelector('[role="alert"]'))
    assert.equal(fetchCalls, 0)
    chromeEnv.setAllowPermissionRequest(true)

    // 4. HTTP 404, 405, and invalid JSON ('response') show manual fallback message
    for (const resp of [
      () => jsonResponse({}, 404),
      () => jsonResponse({}, 405),
      () => jsonResponse('not-json', 200),
    ]) {
      globalThis.fetch = (async () => resp()) as typeof fetch
      fetchBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
      await flush(20)
      const alert = container.querySelector('[role="alert"]')
      assert.ok(alert)
      assert.match(alert.textContent ?? '', /No model list available|手动输入/)
    }

    // 5. Generic HTTP 500 uses serviceError
    globalThis.fetch = (async () => jsonResponse({}, 500)) as typeof fetch
    fetchBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(20)
    const errAlert = container.querySelector('[role="alert"]')
    assert.ok(errAlert)
    assert.doesNotMatch(errAlert.textContent ?? '', /No model list available/)

    // 6. Single model returned auto-selects when model is empty / preset / local-model
    globalThis.fetch = (async () => jsonResponse({ data: [{ id: 'solo-model' }] })) as typeof fetch
    render(null, container)
    await flush(10)
    renderHarness({
      url: 'https://api.example.com/v1/chat/completions',
      draft: 'd1',
      initialModel: 'local-model',
    })
    await flush(20)
    fetchBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(20)
    assert.equal(changes.at(-1), 'solo-model')
    assert.match(container.querySelector('[role="status"]')?.textContent ?? '', /1 models available/)

    // 7. >12 models enables search filter, keepCurrent, no-matches, selection, and manual toggle
    const manyModels = Array.from(
      { length: 15 },
      (_, i) => `gpt-model-${String(i + 1).padStart(2, '0')}`,
    )
    globalThis.fetch = (async () =>
      jsonResponse({ data: manyModels.map((id) => ({ id })) })) as typeof fetch
    render(null, container)
    await flush(10)
    renderHarness({
      url: 'https://api.example.com/v1/chat/completions',
      draft: 'd2',
      initialModel: 'pinned-custom',
    })
    await flush(20)
    fetchBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(20)

    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]')
    assert.ok(searchInput)
    assert.match(container.querySelector('[role="status"]')?.textContent ?? '', /15 models available/)

    // keepCurrent option is shown when current model isn't in options
    const selectEl = () => container.querySelector<HTMLSelectElement>('select#service-model')!
    assert.ok(
      [...selectEl().options].some(
        (o) => o.value === 'pinned-custom' && /Current|当前/.test(o.textContent ?? ''),
      ),
    )

    // Filter down to 1 matching model
    searchInput.value = 'model-14'
    searchInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    assert.match(container.querySelector('[role="status"]')?.textContent ?? '', /1 matches/)

    // Filter to 0 matches disables select and shows "No matches"
    searchInput.value = 'does-not-exist'
    searchInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    assert.equal(selectEl().disabled, true)
    assert.match(selectEl().options[0].textContent ?? '', /No matches|没有匹配/)

    // Clear filter and select a model
    searchInput.value = 'model-05'
    searchInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    selectEl().value = 'gpt-model-05'
    selectEl().dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.equal(changes.at(-1), 'gpt-model-05')
    assert.equal(searchInput.value, '')

    // Toggle to manual input and back to picker
    const toggleBtn = () => container.querySelector<HTMLButtonElement>('button.link')!
    assert.match(toggleBtn().textContent ?? '', /Enter manually|手动输入/)
    toggleBtn().click()
    await flush(15)
    assert.ok(container.querySelector('input#service-model'))
    assert.match(toggleBtn().textContent ?? '', /Select model|选择模型/)
    toggleBtn().click()
    await flush(15)
    assert.ok(container.querySelector('select#service-model'))

    // 8. AbortController cleanup when props change while fetch is in-flight
    let aborted = false
    let resolveFetch!: (res: Response) => void
    globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true
      })
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    }) as typeof fetch

    fetchBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(15)
    assert.equal(aborted, false)

    // Change draft prop to trigger useLayoutEffect cleanup while request is in-flight
    renderHarness({
      url: 'https://api.example.com/v1/chat/completions',
      draft: 'd3',
      initialModel: 'gpt-model-05',
    })
    await flush(15)
    assert.equal(aborted, true)
    assert.equal(loadingStates.at(-1), false)

    // Resolving the old promise after abort should not crash or populate models
    resolveFetch(jsonResponse({ data: [{ id: 'late-model' }] }))
    await flush(15)
    assert.equal(container.querySelector('select#service-model'), null)
  } finally {
    render(null, container)
    await flush(15)
    globalThis.fetch = origFetch
    chromeEnv.restore()
    await dom.restore()
  }
})
