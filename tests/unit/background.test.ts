import { describe, test, after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { installChromeFake } from './helpers/chrome'
import type { Config } from '../../src/shared/messages'

const originalFetch = globalThis.fetch

function setMockFetch(impl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) {
  globalThis.fetch = impl as typeof fetch
}

function googleOkResponse(translated: string) {
  return new Response(JSON.stringify([[[translated, 'src']], null, 'en']), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

describe('background storage and service worker', () => {
  let env: ReturnType<typeof installChromeFake>
  let storage: typeof import('../../src/background/storage')

  before(async () => {
    env = installChromeFake({ uiLanguage: 'en-US' })
    storage = await import('../../src/background/storage')
    await import('../../src/background/index')
  })

  beforeEach(() => {
    env.resetData()
    globalThis.fetch = originalFetch
  })

  after(() => {
    globalThis.fetch = originalFetch
    env.restore()
  })

  test('background storage caches readState, invalidates on local changes, and serializes locked()', async () => {
    const first = await storage.readState()
    const second = await storage.readState()
    assert.equal(first, second)

    // Updating local preferences invalidates the cached snapshot.
    await env.chrome.storage.local.set({ preferences: { target: 'fr' } })
    const reloaded = await storage.readState()
    assert.notEqual(reloaded, first)
    assert.equal(reloaded.settings.target, 'fr')

    // Failed loadState clears snapshot so subsequent reads recover.
    await env.chrome.storage.local.set({ preferences: { target: 'de' } })
    env.setLocalGetError(new Error('transient'))
    await assert.rejects(() => storage.readState(), /transient/)
    env.setLocalGetError(null)
    const recovered = await storage.readState()
    assert.equal(recovered.settings.target, 'de')

    // locked() serializes actions strictly in order even when one rejects.
    const order: string[] = []
    const p1 = storage.locked(async () => {
      order.push('a-start')
      await new Promise((r) => setTimeout(r, 15))
      order.push('a-end')
      throw new Error('boom')
    })
    const p2 = storage.locked(async () => {
      order.push('b-start')
      order.push('b-end')
      return 42
    })
    await assert.rejects(() => p1, /boom/)
    assert.equal(await p2, 42)
    assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end'])

    // remember() and bookmarks() persist items.
    await storage.remember({
      original: 'Good morning',
      translation: '早安',
      source: 'en',
      target: 'zh-CN',
    })
    const items = await storage.bookmarks()
    assert.equal(items.length, 1)
    assert.equal(items[0].original, 'Good morning')
  })

  test('background message authorization blocks foreign senders and sanitizes untrusted config', async () => {
    // Wrong extension ID is rejected.
    const foreign = await env.dispatchMessage({ type: 'config' }, { id: 'other-ext' })
    assert.equal(foreign.ok, false)
    assert.equal(foreign.error, 'invalid')

    // Untrusted web sender cannot call privileged actions like save or revoke.
    const denied = await env.dispatchMessage(
      { type: 'save', data: { patch: { target: 'ja' } } },
      { url: 'https://example.com/page' },
    )
    assert.equal(denied.ok, false)
    assert.equal(denied.error, 'invalid')
    const testRequest = { type: 'translate', data: { serviceTest: true, text: 'Hello, world!' } }
    const fromPage = await env.dispatchMessage(testRequest, { url: 'https://example.com/page' })
    assert.equal(fromPage.error, 'invalid')
    const customText = await env.dispatchMessage({
      type: 'translate',
      data: { serviceTest: true, text: 'Arbitrary content' },
    })
    assert.equal(customText.error, 'invalid')

    // Configure rules, glossary, and profile from a trusted extension page.
    const saved = await env.dispatchMessage<Config>({
      type: 'save',
      data: {
        patch: {
          provider: 'google',
          glossary: [{ source: 'term', target: '术语', lang: 'zh-CN' }],
          rules: [
            { domain: 'example.com', action: 'auto' },
            { domain: 'secret.internal', action: 'never' },
          ],
          profiles: { google: { selectionContext: true } },
        },
        approve: true,
      },
    })
    assert.equal(saved.ok, true)

    // Untrusted content script receives only its matching rule and scrubbed config.
    const untrustedConfig = await env.dispatchMessage<Config>(
      { type: 'config' },
      { url: 'https://example.com/article' },
    )
    assert.equal(untrustedConfig.ok, true)
    assert.deepEqual(
      untrustedConfig.value?.settings.rules.map((r) => r.domain),
      ['example.com'],
    )
    assert.deepEqual(untrustedConfig.value?.settings.glossary, [])
    assert.deepEqual(untrustedConfig.value?.configured, [])
    assert.equal(untrustedConfig.value?.settings.profiles.google?.selectionContext, true)
  })

  test('trusted serviceTest tests inactive built-in and named custom profiles without switching provider', async () => {
    const setup = await env.dispatchMessage<Config>({
      type: 'save',
      data: { patch: { provider: 'google' }, approve: true },
    })
    assert.equal(setup.ok, true)
    const initialConn = setup.value!.settings.connectionId!

    const customId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const savedCustom = await env.dispatchMessage<Config>({
      type: 'save',
      data: {
        patch: {
          profiles: {
            [customId]: {
              engineId: 'custom',
              name: 'Work Relay',
              url: 'https://relay.work.example/v1',
              model: 'relay-model',
              guide: 'Secret internal prompt',
            },
          },
        },
        secret: 'sk-relay-secret',
        targetProfileId: customId,
        activate: false,
      },
    })
    assert.equal(savedCustom.ok, true)
    assert.equal(savedCustom.value!.settings.provider, 'google')
    assert.equal(savedCustom.value!.settings.connectionId, initialConn)

    const seenUrls: string[] = []
    setMockFetch(async (input, init) => {
      seenUrls.push(String(input))
      const headers = init?.headers as Record<string, string>
      assert.equal(headers.Authorization, 'Bearer sk-relay-secret')
      return new Response(JSON.stringify({ choices: [{ message: { content: '你好，世界！' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    // Without host permission for the target custom profile origin, serviceTest is denied.
    const denied = await env.dispatchMessage<{ text: string }>({
      type: 'translate',
      data: {
        provider: customId,
        connectionId: initialConn,
        source: 'en',
        target: 'zh-CN',
        text: 'Hello, world!',
        group: 'test-0',
        serviceTest: true,
      },
    })
    assert.equal(denied.ok, false)
    assert.equal(denied.error, 'permission')

    await env.chrome.permissions.request({ origins: ['https://relay.work.example/*'] })

    const tested = await env.dispatchMessage<{ text: string }>({
      type: 'translate',
      data: {
        provider: customId,
        connectionId: initialConn,
        source: 'en',
        target: 'zh-CN',
        text: 'Hello, world!',
        group: 'test-1',
        serviceTest: true,
      },
    })
    assert.equal(tested.ok, true)
    assert.equal(tested.value?.text, '你好，世界！')
    assert.deepEqual(seenUrls, ['https://relay.work.example/v1/chat/completions'])

    // Active provider and connectionId remain unchanged after testing the inactive custom profile.
    const after = await env.dispatchMessage<Config>({ type: 'config' })
    assert.equal(after.value!.settings.provider, 'google')
    assert.equal(after.value!.settings.connectionId, initialConn)

    // Activating the custom profile exposes only safe display metadata to untrusted content scripts.
    await env.dispatchMessage<Config>({
      type: 'save',
      data: { patch: {}, targetProfileId: customId, activate: true, approve: true },
    })
    const untrusted = await env.dispatchMessage<Config>(
      { type: 'config' },
      { url: 'https://example.com/page' },
    )
    assert.equal(untrusted.value?.settings.provider, customId)
    assert.deepEqual(untrusted.value?.settings.profiles[customId], {
      engineId: 'custom',
      name: 'Work Relay',
    })
  })

  test('cancel, cancelTab, and connectionId changes remove aborted controllers from groups so new requests succeed', async () => {
    const setup = await env.dispatchMessage<Config>({
      type: 'save',
      data: { patch: { provider: 'google', cache: false }, approve: true },
    })
    assert.equal(setup.ok, true)
    let connectionId = setup.value!.settings.connectionId!

    const signals: AbortSignal[] = []
    let releasePending: (() => void) | undefined
    let callCount = 0

    setMockFetch(async (_url, init) => {
      const signal = init?.signal as AbortSignal
      signals.push(signal)
      callCount++
      if (callCount === 1 || callCount === 3 || callCount === 5) {
        return new Promise<Response>((resolve, reject) => {
          const onAbort = () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
          if (signal.aborted) return onAbort()
          signal.addEventListener('abort', onAbort, { once: true })
          releasePending = () => resolve(googleOkResponse('late'))
        })
      }
      return googleOkResponse('translated-' + callCount)
    })

    const tabSender = { url: 'https://example.com/a', tab: { id: 7 } as chrome.tabs.Tab }
    const makeReq = (text: string, conn = connectionId) => ({
      type: 'translate',
      data: {
        text,
        provider: 'google',
        connectionId: conn,
        source: 'en',
        target: 'zh-CN',
        hint: '',
        group: 'page',
      },
    })

    // 1) Explicit cancel message clears the group immediately; next request gets a fresh controller.
    const firstPromise = env.dispatchMessage(makeReq('First request'), tabSender)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(signals.length, 1)
    assert.equal(signals[0].aborted, false)

    const cancelRes = await env.dispatchMessage({ type: 'cancel', data: 'page' }, tabSender)
    assert.equal(cancelRes.ok, true)
    assert.equal(signals[0].aborted, true)

    const secondRes = await env.dispatchMessage<{ text: string }>(makeReq('Second request'), tabSender)
    assert.equal(secondRes.ok, true)
    assert.equal(secondRes.value?.text, 'translated-2')
    assert.equal(signals[1].aborted, false)
    const firstRes = await firstPromise
    assert.equal(firstRes.ok, false)

    // 2) cancelTab via tabs.onUpdated('loading') clears the group; next request gets a fresh controller.
    const thirdPromise = env.dispatchMessage(makeReq('Third request'), tabSender)
    await new Promise((r) => setTimeout(r, 10))
    env.emitTabUpdated(7, { status: 'loading' })
    assert.equal(signals[2].aborted, true)

    const fourthRes = await env.dispatchMessage<{ text: string }>(makeReq('Fourth request'), tabSender)
    assert.equal(fourthRes.ok, true)
    assert.equal(fourthRes.value?.text, 'translated-4')
    assert.equal(signals[3].aborted, false)
    assert.equal((await thirdPromise).ok, false)

    // 3) connectionId change aborts and clears groups; next request with new connectionId succeeds.
    const fifthPromise = env.dispatchMessage(makeReq('Fifth request'), tabSender)
    await new Promise((r) => setTimeout(r, 10))
    const rotated = await env.dispatchMessage<Config>({
      type: 'save',
      data: {
        patch: { provider: 'google', profiles: { google: { selectionContext: true } } },
        approve: true,
      },
    })
    assert.equal(rotated.ok, true)
    connectionId = rotated.value!.settings.connectionId!
    assert.equal(signals[4].aborted, true)

    const sixthRes = await env.dispatchMessage<{ text: string }>(
      makeReq('Sixth request', connectionId),
      tabSender,
    )
    assert.equal(sixthRes.ok, true)
    assert.equal(sixthRes.value?.text, 'translated-6')
    assert.equal(signals[5].aborted, false)
    assert.equal((await fifthPromise).ok, false)
    void releasePending
  })

  test('handoff avoids session.get(null), evicts older large screenshots before 10 MB quota, and cleans up on consume', async () => {
    const bigImage = 'data:image/png;base64,' + 'A'.repeat(6_000_000)

    const first = await env.dispatchMessage({ type: 'sendImage', data: bigImage })
    assert.equal(first.ok, true)
    assert.equal(env.createdTabs.length, 1)
    const firstToken = new URL(env.createdTabs[0].url!).hash.split('import=')[1]

    // Second 6 MB image would exceed 10 MB MV3 session quota if the first were not evicted.
    const second = await env.dispatchMessage({ type: 'sendImage', data: bigImage })
    assert.equal(second.ok, true)
    assert.equal(env.createdTabs.length, 2)
    const secondToken = new URL(env.createdTabs[1].url!).hash.split('import=')[1]

    // Verify session.get(null) was never called.
    assert.equal(
      env.sessionGetCalls.some((arg) => arg === null || arg === undefined),
      false,
    )

    // First screenshot was evicted; second is consumable once.
    const consumedFirst = await env.dispatchMessage({ type: 'consume', data: firstToken })
    assert.equal(consumedFirst.ok, true)
    assert.equal(consumedFirst.value, undefined)

    const consumedSecond = await env.dispatchMessage<{ kind: string; name: string }>({
      type: 'consume',
      data: secondToken,
    })
    assert.equal(consumedSecond.ok, true)
    assert.equal(consumedSecond.value?.kind, 'image')
    assert.equal(consumedSecond.value?.name, 'screenshot.png')

    // All file: keys and index are removed once consumed.
    assert.equal(Array.from(env.sessionStore.keys()).filter((k) => k.startsWith('file:')).length, 0)
    assert.equal(env.sessionStore.has('ot.handoffs.v1'), false)
  })

  test('a failed tab open clears the pending transfer and preserves unrelated session data', async (t) => {
    env.sessionStore.set('other', { value: 1 })
    env.sessionStore.set('ot.handoffs.v1', [{ key: 'other', created: 0, size: 4 }, null])
    t.mock.method(chrome.tabs, 'create', async () => {
      throw new Error('unavailable')
    })
    const result = await env.dispatchMessage({ type: 'sendImage', data: 'data:image/png;base64,AAAA' })
    assert.equal(result.ok, false)
    assert.equal(
      [...env.sessionStore.keys()].some((k) => k.startsWith('file:')),
      false,
    )
    assert.equal(env.sessionStore.has('ot.handoffs.v1'), false)
    assert.deepEqual(env.sessionStore.get('other'), { value: 1 })
  })

  test('onInstalled catches chrome.contextMenus.removeAll() rejections without unhandled errors', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (err: unknown) => unhandled.push(err)
    process.on('unhandledRejection', onUnhandled)
    try {
      env.setRemoveAllError(new Error('menu unavailable'))
      env.emitInstalled()
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(unhandled, [])

      env.setRemoveAllError(null)
      env.emitInstalled()
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(env.createdMenus.length, 5)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
