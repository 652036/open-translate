import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults } from '../../src/shared/settings'
import type { Config, Message } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

test('Services in userscript mode uses window.prompt for credentials, shows Tampermonkey hint, and scrolls via scriptBridge', async () => {
  const prevScript = Object.getOwnPropertyDescriptor(globalThis, '__OT_SCRIPT__')
  const dom = installHappyDOM({ url: 'https://example.com/' })
  const chromeEnv = installChromeFake()
  const container = document.createElement('div')
  document.body.append(container)
  try {
    Object.defineProperty(globalThis, '__OT_SCRIPT__', {
      value: true,
      configurable: true,
      writable: true,
    })

    const { useScriptBridge } = await import('../../src/shared/platform')
    const { Provider } = await import('../../src/ui/common')
    const { Services } = await import('../../src/ui/services')

    let config: Config = {
      settings: {
        ...defaults('en-US'),
        provider: 'custom',
        profiles: {
          custom: { url: 'https://api.example.org/v1', model: 'gpt-4o-mini' },
        },
      },
      approved: true,
      configured: ['custom'],
    }
    let storedKey: string | undefined = 'sk-existing-gm-key'
    const sent: Message[] = []
    let scrollCalls = 0

    useScriptBridge({
      keyFor: (id, url) =>
        id === 'custom' && url === 'https://api.example.org/v1' ? storedKey : undefined,
      send: async (message) => {
        sent.push(message)
        if (message.type === 'config') return structuredClone(config)
        if (message.type === 'save') {
          const data = message.data as {
            patch: Partial<Config['settings']>
            secret?: string
            approve?: boolean
          }
          if (data.secret !== undefined) storedKey = data.secret || undefined
          config = {
            ...config,
            settings: { ...config.settings, ...data.patch },
            approved: data.approve ? true : config.approved,
            configured: storedKey ? ['custom'] : [],
          }
          return structuredClone(config)
        }
        if (message.type === 'translate') return { text: '你好！' }
        return true
      },
      navigate: () => {},
      scroll: () => {
        scrollCalls++
      },
    })

    const promptCalls: Array<{ message?: string; defaultValue?: string }> = []
    let promptResult: string | null = null
    Object.defineProperty(window, 'prompt', {
      value: (message?: string, defaultValue?: string) => {
        promptCalls.push({ message, defaultValue })
        return promptResult
      },
      configurable: true,
      writable: true,
    })

    render(
      <Provider>
        <Services requested="custom" />
      </Provider>,
      container,
    )
    await flush(30)

    // Tampermonkey domain authorization hint is shown for custom providers in userscript mode
    assert.ok(container.querySelector('.callout small')?.textContent?.includes('Tampermonkey'))

    // #api-key renders as a button, not an input
    const keyBtn = () => container.querySelector<HTMLButtonElement>('button#api-key')!
    assert.ok(keyBtn())
    assert.equal(keyBtn().textContent, 'View or edit key')

    // Untrusted click is ignored
    keyBtn().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    assert.equal(promptCalls.length, 0)

    // Cancel prompt (null) leaves button state unchanged
    promptResult = null
    keyBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(10)
    assert.equal(promptCalls.length, 1)
    assert.equal(promptCalls[0].defaultValue, 'sk-existing-gm-key')
    assert.equal(keyBtn().textContent, 'View or edit key')

    // Same value leaves button state unchanged
    promptResult = '  sk-existing-gm-key  '
    keyBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(10)
    assert.equal(keyBtn().textContent, 'View or edit key')

    // Clearing known key sets "Save to remove key"
    promptResult = ''
    keyBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(10)
    assert.equal(keyBtn().textContent, 'Save to remove key')

    // Entering a new key sets "Entered. Save to apply" and sends it on Save & test
    promptResult = '  sk-new-userscript-key  '
    keyBtn().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(10)
    assert.equal(keyBtn().textContent, 'Entered. Save to apply')

    const saveBtn = container.querySelector<HTMLButtonElement>('button.primary[aria-busy]')!
    saveBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(30)

    const saveMsg = sent.find((m) => m.type === 'save')
    assert.ok(saveMsg)
    assert.equal((saveMsg.data as { secret?: string }).secret, 'sk-new-userscript-key')
    assert.ok(container.querySelector('[role="status"]')?.textContent?.includes('你好！'))

    // Clicking another provider chip calls scriptBridge().scroll() and shows "Set API key" when unconfigured
    const openaiChip = [...container.querySelectorAll<HTMLButtonElement>('.catalog button')].find((b) =>
      /^OpenAI$/i.test(b.textContent?.trim() ?? ''),
    )!
    assert.ok(openaiChip)
    openaiChip.click()
    await flush(20)
    assert.equal(scrollCalls, 1)
    assert.equal(keyBtn().textContent, 'Set API key')
  } finally {
    render(null, container)
    await flush(15)
    if (prevScript) Object.defineProperty(globalThis, '__OT_SCRIPT__', prevScript)
    else delete (globalThis as Record<string, unknown>).__OT_SCRIPT__
    chromeEnv.restore()
    await dom.restore()
  }
})
