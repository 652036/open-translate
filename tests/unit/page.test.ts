import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults } from '../../src/shared/settings'
import type { Config, PageMessage } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

test('mountPage handles settings diffing, consent gating, page actions, selection, hover, and triple-space', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/post' })
  const chromeEnv = installChromeFake()
  try {
    let config: Config = {
      settings: {
        ...defaults('en-US'),
        floating: true,
        selection: true,
        hover: true,
        tripleSpace: true,
        subtitles: false,
      },
      approved: false,
      configured: [],
    }
    const calls: Array<{ type: string; data: unknown }> = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      calls.push(m)
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      if (m.type === 'approve') {
        config.approved = true
        return { ok: true, value: true }
      }
      if (m.type === 'translate') return { ok: true, value: { text: '你好世界，这是一个测试段落。' } }
      return { ok: true, value: true }
    })

    document.documentElement.lang = 'en'
    document.body.innerHTML = `
      <main>
        <p id="p1">Hello world, this is a readable English paragraph for page translation.</p>
        <input id="inp" type="text" value="Hello draft text" />
      </main>
    `

    const { mountPage } = await import('../../src/content/page')
    const observed: Array<unknown> = []
    let pendingConfirm: (() => void) | undefined
    const action = await mountPage({
      confirm: (accept) => {
        pendingConfirm = accept
      },
      changed: (s) => observed.push(s),
    })
    assert.ok(action, 'mountPage should return PageAction')

    // Second mountPage call should return undefined because controls host already exists
    const second = await mountPage()
    assert.equal(second, undefined)

    // Status action
    const initial = await action('status')
    assert.equal(initial.host, 'example.com')
    assert.equal(initial.running, false)
    assert.equal(initial.blocked, false)

    // Unapproved start triggers confirm hook
    await action('start')
    assert.ok(pendingConfirm, 'consent confirm hook should be invoked')
    await pendingConfirm!()
    await flush(10)
    assert.ok(calls.some((c) => c.type === 'approve'))
    const runningState = await action('status')
    assert.equal(runningState.running, true)

    // Retry action
    await action('retry')

    // Toggle stops running page
    const stopped = await action('toggle')
    assert.equal(stopped.running, false)

    // Full page translation
    const fullState = await action('full')
    assert.equal(fullState.running, true)
    assert.equal(fullState.scope, 'full')

    // Captions toggle
    const capOn = await action('captions')
    assert.equal(capOn.captions, true)
    const capOff = await action('captions')
    assert.equal(capOff.captions, false)

    // Selection action with no selection shows info toast
    await action('selection')
    const host = document.querySelector('[data-open-translate=controls]')!
    const root = dom.closedRoots.get(host)!
    assert.ok(root.querySelector('.toast'))

    // Selection action with active text range
    const p1 = document.getElementById('p1')!
    const range = document.createRange()
    range.setStart(p1.firstChild!, 0)
    range.setEnd(p1.firstChild!, 11)
    range.getBoundingClientRect = () => new DOMRect(10, 20, 80, 20)
    const sel = getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    await action('selection')
    await flush(10)
    assert.ok(root.querySelector('.panel'))

    // Input action with focused text field
    const inp = document.getElementById('inp') as HTMLInputElement
    inp.getBoundingClientRect = () => new DOMRect(10, 50, 120, 24)
    inp.focus()
    await action('input')
    await flush(10)
    assert.ok(root.querySelector('.panel'))

    // Screenshot action
    await action('screenshot')
    assert.ok(root.querySelector('.capture'))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

    // Voice action error paths (no media, wrong language)
    await action('voice')
    assert.ok(root.querySelector('.toast'))
    config = {
      ...config,
      settings: { ...config.settings, source: 'ja' },
    }
    await action('settings')
    await action('voice')
    assert.ok(root.querySelector('.toast'))

    // Settings diffing: style change triggers restyle, blocked rule stops reader
    config = {
      ...config,
      settings: {
        ...config.settings,
        source: 'auto',
        style: 'tint',
        rules: [{ domain: 'example.com', action: 'never' }],
      },
    }
    const blockedState = await action('settings')
    assert.equal(blockedState.blocked, true)
    assert.equal(blockedState.running, false)

    // Blocked site rejects start with error toast
    await action('start')
    assert.ok(root.querySelector('.toast'))

    // Unblock + auto rule starts reader automatically
    config = {
      ...config,
      settings: {
        ...config.settings,
        rules: [{ domain: 'example.com', action: 'auto' }],
      },
    }
    const autoState = await action('settings')
    assert.equal(autoState.blocked, false)
    assert.equal(autoState.running, true)

    // Mouseup with selection & triple-space keyup
    document.dispatchEvent(trustedEvent(new MouseEvent('mouseup', { button: 0, bubbles: true })))
    await flush(10)
    inp.focus()
    for (let i = 0; i < 3; i++) {
      const ev = trustedEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))
      Object.defineProperty(ev, 'timeStamp', { value: 100 + i * 50, configurable: true })
      document.dispatchEvent(ev)
    }
    await flush(10)

    // Stop cleanly
    await action('stop')
    assert.ok(observed.length > 0)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('mountContentBridge wires chrome.runtime.onMessage and validates sender and action', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/' })
  const chromeEnv = installChromeFake({ extensionId: 'ext-123' })
  try {
    const received: Array<{ action: string; approved?: boolean }> = []
    const { mountContentBridge } = await import('../../src/content/index')

    const bridge = await mountContentBridge(async () => async (name, approved) => {
      received.push({ action: name, approved })
      if (name === 'retry') throw new Error('boom')
      return {
        running: name === 'start',
        total: 1,
        done: 1,
        failed: 0,
        captions: false,
        blocked: false,
        scope: 'article',
        host: 'example.com',
      }
    })
    assert.ok(bridge)

    // Valid sender & action
    const res = await chromeEnv.dispatchMessage(
      { action: 'start', approved: true } satisfies PageMessage,
      { id: 'ext-123' },
    )
    assert.equal((res as unknown as { running: boolean }).running, true)
    assert.deepEqual(received[0], { action: 'start', approved: true })

    // Action rejection replies undefined
    const errRes = await chromeEnv.dispatchMessage({ action: 'retry' } satisfies PageMessage, {
      id: 'ext-123',
    })
    assert.equal(errRes, undefined)

    // Missing mount returns undefined
    const empty = await mountContentBridge(async () => undefined)
    assert.equal(empty, undefined)

    bridge.dispose()
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('mountContentBridge pushes throttled and deduplicated tabState summaries via rpc', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/' })
  const chromeEnv = installChromeFake({ extensionId: 'ext-123' })
  try {
    const sent: Array<{ type: string; data: unknown }> = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      sent.push(msg as { type: string; data: unknown })
      return { ok: true, value: true }
    })

    const { mountContentBridge } = await import('../../src/content/index')
    let emitChange: ((state: import('../../src/shared/messages').PageState) => void) | undefined
    const bridge = await mountContentBridge(async (hooks) => {
      emitChange = hooks?.changed
      return async () => ({
        running: false,
        total: 0,
        done: 0,
        failed: 0,
        captions: false,
        blocked: false,
        scope: 'article',
        host: 'example.com',
      })
    }, 30)
    assert.ok(bridge)
    assert.ok(emitChange)

    const base = {
      running: true,
      busy: true,
      total: 4,
      done: 1,
      failed: 0,
      captions: false,
      blocked: false,
      scope: 'article' as const,
      host: 'example.com',
    }
    // First emission sends immediately.
    emitChange!(base)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].type, 'tabState')
    assert.deepEqual(sent[0].data, {
      running: true,
      busy: true,
      done: 1,
      total: 4,
      failed: 0,
      lastError: undefined,
      captions: false,
      blocked: false,
    })

    // Rapid intermediate updates are throttled; only latest trailing update is sent.
    emitChange!({ ...base, done: 2 })
    emitChange!({ ...base, done: 4, busy: false })
    assert.equal(sent.length, 1)
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(sent.length, 2)
    assert.deepEqual(sent[1].data, {
      running: true,
      busy: false,
      done: 4,
      total: 4,
      failed: 0,
      lastError: undefined,
      captions: false,
      blocked: false,
    })

    // Identical state is deduplicated.
    emitChange!({ ...base, done: 4, busy: false })
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(sent.length, 2)

    bridge.dispose()
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})
