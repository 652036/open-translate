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

test('selection uses originalText for inline markup, normalizes whitespace, and preserves repeated-word safety', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/article' })
  const chromeEnv = installChromeFake()
  try {
    const base = defaults('en-US')
    const config: Config = {
      settings: {
        ...base,
        provider: 'google',
        source: 'en',
        target: 'zh-CN',
        enhance: true,
        selection: true,
        profiles: {
          ...base.profiles,
          google: { selectionContext: true },
        },
      },
      approved: true,
      configured: [],
    }
    const translations: Array<{
      text: string
      senses?: string[]
      frame?: { before: string; after: string }
    }> = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: Record<string, unknown> }
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      if (m.type === 'translate') {
        translations.push({
          text: m.data.text as string,
          senses: m.data.senses as string[] | undefined,
          frame: m.data.frame as { before: string; after: string } | undefined,
        })
        return { ok: true, value: { text: '译文' } }
      }
      return { ok: true, value: true }
    })

    document.documentElement.lang = 'en'
    document.body.innerHTML = `
      <style>main, p, em, strong, a, code { visibility: visible; }</style>
      <main>
        <p id="em-cross">We walked along the <em>river</em> bank.</p>
        <p id="code-cross">Call <code>renderSegment</code> now.</p>
        <p id="em-verb">You can <em>bank</em> on it.</p>
        <p id="strong-noun">The <strong>bank</strong> of the river flooded.</p>
        <p id="link-cross">Check the <a href="https://example.com/guide">river</a> bank trail.</p>
        <p id="spaces">We walked along the   <em>river</em>   bank.</p>
        <p id="repeat-single">The bank approved the loan. The river flooded the bank.</p>
        <p id="repeat-cross">The <em>river</em> bank flooded. Later the <em>river</em> bank dried.</p>
      </main>
    `

    const { mountPage } = await import('../../src/content/page')
    const action = await mountPage()
    assert.ok(action)

    const selectRange = (startNode: Node, startOffset: number, endNode: Node, endOffset: number) => {
      const range = document.createRange()
      range.setStart(startNode, startOffset)
      range.setEnd(endNode, endOffset)
      range.getBoundingClientRect = () => new DOMRect(10, 20, 80, 20)
      const sel = getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
    }

    // 1) Cross-tag <em> selection: "river bank"
    const emCross = document.getElementById('em-cross')!
    selectRange(emCross.querySelector('em')!.firstChild!, 0, emCross.lastChild!, 5)
    await action('selection')
    await flush(10)
    const emRes = translations.at(-1)!
    assert.equal(emRes.text, 'river bank')
    assert.deepEqual(emRes.frame, { before: 'We walked along the ', after: '' })
    assert.doesNotMatch(JSON.stringify(emRes.frame), /[⟦⟧]/)

    // 2) Cross-tag <code> selection starting at offset 0: "Call renderSegment now"
    const codeCross = document.getElementById('code-cross')!
    selectRange(codeCross.firstChild!, 0, codeCross.lastChild!, 4)
    await action('selection')
    await flush(10)
    const codeRes = translations.at(-1)!
    assert.equal(codeRes.text, 'Call renderSegment now')
    assert.deepEqual(codeRes.frame, { before: '', after: '' })
    assert.doesNotMatch(JSON.stringify(codeRes.frame), /[⟦⟧]/)

    // 3) Ambiguous verb wrapped in <em>: "bank" in "You can <em>bank</em> on it."
    const emVerb = document.getElementById('em-verb')!
    const verbText = emVerb.querySelector('em')!.firstChild!
    selectRange(verbText, 0, verbText, 4)
    await action('selection')
    await flush(10)
    const verbRes = translations.at(-1)!
    assert.equal(verbRes.text, 'bank')
    assert.deepEqual(verbRes.senses, ['verb'])
    assert.deepEqual(verbRes.frame, { before: 'You can ', after: ' on it' })

    // 4) Ambiguous noun wrapped in <strong>: "bank" in "The <strong>bank</strong> of the river flooded."
    const strongNoun = document.getElementById('strong-noun')!
    const strongText = strongNoun.querySelector('strong')!.firstChild!
    selectRange(strongText, 0, strongText, 4)
    await action('selection')
    await flush(10)
    const strongRes = translations.at(-1)!
    assert.equal(strongRes.text, 'bank')
    assert.deepEqual(strongRes.senses, ['river'])
    assert.deepEqual(strongRes.frame, { before: 'The ', after: ' of the river flooded' })

    // 5) Cross-tag <a> selection: "river bank"
    const linkCross = document.getElementById('link-cross')!
    selectRange(linkCross.querySelector('a')!.firstChild!, 0, linkCross.lastChild!, 5)
    await action('selection')
    await flush(10)
    const linkRes = translations.at(-1)!
    assert.equal(linkRes.text, 'river bank')
    assert.deepEqual(linkRes.frame, { before: 'Check the ', after: ' trail' })
    assert.doesNotMatch(JSON.stringify(linkRes.frame), /[⟦⟧]/)

    // 6) Whitespace normalization matches compacted originalText()
    const spaces = document.getElementById('spaces')!
    selectRange(spaces.querySelector('em')!.firstChild!, 0, spaces.lastChild!, 7)
    await action('selection')
    await flush(10)
    const spacesRes = translations.at(-1)!
    assert.deepEqual(spacesRes.frame, { before: 'We walked along the ', after: '' })

    // 7) Repeated-word safety: second occurrence in a single text node resolves to second occurrence
    const repeatSingle = document.getElementById('repeat-single')!
    const repeatNode = repeatSingle.firstChild as Text
    const secondOffset = repeatNode.data.lastIndexOf('bank')
    selectRange(repeatNode, secondOffset, repeatNode, secondOffset + 4)
    await action('selection')
    await flush(10)
    const repeatSingleRes = translations.at(-1)!
    assert.deepEqual(repeatSingleRes.senses, ['river'])
    assert.deepEqual(repeatSingleRes.frame, { before: ' The river flooded the ', after: '' })

    // 8) Repeated-word safety: cross-tag repeated selection abstains rather than matching first occurrence
    const repeatCross = document.getElementById('repeat-cross')!
    const secondEm = repeatCross.querySelectorAll('em')[1]!
    selectRange(secondEm.firstChild!, 0, repeatCross.lastChild!, 5)
    await action('selection')
    await flush(10)
    const repeatCrossRes = translations.at(-1)!
    assert.equal(repeatCrossRes.frame, undefined)
    assert.equal(repeatCrossRes.senses, undefined)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('mountPage shows persistent HUD on pause, retries in place, opens settings on auth error, and rescans on skipTables toggle', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/docs' })
  const chromeEnv = installChromeFake()
  const prevIO = globalThis.IntersectionObserver
  try {
    globalThis.IntersectionObserver = class IntersectionObserver {
      constructor(private cb: IntersectionObserverCallback) {}
      observe(target: Element) {
        queueMicrotask(() =>
          this.cb(
            [{ target, isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        )
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return []
      }
      readonly root = null
      readonly rootMargin = ''
      readonly scrollMargin = ''
      readonly thresholds = []
    }
    let config: Config = {
      settings: { ...defaults('en-US'), target: 'zh-CN', skipTables: false },
      approved: true,
      configured: ['openai'],
    }
    let failWith: string | undefined = 'http:401'
    const openedPages: string[] = []
    const translatedInputs: string[] = []

    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      if (m.type === 'open') {
        openedPages.push((m.data as { page: string }).page)
        return { ok: true, value: true }
      }
      if (m.type === 'translate') {
        const text = (m.data as { text: string }).text
        translatedInputs.push(text)
        if (failWith) return { ok: false, error: failWith }
        return { ok: true, value: { text: '译:' + text } }
      }
      return { ok: true, value: true }
    })

    document.documentElement.lang = 'en'
    document.head.innerHTML = '<style>*{visibility:visible}</style>'
    document.body.innerHTML = `
      <main>
        <p id="prose">Read this API guide carefully before deploying.</p>
        <table>
          <caption>API Limits</caption>
          <tbody>
            <tr><td>Requests per minute</td><td>600</td></tr>
          </tbody>
        </table>
      </main>
    `

    const { mountPage } = await import('../../src/content/page')
    const action = (await mountPage({ externalControl: true }))!
    const host = document.querySelector('[data-open-translate=controls]')!
    const root = dom.closedRoots.get(host)!

    // Start translation -> hits http:401 -> Reader pauses manually & HUD stays pinned
    await action('start')
    await new Promise((r) => setTimeout(r, 220))

    const pausedState = await action('status')
    assert.equal(pausedState.paused, 'manual')
    assert.ok(pausedState.failed > 0)

    const hudError = root.querySelector('.hud.error') as HTMLElement | null
    assert.ok(hudError, 'pinned HUD error should render even with externalControl')
    assert.ok(hudError.textContent?.includes('Invalid or expired API key'))

    // Settings button opens services page
    const settingsBtn = [...hudError.querySelectorAll('button')].find(
      (b) => b.textContent === 'Settings',
    ) as HTMLButtonElement
    assert.ok(settingsBtn)
    settingsBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(5)
    assert.deepEqual(openedPages, ['services'])

    // Fix provider error and click Retry on HUD -> clears paused state & completes blocks
    failWith = undefined
    const retryBtn = [...hudError.querySelectorAll('button')].find(
      (b) => b.textContent === 'Retry',
    ) as HTMLButtonElement
    retryBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await new Promise((r) => setTimeout(r, 250))

    const recoveredState = await action('status')
    assert.equal(recoveredState.paused, false)
    assert.equal(recoveredState.failed, 0)
    assert.equal(recoveredState.done, recoveredState.total)
    assert.ok(recoveredState.total >= 3, 'table caption and cells translated when skipTables=false')

    // Enable skipTables on the already-translated page -> triggers clean rescan skipping table
    translatedInputs.length = 0
    config = {
      ...config,
      settings: { ...config.settings, skipTables: true },
    }
    await action('settings')
    await new Promise((r) => setTimeout(r, 250))

    const rescannedState = await action('status')
    assert.equal(rescannedState.running, true)
    assert.equal(rescannedState.total, 1)
    assert.equal(rescannedState.done, 1)
    assert.deepEqual(translatedInputs, ['Read this API guide carefully before deploying.'])

    await action('stop')
  } finally {
    globalThis.IntersectionObserver = prevIO
    chromeEnv.restore()
    await dom.restore()
  }
})
