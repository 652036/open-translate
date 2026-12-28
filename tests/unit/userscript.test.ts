import { describe, test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { installGMFake } from './helpers/gm'
import { requestViaManager } from '../../src/userscript/transport'
import { read, write, requestLog } from '../../src/userscript/storage'
import { ManagerRuntime, dockKey } from '../../src/userscript/runtime'
import { getDock } from '../../src/userscript/dock'
import { HttpError, type Job } from '../../src/background/provider'

const googleJob: Job = {
  provider: 'google',
  source: 'en',
  target: 'zh-CN',
  text: 'Hello world',
  tone: 'natural',
}

describe('userscript transport, storage, and runtime', () => {
  let gm: ReturnType<typeof installGMFake> | undefined

  afterEach(() => {
    gm?.restore()
    gm = undefined
  })

  test('requestViaManager handles success, HTTP errors, redirects, invalid responses, and aborts', async () => {
    gm = installGMFake()

    // 1) Successful translation
    gm.setRequestHandler((req) => {
      queueMicrotask(() =>
        req.onload({
          status: 200,
          finalUrl: req.url,
          responseText: JSON.stringify([[['你好世界', 'Hello world']], null, 'en']),
        }),
      )
    })
    const ok = await requestViaManager(googleJob)
    assert.equal(ok.text, '你好世界')
    assert.equal(ok.detected, 'en')

    // 2) A cross-origin redirect must not be retried as a transient network failure.
    gm.setRequestHandler((req) => {
      queueMicrotask(() =>
        req.onload({
          status: 200,
          finalUrl: 'https://evil.invalid/steal',
          responseText: '[]',
        }),
      )
    })
    await assert.rejects(() => requestViaManager(googleJob), /networkRedirect/)

    // 3) HTTP 429 with Retry-After maps to HttpError
    gm.setRequestHandler((req) => {
      queueMicrotask(() =>
        req.onload({
          status: 429,
          finalUrl: req.url,
          responseHeaders: 'Content-Type: text/plain\r\nRetry-After: 5\r\n',
          responseText: 'Too Many Requests',
        }),
      )
    })
    await assert.rejects(
      () => requestViaManager(googleJob),
      (err: unknown) => err instanceof HttpError && err.status === 429 && err.retryAfter === 5,
    )

    // 4) Malformed JSON and empty response map to 'response'
    gm.setRequestHandler((req) => {
      queueMicrotask(() => req.onload({ status: 200, finalUrl: req.url, responseText: '{bad json' }))
    })
    await assert.rejects(() => requestViaManager(googleJob), /response/)

    gm.setRequestHandler((req) => {
      queueMicrotask(() => req.onload({ status: 200, finalUrl: req.url, responseText: '' }))
    })
    await assert.rejects(() => requestViaManager(googleJob), /response/)

    // 5) onerror, ontimeout, onabort, and synchronous throw
    gm.setRequestHandler((req) => {
      queueMicrotask(() => req.onerror())
    })
    await assert.rejects(() => requestViaManager(googleJob), /network/)

    gm.setRequestHandler((req) => {
      queueMicrotask(() => req.ontimeout())
    })
    await assert.rejects(() => requestViaManager(googleJob), /timeout/)

    gm.setRequestHandler((req) => {
      queueMicrotask(() => req.onabort())
    })
    await assert.rejects(() => requestViaManager(googleJob), /cancelled/)

    gm.setRequestHandler(() => {
      throw new Error('sync failure')
    })
    await assert.rejects(() => requestViaManager(googleJob), /networkSetup/)

    // 6) Pre-aborted and in-flight AbortSignal cancellation
    const preAborted = new AbortController()
    preAborted.abort()
    await assert.rejects(() => requestViaManager(googleJob, preAborted.signal), /cancelled/)

    let abortedHandle = false
    const liveAbort = new AbortController()
    gm.setRequestHandler(() => ({
      abort() {
        abortedHandle = true
      },
    }))
    const pending = requestViaManager(googleJob, liveAbort.signal)
    liveAbort.abort()
    await assert.rejects(() => pending, /cancelled/)
    assert.equal(abortedHandle, true)
  })

  test('userscript storage merges interleaved google and bing entries in GM_saveTab without clobbering', async () => {
    gm = installGMFake({ liveTabs: true })
    write('test.key', { a: 1 })
    assert.deepEqual(read<{ a: number }>('test.key'), { a: 1 })

    const googleLog = requestLog('google')!
    const bingLog = requestLog('bing')!
    assert.ok(googleLog)
    assert.ok(bingLog)

    const controller = new AbortController()
    const releaseGoogle = await googleLog.reserve!(controller.signal, 10, undefined)
    assert.equal(typeof releaseGoogle, 'function')

    const releaseBing = await bingLog.reserve!(controller.signal, 10, undefined)
    assert.equal(typeof releaseBing, 'function')

    // Both provider entries must coexist in the single per-tab GM_saveTab slot.
    const tabSlot = gm.tabs.get('tab-1') as Record<
      string,
      { key: string; starts: number[]; pending?: number }
    >
    assert.ok(tabSlot.google?.key.startsWith('ot.google.starts.v1.'))
    assert.ok(tabSlot.bing?.key.startsWith('ot.bing.starts.v1.'))
    assert.equal(typeof tabSlot.google.pending, 'number')
    assert.equal(typeof tabSlot.bing.pending, 'number')

    // Writing a Google start timestamp preserves Bing's pending reservation.
    const tGoogle = Date.now() - 20
    const tBing = Date.now() - 10
    googleLog.write([tGoogle])
    const afterGoogleWrite = gm.tabs.get('tab-1') as Record<
      string,
      { key: string; starts: number[]; pending?: number }
    >
    assert.deepEqual(afterGoogleWrite.google.starts, [tGoogle])
    assert.equal(afterGoogleWrite.google.pending, undefined)
    assert.equal(typeof afterGoogleWrite.bing.pending, 'number')

    // Writing a Bing start timestamp preserves Google's recorded start.
    bingLog.write([tBing])
    const afterBingWrite = gm.tabs.get('tab-1') as Record<
      string,
      { key: string; starts: number[]; pending?: number }
    >
    assert.deepEqual(afterBingWrite.google.starts, [tGoogle])
    assert.deepEqual(afterBingWrite.bing.starts, [tBing])
    assert.deepEqual(await googleLog.read(), [tGoogle])
    assert.deepEqual(await bingLog.read(), [tBing])
  })

  test('userscript storage handles unacknowledged reservations, missing APIs, and fallback mode', async () => {
    // Without GM_listValues, requestLog returns undefined.
    gm = installGMFake({ withListValues: false })
    assert.equal(requestLog('google'), undefined)
    gm.restore()

    // Live mode with unacknowledged snapshot (empty tabs) returns null after backoff.
    gm = installGMFake({ liveTabs: true })
    const log = requestLog('google')!
    gm.setGetTabsMode('empty')
    const controller = new AbortController()
    const unack = await log.reserve!(controller.signal, 5, undefined)
    assert.equal(unack, null)

    // SaveTab error during reservation fails safely and returns null.
    gm.setGetTabsMode('normal')
    gm.setSaveTabError(new Error('transient'))
    const failedPublish = await log.reserve!(controller.signal, 5, undefined)
    assert.equal(failedPublish, null)
    gm.restore()

    // Fallback mode (no GM_getTabs/GM_saveTab) reserves via GM_setValue.
    gm = installGMFake({ liveTabs: false })
    const fallbackLog = requestLog('bing')!
    const release = await fallbackLog.reserve!(new AbortController().signal, 5, undefined)
    assert.equal(typeof release, 'function')
    release!()
  })

  test('ManagerRuntime handles config, save, approve, translate, cancel, bookmarks, and remote updates', async () => {
    gm = installGMFake({ hostname: 'docs.example' })
    gm.setRequestHandler((req) => {
      queueMicrotask(() =>
        req.onload({
          status: 200,
          finalUrl: req.url,
          responseText: JSON.stringify([[['你好', 'Hello']], null, 'en']),
        }),
      )
    })

    const runtime = new ManagerRuntime()
    const changes: Array<{ remote: boolean; target: string }> = []
    runtime.onChange = (cfg, remote) => changes.push({ remote, target: cfg.settings.target })
    const opened: string[] = []
    runtime.open = (page) => opened.push(page)

    // Save and approve google provider
    const saved = runtime.save({ patch: { provider: 'google', target: 'zh-CN' } })
    assert.equal(saved.approved, false)

    const approvedOk = await runtime.send({
      type: 'approve',
      data: { provider: 'google', connectionId: saved.settings.connectionId },
    })
    assert.equal(approvedOk, true)
    assert.equal(runtime.config.approved, true)

    // Translate succeeds via GM_xmlhttpRequest
    const result = (await runtime.send({
      type: 'translate',
      data: {
        provider: 'google',
        connectionId: runtime.config.settings.connectionId,
        text: 'Hello',
        source: 'en',
        target: 'zh-CN',
        hint: '',
        group: 'page',
      },
    })) as { text: string }
    assert.equal(result.text, '你好')

    // Bookmarks add / items / forget
    await runtime.send({
      type: 'add',
      data: { original: 'Hello', translation: '你好', source: 'en', target: 'zh-CN' },
    })
    const items = (await runtime.send({ type: 'items', data: undefined })) as Array<{
      id: string
      original: string
    }>
    assert.equal(items.length, 1)
    const remaining = (await runtime.send({ type: 'forget', data: items[0].id })) as unknown[]
    assert.equal(remaining.length, 0)

    // Open, clear, cancel, revoke, unknown action
    assert.equal(await runtime.send({ type: 'open', data: { page: 'documents' } }), true)
    assert.deepEqual(opened, ['documents'])
    assert.equal(await runtime.send({ type: 'clear', data: undefined }), true)
    assert.equal(await runtime.send({ type: 'cancel', data: 'page' }), true)

    await runtime.send({ type: 'revoke', data: undefined })
    assert.equal(runtime.config.approved, false)
    await assert.rejects(
      () =>
        runtime.send({
          type: 'translate',
          data: {
            provider: 'google',
            connectionId: runtime.config.settings.connectionId,
            text: 'Hello',
            source: 'en',
            target: 'zh-CN',
            hint: '',
            group: 'page',
          },
        }),
      /consent/,
    )
    await assert.rejects(
      () => runtime.send({ type: 'unknown' as 'clear', data: undefined }),
      /unavailable/,
    )

    // Remote change listener updates state and invokes onChange(..., true)
    const remoteState = JSON.parse(gm.values.get('ot.preferences.v1')!)
    remoteState.settings.target = 'ja'
    gm.triggerRemoteValue('ot.preferences.v1', JSON.stringify(remoteState))
    assert.equal(runtime.config.settings.target, 'ja')
    assert.equal(changes.at(-1)?.remote, true)
    assert.equal(changes.at(-1)?.target, 'ja')
  })

  test('ManagerRuntime.save preserves concurrent settings edits from another tab', () => {
    gm = installGMFake({ hostname: 'docs.example' })
    const tabA = new ManagerRuntime()
    const tabB = new ManagerRuntime()

    // Tab A saves a glossary entry; GM_setValue in installGMFake does not fire remote=true listeners,
    // simulating delayed or absent cross-tab listener delivery.
    tabA.save({
      patch: {
        glossary: [{ from: 'Open Translate', to: '开译', target: 'zh-CN' }],
      },
    })

    // Tab B still has stale in-memory state and saves a tone patch.
    const savedByB = tabB.save({ patch: { tone: 'academic' } })
    assert.equal(savedByB.settings.tone, 'academic')
    assert.deepEqual(savedByB.settings.glossary, [
      { from: 'Open Translate', to: '开译', target: 'zh-CN' },
    ])

    const persisted = JSON.parse(gm.values.get('ot.preferences.v1')!)
    assert.equal(persisted.settings.tone, 'academic')
    assert.deepEqual(persisted.settings.glossary, [
      { from: 'Open Translate', to: '开译', target: 'zh-CN' },
    ])
  })

  test('Controller.updateDock preserves concurrent dock edits from another tab', async () => {
    gm = installGMFake({ hostname: 'b.example' })
    const savedWidth = Object.getOwnPropertyDescriptor(globalThis, 'innerWidth')
    const savedHeight = Object.getOwnPropertyDescriptor(globalThis, 'innerHeight')
    const savedUpdate = Object.getOwnPropertyDescriptor(globalThis, '__OT_UPDATE__')
    Object.defineProperty(globalThis, 'innerWidth', {
      value: 1280,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'innerHeight', {
      value: 800,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, '__OT_UPDATE__', {
      value: {
        name: 'Open Translate',
        namespace: 'https://github.com/652036/open-translate',
        version: '0.6.7',
        metaURL:
          'https://github.com/652036/open-translate/raw/refs/heads/main/userscript/open-translate.meta.js',
        downloadURL:
          'https://github.com/652036/open-translate/raw/refs/heads/main/userscript/open-translate.user.js',
      },
      configurable: true,
      writable: true,
    })
    try {
      const { Controller } = await import('../../src/userscript/controller')
      const stubHost = {} as HTMLElement
      const stubRoot = { querySelector: () => null } as unknown as ShadowRoot
      const tabB = new Controller(stubHost, stubRoot)

      // Tab A writes a hidden hostname to ot.dock.v1 before Tab B sees any listener event.
      write(dockKey, { ...getDock(), hidden: ['a.example'] })

      // Tab B updates dock side using a partial patch.
      tabB.updateDock({ side: 'left' })
      assert.equal(tabB.options.side, 'left')
      assert.deepEqual(tabB.options.hidden, ['a.example'])
      assert.equal(getDock().side, 'left')
      assert.deepEqual(getDock().hidden, ['a.example'])

      // Tab A hides another host before Tab B appends its own host via functional updater.
      write(dockKey, { ...getDock(), hidden: ['a.example', 'c.example'] })
      tabB.updateDock((current) => ({
        hidden: [...new Set([...current.hidden, 'b.example'])].slice(-500),
      }))
      assert.deepEqual(tabB.options.hidden, ['a.example', 'c.example', 'b.example'])
      assert.deepEqual(getDock().hidden, ['a.example', 'c.example', 'b.example'])
      assert.equal(getDock().side, 'left')
    } finally {
      if (savedWidth) Object.defineProperty(globalThis, 'innerWidth', savedWidth)
      else delete (globalThis as Record<string, unknown>).innerWidth
      if (savedHeight) Object.defineProperty(globalThis, 'innerHeight', savedHeight)
      else delete (globalThis as Record<string, unknown>).innerHeight
      if (savedUpdate) Object.defineProperty(globalThis, '__OT_UPDATE__', savedUpdate)
      else delete (globalThis as Record<string, unknown>).__OT_UPDATE__
    }
  })

  test('ManagerRuntime.send cancel allows immediate reuse of the same group ID', async () => {
    gm = installGMFake({ hostname: 'docs.example' })
    let callCount = 0
    gm.setRequestHandler((req) => {
      callCount++
      if (callCount === 1) {
        // First request stays pending until aborted.
        return {
          abort() {
            queueMicrotask(() => req.onabort())
          },
        }
      }
      // Second request resolves normally.
      queueMicrotask(() =>
        req.onload({
          status: 200,
          finalUrl: req.url,
          responseText: JSON.stringify([[['重启成功', 'Restart ok']], null, 'en']),
        }),
      )
      return {}
    })

    const runtime = new ManagerRuntime()
    const saved = runtime.save({ patch: { provider: 'google', target: 'zh-CN', enhance: false } })
    await runtime.send({
      type: 'approve',
      data: { provider: 'google', connectionId: saved.settings.connectionId },
    })

    const first = runtime.send({
      type: 'translate',
      data: {
        provider: 'google',
        connectionId: runtime.config.settings.connectionId,
        text: 'First request',
        source: 'en',
        target: 'zh-CN',
        hint: '',
        group: 'g1',
      },
    })

    // Wait one microtask so the first request enters GM_xmlhttpRequest and is in-flight.
    await new Promise((resolve) => setTimeout(resolve, 10))
    await runtime.send({ type: 'cancel', data: 'g1' })

    const second = runtime.send({
      type: 'translate',
      data: {
        provider: 'google',
        connectionId: runtime.config.settings.connectionId,
        text: 'Restart ok',
        source: 'en',
        target: 'zh-CN',
        hint: '',
        group: 'g1',
      },
    })

    await assert.rejects(() => first, /cancelled/)
    const secondResult = (await second) as { text: string }
    assert.equal(secondResult.text, '重启成功')
  })

  test('requestViaManager rejects asynchronously on invalid provider configuration', async () => {
    gm = installGMFake()
    const missingKeyJob: Job = {
      provider: 'openai',
      source: 'en',
      target: 'zh-CN',
      text: 'Hello',
      tone: 'natural',
    }
    // Call directly without try/catch to ensure it returns a rejected Promise rather than throwing synchronously.
    const promise = requestViaManager(missingKeyJob)
    assert.ok(promise instanceof Promise)
    await assert.rejects(() => promise, /key/)
  })

  test('ManagerRuntime enforces never rules only on page requests and keeps workspace groups alive across blocked refresh', async () => {
    gm = installGMFake({ hostname: 'blocked.example' })
    const handles: Array<{
      url: string
      aborted: boolean
      resolve: (translated: string) => void
      abort: () => void
    }> = []
    gm.setRequestHandler((req) => {
      const entry = {
        url: req.url,
        aborted: false,
        resolve(translated: string) {
          queueMicrotask(() =>
            req.onload({
              status: 200,
              finalUrl: req.url,
              responseText: JSON.stringify([[[translated, 'src']], null, 'en']),
            }),
          )
        },
        abort() {
          entry.aborted = true
          queueMicrotask(() => req.onabort())
        },
      }
      handles.push(entry)
      return { abort: () => entry.abort() }
    })

    const runtime = new ManagerRuntime()
    const saved = runtime.save({
      patch: {
        provider: 'google',
        target: 'zh-CN',
        cache: false,
        enhance: false,
        rules: [{ domain: 'blocked.example', action: 'never' }],
      },
      approve: true,
    })
    const connectionId = saved.settings.connectionId

    // 1) Page-scoped request is blocked on a never-ruled host.
    await assert.rejects(
      () =>
        runtime.send({
          type: 'translate',
          data: {
            provider: 'google',
            connectionId,
            text: 'Page paragraph',
            source: 'en',
            target: 'zh-CN',
            group: 'page-1',
          },
        }),
      /blocked/,
    )

    // 2) Workspace-scoped Text/Files request succeeds on a never-ruled host.
    const workspacePromise = runtime.send({
      type: 'translate',
      data: {
        provider: 'google',
        connectionId,
        text: 'Workspace text',
        source: 'en',
        target: 'zh-CN',
        group: 'ws-1',
        workspace: true,
      },
    }) as Promise<{ text: string }>
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(handles.length, 1)
    handles[0].resolve('工作区译文')
    assert.equal((await workspacePromise).text, '工作区译文')

    // 3) Service connection test succeeds on a never-ruled host and still enforces serviceSample.
    const testPromise = runtime.send({
      type: 'translate',
      data: {
        provider: 'google',
        connectionId,
        text: 'Hello, world!',
        source: 'en',
        target: 'zh-CN',
        group: 'svc-1',
        serviceTest: true,
        workspace: true,
      },
    }) as Promise<{ text: string }>
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(handles.length, 2)
    handles[1].resolve('你好，世界！')
    assert.equal((await testPromise).text, '你好，世界！')

    await assert.rejects(
      () =>
        runtime.send({
          type: 'translate',
          data: {
            provider: 'google',
            connectionId,
            text: 'Not the sample text',
            source: 'en',
            target: 'zh-CN',
            group: 'svc-bad',
            serviceTest: true,
            workspace: true,
          },
        }),
      /invalid/,
    )

    // 4) Settings refresh introducing/keeping a never rule aborts page groups but preserves workspace groups.
    runtime.save({
      patch: { rules: [{ domain: 'blocked.example', action: 'manual' }] },
    })
    const pageInFlight = runtime.send({
      type: 'translate',
      data: {
        provider: 'google',
        connectionId: runtime.config.settings.connectionId,
        text: 'Active page text',
        source: 'en',
        target: 'zh-CN',
        group: 'page-live',
      },
    })
    const workspaceInFlight = runtime.send({
      type: 'translate',
      data: {
        provider: 'google',
        connectionId: runtime.config.settings.connectionId,
        text: 'Active workspace text',
        source: 'en',
        target: 'zh-CN',
        group: 'ws-live',
        workspace: true,
      },
    }) as Promise<{ text: string }>
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(handles.length, 4)

    // Trigger remote settings refresh with a never rule for blocked.example (same connectionId, still approved).
    const remoteState = JSON.parse(gm.values.get('ot.preferences.v1')!)
    remoteState.settings.rules = [{ domain: 'blocked.example', action: 'never' }]
    remoteState.settings.target = 'ja'
    gm.triggerRemoteValue('ot.preferences.v1', JSON.stringify(remoteState))

    assert.equal(handles[2].aborted, true, 'page group must be aborted by never rule')
    assert.equal(handles[3].aborted, false, 'workspace group must not be aborted by never rule')
    await assert.rejects(() => pageInFlight, /cancelled/)
    handles[3].resolve('工作区完成')
    assert.equal((await workspaceInFlight).text, '工作区完成')

    // 5) Revoking approval still aborts in-flight workspace groups.
    const workspaceRevoked = runtime.send({
      type: 'translate',
      data: {
        provider: 'google',
        connectionId: runtime.config.settings.connectionId,
        text: 'Will be revoked',
        source: 'en',
        target: 'ja',
        group: 'ws-revoke',
        workspace: true,
      },
    })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(handles.length, 5)
    await runtime.send({ type: 'revoke', data: undefined })
    assert.equal(handles[4].aborted, true)
    await assert.rejects(() => workspaceRevoked, /cancelled/)
  })
})
