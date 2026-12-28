import assert from 'node:assert/strict'
import test from 'node:test'
import type { Segment } from '../../src/content/segments'
import type { Rendered } from '../../src/content/render'
import { flush, installHappyDOM } from './helpers/happy-dom'

type Block = { item: Segment; rendered?: Rendered }

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return new DOMRect(left, top, width, height)
}

function makeSegment(parent: HTMLElement, nodes: Node[], marks: Segment['marks'] = []): Segment {
  return {
    parent,
    nodes,
    text: parent.textContent ?? '',
    marks,
    hint: '',
  }
}

function makeScrollable(el: HTMLElement, scrollTop: number, scrollHeight = 2000, clientHeight = 600) {
  let top = scrollTop
  const scrollByCalls: Array<{ top: number; behavior?: string }> = []
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true })
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true })
  Object.defineProperty(el, 'scrollTop', {
    get: () => top,
    set: (v: number) => {
      top = v
    },
    configurable: true,
  })
  el.scrollBy = ((arg: ScrollToOptions | number, y?: number) => {
    const delta = typeof arg === 'number' ? (y ?? 0) : (arg.top ?? 0)
    scrollByCalls.push({
      top: delta,
      behavior: typeof arg === 'object' ? arg.behavior : undefined,
    })
    top += delta
  }) as typeof el.scrollBy
  return {
    scrollByCalls,
    getScrollTop: () => top,
    setScrollTop: (v: number) => {
      top = v
    },
  }
}

test('readingPosition handles guards, atPoint overlays/shadow-roots/siblings, and scrollContainer detection', async () => {
  // Install on x.com BEFORE importing reading-position so twitter === true for followLayout tests too.
  const dom = installHappyDOM({ url: 'https://x.com/alice/status/123', width: 1000, height: 800 })
  try {
    const { readingPosition } = await import('../../src/content/reading-position')

    const scrollingEl = document.documentElement
    Object.defineProperty(document, 'scrollingElement', {
      value: scrollingEl,
      configurable: true,
    })
    const rootScroll = makeScrollable(scrollingEl, 0)

    // 1. Empty tasks returns undefined
    assert.equal(readingPosition(new Map()), undefined)

    // 2. Build a shadow-root hosted block + overlay + sibling translation
    const outerHost = document.createElement('div')
    document.body.append(outerHost)
    const outerShadow = outerHost.attachShadow({ mode: 'open' })

    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    const nestedScroll = makeScrollable(scroller, 200, 1500, 500)
    outerShadow.append(scroller)

    const p = document.createElement('p')
    const pText = document.createTextNode('Original paragraph text')
    p.append(pText)
    scroller.append(p)

    const siblingTranslation = document.createElement('div')
    siblingTranslation.dataset.openTranslate = 'translation'
    scroller.append(siblingTranslation)

    const overlay = document.createElement('span')
    overlay.dataset.openTranslate = 'progress'
    document.body.append(overlay)

    let pTop = 200
    p.getBoundingClientRect = () => rect(100, pTop, 600, 80)
    siblingTranslation.getBoundingClientRect = () => rect(100, pTop + 80, 600, 80)

    const seg = makeSegment(p, [pText])
    const rendered = { host: siblingTranslation } as unknown as Rendered
    const tasks = new Map<HTMLElement, readonly Block[]>([[p, [{ item: seg, rendered }]]])

    // Guard: document.hidden === true
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    assert.equal(readingPosition(tasks, p), undefined)
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })

    // Guard: changing element is below y + 48 (y = 800 * 0.3 = 240, y + 48 = 288)
    pTop = 400
    assert.equal(readingPosition(tasks, p), undefined)
    pTop = 200

    // Guard: atPoint hits nothing
    dom.setElementFromPoint(() => null)
    assert.equal(readingPosition(tasks, p), undefined)

    // Hit overlay -> elementsFromPoint skips overlay -> traverses outerHost.shadowRoot -> finds sibling translation
    dom.setElementFromPoint((_x, _y, root) => {
      if (root === document) return overlay
      if (root === outerShadow) return siblingTranslation
      return null
    })
    dom.setElementsFromPoint(() => [overlay, outerHost])

    const finishNested = readingPosition(tasks, p)
    assert.equal(typeof finishNested, 'function')

    // Simulate layout shift of +35px and call finish
    pTop = 235
    finishNested!()
    assert.deepEqual(nestedScroll.scrollByCalls, [{ top: 35, behavior: 'instant' }])

    // Fixed ancestor stops scrollContainer search -> returns undefined
    const fixedWrap = document.createElement('div')
    fixedWrap.style.position = 'fixed'
    const fixedP = document.createElement('p')
    const fixedText = document.createTextNode('Sticky/fixed text')
    fixedP.append(fixedText)
    fixedWrap.append(fixedP)
    document.body.append(fixedWrap)
    fixedP.getBoundingClientRect = () => rect(100, 200, 500, 60)

    const fixedTasks = new Map<HTMLElement, readonly Block[]>([
      [fixedP, [{ item: makeSegment(fixedP, [fixedText]) }]],
    ])
    dom.setElementFromPoint(() => fixedP)
    assert.equal(readingPosition(fixedTasks, fixedP), undefined)

    // Fallback to document.scrollingElement when root scrollTop > 0
    const rootP = document.createElement('p')
    const rootText = document.createTextNode('Root scrolled paragraph')
    rootP.append(rootText)
    document.body.append(rootP)
    let rootPTop = 200
    rootP.getBoundingClientRect = () => rect(100, rootPTop, 500, 60)
    const rootTasks = new Map<HTMLElement, readonly Block[]>([
      [rootP, [{ item: makeSegment(rootP, [rootText]) }]],
    ])
    dom.setElementFromPoint(() => rootP)

    // scrollTop === 0 -> no scroller
    rootScroll.setScrollTop(0)
    assert.equal(readingPosition(rootTasks, rootP), undefined)

    // scrollTop > 0 -> uses scrollingElement
    rootScroll.setScrollTop(150)
    const finishRoot = readingPosition(rootTasks, rootP)
    assert.ok(finishRoot)
    rootPTop = 220
    finishRoot!()
    assert.deepEqual(rootScroll.scrollByCalls, [{ top: 20, behavior: 'instant' }])
  } finally {
    await dom.restore()
  }
})

