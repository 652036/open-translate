import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults, type Settings } from '../../src/shared/settings'
import type { Config } from '../../src/shared/messages'
import type { HistoryEntry } from '../../src/ui/text'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM } from './helpers/happy-dom'

type TranslateHandler = (batch: {
  text: string
  source: string
  target: string
  previous?: string
  group?: string
}) =>
  | Promise<{ ok: true; value: { text: string } } | { ok: false; error: string }>
  | {
      ok: true
      value: { text: string }
    }
  | { ok: false; error: string }

function mountTextRPC(
  chromeEnv: ReturnType<typeof installChromeFake>,
  options: {
    settings?: Partial<Settings>
    approved?: boolean
    configured?: Config['configured']
    onTranslate?: TranslateHandler
  } = {},
) {
  let config: Config = {
    settings: {
      ...defaults('en-US'),
      source: 'en',
      target: 'zh-CN',
      ...options.settings,
    },
    approved: options.approved ?? true,
    configured: options.configured ?? ['openai', 'qwenMt'],
  }
  const calls: Array<{ type: string; data: unknown }> = []
  let translateHandler: TranslateHandler =
    options.onTranslate ?? ((batch) => ({ ok: true, value: { text: 'ZH:' + batch.text } }))

  chromeEnv.setRuntimeSendHandler((msg) => {
    const m = msg as { type: string; data: unknown }
    calls.push(m)
    if (m.type === 'config') return { ok: true, value: structuredClone(config) }
    if (m.type === 'save') {
      const { patch, approve } = m.data as { patch: Partial<Settings>; approve?: boolean }
      config = {
        ...config,
        settings: { ...config.settings, ...patch },
        approved: approve ? true : config.approved,
      }
      return { ok: true, value: structuredClone(config) }
    }
    if (m.type === 'approve') {
      config = { ...config, approved: true }
      return { ok: true, value: true }
    }
    if (m.type === 'cancel') return { ok: true, value: true }
    if (m.type === 'translate') {
      return translateHandler(
        m.data as { text: string; source: string; target: string; previous?: string; group?: string },
      )
    }
    return { ok: true, value: true }
  })

  return {
    calls,
    getConfig: () => config,
    setApproved: (v: boolean) => {
      config = { ...config, approved: v }
    },
    setTranslateHandler: (fn: TranslateHandler) => {
      translateHandler = fn
    },
  }
}

