import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults, normalizeSettings } from '../../src/shared/settings'
import {
  approvedFor,
  publicConfig,
  withAlternateApproval,
  withSettings,
  type State,
} from '../../src/shared/state'
import type { Config } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

function baseState(): State {
  return {
    settings: normalizeSettings(undefined, 'en-US'),
    vault: {},
    approved: '',
    approvedAlternates: [],
    connectionId: 'conn-1',
  }
}

test('paragraphBar setting defaults to true and is independent of hover', () => {
  const def = defaults('en-US')
  assert.equal(def.paragraphBar, true)
  assert.equal(def.hover, false)
  const disabled = normalizeSettings({ paragraphBar: false, hover: true }, 'en-US')
  assert.equal(disabled.paragraphBar, false)
  assert.equal(disabled.hover, true)
})

test('alternate provider consent enforces configured keys, exposes approvedEngines, and clears on revoke', () => {
  const googleApproved = withSettings(baseState(), {
    patch: { provider: 'google' },
    approve: true,
  })
  assert.equal(approvedFor(googleApproved, 'google'), true)
  assert.equal(approvedFor(googleApproved, 'bing'), false)
  assert.equal(approvedFor(googleApproved, 'native'), true)
  assert.ok(publicConfig(googleApproved).approvedEngines?.includes('google'))
  assert.ok(!publicConfig(googleApproved).approvedEngines?.includes('bing'))

  // Free alternate can be approved without changing primary provider or connectionId
  const withBing = withAlternateApproval(googleApproved, 'bing')
  assert.equal(withBing.settings.provider, 'google')
  assert.equal(withBing.connectionId, googleApproved.connectionId)
  assert.equal(approvedFor(withBing, 'bing'), true)
  assert.ok(publicConfig(withBing).approvedEngines?.includes('bing'))

  // Unconfigured paid engine is rejected with 'key'
  assert.throws(() => withAlternateApproval(googleApproved, 'openai'), /key/)

  // Invalid engine ID is rejected
  assert.throws(() => withAlternateApproval(googleApproved, 'nonexistent' as never), /invalid/)

  // Revoke clears both primary and alternate approvals
  const revoked = withSettings(withBing, { patch: {} }, true)
  assert.equal(approvedFor(revoked, 'google'), false)
  assert.equal(approvedFor(revoked, 'bing'), false)
  assert.deepEqual(revoked.approvedAlternates, [])
})

test('Overlay showActionBar and failureBadge enforce trusted events, copy/save/toggle/engine actions, and clean dismissal', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/article' })
  const chromeEnv = installChromeFake()
  const prevClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  try {
    let failSave = false
    const copied: string[] = []
    const saved: unknown[] = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      if (m.type === 'add') {
        if (failSave) return { ok: false, error: 'length' }
        saved.push(m.data)
        return { ok: true, value: true }
      }
      return { ok: true, value: true }
    })
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(text: string) {
          copied.push(text)
        },
      },
      configurable: true,
    })

    const { Overlay } = await import('../../src/content/overlay')
    const overlay = new Overlay(defaults('en-US'))
    const root = dom.closedRoots.get(overlay.host)!

    let retried = 0
    let toggled = 0
    let shownState = true
    const switched: string[] = []
    overlay.showActionBar({
      rect: new DOMRect(40, 120, 300, 24),
      original: 'Original text',
      translation: '译文内容',
      source: 'auto',
      target: 'zh-CN',
      hidden: false,
      currentEngine: 'google',
      engines: ['google', 'bing', 'openai'],
      onRetry: () => {
        retried++
      },
      onToggle: () => {
        toggled++
        shownState = !shownState
        return shownState
      },
      onSwitchEngine: (id) => {
        switched.push(id)
      },
    })

    const bar = root.querySelector('.action-bar') as HTMLElement
    assert.ok(bar, 'action bar should render inside closed shadow root')
    const retryBtn = bar.querySelector('button[data-action="retry"]') as HTMLButtonElement
    const copyBtn = bar.querySelector('button[data-action="copy"]') as HTMLButtonElement
    const saveBtn = bar.querySelector('button[data-action="save"]') as HTMLButtonElement
    const toggleBtn = bar.querySelector('button[data-action="toggle"]') as HTMLButtonElement
    const engineBtn = bar.querySelector('button[data-action="engine"]') as HTMLButtonElement

    // Untrusted click must be ignored
    retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    assert.equal(retried, 0)

    // Trusted clicks trigger actions
    retryBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(retried, 1)

    copyBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(5)
    assert.deepEqual(copied, ['译文内容'])
    assert.equal(copyBtn.textContent, 'Copied')

    saveBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(5)
    assert.equal(saved.length, 1)
    assert.equal(saveBtn.textContent, 'Saved')

    // Bookmark validation error surfaces through Overlay.error toast
    failSave = true
    saveBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(5)
    assert.ok(root.querySelector('.toast')?.textContent?.length)

    // Toggle updates aria-pressed and label
    toggleBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(toggled, 1)
    assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true')
    assert.equal(toggleBtn.textContent, 'Translation')
    toggleBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(toggled, 2)
    assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false')
    assert.equal(toggleBtn.textContent, 'Original')

    // Engine menu opens and selects alternate engine
    const menu = bar.querySelector('.engine-menu') as HTMLElement
    assert.equal(menu.hidden, true)
    engineBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(menu.hidden, false)
    const bingItem = menu.querySelector('button[data-engine="bing"]') as HTMLButtonElement
    bingItem.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.deepEqual(switched, ['bing'])
    assert.equal(menu.hidden, true)

    // Failure badge anchors in closed shadow DOM and survives unrelated dismiss()
    const p = document.createElement('p')
    p.textContent = 'Failed paragraph'
    document.body.append(p)
    p.getBoundingClientRect = () => new DOMRect(40, 200, 300, 24)
    let badgeRetried = 0
    const stopBadge = overlay.failureBadge(
      { parent: p, nodes: [p.firstChild!], text: 'Failed paragraph', marks: [], hint: 'en' },
      'Translation timed out.',
      () => {
        badgeRetried++
      },
    )
    assert.ok(stopBadge)
    const badge = root.querySelector('button.badge') as HTMLButtonElement
    assert.ok(badge, 'failure badge should be mounted')
    assert.match(badge.title, /Translation timed out/)

    // Escape dismisses action bar but preserves failure badge
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    assert.equal(root.querySelector('.action-bar'), null)
    assert.ok(root.querySelector('button.badge'))

    // Untrusted click ignored; trusted click retries
    badge.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    assert.equal(badgeRetried, 0)
    badge.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(badgeRetried, 1)

    stopBadge()
    assert.equal(root.querySelector('button.badge'), null)
  } finally {
    if (prevClipboard) Object.defineProperty(navigator, 'clipboard', prevClipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
    chromeEnv.restore()
    await dom.restore()
  }
})

