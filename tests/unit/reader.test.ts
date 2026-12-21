import test from 'node:test'
import assert from 'node:assert/strict'
import { defaults } from '../../src/shared/settings'

// Lightweight DOM harness for testing Reader and segments/discover in Node.
class FakeNode {
  static TEXT_NODE = 3
  static ELEMENT_NODE = 1
  parentNode: FakeNode | null = null
  childNodes: FakeNode[] = []
  nodeType: number
  protected _text: string | null = ''
  constructor(nodeType: number) {
    this.nodeType = nodeType
  }
  get textContent(): string | null {
    return this._text
  }
  set textContent(value: string | null) {
    this._text = value
  }
  get parentElement(): FakeHTMLElement | null {
    return this.parentNode instanceof FakeHTMLElement ? this.parentNode : null
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null
  }
  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
  }
  get previousSibling(): FakeNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null
  }
  get isConnected(): boolean {
    let cur: FakeNode | null = this
    while (cur) {
      if (cur === fakeDocument.documentElement) return true
      if (cur instanceof FakeShadowRoot) cur = cur.host
      else cur = cur.parentNode
    }
    return false
  }
  getRootNode(): FakeNode {
    let cur: FakeNode = this
    while (cur.parentNode) cur = cur.parentNode
    return cur
  }
  contains(other: FakeNode | null): boolean {
    for (let cur = other; cur; cur = cur.parentNode) if (cur === this) return true
    return false
  }
  appendChild<T extends FakeNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }
  insertBefore<T extends FakeNode>(child: T, ref: FakeNode | null): T {
    if (!ref) return this.appendChild(child)
    if (child.parentNode) child.parentNode.removeChild(child)
    const idx = this.childNodes.indexOf(ref)
    child.parentNode = this
    if (idx < 0) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }
  removeChild<T extends FakeNode>(child: T): T {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }
  remove() {
    this.parentNode?.removeChild(this)
  }
  append(...nodes: Array<FakeNode | string>) {
    for (const n of nodes) {
      this.appendChild(typeof n === 'string' ? new FakeText(n) : n)
    }
  }
  before(...nodes: Array<FakeNode | string>) {
    if (!this.parentNode) return
    for (const n of nodes) {
      this.parentNode.insertBefore(typeof n === 'string' ? new FakeText(n) : n, this)
    }
  }
  after(...nodes: Array<FakeNode | string>) {
    if (!this.parentNode) return
    const next = this.nextSibling
    for (const n of nodes) {
      this.parentNode.insertBefore(typeof n === 'string' ? new FakeText(n) : n, next)
    }
  }
}

class FakeText extends FakeNode {
  constructor(data: string) {
    super(FakeNode.TEXT_NODE)
    this.textContent = data
  }
  get data() {
    return this.textContent ?? ''
  }
  set data(value: string) {
    this.textContent = value
  }
}