test('TextPage keeps output with stale indicator on setting changes and swaps translated output into input', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#text' })
  const chromeEnv = installChromeFake()
  try {
    const rpc = mountTextRPC(chromeEnv)
    const { Provider } = await import('../../src/ui/common')
    const { TextPage } = await import('../../src/ui/text')

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <TextPage />
      </Provider>,
      container,
    )
    await flush(20)

    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    textarea.value = 'Hello world'
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)

    ;(container.querySelector('button.primary') as HTMLButtonElement).click()
    await flush(25)
    assert.ok(container.querySelector('.translation')?.textContent?.includes('ZH:Hello world'))
    assert.equal(container.querySelector('.stale-badge'), null)

    // Change target language -> keeps prior translation visible and shows stale prompt
    const targetSelect = container.querySelector(
      'select[aria-label="Target language"]',
    ) as HTMLSelectElement
    assert.ok(targetSelect)
    targetSelect.value = 'ja'
    targetSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(20)

    assert.ok(container.querySelector('.translation')?.textContent?.includes('ZH:Hello world'))
    assert.ok(container.querySelector('.stale-badge'))
    const retranslateBtn = [...container.querySelectorAll('button')].find((b) =>
      /Re-translate/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement | undefined
    assert.ok(retranslateBtn)

    // Click Re-translate -> clears stale and refreshes output
    rpc.setTranslateHandler((batch) => ({ ok: true, value: { text: 'JA:' + batch.text } }))
    retranslateBtn.click()
    await flush(25)
    assert.equal(container.querySelector('.stale-badge'), null)
    assert.ok(container.querySelector('.translation')?.textContent?.includes('JA:Hello world'))

    // Click Swap -> moves translated output into input and flips languages (ja -> en)
    const swapBtn = container.querySelector('button.swap') as HTMLButtonElement
    assert.ok(swapBtn)
    swapBtn.click()
    await flush(20)
    assert.equal(textarea.value, 'JA:Hello world')
    assert.equal(rpc.getConfig().settings.source, 'ja')
    assert.equal(rpc.getConfig().settings.target, 'en')

    render(null, container)
    await flush(15)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('TextPage swaps languages without replacing drafts with stale, partial or oversized output', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#text' })
  const chromeEnv = installChromeFake()
  try {
    const rpc = mountTextRPC(chromeEnv)
    const { Provider } = await import('../../src/ui/common')
    const { TextPage } = await import('../../src/ui/text')
    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <TextPage />
      </Provider>,
      container,
    )
    await flush(20)

    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    async function edit(text: string) {
      textarea.value = text
      textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
      await flush(10)
    }
    async function translate(text: string) {
      await edit(text)
      ;(container.querySelector('button.primary') as HTMLButtonElement).click()
      await flush(25)
    }
    async function swapAndCheck() {
      const draft = textarea.value
      const { source, target } = rpc.getConfig().settings
      ;(container.querySelector('button.swap') as HTMLButtonElement).click()
      await flush(20)
      assert.equal(textarea.value, draft)
      assert.equal(rpc.getConfig().settings.source, target)
      assert.equal(rpc.getConfig().settings.target, source)
    }

    await translate('Original')
    await edit('Unsaved new draft')
    assert.ok(container.querySelector('.stale-badge'))
    await swapAndCheck()

    rpc.setTranslateHandler(({ text }) =>
      text === 'Failed' ? { ok: false, error: 'network' } : { ok: true, value: { text: 'Translated' } },
    )
    await translate('First\n\nFailed')
    assert.ok(container.querySelector('.segment-error'))
    assert.ok(container.querySelector('.translation')?.textContent?.includes('Translated'))
    await swapAndCheck()

    rpc.setTranslateHandler(() => ({ ok: true, value: { text: 'A'.repeat(16000) } }))
    await translate('Short\n\nSecond')
    assert.ok((container.querySelector('.translation')?.textContent?.length ?? 0) > 30000)
    await swapAndCheck()

    render(null, container)
    await flush(15)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('TextPage isolates paragraph errors, keeps earlier paragraphs copyable, and retries only failed segment', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#text' })
  const chromeEnv = installChromeFake()
  try {
    let failSecond = true
    const seen: Array<{ text: string; previous?: string }> = []
    mountTextRPC(chromeEnv, {
      settings: { provider: 'openai', profiles: { openai: { context: true } } },
      onTranslate: (batch) => {
        seen.push({ text: batch.text, previous: batch.previous })
        if (batch.text === 'Paragraph two' && failSecond) {
          return { ok: false, error: 'network' }
        }
        return { ok: true, value: { text: 'T:' + batch.text } }
      },
    })
    const { Provider } = await import('../../src/ui/common')
    const { TextPage } = await import('../../src/ui/text')

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <TextPage />
      </Provider>,
      container,
    )
    await flush(20)

    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    textarea.value = 'Paragraph one\n\nParagraph two\n\nParagraph three'
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)

    ;(container.querySelector('button.primary') as HTMLButtonElement).click()
    await flush(40)

    const output = container.querySelector('.translation')!
    assert.ok(output.textContent?.includes('T:Paragraph one'))
    assert.ok(output.textContent?.includes('T:Paragraph three'))
    const errBox = output.querySelector('.segment-error[role="alert"]')
    assert.ok(errBox)
    assert.ok(errBox.textContent?.includes('Check settings'))
    // TextActions must be enabled because paragraphs 1 and 3 succeeded
    assert.ok(container.querySelector('.output .actions button[title="Copy translation"]'))

    // Retry only the failed segment
    failSecond = false
    seen.length = 0
    const retryBtn = [...errBox.querySelectorAll('button')].find((b) =>
      /Retry/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    assert.ok(retryBtn)
    retryBtn.click()
    await flush(30)

    assert.equal(seen.length, 1)
    assert.equal(seen[0].text, 'Paragraph two')
    assert.equal(seen[0].previous, 'Paragraph one')
    assert.equal(output.querySelector('.segment-error'), null)
    assert.ok(output.textContent?.includes('T:Paragraph two'))

    render(null, container)
    await flush(15)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('TextPage keeps Paste visible with non-empty input, shows platform shortcut, and gates inline Tone selector', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#text' })
  const chromeEnv = installChromeFake()
  try {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true })
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: async () => 'Pasted snippet' },
      configurable: true,
    })
    const rpc = mountTextRPC(chromeEnv, { settings: { provider: 'openai', tone: 'natural' } })
    const { Provider } = await import('../../src/ui/common')
    const { TextPage } = await import('../../src/ui/text')

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <TextPage />
      </Provider>,
      container,
    )
    await flush(20)

    // macOS shortcut badge
    assert.ok(container.querySelector('.tool-footer kbd')?.textContent?.includes('⌘'))

    // Tone selector visible for openai and updates s.tone
    const toneSelect = container.querySelector('select.tone-select') as HTMLSelectElement | null
    assert.ok(toneSelect)
    toneSelect.value = 'academic'
    toneSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(20)
    assert.equal(rpc.getConfig().settings.tone, 'academic')

    // Paste remains visible even when input is non-empty
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    textarea.value = 'Existing draft'
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)
    const pasteBtn = [...container.querySelectorAll('.pane-footer button')].find((b) =>
      /Paste/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement | undefined
    assert.ok(pasteBtn)
    pasteBtn.click()
    await flush(20)
    assert.equal(textarea.value, 'Pasted snippet')

    // Switch to qwenMt -> Tone selector hidden
    const providerSelect = container.querySelector(
      'select[aria-label="Translation service"]',
    ) as HTMLSelectElement
    providerSelect.value = 'qwenMt'
    providerSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(20)
    assert.equal(container.querySelector('select.tone-select'), null)

    // Switch to google -> Tone selector hidden
    providerSelect.value = 'google'
    providerSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(20)
    assert.equal(container.querySelector('select.tone-select'), null)

    render(null, container)
    await flush(15)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('TextPage autoTranslate respects approval and runs debounced translation only when enabled and approved', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#text' })
  const chromeEnv = installChromeFake()
  try {
    const rpc = mountTextRPC(chromeEnv, {
      settings: { autoTranslate: true },
      approved: false,
    })
    const { Provider } = await import('../../src/ui/common')
    const { TextPage } = await import('../../src/ui/text')

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <TextPage />
      </Provider>,
      container,
    )
    await flush(20)

    // While unapproved, typing must NOT trigger automatic translation even after > 700ms
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    textarea.value = 'Wait for approval'
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 800))
    await flush(10)
    assert.equal(rpc.calls.filter((c) => c.type === 'translate').length, 0)

    // Approve provider and type new text -> debounced auto-translate fires after 700ms
    rpc.setApproved(true)
    const toggle = container.querySelector(
      'button[role="switch"][aria-label="Auto-translate"]',
    ) as HTMLButtonElement
    // Toggle off and back on to reload config with approved=true
    toggle.click()
    await flush(15)
    toggle.click()
    await flush(15)
    assert.equal(rpc.calls.filter((c) => c.type === 'translate').length, 0)

    await new Promise((r) => setTimeout(r, 800))
    await flush(20)
    assert.equal(rpc.calls.filter((c) => c.type === 'translate').length, 1)
    assert.ok(container.querySelector('.translation')?.textContent?.includes('ZH:Wait for approval'))

    // Switching away from the text page while the edit is debounced must
    // not send it. The editor remains mounted when navigating the app.
    container.hidden = true
    textarea.value = 'Hidden editor'
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 800))
    await flush(10)
    assert.equal(rpc.calls.filter((c) => c.type === 'translate').length, 1)
    container.hidden = false

    // Disable autoTranslate -> subsequent typing does NOT auto-translate
    toggle.click()
    await flush(15)
    textarea.value = 'Manual only now'
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 800))
    await flush(10)
    assert.equal(rpc.calls.filter((c) => c.type === 'translate').length, 1)

    render(null, container)
    await flush(15)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('TextPage session history survives tab switches in App, restores entry, and clears', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#text' })
  const chromeEnv = installChromeFake()
  try {
    const rpc = mountTextRPC(chromeEnv)
    const { Provider } = await import('../../src/ui/common')
    const { App } = await import('../../src/ui/app')

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <App />
      </Provider>,
      container,
    )
    await flush(25)

    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    textarea.value = 'First history item'
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)
    ;(container.querySelector('.tool-footer button.primary') as HTMLButtonElement).click()
    await flush(25)

    // Change target language and translate a second item
    const targetSelect = container.querySelector(
      'select[aria-label="Target language"]',
    ) as HTMLSelectElement
    targetSelect.value = 'ja'
    targetSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    textarea.value = 'Second history item'
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)
    ;(container.querySelector('.tool-footer button.primary') as HTMLButtonElement).click()
    await flush(25)

    // Switch to Settings tab and back to Text tab -> history survives
    location.hash = '#settings'
    window.dispatchEvent(new Event('hashchange'))
    await flush(20)
    location.hash = '#text'
    window.dispatchEvent(new Event('hashchange'))
    await flush(20)

    const historyToggle = container.querySelector('.history-toggle') as HTMLButtonElement | null
    assert.ok(historyToggle)
    assert.equal(historyToggle.getAttribute('aria-expanded'), 'false')
    historyToggle.click()
    await flush(15)

    const items = [...container.querySelectorAll('.history-item')] as HTMLButtonElement[]
    assert.equal(items.length, 2)
    assert.ok(items[0].textContent?.includes('Second history item'))
    assert.ok(items[1].textContent?.includes('First history item'))

    // Restore first item -> restores input, output, and target language without marking stale
    items[1].click()
    await flush(25)
    assert.equal(textarea.value, 'First history item')
    assert.ok(container.querySelector('.translation')?.textContent?.includes('ZH:First history item'))
    assert.equal(rpc.getConfig().settings.target, 'zh-CN')
    assert.equal(container.querySelector('.stale-badge'), null)

    // Clear history
    const clearHistoryBtn = [...container.querySelectorAll('.history-header button')].find((b) =>
      /Clear/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    clearHistoryBtn.click()
    await flush(15)
    assert.equal(container.querySelector('.history-panel'), null)

    render(null, container)
    await flush(20)
  } finally {
    await dom.restore()
    chromeEnv.restore()
  }
})