function installImmediateIntersectionObserver() {
  const prev = globalThis.IntersectionObserver
  const Stub = class {
    constructor(private cb: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.cb(
        [{ target, isIntersecting: true } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      )
    }
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    value: Stub,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(window, 'IntersectionObserver', {
    value: Stub,
    configurable: true,
    writable: true,
  })
  return () => {
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: prev,
      configurable: true,
      writable: true,
    })
  }
}

test('Reader exposes taskAt, blockText, toggleBlock, and retryBlock across bilingual, translation-only, and paused states', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/article' })
  const chromeEnv = installChromeFake()
  const restoreIO = installImmediateIntersectionObserver()
  try {
    let failFirst = true
    const translateCalls: Array<{ text: string; override?: string }> = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: { text?: string; override?: string } }
      if (m.type === 'translate') {
        translateCalls.push({ text: m.data.text ?? '', override: m.data.override })
        if (failFirst && m.data.text?.includes('Second')) {
          return { ok: false, error: 'http:429' }
        }
        const prefix = m.data.override ? `[${m.data.override}] ` : ''
        return { ok: true, value: { text: `${prefix}译文：${m.data.text}` } }
      }
      return { ok: true, value: true }
    })

    document.documentElement.lang = 'en'
    document.body.innerHTML = `
      <main>
        <p id="p1">First readable paragraph with <code>const x = 1</code> inline.</p>
        <p id="p2">Second readable paragraph that hits rate limit.</p>
      </main>
    `
    const p1 = document.getElementById('p1')!
    const p2 = document.getElementById('p2')!
    p1.style.visibility = 'visible'
    p2.style.visibility = 'visible'
    p1.getBoundingClientRect = () => new DOMRect(20, 40, 400, 24)
    p2.getBoundingClientRect = () => new DOMRect(20, 80, 400, 24)

    const { Reader } = await import('../../src/content/reader')
    const failedTasks: string[] = []
    const cleanedBadges: string[] = []
    const reader = new Reader(
      { ...defaults('en-US'), target: 'zh-CN', enhance: false, mode: 'dual' },
      undefined,
      () => {},
      (task) => {
        failedTasks.push(task.item.parent.id)
        return () => cleanedBadges.push(task.item.parent.id)
      },
    )

    reader.start()
    await flush(30)

    // p1 succeeded, p2 failed (and paused Reader with manual pause on 429)
    const t1 = reader.taskAt(p1)
    const t2 = reader.taskAt(p2)
    assert.ok(t1 && t1.state === 'done')
    assert.ok(t2 && t2.state === 'failed')
    assert.deepEqual(failedTasks, ['p2'])

    // taskAt also resolves from the rendered translation host
    assert.ok(t1.rendered?.host)
    assert.equal(reader.taskAt(t1.rendered!.host!), t1)

    // blockText returns clean original and translation with code marker expanded
    const text1 = reader.blockText(t1)
    assert.ok(text1)
    assert.match(text1.original, /const x = 1/)
    assert.match(text1.translation ?? '', /const x = 1/)

    // toggleBlock hides and restores single paragraph without stopping Reader
    assert.equal(reader.toggleBlock(t1), false)
    assert.equal(t1.hidden, true)
    assert.equal(t1.rendered, undefined)
    assert.equal(reader.running, true)
    // Restyle must not unhide a hidden block
    reader.restyle({ ...reader.s, style: 'tint' })
    assert.equal(t1.rendered, undefined)
    assert.equal(reader.toggleBlock(t1), true)
    assert.equal(t1.hidden, false)
    assert.ok(reader.taskAt(p1)?.rendered?.host)

    // retryBlock recovers p2 even while Reader is paused, and cleans up its failure badge
    failFirst = false
    const ok = await reader.retryBlock(t2)
    assert.equal(ok, true)
    assert.equal(t2.state, 'done')
    assert.deepEqual(cleanedBadges, ['p2'])

    // retryBlock with engine override re-translates only p1
    const beforeCalls = translateCalls.length
    const escalated = await reader.retryBlock(t1, 'bing')
    assert.equal(escalated, true)
    assert.equal(translateCalls.length, beforeCalls + 1)
    assert.equal(translateCalls.at(-1)?.override, 'bing')
    assert.equal(t1.provider, 'bing')
    assert.match(reader.blockText(t1)?.translation ?? '', /^\[bing\] /)

    // Translation-only mode (replaceSimpleText): taskAt and retryBlock still work cleanly
    reader.restyle({ ...reader.s, mode: 'only', scale: 100 })
    assert.equal(t2.rendered?.host, undefined, 'p2 should use replaceSimpleText without host')
    assert.equal(reader.taskAt(p2), t2)
    const okOnly = await reader.retryBlock(t2, 'bing')
    assert.equal(okOnly, true)
    assert.match(p2.textContent ?? '', /^\[bing\] /)

    reader.stop()
  } finally {
    restoreIO()
    chromeEnv.restore()
    await dom.restore()
  }
})

