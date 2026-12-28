import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults, type Bookmark, type Term } from '../../src/shared/settings'
import type { Config } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM } from './helpers/happy-dom'

function mountLibraryRPC(
  chromeEnv: ReturnType<typeof installChromeFake>,
  options: { glossary?: Term[]; bookmarks?: Bookmark[] } = {},
) {
  let config: Config = {
    settings: {
      ...defaults('en-US'),
      glossary: options.glossary ?? [],
    },
    approved: true,
    configured: [],
  }
  let bookmarks: Bookmark[] = options.bookmarks ? structuredClone(options.bookmarks) : []
  let itemsCalls = 0
  const calls: Array<{ type: string; data: unknown }> = []

  chromeEnv.setRuntimeSendHandler((msg) => {
    const m = msg as { type: string; data: unknown }
    calls.push(m)
    if (m.type === 'config') return { ok: true, value: structuredClone(config) }
    if (m.type === 'save') {
      const { patch } = m.data as { patch: Partial<Config['settings']> }
      config = { ...config, settings: { ...config.settings, ...patch } }
      return { ok: true, value: structuredClone(config) }
    }
    if (m.type === 'items') {
      itemsCalls++
      return { ok: true, value: structuredClone(bookmarks) }
    }
    if (m.type === 'forget') {
      bookmarks = bookmarks.filter((b) => b.id !== m.data)
      return { ok: true, value: structuredClone(bookmarks) }
    }
    return { ok: true, value: true }
  })

  return {
    calls,
    getConfig: () => config,
    getItemsCalls: () => itemsCalls,
    setBookmarks: (next: Bookmark[]) => {
      bookmarks = structuredClone(next)
    },
  }
}

function makeFakeFile(name: string, content: string, sizeOverride?: number): File {
  return {
    name,
    size: sizeOverride ?? content.length,
    text: async () => content,
  } as unknown as File
}

function triggerFileImport(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, 'files', {
    value: [file],
    configurable: true,
  })
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function installDownloadSpy() {
  const origCreate = URL.createObjectURL
  const origRevoke = URL.revokeObjectURL
  const origSetTimeout = globalThis.setTimeout
  const blobs: Blob[] = []
  const timers: ReturnType<typeof setTimeout>[] = []

  URL.createObjectURL = ((blob: Blob) => {
    blobs.push(blob)
    return `blob:test-${blobs.length}`
  }) as typeof URL.createObjectURL
  URL.revokeObjectURL = () => {}
  globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
    const handle = origSetTimeout(...args)
    if (args[1] === 30000) {
      handle.unref?.()
      timers.push(handle)
    }
    return handle
  }) as typeof setTimeout

  return {
    blobs,
    restore() {
      for (const h of timers) clearTimeout(h)
      URL.createObjectURL = origCreate
      URL.revokeObjectURL = origRevoke
      globalThis.setTimeout = origSetTimeout
    },
  }
}

