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

  test('remote translate validates single-block provider override consent, keys, site rules, and host permissions', async (t) => {
    // Configure google as primary (approved) and glm (optional host permission) with a key
    const saveGlm = await env.dispatchMessage<Config>({
      type: 'save',
      data: { patch: { provider: 'glm', cache: false }, secret: 'sk-glm-key', approve: false },
    })
    assert.equal(saveGlm.ok, true)
    const savePrimary = await env.dispatchMessage<Config>({
      type: 'save',
      data: {
        patch: {
          provider: 'google',
          cache: false,
          rules: [{ domain: 'blocked.example', action: 'never' }],
        },
        approve: true,
      },
    })
    assert.equal(savePrimary.ok, true)
    const conn = savePrimary.value!.settings.connectionId!

    // Content script config now exposes configured engine IDs for engine switching
    const pageConfig = await env.dispatchMessage<Config>(
      { type: 'config' },
      { url: 'https://example.com/article' },
    )
    assert.equal(pageConfig.ok, true)
    assert.deepEqual(pageConfig.value?.configured, ['glm'])

    const sender = { url: 'https://example.com/article', tab: { id: 12 } as chrome.tabs.Tab }
    const makeOverrideReq = (override: string, url = 'https://example.com/article') =>
      env.dispatchMessage<{ text: string }>(
        {
          type: 'translate',
          data: {
            text: 'Escalate this paragraph',
            provider: 'google',
            connectionId: conn,
            override,
            source: 'en',
            target: 'zh-CN',
            group: 'block-1',
          },
        },
        { ...sender, url },
      )

    // Invalid override rejected
    const bad = await makeOverrideReq('not-a-provider')
    assert.equal(bad.ok, false)
    assert.equal(bad.error, 'invalid')

    // Unconfigured paid override rejected with 'key'
    const noKey = await makeOverrideReq('openai')
    assert.equal(noKey.ok, false)
    assert.equal(noKey.error, 'key')

    // Unapproved free alternate ('bing') rejected with 'consent'
    const noConsent = await makeOverrideReq('bing')
    assert.equal(noConsent.ok, false)
    assert.equal(noConsent.error, 'consent')

    // Approve alternate 'glm' and verify optional host permission is enforced
    const approveGlm = await env.dispatchMessage({
      type: 'approve',
      data: { provider: 'google', connectionId: conn, override: 'glm' },
    })
    assert.equal(approveGlm.ok, true)
    t.mock.method(chrome.permissions, 'contains', async () => false)
    const noPerm = await makeOverrideReq('glm')
    assert.equal(noPerm.ok, false)
    assert.equal(noPerm.error, 'permission')

    // Approve free alternate 'bing' and verify blocked site is still rejected
    const approveBing = await env.dispatchMessage({
      type: 'approve',
      data: { provider: 'google', connectionId: conn, override: 'bing' },
    })
    assert.equal(approveBing.ok, true)
    const blocked = await makeOverrideReq('bing', 'https://blocked.example/page')
    assert.equal(blocked.ok, false)
    assert.equal(blocked.error, 'blocked')

    // Allowed site succeeds using bing endpoint without changing global provider
    let calledUrl = ''
    setMockFetch(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calledUrl = url
      if (url.includes('auth')) return new Response('fake.jwt.token', { status: 200 })
      return new Response(
        JSON.stringify([
          { translations: [{ text: '升级后的段落' }], detectedLanguage: { language: 'en' } },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })
    const ok = await makeOverrideReq('bing')
    assert.equal(ok.ok, true)
    assert.equal(ok.value?.text, '升级后的段落')
    assert.match(calledUrl, /microsoft/)
    const afterConfig = await env.dispatchMessage<Config>({ type: 'config' })
    assert.equal(afterConfig.value?.settings.provider, 'google')
    assert.equal(afterConfig.value?.settings.connectionId, conn)
  })
})
