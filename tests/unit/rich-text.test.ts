import test from 'node:test'
import assert from 'node:assert/strict'
import type { Mark } from '../../src/content/segments'

class FakeElement {
  tagName: string
  children: Array<FakeElement | string> = []
  href = ''
  rel = ''
  textContent = ''
  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
  }
  append(...nodes: Array<FakeElement | string>) {
    for (const node of nodes) {
      if (node === '') continue
      this.children.push(node)
    }
  }
  querySelectorAll(tag: string): FakeElement[] {
    const target = tag.toUpperCase()
    const matches: FakeElement[] = []
    const walk = (el: FakeElement) => {
      for (const child of el.children) {
        if (child instanceof FakeElement) {
          if (child.tagName === target) matches.push(child)
          walk(child)
        }
      }
    }
    walk(this)
    return matches
  }
}

class FakeAnchorElement extends FakeElement {
  constructor() {
    super('a')
  }
}

async function loadRichText() {
  const prev = {
    location: globalThis.location,
    document: globalThis.document,
    HTMLAnchorElement: globalThis.HTMLAnchorElement,
  }
  Object.defineProperty(globalThis, 'location', {
    value: { hostname: 'example.com', pathname: '/' },
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'HTMLAnchorElement', {
    value: FakeAnchorElement,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'document', {
    value: {
      createElement(tag: string) {
        return tag.toLowerCase() === 'a' ? new FakeAnchorElement() : new FakeElement(tag)
      },
    },
    configurable: true,
    writable: true,
  })
  try {
    const mod = await import('../../src/content/segments')
    return {
      richText: mod.richText,
      restore() {
        Object.defineProperty(globalThis, 'location', {
          value: prev.location,
          configurable: true,
          writable: true,
        })
        Object.defineProperty(globalThis, 'document', {
          value: prev.document,
          configurable: true,
          writable: true,
        })
        Object.defineProperty(globalThis, 'HTMLAnchorElement', {
          value: prev.HTMLAnchorElement,
          configurable: true,
          writable: true,
        })
      },
    }
  } catch (err) {
    Object.defineProperty(globalThis, 'location', {
      value: prev.location,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'document', {
      value: prev.document,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'HTMLAnchorElement', {
      value: prev.HTMLAnchorElement,
      configurable: true,
      writable: true,
    })
    throw err
  }
}

test('richText auto-closes an open anchor before opening another anchor when a closing marker drops', async (t) => {
  const { richText, restore } = await loadRichText()
  t.after(restore)
  const host = new FakeElement('span')
  const marks: Mark[] = [
    { type: 'open', tag: 'a', href: 'https://example.com/first' },
    { type: 'close' },
    { type: 'open', tag: 'a', href: 'https://example.com/second' },
    { type: 'close' },
  ]
  richText(host as unknown as HTMLElement, 'Visit ⟦0⟧first link and ⟦2⟧second link⟦3⟧ outside.', marks)
  const anchors = host.querySelectorAll('a')
  assert.equal(anchors.length, 2)
  assert.equal(anchors[0].href, 'https://example.com/first')
  assert.equal(anchors[1].href, 'https://example.com/second')
  for (const a of anchors) {
    assert.equal(a.querySelectorAll('a').length, 0, 'anchors must never nest')
  }
  assert.equal(host.children.at(-1), ' outside.')
})

test('richText unwinds nested inline tags inside an unclosed anchor before opening another anchor', async (t) => {
  const { richText, restore } = await loadRichText()
  t.after(restore)
  const host = new FakeElement('span')
  const marks: Mark[] = [
    { type: 'open', tag: 'a', href: 'https://example.com/a' },
    { type: 'open', tag: 'em' },
    { type: 'close' },
    { type: 'close' },
    { type: 'open', tag: 'a', href: 'https://example.com/b' },
    { type: 'close' },
  ]
  richText(host as unknown as HTMLElement, '⟦0⟧bold ⟦1⟧italic ⟦4⟧second⟦5⟧ tail', marks)
  const anchors = host.querySelectorAll('a')
  assert.equal(anchors.length, 2)
  assert.equal(anchors[0].querySelectorAll('a').length, 0)
  assert.equal(anchors[0].querySelectorAll('em').length, 1)
  assert.equal(anchors[1].href, 'https://example.com/b')
  assert.equal(host.children.at(-1), ' tail')
})

test('richText ignores stray close markers and closes remaining open tags at segment end', async (t) => {
  const { richText, restore } = await loadRichText()
  t.after(restore)
  const host = new FakeElement('span')
  const marks: Mark[] = [
    { type: 'close' },
    { type: 'open', tag: 'strong' },
    { type: 'open', tag: 'a', href: 'https://example.com/end' },
  ]
  richText(host as unknown as HTMLElement, '⟦0⟧Start ⟦1⟧bold ⟦2⟧unclosed link', marks)
  const anchors = host.querySelectorAll('a')
  assert.equal(anchors.length, 1)
  assert.equal(anchors[0].href, 'https://example.com/end')
  assert.deepEqual(anchors[0].children, ['unclosed link'])
  assert.equal(host.children[0], 'Start ')
})