test('Glossary supports add with target, edit, cancel, remove, merge dedupe, search, and pagination', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#glossary' })
  const chromeEnv = installChromeFake()
  const downloads = installDownloadSpy()
  const container = document.createElement('div')
  document.body.append(container)
  try {
    const rpcState = mountLibraryRPC(chromeEnv, {
      glossary: [{ from: 'API', to: '接口' }],
    })
    const { Provider } = await import('../../src/ui/common')
    const { Glossary } = await import('../../src/ui/library')

    let scrollCalls = 0
    window.scrollTo = () => {
      scrollCalls++
    }

    render(
      <Provider>
        <Glossary />
      </Provider>,
      container,
    )
    await flush(25)

    const inputs = () => [...container.querySelectorAll<HTMLInputElement>('.term-form input')]
    const targetSelect = () => container.querySelector<HTMLSelectElement>('.term-form select')!
    const submitForm = () =>
      container
        .querySelector('.term-form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))

    // 1. Add a term with a specific target language
    inputs()[0].value = 'Kernel'
    inputs()[0].dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    inputs()[1].value = '内核'
    inputs()[1].dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    targetSelect().value = 'zh-CN'
    targetSelect().dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    submitForm()
    await flush(25)
    assert.ok(
      rpcState
        .getConfig()
        .settings.glossary.some((g) => g.from === 'Kernel' && g.to === '内核' && g.target === 'zh-CN'),
    )

    // 2. Merge deduplication: adding 'api' (case-insensitive) for all languages updates 'API' instead of duplicating
    inputs()[0].value = 'api'
    inputs()[0].dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    inputs()[1].value = '应用程序接口'
    inputs()[1].dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    submitForm()
    await flush(25)
    assert.equal(rpcState.getConfig().settings.glossary.length, 2)
    assert.ok(rpcState.getConfig().settings.glossary.some((g) => g.to === '应用程序接口'))

    // 3. Edit an existing term and cancel edit
    const editBtn = () => container.querySelector<HTMLButtonElement>('.term-item button[title="Edit"]')!
    assert.ok(editBtn())
    editBtn().click()
    await flush(15)
    assert.equal(scrollCalls, 1)
    assert.ok(container.querySelector('h2')?.textContent?.includes('Edit term'))
    const cancelBtn = container.querySelector<HTMLButtonElement>('button[title="Cancel"]')!
    assert.ok(cancelBtn)
    cancelBtn.click()
    await flush(15)
    assert.ok(container.querySelector('h2')?.textContent?.includes('New term'))
    assert.equal(inputs()[0].value, '')

    // 4. Edit and save replacement term
    editBtn().click()
    await flush(15)
    inputs()[0].value = 'UpdatedTerm'
    inputs()[0].dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    inputs()[1].value = '已更新'
    inputs()[1].dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    submitForm()
    await flush(25)
    assert.ok(rpcState.getConfig().settings.glossary.some((g) => g.from === 'UpdatedTerm'))

    // 5. Search filtering (match & no-match)
    const searchInput = container.querySelector<HTMLInputElement>('.search input')!
    searchInput.value = '已更新'
    searchInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    assert.equal(container.querySelectorAll('.term-item').length, 1)

    searchInput.value = 'no-such-term'
    searchInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    assert.ok(container.textContent?.includes('No matching terms'))

    searchInput.value = ''
    searchInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)

    // 6. Export JSON downloads serialized glossary
    const exportBtn = [...container.querySelectorAll<HTMLButtonElement>('.foot-row button')].find((b) =>
      /Export/i.test(b.textContent ?? ''),
    )!
    assert.equal(exportBtn.disabled, false)
    exportBtn.click()
    assert.equal(downloads.blobs.length, 1)
    const exported = JSON.parse(await downloads.blobs[0].text()) as Term[]
    assert.equal(exported.length, rpcState.getConfig().settings.glossary.length)

    // 7. Remove term
    const countBefore = rpcState.getConfig().settings.glossary.length
    container.querySelector<HTMLButtonElement>('.term-item button[title="Remove"]')!.click()
    await flush(20)
    assert.equal(rpcState.getConfig().settings.glossary.length, countBefore - 1)

    // 8. Pagination (>40 terms shows 40 initially, then "Show more" loads the rest)
    render(null, container)
    await flush(15)
    const manyTerms: Term[] = Array.from({ length: 45 }, (_, i) => ({
      from: `Term-${i}`,
      to: `译词-${i}`,
    }))
    mountLibraryRPC(chromeEnv, { glossary: manyTerms })
    render(
      <Provider>
        <Glossary />
      </Provider>,
      container,
    )
    await flush(25)
    assert.equal(container.querySelectorAll('.term-item').length, 40)
    const showMoreBtn = container.querySelector<HTMLButtonElement>('button.link')!
    assert.ok(showMoreBtn.textContent?.includes('Show more'))
    showMoreBtn.click()
    await flush(15)
    assert.equal(container.querySelectorAll('.term-item').length, 45)
  } finally {
    render(null, container)
    await flush(15)
    downloads.restore()
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Glossary validates JSON/TSV imports, file size, malformed entries, and the 2000-term merge limit', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#glossary' })
  const chromeEnv = installChromeFake()
  const container = document.createElement('div')
  document.body.append(container)
  try {
    const rpcState = mountLibraryRPC(chromeEnv, { glossary: [] })
    const { Provider } = await import('../../src/ui/common')
    const { Glossary } = await import('../../src/ui/library')

    render(
      <Provider>
        <Glossary />
      </Provider>,
      container,
    )
    await flush(25)

    // Empty glossary disables Export and shows empty state
    assert.ok(container.textContent?.includes('Start with a frequently used term'))
    const exportBtn = [...container.querySelectorAll<HTMLButtonElement>('.foot-row button')].find((b) =>
      /Export/i.test(b.textContent ?? ''),
    )!
    assert.equal(exportBtn.disabled, true)

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!
    assert.ok(fileInput)

    // Import button clicks hidden file input
    let fileInputClicked = false
    fileInput.click = () => {
      fileInputClicked = true
    }
    const importBtn = [...container.querySelectorAll<HTMLButtonElement>('.foot-row button')].find((b) =>
      /Import/i.test(b.textContent ?? ''),
    )!
    importBtn.click()
    assert.equal(fileInputClicked, true)

    // 1. Valid JSON import
    triggerFileImport(
      fileInput,
      makeFakeFile(
        'terms.json',
        JSON.stringify([
          { from: '  WebGPU ', to: ' WebGPU ', target: 'zh-CN' },
          { from: 'Shader', to: '着色器' },
        ]),
      ),
    )
    await flush(25)
    assert.equal(rpcState.getConfig().settings.glossary.length, 2)
    assert.ok(container.querySelector('.notice')?.textContent?.includes('Glossary merged'))

    // 2. Valid headerless TSV import with CRLF, blank line, and optional target
    triggerFileImport(
      fileInput,
      makeFakeFile('terms.tsv', 'Shader\t着色程序\r\n\r\nPipeline\t管线\tzh-CN\r\n'),
    )
    await flush(25)
    assert.equal(rpcState.getConfig().settings.glossary.length, 3)
    assert.ok(
      rpcState.getConfig().settings.glossary.some((g) => g.from === 'Shader' && g.to === '着色程序'),
    )
    assert.ok(
      rpcState.getConfig().settings.glossary.some((g) => g.from === 'Pipeline' && g.target === 'zh-CN'),
    )

    // 3. Invalid imports: file too large (>2MB), malformed JSON, empty array, overlong from/to, invalid target
    const invalidFiles = [
      makeFakeFile('huge.json', '[]', 2_000_001),
      makeFakeFile('broken.json', '{not-json'),
      makeFakeFile('empty.json', '[]'),
      makeFakeFile('long-from.json', JSON.stringify([{ from: 'a'.repeat(101), to: 'b' }])),
      makeFakeFile('long-to.json', JSON.stringify([{ from: 'a', to: 'b'.repeat(201) }])),
      makeFakeFile('bad-target.json', JSON.stringify([{ from: 'a', to: 'b', target: 'xx-INVALID' }])),
      makeFakeFile('missing-col.tsv', 'OnlyOneColumn\n'),
    ]
    for (const bad of invalidFiles) {
      const beforeLen = rpcState.getConfig().settings.glossary.length
      triggerFileImport(fileInput, bad)
      await flush(20)
      assert.equal(rpcState.getConfig().settings.glossary.length, beforeLen, `${bad.name} must fail`)
      assert.ok(container.querySelector('.notice.danger'), `${bad.name} must show error notice`)
    }

    // 4. 2000-term merge limit error on submit & import
    render(null, container)
    await flush(15)
    const fullGlossary: Term[] = Array.from({ length: 2000 }, (_, i) => ({
      from: `word-${i}`,
      to: `译-${i}`,
    }))
    const fullRpc = mountLibraryRPC(chromeEnv, { glossary: fullGlossary })
    render(
      <Provider>
        <Glossary />
      </Provider>,
      container,
    )
    await flush(25)

    const formInputs = [...container.querySelectorAll<HTMLInputElement>('.term-form input')]
    formInputs[0].value = 'word-2001'
    formInputs[0].dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    formInputs[1].value = '译-2001'
    formInputs[1].dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    container
      .querySelector('.term-form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush(20)
    assert.equal(fullRpc.getConfig().settings.glossary.length, 2000)
    assert.ok(container.querySelector('.notice.danger'))
  } finally {
    render(null, container)
    await flush(15)
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Library refreshes on window focus, filters search, escapes CSV formulas, runs flashcard review, and paginates', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#library' })
  const chromeEnv = installChromeFake()
  const downloads = installDownloadSpy()
  const container = document.createElement('div')
  document.body.append(container)
  try {
    const t0 = Date.UTC(2026, 0, 15, 12, 0, 0)
    const initialBookmarks: Bookmark[] = [
      {
        id: 'b1',
        original: '=CMD("calc")',
        translation: '  +1+1 "quoted"',
        source: 'en',
        target: 'zh-CN',
        created: t0,
      },
      {
        id: 'b2',
        original: '-danger',
        translation: '@mention',
        source: 'en',
        target: 'zh-CN',
        created: t0 + 1000,
      },
    ]
    const rpcState = mountLibraryRPC(chromeEnv, { bookmarks: initialBookmarks })
    const { Provider } = await import('../../src/ui/common')
    const { Library } = await import('../../src/ui/library')

    render(
      <Provider>
        <Library />
      </Provider>,
      container,
    )
    await flush(25)

    assert.equal(rpcState.getItemsCalls(), 1)
    assert.equal(container.querySelectorAll('article.saved').length, 2)

    // 1. Window focus refreshes items from rpc('items')
    rpcState.setBookmarks([
      ...initialBookmarks,
      {
        id: 'b3',
        original: 'Plain phrase',
        translation: '普通短语',
        source: 'en',
        target: 'zh-CN',
        created: t0 + 2000,
      },
    ])
    window.dispatchEvent(new Event('focus'))
    await flush(25)
    assert.equal(rpcState.getItemsCalls(), 2)
    assert.equal(container.querySelectorAll('article.saved').length, 3)

    // 2. CSV export escapes formula injection (=, +, -, @ with or without leading spaces) and quotes
    const csvBtn = [...container.querySelectorAll<HTMLButtonElement>('.page-heading button')].find((b) =>
      b.textContent?.includes('CSV'),
    )!
    csvBtn.click()
    assert.equal(downloads.blobs.length, 1)
    const csvBytes = new Uint8Array(await downloads.blobs[0].arrayBuffer())
    assert.deepEqual([...csvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV must begin with UTF-8 BOM')
    const csvText = await downloads.blobs[0].text()
    assert.ok(csvText.startsWith('Original,Translation,From,To,Date\r\n'))
    assert.ok(
      csvText.includes(`"'=CMD(""calc"")","'  +1+1 ""quoted""","en","zh-CN","2026-01-15T12:00:00.000Z"`),
    )
    assert.ok(csvText.includes(`"'-danger","'@mention","en","zh-CN","2026-01-15T12:00:01.000Z"`))
    assert.ok(csvText.includes(`"Plain phrase","普通短语","en","zh-CN","2026-01-15T12:00:02.000Z"`))

    // 3. Search filtering & empty state
    const searchInput = container.querySelector<HTMLInputElement>('.search input')!
    searchInput.value = 'Plain'
    searchInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    assert.equal(container.querySelectorAll('article.saved').length, 1)

    searchInput.value = 'does-not-exist'
    searchInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)
    assert.ok(container.textContent?.includes('No matches'))

    searchInput.value = ''
    searchInput.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(15)

    // 4. Flashcard review navigation: start -> reveal -> next -> done, plus early Finish
    const reviewBtn = () =>
      [...container.querySelectorAll<HTMLButtonElement>('.page-heading button')].find((b) =>
        /Review|Finish/i.test(b.textContent ?? ''),
      )!
    reviewBtn().click()
    await flush(15)
    assert.ok(container.querySelector('.study small')?.textContent?.includes('1 / 3'))
    assert.equal(container.querySelector('.study p'), null)

    const revealBtn = container.querySelector<HTMLButtonElement>('.study button.secondary')!
    assert.ok(revealBtn.textContent?.includes('Reveal translation'))
    revealBtn.click()
    await flush(15)
    assert.ok(container.querySelector('.study p')?.textContent?.includes('+1+1'))

    // Next -> card 2/3, translation hidden again
    container.querySelector<HTMLButtonElement>('.study button.link')!.click()
    await flush(15)
    assert.ok(container.querySelector('.study small')?.textContent?.includes('2 / 3'))
    assert.equal(container.querySelector('.study p'), null)

    // Next -> card 3/3 shows "Done", clicking exits review
    container.querySelector<HTMLButtonElement>('.study button.link')!.click()
    await flush(15)
    const doneBtn = container.querySelector<HTMLButtonElement>('.study button.link')!
    assert.ok(doneBtn.textContent?.includes('Done'))
    doneBtn.click()
    await flush(15)
    assert.equal(container.querySelector('.study'), null)

    // Start review and exit early via Finish button
    reviewBtn().click()
    await flush(15)
    assert.ok(container.querySelector('.study'))
    assert.ok(reviewBtn().textContent?.includes('Finish'))
    reviewBtn().click()
    await flush(15)
    assert.equal(container.querySelector('.study'), null)

    // 5. Remove bookmark
    container.querySelector<HTMLButtonElement>('article.saved button[title="Remove"]')!.click()
    await flush(20)
    assert.equal(container.querySelectorAll('article.saved').length, 2)

    // 6. Pagination (>30 bookmarks renders 30 initially, then "Show more" reveals rest)
    const manyBookmarks: Bookmark[] = Array.from({ length: 34 }, (_, i) => ({
      id: `m-${i}`,
      original: `Item ${i}`,
      translation: `条目 ${i}`,
      source: 'en',
      target: 'zh-CN',
      created: t0 + i * 1000,
    }))
    rpcState.setBookmarks(manyBookmarks)
    window.dispatchEvent(new Event('focus'))
    await flush(25)
    assert.equal(container.querySelectorAll('article.saved').length, 30)
    const moreBtn = [...container.querySelectorAll<HTMLButtonElement>('button.secondary')].find((b) =>
      b.textContent?.includes('Show more'),
    )!
    moreBtn.click()
    await flush(15)
    assert.equal(container.querySelectorAll('article.saved').length, 34)
  } finally {
    render(null, container)
    await flush(15)
    downloads.restore()
    chromeEnv.restore()
    await dom.restore()
  }
})
