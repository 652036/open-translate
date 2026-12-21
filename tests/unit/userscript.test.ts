import { describe, test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { installGMFake } from './helpers/gm'
import { requestViaManager } from '../../src/userscript/transport'
import { read, write, requestLog } from '../../src/userscript/storage'
import { ManagerRuntime } from '../../src/userscript/runtime'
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

    // 2) Cross-origin redirect rejected as network error
    gm.setRequestHandler((req) => {
      queueMicrotask(() =>
        req.onload({
          status: 200,
          finalUrl: 'https://evil.invalid/steal',
          responseText: '[]',
        }),
      )
    })
    await assert.rejects(() => requestViaManager(googleJob), /network/)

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
    await assert.rejects(() => requestViaManager(googleJob), /network/)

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
})