test('readingPosition splits paragraphs on newlines and <br>, tracks shadow translation text, and handles trackText', async () => {
  const dom = installHappyDOM({ url: 'https://x.com/alice/status/456', width: 1000, height: 800 })
  try {
    const { readingPosition } = await import('../../src/content/reading-position')

    const scrollingEl = document.documentElement
    Object.defineProperty(document, 'scrollingElement', {
      value: scrollingEl,
      configurable: true,
    })
    const rootScroll = makeScrollable(scrollingEl, 300)

    // Paragraph with newline text node, <br>, and ignored button
    const p = document.createElement('div')
    const t1 = document.createTextNode('First line\nSecond line')
    const br = document.createElement('br')
    const span = document.createElement('span')
    const t2 = document.createTextNode('Third line')
    span.append(t2)
    const btn = document.createElement('button')
    btn.textContent = 'Show more'
    p.append(t1, br, span, btn)
    document.body.append(p)

    // Translation host inside parent with shadowRoot .text containing <br>
    const trHost = document.createElement('div')
    trHost.dataset.openTranslate = 'translation'
    const trShadow = trHost.attachShadow({ mode: 'open' })
    const trTextBox = document.createElement('div')
    trTextBox.className = 'text'
    trTextBox.append(
      document.createTextNode('第一行'),
      document.createElement('br'),
      document.createTextNode('第二行'),
      document.createElement('br'),
      document.createTextNode('第三行'),
    )
    trShadow.append(trTextBox)
    p.append(trHost)

    p.getBoundingClientRect = () => rect(100, 100, 600, 300)
    trHost.getBoundingClientRect = () => rect(100, 100, 600, 300)

    // Stub Range.prototype.getBoundingClientRect based on range content
    let shift = 0
    const origGetBCR = Range.prototype.getBoundingClientRect
    Range.prototype.getBoundingClientRect = function () {
      const txt = this.toString()
      if (txt.includes('First') || txt.includes('第一行')) return rect(100, 120 + shift, 500, 40)
      if (txt.includes('Second') || txt.includes('第二行')) return rect(100, 220 + shift, 500, 40)
      if (txt.includes('Third') || txt.includes('第三行')) return rect(100, 320 + shift, 500, 40)
      return rect(100, 120 + shift, 500, 200)
    }

    try {
      const seg = makeSegment(p, [t1, br, span, btn], [{ type: 'newline' }, { type: 'br' }])
      const rendered = { host: trHost } as unknown as Rendered
      const tasks = new Map<HTMLElement, readonly Block[]>([[p, [{ item: seg, rendered }]]])

      // 1. Hit on source (trHost positioned below y so onTranslation = false)
      trHost.getBoundingClientRect = () => rect(100, 500, 600, 100)
      dom.setElementFromPoint(() => p)
      const finishSource = readingPosition(tasks, p)
      assert.ok(finishSource)
      shift = 45
      finishSource!()
      assert.deepEqual(rootScroll.scrollByCalls.at(-1), { top: 45, behavior: 'instant' })

      // 2. Hit on translation host (onTranslation = true) -> reads shadowRoot .text paragraphs
      shift = 0
      trHost.getBoundingClientRect = () => rect(100, 100, 600, 300)
      dom.setElementFromPoint(() => trHost)
      const finishTr = readingPosition(tasks, p)
      assert.ok(finishTr)
      shift = 30
      finishTr!()
      assert.deepEqual(rootScroll.scrollByCalls.at(-1), { top: 30, behavior: 'instant' })

      // 3. trackText branch (no newline/br marks, parentBox.top < 0 -> uses portion + textBox)
      shift = 0
      const plainP = document.createElement('p')
      const plainText = document.createTextNode('Tall paragraph')
      plainP.append(plainText)
      document.body.append(plainP)
      plainP.getBoundingClientRect = () => rect(100, -100, 600, 500)
      Range.prototype.getBoundingClientRect = () => rect(100, -100 + shift, 600, 500)
      const plainTasks = new Map<HTMLElement, readonly Block[]>([
        [plainP, [{ item: makeSegment(plainP, [plainText]) }]],
      ])
      dom.setElementFromPoint(() => plainP)
      const finishPlain = readingPosition(plainTasks, plainP)
      assert.ok(finishPlain)
      shift = 25
      finishPlain!()
      assert.deepEqual(rootScroll.scrollByCalls.at(-1), { top: 25, behavior: 'instant' })
    } finally {
      Range.prototype.getBoundingClientRect = origGetBCR
    }
  } finally {
    await dom.restore()
  }
})