test('pure helpers: splitSegments, joinedTranslation, isMacPlatform, and pushHistory cap/dedup', async () => {
  const { HISTORY_LIMIT, isMacPlatform, joinedTranslation, pushHistory, splitSegments } =
    await import('../../src/ui/text')
  const manyLines = 'a\n'.repeat(12000) + 'end'
  const bounded = splitSegments(manyLines)
  assert.equal(bounded.length, 1)
  assert.equal(bounded[0].source, manyLines)
  const segs = splitSegments('First\n\nSecond\nThird')
  assert.equal(segs.length, 3)
  assert.equal(segs[0].source, 'First')
  assert.equal(segs[0].delimiter, '\n\n')
  assert.equal(segs[1].source, 'Second')
  assert.equal(segs[1].delimiter, '\n')
  assert.equal(segs[2].source, 'Third')
  assert.equal(segs[2].delimiter, '')

  segs[0].translated = '一'
  segs[0].status = 'done'
  segs[1].status = 'error'
  segs[1].error = 'timeout'
  segs[2].translated = '三'
  segs[2].status = 'done'
  assert.equal(joinedTranslation(segs), '一\n\n三')

  assert.equal(isMacPlatform({ platform: 'MacIntel', userAgent: 'Mozilla/5.0' }), true)
  assert.equal(
    isMacPlatform({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }),
    true,
  )
  assert.equal(isMacPlatform({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' }), false)

  let list: HistoryEntry[] = []
  for (let i = 1; i <= HISTORY_LIMIT + 5; i++) {
    list = pushHistory(list, {
      id: i,
      source: 'en',
      target: 'zh-CN',
      input: `in-${i}`,
      translation: `out-${i}`,
      segments: [],
      provider: 'google',
    })
  }
  assert.equal(list.length, HISTORY_LIMIT)
  assert.equal(list[0].input, `in-${HISTORY_LIMIT + 5}`)

  // Deduplicates identical entry and moves it to front
  list = pushHistory(list, {
    id: 999,
    source: 'en',
    target: 'zh-CN',
    input: 'in-10',
    translation: 'out-10',
    segments: [],
    provider: 'google',
  })
  assert.equal(list.length, HISTORY_LIMIT)
  assert.equal(list[0].input, 'in-10')
  assert.equal(list.filter((e) => e.input === 'in-10').length, 1)
})
