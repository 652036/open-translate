import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { render } from 'preact'
import { defaults } from '../../src/shared/settings'
import type { Action, Config, PageState } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

test('Overlay.pickRegion highlights hovered containers, expands/shrinks, cancels on Escape, and hides in @media print', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/article' })
  const chromeEnv = installChromeFake()
  try {
    const { Overlay } = await import('../../src/content/overlay')
    const overlay = new Overlay(defaults('en-US'))
    const root = dom.closedRoots.get(overlay.host)!
    assert.ok(root)

    // Verify @media print hides :host
    const sheetCss = [...(root.adoptedStyleSheets ?? [])]
      .map((s) => [...s.cssRules].map((r) => r.cssText).join('\n'))
      .join('\n')
    const inlineCss = [...root.querySelectorAll('style')].map((s) => s.textContent).join('\n')
    assert.match(sheetCss + '\n' + inlineCss, /@media\s+print[\s\S]*:host[\s\S]*display:\s*none/i)

    document.body.innerHTML = `
      <main id="main">
        <section id="sec">
          <p id="p1"><span id="sp">Inline word</span> inside paragraph.</p>
        </section>
      </main>
    `
    const sec = document.getElementById('sec')!
    const p1 = document.getElementById('p1')!
    const sp = document.getElementById('sp')!
    sec.getBoundingClientRect = () => new DOMRect(10, 20, 400, 120)
    p1.getBoundingClientRect = () => new DOMRect(12, 24, 380, 40)

    // 1. Escape cancels cleanly without invoking callback
    let picked: HTMLElement | undefined
    overlay.pickRegion((el) => {
      picked = el
    })
    assert.ok(root.querySelector('.pick-bar'))
    sp.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 20, clientY: 30 }))
    const code = root.querySelector('.pick-bar code')!
    // Inline <span> should promote to its block container <p#p1>
    assert.equal(code.textContent, 'p#p1')

    // ArrowUp expands to parent <section#sec>, ArrowDown shrinks back to <p#p1>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    assert.equal(code.textContent, 'section#sec')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    assert.equal(code.textContent, 'p#p1')

    // Escape cancels picker
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    assert.equal(root.querySelector('.pick-bar'), null)
    assert.equal(picked, undefined)

    // 2. Clicking Expand button then clicking element selects parent container
    overlay.pickRegion((el) => {
      picked = el
    })
    p1.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 20, clientY: 30 }))
    const expandBtn = [...root.querySelectorAll('.pick-bar button')].find((b) =>
      /Expand|扩大/.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    assert.ok(expandBtn)
    expandBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(root.querySelector('.pick-bar code')?.textContent, 'section#sec')

    // Trusted click on page confirms current expanded candidate
    p1.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(picked, sec)
    assert.equal(root.querySelector('.pick-bar'), null)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Reader.startRegion scopes translation to chosen container including aside in article mode', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/docs' })
  const chromeEnv = installChromeFake()
  try {
    const translatedInputs: string[] = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: { text?: string } }
      if (m.type === 'translate') {
        translatedInputs.push(m.data.text ?? '')
        return { ok: true, value: { text: '译:' + (m.data.text ?? '') } }
      }
      return { ok: true, value: true }
    })

    document.body.innerHTML = `
      <main id="article">
        <p id="main-p">Main article paragraph that should remain untouched when picking sidebar.</p>
      </main>
      <aside id="sidebar">
        <p id="side-p">Sidebar card text that should be translated by region picker.</p>
      </aside>
    `
    const sidebar = document.getElementById('sidebar')!
    const mainP = document.getElementById('main-p')!
    const sideP = document.getElementById('side-p')!
    for (const el of [sidebar, mainP, sideP]) {
      el.style.visibility = 'visible'
      el.checkVisibility = () => true
      el.getBoundingClientRect = () => new DOMRect(0, 10, 400, 40)
    }

    const { Reader } = await import('../../src/content/reader')
    const s = { ...defaults('en-US'), scope: 'article' as const, target: 'zh-CN' as const }
    const reader = new Reader(s, undefined, () => {})
    reader.startRegion(sidebar)
    assert.equal(reader.running, true)
    assert.equal(reader.stats.total, 1)

    await reader.translateAll()
    assert.equal(reader.stats.done, 1)
    assert.equal(translatedInputs.length, 1)
    assert.match(translatedInputs[0], /Sidebar card text/)
    assert.equal(mainP.querySelector('[data-open-translate="translation"]'), null)
    assert.ok(sideP.querySelector('[data-open-translate="translation"]'))

    reader.stop()
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Reader.pause stops new IntersectionObserver requests while keeping rendered translations, and resume translates newly visible paragraphs', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/long' })
  const chromeEnv = installChromeFake()
  let ioCallback: IntersectionObserverCallback | undefined
  const OrigIO = globalThis.IntersectionObserver
  try {
    class MockIO {
      observed = new Set<Element>()
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb
      }
      observe(el: Element) {
        this.observed.add(el)
      }
      unobserve(el: Element) {
        this.observed.delete(el)
      }
      disconnect() {
        this.observed.clear()
      }
    }
    globalThis.IntersectionObserver = MockIO as unknown as typeof IntersectionObserver

    const calls: string[] = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: { text?: string } }
      if (m.type === 'translate') {
        calls.push(m.data.text ?? '')
        return { ok: true, value: { text: '译文: ' + (m.data.text ?? '') } }
      }
      return { ok: true, value: true }
    })

    document.body.innerHTML = `
      <main>
        <p id="p1">First paragraph already visible on screen.</p>
        <p id="p2">Second paragraph scrolled into view while paused.</p>
      </main>
    `
    const p1 = document.getElementById('p1')!
    const p2 = document.getElementById('p2')!
    p1.style.visibility = 'visible'
    p2.style.visibility = 'visible'
    p1.checkVisibility = () => true
    p2.checkVisibility = () => true
    p1.getBoundingClientRect = () => new DOMRect(0, 50, 400, 40)
    p2.getBoundingClientRect = () => new DOMRect(0, 100, 400, 40)

    const { Reader } = await import('../../src/content/reader')
    const reader = new Reader({ ...defaults('en-US'), target: 'zh-CN' }, undefined, () => {})
    reader.start('article')
    assert.equal(reader.stats.total, 2)
    assert.equal(reader.stats.scrollPaused, false)

    // First paragraph enters viewport
    ioCallback!(
      [{ target: p1, isIntersecting: true } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver,
    )
    await flush(30)
    assert.equal(reader.stats.done, 1)
    assert.ok(p1.querySelector('[data-open-translate="translation"]'))

    // User pauses scroll translation
    reader.pause()
    assert.equal(reader.scrollPaused, true)
    assert.equal(reader.stats.scrollPaused, true)
    // Rendered translation for p1 MUST remain in DOM
    assert.ok(p1.querySelector('[data-open-translate="translation"]'))

    // Second paragraph scrolls into view while paused -> must NOT fire API call
    ioCallback!(
      [{ target: p2, isIntersecting: true } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver,
    )
    await flush(30)
    assert.equal(calls.length, 1)
    assert.equal(reader.stats.done, 1)
    assert.equal(p2.querySelector('[data-open-translate="translation"]'), null)

    // User resumes -> p2 is now translated
    reader.resume()
    assert.equal(reader.scrollPaused, false)
    await flush(30)
    assert.equal(calls.length, 2)
    assert.equal(reader.stats.done, 2)
    assert.ok(p2.querySelector('[data-open-translate="translation"]'))

    reader.stop()
  } finally {
    globalThis.IntersectionObserver = OrigIO
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Reader.translateAll respects concurrency <= 4, supports cancellation, triggers window.print, and exports bilingual HTML/Text/Markdown in DOM order', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/guide' })
  const chromeEnv = installChromeFake()
  const origPrint = window.print
  const origRAF = globalThis.requestAnimationFrame
  try {
    let activeNow = 0
    let maxActive = 0
    let printCalls = 0
    window.print = () => {
      printCalls++
    }
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0)
      return 1
    }) as typeof requestAnimationFrame

    chromeEnv.setRuntimeSendHandler(async (msg) => {
      const m = msg as { type: string; data: { text?: string } }
      if (m.type === 'translate') {
        activeNow++
        maxActive = Math.max(maxActive, activeNow)
        await new Promise((r) => setTimeout(r, 10))
        activeNow--
        return { ok: true, value: { text: 'ZH:' + (m.data.text ?? '') } }
      }
      return { ok: true, value: true }
    })

    document.title = 'Sample Bilingual Guide'
    document.body.innerHTML = `
      <main>
        <h1 id="h1">Introduction to Open Translate</h1>
        <p id="p1">First paragraph with <code>inlineCode()</code> and <strong>bold text</strong>.</p>
        <p id="p2">Second offscreen paragraph for print testing.</p>
        <p id="p3">Third offscreen paragraph for concurrency testing.</p>
        <p id="p4">Fourth offscreen paragraph for concurrency testing.</p>
        <p id="p5">Fifth offscreen paragraph for concurrency testing.</p>
        <p id="p6">Sixth offscreen paragraph for concurrency testing.</p>
      </main>
    `
    for (const el of document.querySelectorAll('h1,p,code,strong')) {
      ;(el as HTMLElement).style.visibility = 'visible'
      ;(el as HTMLElement).checkVisibility = () => true
    }

    const { Reader } = await import('../../src/content/reader')
    const { exportBilingualHtml, exportBilingualMarkdown, exportBilingualText } =
      await import('../../src/content/export')

    const reader = new Reader({ ...defaults('en-US'), target: 'zh-CN' }, undefined, () => {})
    reader.start('article')
    assert.equal(reader.stats.total, 7)

    // 1. Cancellation via pause() prevents window.print()
    const cancelledRun = reader.translateAll({ print: true })
    reader.pause()
    const cancelledResult = await cancelledRun
    assert.equal(cancelledResult.cancelled, true)
    assert.equal(printCalls, 0)

    // Wait for any in-flight tasks from before pause to settle
    await flush(30)

    // 2. Full translateAll({ print: true }) finishes all segments with concurrency <= 4 and calls print()
    const result = await reader.translateAll({ print: true })
    assert.equal(result.completed, true)
    assert.equal(result.done, 7)
    assert.ok(maxActive <= 4, `expected concurrency <= 4, got ${maxActive}`)
    assert.equal(printCalls, 1)

    // 3. Bilingual export in DOM order with resolved inline markers
    const entries = reader.bilingualEntries()
    assert.equal(entries.length, 7)
    assert.equal(entries[0].source, 'Introduction to Open Translate')
    assert.equal(entries[0].translation, 'ZH:Introduction to Open Translate')
    assert.equal(entries[1].source, 'First paragraph with inlineCode() and bold text.')
    assert.equal(entries[1].translation, 'ZH:First paragraph with inlineCode() and bold text.')
    assert.ok(!entries[1].translation.includes('⟦'), 'markers must be resolved in exported text')

    const htmlOut = exportBilingualHtml('Sample Bilingual Guide', entries, 'dual', 'zh-CN')
    assert.equal(htmlOut.extension, 'html')
    assert.match(
      String(htmlOut.content),
      /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">/,
    )
    assert.match(String(htmlOut.content), /Introduction to Open Translate/)
    assert.match(String(htmlOut.content), /ZH:First paragraph with inlineCode\(\) and bold text\./)

    const mdOut = exportBilingualMarkdown('Sample Bilingual Guide', entries, 'dual')
    assert.equal(mdOut.extension, 'md')
    assert.match(String(mdOut.content), /# Sample Bilingual Guide/)
    assert.match(String(mdOut.content), /> ZH:Introduction to Open Translate/)

    const txtOut = exportBilingualText(entries, 'dual')
    assert.equal(txtOut.extension, 'txt')
    assert.match(String(txtOut.content), /Sixth offscreen paragraph for concurrency testing\./)

    reader.stop()
  } finally {
    window.print = origPrint
    globalThis.requestAnimationFrame = origRAF
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Print stylesheets hide userscript host and progress spinners', () => {
  const panelCss = readFileSync(new URL('../../src/userscript/panel.css', import.meta.url), 'utf8')
  const contentCss = readFileSync(new URL('../../public/content.css', import.meta.url), 'utf8')
  assert.match(panelCss, /@media\s+print[\s\S]*:host[\s\S]*display:\s*none\s*!important/i)
  assert.match(
    contentCss,
    /@media\s+print[\s\S]*\[data-open-translate=['"]progress['"]\][\s\S]*display:\s*none\s*!important/i,
  )
})

test('Extension Popup and Userscript Quick expose Region, Pause/Resume, Print, and Export controls', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/popup.html' })
  const chromeEnv = installChromeFake()
  try {
    const sentActions: Action[] = []
    let pageState: PageState = {
      running: true,
      scrollPaused: false,
      total: 4,
      done: 2,
      failed: 0,
      captions: false,
      blocked: false,
      scope: 'article',
      host: 'example.com',
    }
    const config: Config = {
      settings: defaults('en-US'),
      approved: true,
      configured: [],
    }
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string }
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      return { ok: true, value: true }
    })
    chromeEnv.setTabs([{ id: 7, active: true, url: 'https://example.com/article' }])
    chromeEnv.setTabSendHandler((_tabId, msg) => {
      const m = msg as { action: Action }
      if (m.action !== 'status') sentActions.push(m.action)
      if (m.action === 'pause') pageState = { ...pageState, scrollPaused: true }
      if (m.action === 'resume') pageState = { ...pageState, scrollPaused: false }
      return pageState
    })

    const { PopupRoot } = await import('../../src/ui/popup')
    const container = document.createElement('div')
    document.body.append(container)
    render(<PopupRoot />, container)
    await flush(40)
    await flush(40)

    const findBtn = (re: RegExp) =>
      [...container.querySelectorAll('button')].find((b) => re.test(b.textContent ?? '')) as
        HTMLButtonElement | undefined

    // Pause -> Resume
    const pauseBtn = findBtn(/Pause|暂停/)
    assert.ok(pauseBtn, 'Popup should render Pause button when running')
    pauseBtn.click()
    await flush(20)
    assert.ok(sentActions.includes('pause'))

    const resumeBtn = findBtn(/Resume|继续/)
    assert.ok(resumeBtn, 'Popup should switch to Resume button when scrollPaused')
    resumeBtn.click()
    await flush(20)
    assert.ok(sentActions.includes('resume'))

    // Export submenu -> HTML, Markdown, Copy
    const exportBtn = findBtn(/Export|导出/)
    assert.ok(exportBtn, 'Popup should render Export button')
    exportBtn.click()
    await flush(10)
    assert.ok(findBtn(/^HTML$/))
    assert.ok(findBtn(/^Markdown$/))
    const copyBtn = findBtn(/Copy|复制双语/)
    assert.ok(copyBtn)
    copyBtn.click()
    await flush(20)
    assert.ok(sentActions.includes('copyBilingual'))

    // Region and Print buttons exist
    assert.ok(findBtn(/Region|选区/))
    assert.ok(findBtn(/Print|打印/))

    render(null, container)
    await flush(10)

    // Userscript Quick panel exposes the same controls
    const prevUpdate = Object.getOwnPropertyDescriptor(globalThis, '__OT_UPDATE__')
    Object.defineProperty(globalThis, '__OT_UPDATE__', {
      value: {
        version: '0.7.3',
        name: 'Open Translate',
        namespace: 'https://github.com/652036/open-translate',
        metaURL:
          'https://raw.githubusercontent.com/652036/open-translate/main/userscript/open-translate.meta.js',
        downloadURL:
          'https://raw.githubusercontent.com/652036/open-translate/main/userscript/open-translate.user.js',
      },
      configurable: true,
      writable: true,
    })
    try {
      const { Session } = await import('../../src/ui/common')
      const { Quick } = await import('../../src/userscript/quick')
      const usActions: Action[] = []
      render(
        <Session.Provider
          value={{
            config,
            s: config.settings,
            t: (_zh, en) => en,
            save: async () => config,
            reload: async () => config,
            toast: () => {},
            error: () => {},
          }}
        >
          <Quick page={pageState} run={(a) => usActions.push(a)} open={() => {}} />
        </Session.Provider>,
        container,
      )
      await flush(20)

      findBtn(/Pause/)!.click()
      findBtn(/Region/)!.click()
      findBtn(/Print/)!.click()
      findBtn(/Export/)!.click()
      await flush(10)
      findBtn(/^HTML$/)!.click()
      assert.deepEqual(usActions, ['pause', 'region', 'print', 'exportHtml'])

      render(null, container)
      await flush(10)
    } finally {
      if (prevUpdate) Object.defineProperty(globalThis, '__OT_UPDATE__', prevUpdate)
      else delete (globalThis as Record<string, unknown>).__OT_UPDATE__
    }
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('mountPage dispatches pause, resume, region, print, and copyBilingual actions end-to-end', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/article' })
  const chromeEnv = installChromeFake()
  const origPrint = window.print
  const origRAF = globalThis.requestAnimationFrame
  let printed = 0
  let copiedText = ''
  try {
    window.print = () => {
      printed++
    }
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0)
      return 1
    }) as typeof requestAnimationFrame
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          copiedText = text
        },
      },
      configurable: true,
    })
    const config: Config = {
      settings: { ...defaults('en-US'), target: 'zh-CN', subtitles: false },
      approved: true,
      configured: [],
    }
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data?: { text?: string } }
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      if (m.type === 'translate') return { ok: true, value: { text: '译:' + (m.data?.text ?? '') } }
      return { ok: true, value: true }
    })

    document.title = 'Region Test Article'
    document.body.innerHTML = `
      <main>
        <p id="main-p">Main paragraph that should stay untranslated when region is picked.</p>
      </main>
      <section id="target-box">
        <p id="box-p">Picked region paragraph for end-to-end test.</p>
      </section>
    `
    for (const el of document.querySelectorAll('main,section,p')) {
      ;(el as HTMLElement).style.visibility = 'visible'
      ;(el as HTMLElement).checkVisibility = () => true
      ;(el as HTMLElement).getBoundingClientRect = () => new DOMRect(0, 10, 400, 40)
    }

    const { mountPage } = await import('../../src/content/page')
    const action = (await mountPage())!
    assert.ok(action)

    // Pick region action opens picker, clicking #target-box starts region translation
    await action('region')
    const targetBox = document.getElementById('target-box')!
    targetBox.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 20, clientY: 20 }))
    targetBox.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(20)
    const afterRegion = await action('status')
    assert.equal(afterRegion.running, true)
    assert.equal(afterRegion.total, 1)

    // Pause & resume via action()
    const paused = await action('pause')
    assert.equal(paused.scrollPaused, true)
    const resumed = await action('resume')
    assert.equal(resumed.scrollPaused, false)

    // Print translates all remaining segments and triggers window.print()
    await action('print')
    await flush(40)
    assert.equal(printed, 1)

    // Copy bilingual Markdown
    await action('copyBilingual')
    await flush(30)
    assert.match(copiedText, /Picked region paragraph for end-to-end test\./)
    assert.match(copiedText, /> 译:Picked region paragraph for end-to-end test\./)

    await action('stop')
  } finally {
    window.print = origPrint
    globalThis.requestAnimationFrame = origRAF
    chromeEnv.restore()
    await dom.restore()
  }
})
