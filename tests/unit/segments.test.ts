import test from 'node:test'
import assert from 'node:assert/strict'
import { translateText } from '../../src/shared/text'

class MockElement {
  localName: string
  children: MockElement[] = []
  childNodes: Array<MockElement | string> = []
  parentElement: MockElement | null = null
  translate = true
  className = ''
  textContent = ''
  private attrs = new Map<string, string>()

  constructor(localName: string, attrs: Record<string, string> = {}) {
    this.localName = localName
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v)
  }

  get attributes() {
    return Array.from(this.attrs.entries(), ([name, value]) => ({ name, value }))
  }

  getAttribute(name: string) {
    return this.attrs.get(name) ?? null
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name, value)
  }

  removeAttribute(name: string) {
    this.attrs.delete(name)
  }

  append(...items: Array<MockElement | string>) {
    for (const item of items) {
      if (item instanceof MockElement) {
        item.parentElement = this
        this.children.push(item)
      }
      this.childNodes.push(item)
    }
  }

  remove() {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
    this.parentElement.childNodes = this.parentElement.childNodes.filter((c) => c !== this)
    this.parentElement = null
  }

  cloneNode(deep = false): MockElement {
    const copy = new MockElement(this.localName, Object.fromEntries(this.attrs))
    copy.translate = this.translate
    copy.className = this.className
    copy.textContent = this.textContent
    if (deep) {
      for (const child of this.childNodes) {
        copy.append(child instanceof MockElement ? child.cloneNode(true) : child)
      }
    }
    return copy
  }
}

async function loadSegments() {
  if (typeof globalThis.location === 'undefined') {
    ;(globalThis as unknown as { location: { hostname: string; pathname: string } }).location = {
      hostname: 'reading.example',
      pathname: '/',
    }
  }
  return await import('../../src/content/segments')
}

test('sanitizeInlineMarkup strips scripts, foreignObject, event handlers, and unsafe URLs/styles', async () => {
  const { sanitizeInlineMarkup } = await loadSegments()
  const svg = new MockElement('svg', {
    viewBox: '0 0 16 16',
    onclick: 'alert(1)',
    onload: 'evil()',
    style: 'background:url(javascript:alert(1))',
  })
  const script = new MockElement('script')
  const foreign = new MockElement('foreignObject')
  const badLink = new MockElement('a', {
    href: '  JaVaScRiPt:alert(1)',
    'xlink:href': 'vbscript:msgbox(1)',
    onmouseover: 'steal()',
  })
  const goodUse = new MockElement('use', { href: '#icon-star' })
  const goodImg = new MockElement('img', {
    src: 'data:image/png;base64,AAAA',
    onerror: 'alert(1)',
  })
  const badImg = new MockElement('img', {
    src: 'data:image/svg+xml,<svg onload=alert(1)>',
    srcdoc: '<script>alert(1)</script>',
  })
  svg.append(script, foreign, badLink, goodUse, goodImg, badImg)

  sanitizeInlineMarkup(svg as unknown as Element)

  assert.equal(svg.getAttribute('viewBox'), '0 0 16 16')
  assert.equal(svg.getAttribute('onclick'), null)
  assert.equal(svg.getAttribute('onload'), null)
  assert.equal(svg.getAttribute('style'), null)
  assert.deepEqual(
    svg.children.map((c) => c.localName),
    ['a', 'use', 'img', 'img'],
  )
  assert.equal(badLink.getAttribute('href'), null)
  assert.equal(badLink.getAttribute('xlink:href'), null)
  assert.equal(badLink.getAttribute('onmouseover'), null)
  assert.equal(goodUse.getAttribute('href'), '#icon-star')
  assert.equal(goodImg.getAttribute('src'), 'data:image/png;base64,AAAA')
  assert.equal(goodImg.getAttribute('onerror'), null)
  assert.equal(badImg.getAttribute('src'), null)
  assert.equal(badImg.getAttribute('srcdoc'), null)
})

test('originalText and richText handle literal and inline preserved marks without mutating stored nodes', async () => {
  const { originalText, richText } = await loadSegments()
  const originalDocument = globalThis.document
  ;(globalThis as unknown as { document: { createElement: (tag: string) => MockElement } }).document = {
    createElement: (tag: string) => new MockElement(tag),
  }
  try {
    const svg = new MockElement('svg', { width: '16', height: '16' })
    const marks = [
      { type: 'literal' as const, value: 'OpenAI' },
      { type: 'literal' as const, value: 'v1', tag: 'del' as const },
      { type: 'inline' as const, value: 'star', node: svg as unknown as Element },
      { type: 'inline' as const, value: 'E = mc^2' },
    ]
    const segment = {
      parent: new MockElement('p') as unknown as HTMLElement,
      nodes: [],
      text: 'The ⟦0⟧ ⟦1⟧ ⟦2⟧ ⟦3⟧ API.',
      hint: 'en',
      marks,
    }
    assert.equal(originalText(segment), 'The OpenAI v1 star E = mc^2 API.')

    const host1 = new MockElement('span')
    richText(host1 as unknown as HTMLElement, '译文 ⟦0⟧ ⟦1⟧ ⟦2⟧ ⟦3⟧ API。', marks)
    assert.equal(host1.children.length, 4)
    assert.equal(host1.children[0].localName, 'span')
    assert.equal(host1.children[0].translate, false)
    assert.equal(host1.children[0].textContent, 'OpenAI')
    assert.equal(host1.children[1].localName, 'del')
    assert.equal(host1.children[1].textContent, 'v1')
    assert.equal(host1.children[2].localName, 'svg')
    assert.notEqual(host1.children[2], svg)
    assert.equal(host1.children[3].className, 'ot-formula')
    assert.equal(host1.children[3].textContent, 'E = mc^2')

    // Re-rendering (e.g. restyle between dual/only) clones mark.node again cleanly.
    const host2 = new MockElement('span')
    richText(host2 as unknown as HTMLElement, '译文 ⟦2⟧', marks)
    assert.equal(host2.children.length, 1)
    assert.notEqual(host2.children[0], svg)
    assert.notEqual(host2.children[0], host1.children[2])
  } finally {
    ;(globalThis as unknown as { document: Document }).document = originalDocument
  }
})

test('translateText keeps opaque inline excluded placeholders intact and falls back if provider drops one', async () => {
  const sent: string[] = []
  const ok = await translateText(
    'The ⟦0⟧ docs explain everything.',
    async (input) => {
      sent.push(input)
      return input.replace('The', '该').replace('docs explain everything.', '文档解释了一切。')
    },
    [],
    'zh-CN',
    500,
    { source: 'en', webMT: true },
  )
  assert.equal(ok, '该 ⟦0⟧ 文档解释了一切。')
  assert.ok(sent.every((s) => !s.includes('OpenAI')))

  const retrySent: string[] = []
  const recovered = await translateText(
    'The ⟦0⟧ docs explain everything.',
    async (input) => {
      retrySent.push(input)
      if (input.includes('⟦0⟧')) return '损坏的输出'
      return input === 'The' ? '该' : '文档解释了一切。'
    },
    [],
    'zh-CN',
    500,
    { source: 'en', webMT: true },
  )
  assert.equal(recovered, '该 ⟦0⟧ 文档解释了一切。')
  assert.equal(retrySent.length, 3)
})
