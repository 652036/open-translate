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

function libreOkResponse(translated: string) {
  return new Response(JSON.stringify({ translatedText: translated }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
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

  test('cancel and tab navigation during pending readState() abort without calling fetch and allow group reuse', async () => {
    const setup = await env.dispatchMessage<Config>({
      type: 'save',
      data: { patch: { provider: 'google', cache: false, enhance: false }, approve: true },
    })
    assert.equal(setup.ok, true)
    const connectionId = setup.value!.settings.connectionId!

    let fetchCalls = 0
    setMockFetch(async () => {
      fetchCalls++
      return googleOkResponse('ok-' + fetchCalls)
    })

    const tabSender = { url: 'https://example.com/a', tab: { id: 11 } as chrome.tabs.Tab }
    const makeReq = (text: string) => ({
      type: 'translate',
      data: {
        text,
        provider: 'google',
        connectionId,
        source: 'en',
        target: 'zh-CN',
        hint: '',
        group: 'page',
      },
    })

    const originalGet = env.chrome.storage.local.get.bind(env.chrome.storage.local)
    async function withGatedReadState(run: (release: () => void) => Promise<void>) {
      // Invalidate the cached snapshot in storage.ts without rotating connectionId.
      await env.chrome.storage.local.set({ preferences: env.localStore.get('preferences') })
      const gate = deferred()
      let gated = false
      env.chrome.storage.local.get = (async (keys) => {
        if (!gated) {
          gated = true
          await gate.promise
        }
        return originalGet(keys)
      }) as typeof env.chrome.storage.local.get
      try {
        await run(() => gate.resolve())
      } finally {
        gate.resolve()
        env.chrome.storage.local.get = originalGet
      }
    }

    // 1) Explicit cancel sent immediately while readState() is pending.
    await withGatedReadState(async (release) => {
      const pending = env.dispatchMessage(makeReq('Cancel during readState'), tabSender)
      const cancelRes = await env.dispatchMessage({ type: 'cancel', data: 'page' }, tabSender)
      assert.equal(cancelRes.ok, true)
      release()
      const res = await pending
      assert.equal(res.ok, false)
      assert.equal(res.error, 'cancelled')
      assert.equal(fetchCalls, 0)
    })

    const reusedAfterCancel = await env.dispatchMessage<{ text: string }>(
      makeReq('Reuse after readState cancel'),
      tabSender,
    )
    assert.equal(reusedAfterCancel.ok, true)
    assert.equal(reusedAfterCancel.value?.text, 'ok-1')
    assert.equal(fetchCalls, 1)

    // 2) tabs.onUpdated('loading') emitted immediately while readState() is pending.
    await withGatedReadState(async (release) => {
      const pending = env.dispatchMessage(makeReq('Reload during readState'), tabSender)
      env.emitTabUpdated(11, { status: 'loading' })
      release()
      const res = await pending
      assert.equal(res.ok, false)
      assert.equal(res.error, 'cancelled')
      assert.equal(fetchCalls, 1)
    })

    const reusedAfterUpdate = await env.dispatchMessage<{ text: string }>(
      makeReq('Reuse after readState reload'),
      tabSender,
    )
    assert.equal(reusedAfterUpdate.ok, true)
    assert.equal(reusedAfterUpdate.value?.text, 'ok-2')
    assert.equal(fetchCalls, 2)

    // 3) tabs.onRemoved emitted immediately while readState() is pending.
    await withGatedReadState(async (release) => {
      const pending = env.dispatchMessage(makeReq('Close during readState'), tabSender)
      env.emitTabRemoved(11)
      release()
      const res = await pending
      assert.equal(res.ok, false)
      assert.equal(res.error, 'cancelled')
      assert.equal(fetchCalls, 2)
    })

    const reusedAfterRemove = await env.dispatchMessage<{ text: string }>(
      makeReq('Reuse after readState close'),
      tabSender,
    )
    assert.equal(reusedAfterRemove.ok, true)
    assert.equal(reusedAfterRemove.value?.text, 'ok-3')
    assert.equal(fetchCalls, 3)
  })

  test('cancel, tab navigation, and connectionId rotation during pending chrome.permissions.contains() abort without calling fetch and allow group reuse', async () => {
    const setup = await env.dispatchMessage<Config>({
      type: 'save',
      data: { patch: { provider: 'libre', cache: false }, approve: true },
    })
    assert.equal(setup.ok, true)
    const connectionId = setup.value!.settings.connectionId!
    env.setGrantedOrigins(['http://localhost/*'])

    let fetchCalls = 0
    setMockFetch(async () => {
      fetchCalls++
      return libreOkResponse('libre-' + fetchCalls)
    })

    const tabSender = { url: 'https://example.com/b', tab: { id: 12 } as chrome.tabs.Tab }
    const makeReq = (text: string, conn = connectionId) => ({
      type: 'translate',
      data: {
        text,
        provider: 'libre',
        connectionId: conn,
        source: 'en',
        target: 'zh-CN',
        hint: '',
        group: 'page',
      },
    })

    const originalContains = env.chrome.permissions.contains.bind(env.chrome.permissions)

    // 1) Explicit cancel while permissions.contains() is pending, with overlapping group reuse.
    {
      const gates = [
        { entered: deferred(), gate: deferred<boolean>() },
        { entered: deferred(), gate: deferred<boolean>() },
      ]
      let callIndex = 0
      env.chrome.permissions.contains = (async (query) => {
        const current = gates[callIndex++]
        if (!current) return originalContains(query)
        current.entered.resolve()
        return current.gate.promise
      }) as typeof env.chrome.permissions.contains
      try {
        const first = env.dispatchMessage(makeReq('Cancel during permissions'), tabSender)
        await gates[0].entered.promise

        const cancelRes = await env.dispatchMessage({ type: 'cancel', data: 'page' }, tabSender)
        assert.equal(cancelRes.ok, true)

        // Start a second request reusing the same group before the first finishes unwinding.
        const second = env.dispatchMessage<{ text: string }>(
          makeReq('Reuse overlapping permissions'),
          tabSender,
        )
        await gates[1].entered.promise

        gates[0].gate.resolve(true)
        const firstRes = await first
        assert.equal(firstRes.ok, false)
        assert.equal(firstRes.error, 'cancelled')
        assert.equal(fetchCalls, 0)

        gates[1].gate.resolve(true)
        const secondRes = await second
        assert.equal(secondRes.ok, true)
        assert.equal(secondRes.value?.text, 'libre-1')
        assert.equal(fetchCalls, 1)
      } finally {
        for (const item of gates) item.gate.resolve(true)
        env.chrome.permissions.contains = originalContains
      }
    }

    // 2) tabs.onUpdated('loading') while permissions.contains() is pending.
    {
      const entered = deferred()
      const gate = deferred<boolean>()
      let gated = false
      env.chrome.permissions.contains = (async (query) => {
        if (!gated) {
          gated = true
          entered.resolve()
          return gate.promise
        }
        return originalContains(query)
      }) as typeof env.chrome.permissions.contains
      try {
        const pending = env.dispatchMessage(makeReq('Reload during permissions'), tabSender)
        await entered.promise
        env.emitTabUpdated(12, { status: 'loading' })
        gate.resolve(true)
        const res = await pending
        assert.equal(res.ok, false)
        assert.equal(res.error, 'cancelled')
        assert.equal(fetchCalls, 1)
      } finally {
        gate.resolve(true)
        env.chrome.permissions.contains = originalContains
      }

      const reused = await env.dispatchMessage<{ text: string }>(
        makeReq('Reuse after permissions reload'),
        tabSender,
      )
      assert.equal(reused.ok, true)
      assert.equal(reused.value?.text, 'libre-2')
      assert.equal(fetchCalls, 2)
    }

    // 3) tabs.onRemoved while permissions.contains() is pending.
    {
      const entered = deferred()
      const gate = deferred<boolean>()
      let gated = false
      env.chrome.permissions.contains = (async (query) => {
        if (!gated) {
          gated = true
          entered.resolve()
          return gate.promise
        }
        return originalContains(query)
      }) as typeof env.chrome.permissions.contains
      try {
        const pending = env.dispatchMessage(makeReq('Close during permissions'), tabSender)
        await entered.promise
        env.emitTabRemoved(12)
        gate.resolve(true)
        const res = await pending
        assert.equal(res.ok, false)
        assert.equal(res.error, 'cancelled')
        assert.equal(fetchCalls, 2)
      } finally {
        gate.resolve(true)
        env.chrome.permissions.contains = originalContains
      }

      const reused = await env.dispatchMessage<{ text: string }>(
        makeReq('Reuse after permissions close'),
        tabSender,
      )
      assert.equal(reused.ok, true)
      assert.equal(reused.value?.text, 'libre-3')
      assert.equal(fetchCalls, 3)
    }

    // 4) connectionId rotation while permissions.contains() is pending still returns 'changed'.
    {
      const entered = deferred()
      const gate = deferred<boolean>()
      env.chrome.permissions.contains = (async () => {
        entered.resolve()
        return gate.promise
      }) as typeof env.chrome.permissions.contains
      try {
        const pending = env.dispatchMessage(makeReq('Rotate during permissions'), tabSender)
        await entered.promise
        const revoked = await env.dispatchMessage({ type: 'revoke' })
        assert.equal(revoked.ok, true)
        gate.resolve(true)
        const res = await pending
        assert.equal(res.ok, false)
        assert.equal(res.error, 'changed')
        assert.equal(fetchCalls, 3)
      } finally {
        gate.resolve(true)
        env.chrome.permissions.contains = originalContains
      }
    }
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

  test('onInstalled catches chrome.contextMenus.removeAll() rejections without unhandled errors and registers all static menus', async () => {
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
      assert.equal(env.createdMenus.length, 10)
      const byId = new Map(env.createdMenus.map((m) => [m.id as string, m]))
      for (const id of [
        'toggle',
        'full',
        'captions',
        'dual',
        'only',
        'selection',
        'input',
        'image',
        'screenshot',
        'pdf',
      ]) {
        assert.ok(byId.has(id), `expected menu ${id} to be registered`)
      }
      assert.deepEqual(byId.get('full')?.contexts, ['page'])
      assert.deepEqual(byId.get('captions')?.contexts, ['page', 'video'])
      assert.deepEqual(byId.get('dual')?.contexts, ['page'])
      assert.deepEqual(byId.get('only')?.contexts, ['page'])
      assert.deepEqual(byId.get('pdf')?.contexts, ['link'])
      assert.ok(
        Array.isArray(byId.get('pdf')?.targetUrlPatterns) &&
          (byId.get('pdf')?.targetUrlPatterns as string[]).includes('https://*/*.pdf') &&
          (byId.get('pdf')?.targetUrlPatterns as string[]).includes('http://*/*.pdf'),
      )
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  test('context menu clicks handle display mode switching, PDF link handoff, and open PDF tab toggle', async () => {
    env.setTabs([
      { id: 10, url: 'https://example.com/article', active: true, windowId: 1 },
      { id: 11, url: 'https://example.com/paper.pdf', active: false, windowId: 1 },
    ])

    // Display mode switching saves mode through locked storage and notifies tabs.
    env.emitContextMenuClicked({ menuItemId: 'only' }, { id: 10 })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal((await storage.readState()).settings.mode, 'only')
    assert.ok(
      env.tabMessages.some(
        (m) => m.tabId === 10 && (m.message as { action?: string }).action === 'settings',
      ),
    )

    env.emitContextMenuClicked({ menuItemId: 'dual' }, { id: 10 })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal((await storage.readState()).settings.mode, 'dual')

    // PDF link handoff creates a documents tab with a consumable pdf handoff.
    env.emitContextMenuClicked(
      { menuItemId: 'pdf', linkUrl: 'https://docs.example.com/guide.pdf?dl=1' },
      { id: 10 },
    )
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(env.createdTabs.length, 1)
    const linkToken = new URL(env.createdTabs[0].url!).hash.split('import=')[1]
    const linkHandoff = await env.dispatchMessage<{ kind: string; url: string; name: string }>({
      type: 'consume',
      data: linkToken,
    })
    assert.equal(linkHandoff.ok, true)
    assert.equal(linkHandoff.value?.kind, 'pdf')
    assert.equal(linkHandoff.value?.url, 'https://docs.example.com/guide.pdf?dl=1')

    // Toggle on an open HTTP(S) PDF tab invokes PDF handoff instead of pageMessage.
    const msgCountBefore = env.tabMessages.length
    env.emitContextMenuClicked(
      { menuItemId: 'toggle', pageUrl: 'https://example.com/paper.pdf' },
      { id: 11, url: 'https://example.com/paper.pdf' },
    )
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(env.tabMessages.length, msgCountBefore)
    assert.equal(env.createdTabs.length, 2)
    const tabToken = new URL(env.createdTabs[1].url!).hash.split('import=')[1]
    const tabHandoff = await env.dispatchMessage<{ kind: string; url: string }>({
      type: 'consume',
      data: tabToken,
    })
    assert.equal(tabHandoff.ok, true)
    assert.equal(tabHandoff.value?.kind, 'pdf')
    assert.equal(tabHandoff.value?.url, 'https://example.com/paper.pdf')
  })

  test('failed context menu clicks and commands surface a temporary error badge and localized tooltip', async () => {
    env.setMessages({ title: 'Open Translate' })
    env.setTabSendHandler(async () => {
      throw new Error('Receiving end does not exist')
    })

    // Context menu click on an uninjected/restricted tab sets ! badge and error title.
    env.emitContextMenuClicked({ menuItemId: 'full' }, { id: 21, url: 'https://example.com/' })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(env.badgeText.get(21), '!')
    assert.equal(env.badgeColor.get(21), '#d93025')
    assert.ok(env.actionTitle.get(21)?.includes('Open Translate'))
    assert.ok(env.actionTitle.get(21)?.includes('reload'))

    // Command failure on active tab also sets ! badge and error title.
    env.setTabs([{ id: 22, url: 'chrome://settings', active: true, windowId: 1 }])
    env.emitCommand('captions')
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(env.badgeText.get(22), '!')
    assert.equal(env.badgeColor.get(22), '#d93025')
    assert.ok(env.actionTitle.get(22)?.includes('reload'))

    // Non-HTTP(S) PDF link click sets ! badge.
    env.emitContextMenuClicked({ menuItemId: 'pdf', linkUrl: 'file:///tmp/local.pdf' }, { id: 23 })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(env.badgeText.get(23), '!')
  })

  test('tabState validates sender and payload, updates toolbar badge transitions, and resets on navigation/removal', async () => {
    env.setMessages({
      title: 'Open Translate',
      badgeBusy: 'Open Translate — Translating...',
      badgeActive: 'Open Translate — Translation active',
      badgeCaptions: 'Open Translate — Bilingual captions active',
      badgeBlocked: 'Open Translate — Disabled on this site',
    })
    const validState = {
      running: true,
      busy: true,
      done: 2,
      total: 5,
      failed: 0,
      captions: false,
      blocked: false,
    }
    const topFrame = {
      url: 'https://example.com/post',
      frameId: 0,
      tab: { id: 31 } as chrome.tabs.Tab,
    }

    // Rejects subframes, missing tab.id, and malformed payloads.
    const subframe = await env.dispatchMessage(
      { type: 'tabState', data: validState },
      { ...topFrame, frameId: 2 },
    )
    assert.equal(subframe.ok, false)
    assert.equal(subframe.error, 'invalid')

    const noTab = await env.dispatchMessage(
      { type: 'tabState', data: validState },
      { url: 'https://example.com/post', frameId: 0 },
    )
    assert.equal(noTab.ok, false)
    assert.equal(noTab.error, 'invalid')

    const badPayload = await env.dispatchMessage(
      { type: 'tabState', data: { ...validState, done: -1 } },
      topFrame,
    )
    assert.equal(badPayload.ok, false)
    assert.equal(badPayload.error, 'invalid')

    // Busy state
    const busyRes = await env.dispatchMessage({ type: 'tabState', data: validState }, topFrame)
    assert.equal(busyRes.ok, true)
    assert.equal(env.badgeText.get(31), '...')
    assert.ok((env.badgeText.get(31)?.length ?? 0) <= 4)
    assert.equal(env.badgeColor.get(31), '#0284c7')
    assert.equal(env.actionTitle.get(31), 'Open Translate — Translating... (2/5)')

    // Active / completed state
    await env.dispatchMessage(
      { type: 'tabState', data: { ...validState, busy: false, done: 5 } },
      topFrame,
    )
    assert.equal(env.badgeText.get(31), 'ON')
    assert.equal(env.badgeColor.get(31), '#078373')
    assert.equal(env.actionTitle.get(31), 'Open Translate — Translation active')

    // Failed state with lastError
    await env.dispatchMessage(
      {
        type: 'tabState',
        data: { ...validState, busy: false, failed: 2, lastError: 'http:429' },
      },
      topFrame,
    )
    assert.equal(env.badgeText.get(31), '!')
    assert.equal(env.badgeColor.get(31), '#d93025')
    assert.ok(env.actionTitle.get(31)?.includes('limiting requests'))

    // Captions-only state
    await env.dispatchMessage(
      {
        type: 'tabState',
        data: {
          running: false,
          busy: false,
          done: 0,
          total: 0,
          failed: 0,
          captions: true,
          blocked: false,
        },
      },
      topFrame,
    )
    assert.equal(env.badgeText.get(31), 'CC')
    assert.equal(env.actionTitle.get(31), 'Open Translate — Bilingual captions active')

    // Blocked state
    await env.dispatchMessage(
      {
        type: 'tabState',
        data: {
          running: false,
          busy: false,
          done: 0,
          total: 0,
          failed: 0,
          captions: false,
          blocked: true,
        },
      },
      topFrame,
    )
    assert.equal(env.badgeText.get(31), 'OFF')
    assert.equal(env.badgeColor.get(31), '#64748b')

    // Idle state clears badge and restores default title
    await env.dispatchMessage(
      {
        type: 'tabState',
        data: {
          running: false,
          busy: false,
          done: 0,
          total: 0,
          failed: 0,
          captions: false,
          blocked: false,
        },
      },
      topFrame,
    )
    assert.equal(env.badgeText.get(31), '')
    assert.equal(env.actionTitle.get(31), 'Open Translate')

    // Reloading/navigating (tabs.onUpdated status='loading') resets badge and title
    await env.dispatchMessage({ type: 'tabState', data: validState }, topFrame)
    assert.equal(env.badgeText.get(31), '...')
    env.emitTabUpdated(31, { status: 'loading' })
    assert.equal(env.badgeText.get(31), '')
    assert.equal(env.actionTitle.get(31), 'Open Translate')

    // Tab removal cleans up state without throwing and removes persisted session entry
    await env.dispatchMessage({ type: 'tabState', data: validState }, topFrame)
    assert.equal(env.sessionStore.has('ot.badge.v1:31'), true)
    env.emitTabRemoved(31)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(env.sessionStore.has('ot.badge.v1:31'), false)
  })

  test('TabBadgeController persists state across worker restart, guards stale hydration reads, and falls back without session storage', async () => {
    const { TabBadgeController, badgeKey } = await import('../../src/background/badge')
    env.setMessages({
      title: 'Open Translate',
      badgeActive: 'Open Translate — Translation active',
      badgeCaptions: 'Open Translate — Bilingual captions active',
      badgeBlocked: 'Open Translate — Disabled on this site',
    })

    const cases = [
      {
        tabId: 51,
        state: {
          running: true,
          busy: false,
          done: 4,
          total: 4,
          failed: 0,
          captions: false,
          blocked: false,
        },
        expectedText: 'ON',
        expectedTitle: 'Open Translate — Translation active',
      },
      {
        tabId: 52,
        state: {
          running: false,
          busy: false,
          done: 0,
          total: 0,
          failed: 0,
          captions: true,
          blocked: false,
        },
        expectedText: 'CC',
        expectedTitle: 'Open Translate — Bilingual captions active',
      },
      {
        tabId: 53,
        state: {
          running: false,
          busy: false,
          done: 0,
          total: 0,
          failed: 0,
          captions: false,
          blocked: true,
        },
        expectedText: 'OFF',
        expectedTitle: 'Open Translate — Disabled on this site',
      },
    ]

    // 1) Persist active, captions, and blocked states before worker suspension.
    const beforeRestart = new TabBadgeController(30)
    for (const c of cases) {
      beforeRestart.update(c.tabId, c.state)
    }
    await new Promise((r) => setTimeout(r, 10))
    for (const c of cases) {
      assert.deepEqual(env.sessionStore.get(badgeKey(c.tabId)), c.state)
    }

    // 2) Simulate MV3 service worker restart (fresh controller with empty in-memory Map).
    const afterRestart = new TabBadgeController(30)
    for (const c of cases) {
      assert.equal(afterRestart.hasState(c.tabId), false)
      afterRestart.showError(c.tabId, new Error('unavailable'))
      assert.equal(env.badgeText.get(c.tabId), '!')
    }
    await new Promise((r) => setTimeout(r, 60))
    for (const c of cases) {
      assert.equal(env.badgeText.get(c.tabId), c.expectedText)
      assert.equal(env.actionTitle.get(c.tabId), c.expectedTitle)
      assert.equal(afterRestart.hasState(c.tabId), true)
    }

    // 3) Stale hydration read must not overwrite a newer tabState update arriving during load.
    const readStarted = deferred()
    const readGate = deferred<unknown>()
    const gatedController = new TabBadgeController(20, {
      read() {
        readStarted.resolve()
        return readGate.promise
      },
      write() {},
      remove() {},
    })
    gatedController.showError(54, new Error('unavailable'))
    await new Promise((r) => setTimeout(r, 35))
    await readStarted.promise
    gatedController.update(54, {
      running: false,
      busy: false,
      done: 0,
      total: 0,
      failed: 0,
      captions: true,
      blocked: false,
    })
    assert.equal(env.badgeText.get(54), 'CC')
    // Resolve stale read with older ON state — must be ignored.
    readGate.resolve({
      running: true,
      busy: false,
      done: 1,
      total: 1,
      failed: 0,
      captions: false,
      blocked: false,
    })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(env.badgeText.get(54), 'CC')

    // 4) Falls back safely to in-memory Map when chrome.storage.session is unavailable.
    const origSession = env.chrome.storage.session
    try {
      ;(env.chrome.storage as { session?: unknown }).session = undefined
      const fallback = new TabBadgeController(20)
      fallback.update(55, cases[0].state)
      assert.equal(env.badgeText.get(55), 'ON')
      fallback.showError(55, new Error('unavailable'))
      assert.equal(env.badgeText.get(55), '!')
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(env.badgeText.get(55), 'ON')
      fallback.clear(55, true)
      assert.equal(env.badgeText.get(55), '')
    } finally {
      ;(env.chrome.storage as { session?: unknown }).session = origSession
    }
  })

  test('aborted navigation reconciles active badge on status=complete without extra IPC on normal or idle loads', async () => {
    env.setMessages({
      title: 'Open Translate',
      badgeActive: 'Open Translate — Translation active',
      badgeCaptions: 'Open Translate — Bilingual captions active',
      badgeBlocked: 'Open Translate — Disabled on this site',
    })
    const topFrame = {
      url: 'https://example.com/article',
      frameId: 0,
      tab: { id: 61 } as chrome.tabs.Tab,
    }
    const activeState = {
      running: true,
      busy: false,
      done: 5,
      total: 5,
      failed: 0,
      captions: false,
      blocked: false,
    }

    // 1) Aborted navigation: loading blanks badge, complete without fresh tabState queries status and restores ON.
    await env.dispatchMessage({ type: 'tabState', data: activeState }, topFrame)
    assert.equal(env.badgeText.get(61), 'ON')
    env.setTabSendHandler(async (_tabId, msg) => {
      assert.deepEqual(msg, { action: 'status', approved: false })
      return { ...activeState, scope: 'article', host: 'example.com' }
    })

    env.emitTabUpdated(61, { status: 'loading' })
    assert.equal(env.badgeText.get(61), '')
    env.emitTabUpdated(61, { status: 'complete' })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(env.badgeText.get(61), 'ON')
    assert.equal(env.actionTitle.get(61), 'Open Translate — Translation active')
    assert.equal(
      env.tabMessages.filter(
        (m) => m.tabId === 61 && (m.message as { action?: string }).action === 'status',
      ).length,
      1,
    )

    // 2) Normal navigation: fresh tabState arrives before complete -> no extra status IPC.
    env.tabMessages.length = 0
    env.emitTabUpdated(61, { status: 'loading' })
    assert.equal(env.badgeText.get(61), '')
    await env.dispatchMessage(
      {
        type: 'tabState',
        data: {
          running: false,
          busy: false,
          done: 0,
          total: 0,
          failed: 0,
          captions: false,
          blocked: false,
        },
      },
      topFrame,
    )
    env.emitTabUpdated(61, { status: 'complete' })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(env.tabMessages.length, 0)
    assert.equal(env.badgeText.get(61), '')

    // 3) Idle tab navigation: no active badge before loading -> no status IPC on complete.
    env.emitTabUpdated(61, { status: 'loading' })
    env.emitTabUpdated(61, { status: 'complete' })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(env.tabMessages.length, 0)

    // 4) Stale status response after a newer tabState must not overwrite the newer badge.
    await env.dispatchMessage({ type: 'tabState', data: activeState }, topFrame)
    const statusEntered = deferred()
    const statusGate = deferred<unknown>()
    env.setTabSendHandler(async () => {
      statusEntered.resolve()
      return statusGate.promise
    })
    env.emitTabUpdated(61, { status: 'loading' })
    env.emitTabUpdated(61, { status: 'complete' })
    await statusEntered.promise
    await env.dispatchMessage(
      {
        type: 'tabState',
        data: {
          running: false,
          busy: false,
          done: 0,
          total: 0,
          failed: 0,
          captions: false,
          blocked: true,
        },
      },
      topFrame,
    )
    assert.equal(env.badgeText.get(61), 'OFF')
    statusGate.resolve({ ...activeState, scope: 'article', host: 'example.com' })
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(env.badgeText.get(61), 'OFF')
  })

  test('TabBadgeController reverts temporary error badges after duration', async () => {
    const { TabBadgeController } = await import('../../src/background/badge')
    env.setMessages({
      title: 'Open Translate',
      badgeActive: 'Open Translate — Translation active',
    })
    const controller = new TabBadgeController(30)

    // Tab with no prior state clears back to idle after error duration.
    controller.showError(41, new Error('unavailable'))
    assert.equal(env.badgeText.get(41), '!')
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(env.badgeText.get(41), '')
    assert.equal(env.actionTitle.get(41), 'Open Translate')

    // Tab with prior active state reverts back to active badge after error duration.
    controller.update(42, {
      running: true,
      busy: false,
      done: 3,
      total: 3,
      failed: 0,
      captions: false,
      blocked: false,
    })
    assert.equal(env.badgeText.get(42), 'ON')
    controller.showError(42, new Error('unavailable'))
    assert.equal(env.badgeText.get(42), '!')
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(env.badgeText.get(42), 'ON')
    assert.equal(env.actionTitle.get(42), 'Open Translate — Translation active')
  })

  test('commands RPC exposes live bindings to content scripts and mode command toggles display mode', async () => {
    env.setCommands([
      { name: 'toggle', shortcut: 'Alt+A', description: 'Toggle' },
      { name: 'full', shortcut: '', description: 'Full' },
      { name: 'mode', shortcut: 'Alt+M', description: 'Mode' },
    ])
    const fromContent = await env.dispatchMessage<Record<string, string>>(
      { type: 'commands' },
      { url: 'https://example.com/article' },
    )
    assert.equal(fromContent.ok, true)
    assert.deepEqual(fromContent.value, { toggle: 'Alt+A', mode: 'Alt+M' })

    env.setTabs([{ id: 42, url: 'https://example.com/article', active: true, windowId: 1 }])
    assert.equal((await storage.readState()).settings.mode, 'dual')

    env.emitCommand('mode', { id: 42 })
    await new Promise((r) => setTimeout(r, 25))
    assert.equal((await storage.readState()).settings.mode, 'only')
    assert.ok(
      env.tabMessages.some(
        (m) => m.tabId === 42 && (m.message as { action?: string }).action === 'mode',
      ),
    )

    env.emitCommand('mode', { id: 42 })
    await new Promise((r) => setTimeout(r, 25))
    assert.equal((await storage.readState()).settings.mode, 'dual')
  })
})