function splitTopLevelCommas(selector: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (ch === ',' && depth === 0) {
      parts.push(selector.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(selector.slice(start).trim())
  return parts.filter(Boolean)
}

function matchSimple(el: FakeElement, raw: string): boolean {
  let s = raw.trim()
  if (!s) return false
  // Handle descendant combinator (e.g. "form [autocomplete]")
  if (/\s/.test(s) && !s.startsWith(':is(')) {
    const parts = s.split(/\s+/)
    if (parts.length === 2) {
      if (!matchSimple(el, parts[1])) return false
      for (let p = el.parentElement; p; p = p.parentElement) if (matchSimple(p, parts[0])) return true
      return false
    }
  }
  // Handle :not(...)
  const notIdx = s.indexOf(':not(')
  if (notIdx >= 0) {
    const closeIdx = s.lastIndexOf(')')
    const inner = s.slice(notIdx + 5, closeIdx)
    const before = s.slice(0, notIdx)
    if (before && !matchSimple(el, before)) return false
    return !splitTopLevelCommas(inner).some((sub) => matchSimple(el, sub))
  }
  // Handle :is(...)
  if (s.startsWith(':is(') && s.endsWith(')')) {
    const inner = s.slice(4, -1)
    return splitTopLevelCommas(inner).some((sub) => matchSimple(el, sub))
  }
  if (s === '*') return true
  // Parse tag, #id, .class, [attr], [attr=val]
  const tokens = s.match(/(?:^[a-zA-Z0-9-]+|#[a-zA-Z0-9_-]+|\.[a-zA-Z0-9_-]+|\[[^\]]+\])/g)
  if (!tokens || tokens.join('') !== s) return false
  for (const tok of tokens) {
    if (tok.startsWith('#')) {
      if (el.getAttribute('id') !== tok.slice(1)) return false
    } else if (tok.startsWith('.')) {
      const cls = (el.getAttribute('class') ?? '').split(/\s+/)
      if (!cls.includes(tok.slice(1))) return false
    } else if (tok.startsWith('[')) {
      const body = tok.slice(1, -1)
      const eq = body.indexOf('=')
      if (eq < 0) {
        if (!el.hasAttribute(body)) return false
      } else {
        const name = body.slice(0, eq).trim()
        const expected = body
          .slice(eq + 1)
          .trim()
          .replace(/^["']|["']$/g, '')
        if (el.getAttribute(name) !== expected) return false
      }
    } else {
      if (el.tagName.toLowerCase() !== tok.toLowerCase()) return false
    }
  }
  return true
}

let querySelectorCount = 0
let fragmentCreationCount = 0

class FakeElement extends FakeNode {
  tagName: string
  attrs = new Map<string, string>()
  shadowRoot: FakeShadowRoot | null = null
  style: Record<string, string> = {}
  constructor(tagName: string) {
    super(FakeNode.ELEMENT_NODE)
    this.tagName = tagName.toUpperCase()
  }
  get textContent(): string {
    return this.childNodes.map((n) => n.textContent ?? '').join('')
  }
  set textContent(value: string) {
    for (const c of [...this.childNodes]) this.removeChild(c)
    if (value) this.appendChild(new FakeText(value))
  }
  get firstElementChild(): FakeElement | null {
    return (this.childNodes.find((n) => n instanceof FakeElement) as FakeElement) ?? null
  }
  get nextElementSibling(): FakeElement | null {
    let cur = this.nextSibling
    while (cur) {
      if (cur instanceof FakeElement) return cur
      cur = cur.nextSibling
    }
    return null
  }
  get previousElementSibling(): FakeElement | null {
    let cur = this.previousSibling
    while (cur) {
      if (cur instanceof FakeElement) return cur
      cur = cur.previousSibling
    }
    return null
  }
  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? this.attrs.get(name)! : null
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value))
  }
  removeAttribute(name: string) {
    this.attrs.delete(name)
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name)
  }
  matches(selector: string): boolean {
    return splitTopLevelCommas(selector).some((part) => matchSimple(this, part))
  }
  closest(selector: string): FakeElement | null {
    for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur
    }
    return null
  }
  querySelector(selector: string): FakeElement | null {
    querySelectorCount++
    const stack: FakeElement[] = []
    for (let i = this.childNodes.length - 1; i >= 0; i--) {
      const c = this.childNodes[i]
      if (c instanceof FakeElement) stack.push(c)
    }
    while (stack.length) {
      const cur = stack.pop()!
      if (cur.matches(selector)) return cur
      for (let i = cur.childNodes.length - 1; i >= 0; i--) {
        const c = cur.childNodes[i]
        if (c instanceof FakeElement) stack.push(c)
      }
    }
    return null
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = []
    const walk = (node: FakeElement) => {
      for (const c of node.childNodes) {
        if (c instanceof FakeElement) {
          if (c.matches(selector)) out.push(c)
          walk(c)
        }
      }
    }
    walk(this)
    return out
  }
  attachShadow(): FakeShadowRoot {
    this.shadowRoot = new FakeShadowRoot(this)
    return this.shadowRoot
  }
  checkVisibility(): boolean {
    return !this.closest('[hidden]') && this.style.display !== 'none'
  }
  getBoundingClientRect() {
    return { top: 0, bottom: 20, left: 0, right: 100, width: 100, height: 20 }
  }
}

class FakeHTMLElement extends FakeElement {
  get isContentEditable(): boolean {
    for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) {
      if (cur.hasAttribute('contenteditable')) {
        return cur.getAttribute('contenteditable') !== 'false'
      }
    }
    return false
  }
  get dataset(): Record<string, string | undefined> {
    return new Proxy(
      {},
      {
        get: (_, key: string) => {
          const attr = 'data-' + key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
          return this.getAttribute(attr) ?? undefined
        },
        set: (_, key: string, value: string) => {
          const attr = 'data-' + key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
          this.setAttribute(attr, value)
          return true
        },
        deleteProperty: (_, key: string) => {
          const attr = 'data-' + key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
          this.removeAttribute(attr)
          return true
        },
      },
    )
  }
  get hidden(): boolean {
    return this.hasAttribute('hidden')
  }
  set hidden(v: boolean) {
    if (v) this.setAttribute('hidden', '')
    else this.removeAttribute('hidden')
  }
  get className(): string {
    return this.getAttribute('class') ?? ''
  }
  set className(v: string) {
    this.setAttribute('class', v)
  }
}