test('readingPosition followLayout runs two-frame settling and aborts on input, recycling, or manual scroll', async () => {
  const dom = installHappyDOM({ url: 'https://x.com/alice/status/789', width: 1000, height: 800 })
  try {
    const { readingPosition } = await import('../../src/content/reading-position')

    const scrollingEl = document.documentElement
    Object.defineProperty(document, 'scrollingElement', {
      value: scrollingEl,
      configurable: true,
    })
    const rootScroll = makeScrollable(scrollingEl, 400)

    const p = document.createElement('p')
    const t = document.createTextNode('Virtualized feed item')
    p.append(t)
    document.body.append(p)

    let pTop = 200
    p.getBoundingClientRect = () => rect(100, pTop, 600, 80)
    const tasks = new Map<HTMLElement, readonly Block[]>([[p, [{ item: makeSegment(p, [t]) }]]])
    dom.setElementFromPoint(() => p)

    // 1. Two-frame settling: calling without `changing` triggers followLayout on twitter
    const finish1 = readingPosition(tasks)
    assert.ok(finish1)
    pTop = 215
    finish1!()
    assert.equal(rootScroll.scrollByCalls.length, 1)
    assert.equal(rootScroll.scrollByCalls[0].top, 15)

    // Shift again before frame 1
    pTop = 225
    await flush(30)
    // Frame 1 adjusts by +10 (225 - 215 = 10, wait: before=200, so delta = 225 - 200 = 25)
    assert.ok(rootScroll.scrollByCalls.length >= 2)

    // 2. Abort on user input (wheel event) before frame 1 runs
    rootScroll.scrollByCalls.length = 0
    pTop = 200
    const finish2 = readingPosition(tasks)
    assert.ok(finish2)
    finish2!()
    window.dispatchEvent(new Event('wheel'))
    pTop = 260
    await flush(30)
    assert.equal(rootScroll.scrollByCalls.length, 0, 'wheel event must abort followLayout')

    // 3. Abort on row recycling (textContent mutation)
    pTop = 200
    const finish3 = readingPosition(tasks)
    assert.ok(finish3)
    finish3!()
    t.data = 'Recycled tweet content'
    pTop = 270
    await flush(30)
    assert.equal(rootScroll.scrollByCalls.length, 0, 'textContent change must abort followLayout')

    // 4. Abort on manual scroll drift (>= 1px)
    pTop = 200
    const finish4 = readingPosition(tasks)
    assert.ok(finish4)
    finish4!()
    rootScroll.setScrollTop(rootScroll.getScrollTop() + 50)
    pTop = 280
    await flush(30)
    assert.equal(rootScroll.scrollByCalls.length, 0, 'manual scroll must abort followLayout')
  } finally {
    await dom.restore()
  }
})