test('mountPage opens paragraph action bar on focus/hover independently of hover setting and gates alternate engine with consent', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/post' })
  const chromeEnv = installChromeFake()
  const restoreIO = installImmediateIntersectionObserver()
  try {
    const config: Config = {
      settings: {
        ...defaults('en-US'),
        target: 'zh-CN',
        paragraphBar: true,
        hover: false,
        enhance: false,
      },
      approved: true,
      configured: ['openai'],
      approvedEngines: ['google'],
    }
    const calls: Array<{ type: string; data: unknown }> = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: { text?: string; override?: string } }
      calls.push(m)
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      if (m.type === 'approve') {
        if (m.data.override && !config.approvedEngines?.includes(m.data.override as never)) {
          config.approvedEngines = [...(config.approvedEngines ?? []), m.data.override as never]
        }
        return { ok: true, value: true }
      }
      if (m.type === 'translate') {
        const tag = m.data.override ? `[${m.data.override}] ` : ''
        return { ok: true, value: { text: `${tag}你好段落` } }
      }
      return { ok: true, value: true }
    })

    document.documentElement.lang = 'en'
    document.body.innerHTML = `
      <main>
        <p id="p1">Read <a id="link1" href="/doc">this documentation</a> for details.</p>
      </main>
    `
    const p1 = document.getElementById('p1')!
    const link1 = document.getElementById('link1')!
    p1.style.visibility = 'visible'
    p1.getBoundingClientRect = () => new DOMRect(20, 60, 320, 24)

    const { mountPage } = await import('../../src/content/page')
    const action = await mountPage()
    assert.ok(action)
    await action('start')
    await flush(30)

    const host = document.querySelector('[data-open-translate=controls]')!
    const root = dom.closedRoots.get(host)!

    // Keyboard focusin on link inside translated paragraph opens action bar (even with hover: false)
    link1.focus()
    link1.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await flush(5)
    const bar = root.querySelector('.action-bar') as HTMLElement
    assert.ok(bar, 'action bar should open on focusin')

    // Alt+Enter moves focus into action bar; Escape closes it
    document.dispatchEvent(
      trustedEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true })),
    )
    assert.ok(bar.contains(root.activeElement))

    // Selecting unapproved alternate engine ('openai') prompts consent dialog naming OpenAI
    const engineBtn = bar.querySelector('button[data-action="engine"]') as HTMLButtonElement
    engineBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    const openaiItem = bar.querySelector('button[data-engine="openai"]') as HTMLButtonElement
    assert.ok(openaiItem, 'configured engine should appear in engine menu')
    openaiItem.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(5)

    // Consent dialog should appear for OpenAI
    const dialog = root.querySelector('.panel') as HTMLElement
    assert.ok(dialog, 'consent dialog should prompt for unapproved alternate engine')
    assert.match(dialog.textContent ?? '', /OpenAI/)
    const allowBtn = dialog.querySelector('button.primary') as HTMLButtonElement
    allowBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(30)

    assert.ok(
      calls.some((c) => c.type === 'approve' && (c.data as { override?: string }).override === 'openai'),
    )
    assert.ok(
      calls.some(
        (c) => c.type === 'translate' && (c.data as { override?: string }).override === 'openai',
      ),
    )

    // Disabling paragraphBar suppresses action bar on focus
    config.settings.paragraphBar = false
    await action('settings')
    link1.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await flush(5)
    assert.equal(root.querySelector('.action-bar'), null)

    await action('stop')
  } finally {
    restoreIO()
    chromeEnv.restore()
    await dom.restore()
  }
})