class FakeBRElement extends FakeHTMLElement {
  constructor() {
    super('br')
  }
}
class FakeAnchorElement extends FakeHTMLElement {
  href = ''
  protocol = 'https:'
  rel = ''
  constructor() {
    super('a')
  }
}
class FakeImageElement extends FakeHTMLElement {
  alt = ''
  constructor() {
    super('img')
  }
}

class FakeShadowRoot extends FakeNode {
  host: FakeElement
  constructor(host: FakeElement) {
    super(11)
    this.host = host
  }
  get firstElementChild(): FakeElement | null {
    return (this.childNodes.find((n) => n instanceof FakeElement) as FakeElement) ?? null
  }
}

class FakeDocumentFragment extends FakeNode {
  constructor() {
    super(11)
  }
  querySelector(selector: string) {
    if (!selector || selector.includes('>>>') || (selector.includes('[') && !selector.includes(']')))
      throw new SyntaxError('Invalid selector')
    return null
  }
}

const observers: FakeMutationObserver[] = []
class FakeMutationObserver {
  callback: (records: MutationRecord[]) => void
  observed: Array<{ target: FakeNode; options: MutationObserverInit }> = []
  disconnected = 0
  pending: MutationRecord[] = []
  constructor(callback: (records: MutationRecord[]) => void) {
    this.callback = callback
    observers.push(this)
  }
  observe(target: FakeNode, options: MutationObserverInit) {
    this.observed.push({ target, options })
  }
  disconnect() {
    this.disconnected++
    this.observed = []
    this.pending = []
  }
  takeRecords(): MutationRecord[] {
    const out = this.pending
    this.pending = []
    return out
  }
  emit(records: Array<Partial<MutationRecord>>) {
    this.callback(records as MutationRecord[])
  }
}

const intersectionObservers: FakeIntersectionObserver[] = []
class FakeIntersectionObserver {
  callback: (records: Array<{ isIntersecting: boolean; target: FakeElement }>) => void
  targets = new Set<FakeElement>()
  constructor(callback: (records: Array<{ isIntersecting: boolean; target: FakeElement }>) => void) {
    this.callback = callback
    intersectionObservers.push(this)
  }
  observe(target: FakeElement) {
    this.targets.add(target)
  }
  unobserve(target: FakeElement) {
    this.targets.delete(target)
  }
  disconnect() {
    this.targets.clear()
  }
  intersect(target: FakeElement) {
    this.callback([{ isIntersecting: true, target }])
  }
}

const fakeHtml = new FakeHTMLElement('html')
fakeHtml.setAttribute('lang', 'en')
const fakeBody = new FakeHTMLElement('body')
fakeHtml.appendChild(fakeBody)

const fakeDocument = {
  documentElement: fakeHtml,
  body: fakeBody,
  createElement(tag: string) {
    const lower = tag.toLowerCase()
    if (lower === 'br') return new FakeBRElement()
    if (lower === 'a') return new FakeAnchorElement()
    if (lower === 'img') return new FakeImageElement()
    return new FakeHTMLElement(lower)
  },
  createTextNode(data: string) {
    return new FakeText(data)
  },
  createDocumentFragment() {
    fragmentCreationCount++
    return new FakeDocumentFragment()
  },
  querySelector(selector: string) {
    return fakeHtml.querySelector(selector)
  },
  querySelectorAll(selector: string) {
    return fakeHtml.querySelectorAll(selector)
  },
}

let sendMessageImpl: (msg: { type: string; data?: unknown }) => Promise<unknown> = async (msg) => {
  if (msg.type === 'translate') {
    const data = msg.data as { text: string }
    return { ok: true, value: { text: `ZH:${data.text}`, detected: 'en' } }
  }
  return { ok: true, value: undefined }
}