test('readingPosition skips ruby annotation tags when measuring paragraph ranges', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/ruby-scroll', width: 1000, height: 800 })
  try {
    const { readingPosition } = await import('../../src/content/reading-position')

    const scrollingEl = document.documentElement
    Object.defineProperty(document, 'scrollingElement', {
      value: scrollingEl,
      configurable: true,
    })
    const rootScroll = makeScrollable(scrollingEl, 300)

    const p = document.createElement('p')
    const ruby1 = document.createElement('ruby')
    ruby1.innerHTML = '東京<rp>(</rp><rt>とうきょう</rt><rp>)</rp>'
    const br = document.createElement('br')
    const ruby2 = document.createElement('ruby')
    ruby2.innerHTML = '<rb>大阪</rb><rt>おおさか</rt><rtc>Osaka</rtc>'
    p.append(ruby1, br, ruby2)
    document.body.append(p)
    p.getBoundingClientRect = () => rect(100, 100, 600, 240)

    const measured: string[] = []
    let shift = 0
    const origGetBCR = Range.prototype.getBoundingClientRect
    Range.prototype.getBoundingClientRect = function () {
      const txt = this.toString()
      measured.push(txt)
      if (txt === '東京') return rect(100, 120 + shift, 400, 40)
      if (txt === '大阪') return rect(100, 220 + shift, 400, 40)
      return rect(100, 120 + shift, 400, 120)
    }

    try {
      const seg = makeSegment(p, [ruby1, br, ruby2], [{ type: 'br' }])
      const tasks = new Map<HTMLElement, readonly Block[]>([[p, [{ item: seg }]]])
      dom.setElementFromPoint(() => p)

      const finish = readingPosition(tasks, p)
      assert.ok(finish)
      assert.deepEqual(measured, ['東京', '大阪'])

      shift = 40
      finish!()
      assert.deepEqual(rootScroll.scrollByCalls, [{ top: 40, behavior: 'instant' }])
    } finally {
      Range.prototype.getBoundingClientRect = origGetBCR
    }
  } finally {
    await dom.restore()
  }
})