Object.assign(globalThis, {
  Node: FakeNode,
  Text: FakeText,
  Document: class FakeDocument {},
  Element: FakeElement,
  HTMLElement: FakeHTMLElement,
  HTMLBRElement: FakeBRElement,
  HTMLAnchorElement: FakeAnchorElement,
  HTMLImageElement: FakeImageElement,
  ShadowRoot: FakeShadowRoot,
  MutationObserver: FakeMutationObserver,
  IntersectionObserver: FakeIntersectionObserver,
  document: fakeDocument,
  location: { hostname: 'example.com', pathname: '/article', origin: 'https://example.com' },
  window: {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  },
  innerHeight: 900,
  getComputedStyle(el: FakeElement) {
    return {
      display: el.style.display || 'block',
      visibility: el.style.visibility || 'visible',
      opacity: el.style.opacity || '1',
      contentVisibility: 'visible',
    }
  },
  chrome: {
    runtime: {
      sendMessage: (msg: { type: string; data?: unknown }) => sendMessageImpl(msg),
    },
  },
})

const { discover, excluded } = await import('../../src/content/segments')
const { Reader } = await import('../../src/content/reader')

function el(tag: string, attrs: Record<string, string> = {}, children: Array<FakeNode | string> = []) {
  const node = fakeDocument.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  for (const c of children) node.appendChild(typeof c === 'string' ? new FakeText(c) : c)
  return node
}

function resetBody(...children: FakeNode[]) {
  for (const c of [...fakeBody.childNodes]) fakeBody.removeChild(c)
  for (const c of children) fakeBody.appendChild(c)
}

function makeSettings(overrides = {}) {
  return { ...defaults(), scope: 'full' as const, ...overrides }
}

async function waitFlush() {
  await new Promise((r) => setTimeout(r, 150))
}

test('excluded() memoizes selector strings and avoids re-validating captionSelector per call', () => {
  const rule = {
    domain: 'example.com',
    action: 'auto' as const,
    exclude: '.ads',
    captionSelector: '.caption-box',
  }
  fragmentCreationCount = 0
  const first = excluded(rule)
  const afterFirst = fragmentCreationCount
  const second = excluded(rule)
  const third = excluded(rule)
  assert.equal(first, second)
  assert.equal(second, third)
  assert.equal(afterFirst, 1)
  assert.equal(fragmentCreationCount, 1, 'memoized excluded() must not re-validate captionSelector')
})

test('discover() skips nested div wrappers without direct inline content and skips tracked parents', () => {
  const p = el('p', {}, ['Hello world from a deeply nested paragraph.'])
  const directDiv = el('div', {}, ['Direct text inside a div container.'])
  const inlineDiv = el('div', {}, [el('span', {}, ['Inline span text inside a div.'])])
  const wrappers = el('div', { id: 'l1' }, [
    '   \n  ',
    el('div', { id: 'l2' }, [
      el('div', { id: 'l3' }, [el('div', { id: 'l4' }, [p, directDiv, inlineDiv])]),
    ]),
  ])
  resetBody(wrappers)

  querySelectorCount = 0
  const found = discover(fakeBody as unknown as HTMLElement, makeSettings(), '', undefined, () => {})
  assert.deepEqual(
    found.map((item) => item.parent as unknown as FakeElement),
    [p, directDiv, inlineDiv],
  )
  // Leaf inline <span> and nested wrapper <div>s should not trigger child.querySelector(blocks).
  assert.equal(querySelectorCount, 0)

  const tracked = new Set<HTMLElement>([p as unknown as HTMLElement])
  const second = discover(
    fakeBody as unknown as HTMLElement,
    makeSettings(),
    '',
    undefined,
    () => {},
    tracked,
  )
  assert.deepEqual(
    second.map((item) => item.parent as unknown as FakeElement),
    [directDiv, inlineDiv],
  )
})

test('Reader attribute toggles keep translated tasks intact on aria-hidden/inert and untrack on translate=no, contenteditable, or lang change', async () => {
  const calls: string[] = []
  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      calls.push(text)
      return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
    }
    return { ok: true, value: undefined }
  }

  const p1 = el('p', { id: 'p1' }, ['First translated paragraph.'])
  const p2 = el('p', { id: 'p2' }, ['Second translated paragraph.'])
  const root = el('main', { id: 'root' }, [p1, p2])
  const modal = el('div', { id: 'modal', hidden: '' }, [
    el('p', { id: 'mp' }, ['Modal dialog content.']),
  ])
  resetBody(root, modal)

  const reader = new Reader(makeSettings(), undefined, () => {})
  const obs = observers.at(-1)!
  const io = intersectionObservers.at(-1)!

  reader.start('full')
  assert.equal(reader.stats.total, 2)
  io.intersect(p1)
  io.intersect(p2)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(reader.stats.done, 2)
  assert.equal(calls.length, 2)

  // Open modal: set aria-hidden="true" and inert on #root, remove hidden on #modal.
  root.setAttribute('aria-hidden', 'true')
  root.setAttribute('inert', '')
  modal.removeAttribute('hidden')
  obs.emit([
    {
      type: 'attributes',
      target: root as unknown as Node,
      attributeName: 'aria-hidden',
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
    {
      type: 'attributes',
      target: root as unknown as Node,
      attributeName: 'inert',
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
    {
      type: 'attributes',
      target: modal as unknown as Node,
      attributeName: 'hidden',
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
  ])
  await waitFlush()

  // Existing tasks under #root remain intact; modal paragraph is newly discovered.
  assert.equal(reader.stats.total, 3)
  assert.equal(reader.stats.done, 2)
  assert.equal(calls.length, 2)

  // Close modal: remove aria-hidden and inert from #root.
  root.removeAttribute('aria-hidden')
  root.removeAttribute('inert')
  obs.emit([
    {
      type: 'attributes',
      target: root as unknown as Node,
      attributeName: 'aria-hidden',
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
    {
      type: 'attributes',
      target: root as unknown as Node,
      attributeName: 'inert',
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
  ])
  await waitFlush()
  assert.equal(reader.stats.done, 2, 'closing modal must not untrack or re-translate existing tasks')
  assert.equal(calls.length, 2, 'zero re-translation requests after aria-hidden/inert toggle')

  // Setting translate="no" on #root must untrack and restore affected descendants.
  root.setAttribute('translate', 'no')
  obs.emit([
    {
      type: 'attributes',
      target: root as unknown as Node,
      attributeName: 'translate',
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
  ])
  await waitFlush()
  assert.equal(reader.stats.total, 1, 'descendants under translate=no must be untracked')
  assert.equal(p1.querySelector('[data-open-translate]'), null)

  // Removing translate="no" re-discovers #root paragraphs; then contenteditable="true" untracks them again.
  root.removeAttribute('translate')
  obs.emit([
    {
      type: 'attributes',
      target: root as unknown as Node,
      attributeName: 'translate',
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
  ])
  await waitFlush()
  assert.equal(reader.stats.total, 3)

  root.setAttribute('contenteditable', 'true')
  obs.emit([
    {
      type: 'attributes',
      target: root as unknown as Node,
      attributeName: 'contenteditable',
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
  ])
  await waitFlush()
  assert.equal(reader.stats.total, 1, 'descendants under contenteditable=true must be untracked')

  // Changing lang on an ancestor untracks and re-collects with the new hint.
  root.removeAttribute('contenteditable')
  obs.emit([
    {
      type: 'attributes',
      target: root as unknown as Node,
      attributeName: 'contenteditable',
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
  ])
  await waitFlush()
  assert.equal(reader.stats.total, 3)
  io.intersect(p1)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(reader.stats.done, 1)

  root.setAttribute('lang', 'fr')
  obs.emit([
    {
      type: 'attributes',
      target: root as unknown as Node,
      attributeName: 'lang',
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
  ])
  await waitFlush()
  assert.equal(reader.stats.done, 0, 'lang change must untrack prior translation')
  assert.equal(reader.stats.total, 3, 'lang change re-tracks with updated language hint')

  reader.stop()
})

test('Reader.flush prunes ancestor-covered nodes from added before calling collect', async () => {
  resetBody(el('main', {}, []))
  const reader = new Reader(makeSettings(), undefined, () => {})
  const obs = observers.at(-1)!
  reader.start('full')

  const collected: FakeElement[] = []
  const origCollect = (reader as unknown as { collect: (root: HTMLElement) => void }).collect.bind(
    reader,
  )
  ;(reader as unknown as { collect: (root: HTMLElement) => void }).collect = (root: HTMLElement) => {
    collected.push(root as unknown as FakeElement)
    origCollect(root)
  }

  const child1 = el('p', {}, ['Child one paragraph.'])
  const child2 = el('p', {}, ['Child two paragraph.'])
  const inner = el('div', {}, [child1, child2])
  const outer = el('section', {}, [inner])
  fakeBody.firstElementChild!.appendChild(outer)

  obs.emit([
    {
      type: 'childList',
      target: fakeBody.firstElementChild as unknown as Node,
      addedNodes: [outer, inner, child1, child2] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    },
  ])
  await waitFlush()

  assert.deepEqual(collected, [outer], 'collect must only be called on the outermost connected ancestor')
  assert.equal(reader.stats.total, 2)
  reader.stop()
})

test('Reader.paragraph scopes MutationObserver lifecycle and reports lastError when paused', async () => {
  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
    }
    return { ok: true, value: undefined }
  }

  const empty = el('p', {}, ['   '])
  const excludedP = el('p', { translate: 'no' }, ['Do not translate'])
  const hovered = el('p', {}, ['Hover paragraph to translate.'])
  const second = el('p', {}, ['Second hover paragraph.'])
  resetBody(empty, excludedP, hovered, second)

  const feedbackErrors: Array<string | undefined> = []
  const reader = new Reader(makeSettings(), undefined, (err) => feedbackErrors.push(err))
  const obs = observers.at(-1)!

  // Empty or excluded elements must NOT attach the observer when running is false.
  reader.paragraph(empty as unknown as Element)
  reader.paragraph(excludedP as unknown as Element)
  assert.equal(obs.observed.length, 0, 'observer must not attach for empty or excluded hover targets')
  assert.equal(reader.stats.total, 0)

  // Valid hover target attaches observer after tracking.
  reader.paragraph(hovered as unknown as Element)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(reader.stats.done, 1)
  assert.equal(obs.observed.length, 1, 'observer attaches when hovered task is tracked')

  // Removing the hovered element disconnects the observer when running is false and tasks drop to 0.
  hovered.remove()
  obs.emit([
    {
      type: 'childList',
      target: fakeBody as unknown as Node,
      addedNodes: [] as unknown as NodeList,
      removedNodes: [hovered] as unknown as NodeList,
    },
  ])
  await waitFlush()
  assert.equal(reader.stats.total, 0)
  assert.equal(obs.observed.length, 0, 'observer must disconnect once all hovered tasks clear')
  assert.ok(obs.disconnected >= 1)

  // Trigger a pause error (http:429) and verify subsequent paragraph() calls surface lastError without adding a waiting task.
  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') return { ok: false, error: 'http:429' }
    return { ok: true, value: undefined }
  }
  const failing = el('p', {}, ['Trigger rate limit error.'])
  fakeBody.appendChild(failing)
  reader.paragraph(failing as unknown as Element)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(reader.lastError, 'http:429')

  feedbackErrors.length = 0
  const totalBefore = reader.stats.total
  reader.paragraph(second as unknown as Element)
  assert.deepEqual(feedbackErrors, ['http:429'])
  assert.equal(
    reader.stats.total,
    totalBefore,
    'paused paragraph() must not insert a stuck waiting task',
  )

  reader.stop()
})

test('Reader.execute skips renderSegment when parent mutates in flight before mutate() drains records', async () => {
  let resolveTranslate!: (value: unknown) => void
  sendMessageImpl = (msg) => {
    if (msg.type === 'translate') {
      return new Promise((resolve) => {
        resolveTranslate = resolve
      })
    }
    return Promise.resolve({ ok: true, value: undefined })
  }

  const p = el('p', {}, ['Original paragraph text.'])
  resetBody(p)

  const reader = new Reader(makeSettings(), undefined, () => {})
  const obs = observers.at(-1)!
  const io = intersectionObservers.at(-1)!

  reader.start('full')
  io.intersect(p)
  await new Promise((r) => setTimeout(r, 10))

  // Simulate a pending mutation record on p that has not yet been delivered before mutate() calls takeRecords().
  obs.pending.push({
    type: 'characterData',
    target: p.firstChild as unknown as Node,
    addedNodes: [] as unknown as NodeList,
    removedNodes: [] as unknown as NodeList,
  } as MutationRecord)

  resolveTranslate({ ok: true, value: { text: 'STALE TRANSLATION', detected: 'en' } })
  await new Promise((r) => setTimeout(r, 20))

  assert.equal(
    p.querySelector('[data-open-translate]'),
    null,
    'stale translation must not be rendered when takeRecords() marks parent changed',
  )
  assert.equal(reader.stats.done, 0, 'stale task must not be marked done')

  reader.stop()
})
