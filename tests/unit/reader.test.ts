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
let getClientRectsCount = 0

class FakeStyleDeclaration {
  private props = new Map<string, { value: string; priority: string }>()
  constructor(private el: FakeElement) {}
  private syncAttr() {
    const serialized = [...this.props.entries()]
      .map(([k, { value, priority }]) => `${k}:${value}${priority ? `!${priority}` : ''}`)
      .join(';')
    if (serialized) this.el.attrs.set('style', serialized)
    else this.el.attrs.delete('style')
  }
  loadFromAttr(raw: string) {
    this.props.clear()
    for (const part of raw.split(';')) {
      const idx = part.indexOf(':')
      if (idx < 0) continue
      const key = part.slice(0, idx).trim().toLowerCase()
      let val = part.slice(idx + 1).trim()
      let priority = ''
      if (val.toLowerCase().endsWith('!important')) {
        priority = 'important'
        val = val.slice(0, -10).trim()
      }
      if (key) this.props.set(key, { value: val, priority })
    }
  }
  get cssText(): string {
    return this.el.getAttribute('style') ?? ''
  }
  set cssText(value: string) {
    this.loadFromAttr(value)
    this.syncAttr()
  }
  get display(): string {
    return this.getPropertyValue('display')
  }
  set display(value: string) {
    if (value) this.setProperty('display', value)
    else this.removeProperty('display')
  }
  get visibility(): string {
    return this.getPropertyValue('visibility')
  }
  set visibility(value: string) {
    if (value) this.setProperty('visibility', value)
    else this.removeProperty('visibility')
  }
  get opacity(): string {
    return this.getPropertyValue('opacity')
  }
  set opacity(value: string) {
    if (value) this.setProperty('opacity', value)
    else this.removeProperty('opacity')
  }
  setProperty(name: string, value: string, priority = '') {
    this.props.set(name.toLowerCase(), { value, priority })
    this.syncAttr()
  }
  getPropertyValue(name: string): string {
    return this.props.get(name.toLowerCase())?.value ?? ''
  }
  getPropertyPriority(name: string): string {
    return this.props.get(name.toLowerCase())?.priority ?? ''
  }
  removeProperty(name: string): string {
    const prev = this.getPropertyValue(name)
    this.props.delete(name.toLowerCase())
    this.syncAttr()
    return prev
  }
}

class FakeElement extends FakeNode {
  tagName: string
  attrs = new Map<string, string>()
  shadowRoot: FakeShadowRoot | null = null
  style: FakeStyleDeclaration
  computedStyle: Record<string, string> = {}
  constructor(tagName: string) {
    super(FakeNode.ELEMENT_NODE)
    this.tagName = tagName.toUpperCase()
    this.style = new FakeStyleDeclaration(this)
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
    if (name === 'style') this.style.loadFromAttr(String(value))
  }
  removeAttribute(name: string) {
    this.attrs.delete(name)
    if (name === 'style') this.style.loadFromAttr('')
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
  getClientRects() {
    getClientRectsCount++
    return this.style.display === 'none' ? [] : [this.getBoundingClientRect()]
  }
}

class FakeHTMLElement extends FakeElement {
  get id(): string {
    return this.getAttribute('id') ?? ''
  }
  set id(v: string) {
    this.setAttribute('id', v)
  }
  get classList(): string[] {
    return (this.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
  }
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

const fakeDocEvents = new EventTarget()
const fakeWinEvents = new EventTarget()

const fakeDocument = {
  documentElement: fakeHtml,
  body: fakeBody,
  addEventListener: fakeDocEvents.addEventListener.bind(fakeDocEvents),
  removeEventListener: fakeDocEvents.removeEventListener.bind(fakeDocEvents),
  dispatchEvent: fakeDocEvents.dispatchEvent.bind(fakeDocEvents),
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
  location: {
    hostname: 'example.com',
    pathname: '/article',
    search: '',
    hash: '',
    origin: 'https://example.com',
  },
  CSS: { escape: (s: string) => s },
  window: {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: fakeWinEvents.addEventListener.bind(fakeWinEvents),
    removeEventListener: fakeWinEvents.removeEventListener.bind(fakeWinEvents),
    dispatchEvent: fakeWinEvents.dispatchEvent.bind(fakeWinEvents),
  },
  innerHeight: 900,
  getComputedStyle(el: FakeElement) {
    return {
      display: el.style.getPropertyValue('display') || el.computedStyle.display || 'block',
      visibility: el.style.getPropertyValue('visibility') || el.computedStyle.visibility || 'visible',
      opacity: el.style.getPropertyValue('opacity') || el.computedStyle.opacity || '1',
      flexDirection:
        el.style.getPropertyValue('flex-direction') || el.computedStyle.flexDirection || 'row',
      flexWrap: el.style.getPropertyValue('flex-wrap') || el.computedStyle.flexWrap || 'nowrap',
      position: el.style.getPropertyValue('position') || el.computedStyle.position || 'static',
      fontSize: el.style.getPropertyValue('font-size') || el.computedStyle.fontSize || '16px',
      contentVisibility: 'visible',
    }
  },
  chrome: {
    runtime: {
      sendMessage: (msg: { type: string; data?: unknown }) => sendMessageImpl(msg),
    },
  },
})

const { discover, excluded, segments } = await import('../../src/content/segments')
const { renderSegment } = await import('../../src/content/render')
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

test('renderSegment tracks flex-nowrap parent layout state, preserves order and flex-shrink, and ref-counts flex-wrap restore', () => {
  // Use a flex row outer container so canInsertAfter(parent) returns false.
  const outer = el('div', {}, [])
  outer.computedStyle = { display: 'flex', flexDirection: 'row' }
  const parent = el('div', {}, ['First segment text.', el('img'), 'Second segment text.'])
  parent.computedStyle = { display: 'flex', flexDirection: 'row', flexWrap: 'nowrap' }
  outer.appendChild(parent)
  resetBody(outer)

  const s = makeSettings({ mode: 'dual' })
  const items = segments(parent as unknown as HTMLElement, s, '')
  assert.equal(items.length, 2)
  assert.equal(parent.hasAttribute('style'), false)

  const r1 = renderSegment(items[0], { text: 'ZH:First', detected: 'en' }, s, 0)
  const r2 = renderSegment(items[1], { text: 'ZH:Second', detected: 'en' }, s, 1)

  const hosts = parent.childNodes.filter(
    (n): n is FakeHTMLElement =>
      n instanceof FakeHTMLElement && n.dataset.openTranslate === 'translation',
  )
  assert.deepEqual(hosts, [r1.host as unknown as FakeHTMLElement, r2.host as unknown as FakeHTMLElement])
  assert.ok(r1.host!.style.cssText.includes('flex-shrink:0!important'))
  assert.ok(r2.host!.style.cssText.includes('flex-shrink:0!important'))
  assert.equal(parent.style.getPropertyValue('flex-wrap'), 'wrap')

  // Restoring segment 1 while segment 2 remains mounted keeps flex-wrap: wrap on parent.
  r1.restore()
  assert.equal(parent.style.getPropertyValue('flex-wrap'), 'wrap')

  // Restoring segment 2 restores the original inline style attribute (absent).
  r2.restore()
  assert.equal(parent.style.getPropertyValue('flex-wrap'), '')
  assert.equal(parent.hasAttribute('style'), false)
})

test('Reader orders out-of-order concurrent resolutions for placeAfter, appended grid, and appended flex-nowrap containers', async () => {
  const resolvers = new Map<string, (value: unknown) => void>()
  sendMessageImpl = (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      return new Promise((resolve) => {
        resolvers.set(text, resolve)
      })
    }
    return Promise.resolve({ ok: true, value: undefined })
  }

  // 1) placeAfter container (block outer -> grid parent)
  const blockOuter = el('div', {}, [])
  blockOuter.computedStyle = { display: 'block' }
  const placeAfterParent = el('div', {}, ['PA first segment.', el('img'), 'PA second segment.'])
  placeAfterParent.computedStyle = { display: 'grid' }
  blockOuter.appendChild(placeAfterParent)

  // 2) appended isGrid container (flex-row outer -> grid parent)
  const rowOuterGrid = el('div', {}, [])
  rowOuterGrid.computedStyle = { display: 'flex', flexDirection: 'row' }
  const appendedGrid = el('div', {}, ['Grid first segment.', el('img'), 'Grid second segment.'])
  appendedGrid.computedStyle = { display: 'grid' }
  rowOuterGrid.appendChild(appendedGrid)

  // 3) appended isFlexNowrap container (flex-row outer -> flex-nowrap parent)
  const rowOuterFlex = el('div', {}, [])
  rowOuterFlex.computedStyle = { display: 'flex', flexDirection: 'row' }
  const appendedFlex = el('div', {}, ['Flex first segment.', el('img'), 'Flex second segment.'])
  appendedFlex.computedStyle = { display: 'flex', flexDirection: 'row', flexWrap: 'nowrap' }
  rowOuterFlex.appendChild(appendedFlex)

  resetBody(blockOuter, rowOuterGrid, rowOuterFlex)

  const reader = new Reader(makeSettings({ mode: 'dual' }), undefined, () => {})
  const io = intersectionObservers.at(-1)!
  reader.start('full')

  // Resolve segment 2 before segment 1 for each container.
  for (const [container, first, second] of [
    [placeAfterParent, 'PA first segment.', 'PA second segment.'],
    [appendedGrid, 'Grid first segment.', 'Grid second segment.'],
    [appendedFlex, 'Flex first segment.', 'Flex second segment.'],
  ] as const) {
    io.intersect(container)
    await new Promise((r) => setTimeout(r, 10))
    assert.ok(resolvers.has(first) && resolvers.has(second))
    resolvers.get(second)!({ ok: true, value: { text: `ZH:${second}`, detected: 'en' } })
    await new Promise((r) => setTimeout(r, 10))
    resolvers.get(first)!({ ok: true, value: { text: `ZH:${first}`, detected: 'en' } })
    await new Promise((r) => setTimeout(r, 10))
  }

  const hostText = (h: FakeHTMLElement) =>
    (
      h.shadowRoot!.childNodes.find(
        (n) => n instanceof FakeElement && n.tagName === 'SPAN',
      ) as FakeElement
    ).textContent

  const hostTexts = (container: FakeElement) =>
    container.childNodes
      .filter(
        (n): n is FakeHTMLElement =>
          n instanceof FakeHTMLElement && n.dataset.openTranslate === 'translation',
      )
      .map(hostText)

  assert.deepEqual(hostTexts(blockOuter), ['ZH:PA first segment.', 'ZH:PA second segment.'])
  assert.deepEqual(hostTexts(appendedGrid), ['ZH:Grid first segment.', 'ZH:Grid second segment.'])
  assert.deepEqual(hostTexts(appendedFlex), ['ZH:Flex first segment.', 'ZH:Flex second segment.'])

  // Reader.restyle on multi-segment flex-nowrap parent preserves order and flex-shrink:0!important.
  reader.restyle(makeSettings({ mode: 'dual', style: 'tint' }))
  const flexHosts = appendedFlex.childNodes.filter(
    (n): n is FakeHTMLElement =>
      n instanceof FakeHTMLElement && n.dataset.openTranslate === 'translation',
  )
  assert.deepEqual(flexHosts.map(hostText), ['ZH:Flex first segment.', 'ZH:Flex second segment.'])
  for (const h of flexHosts) {
    assert.ok(h.style.cssText.includes('flex-shrink:0!important'))
  }
  assert.equal(appendedFlex.style.getPropertyValue('flex-wrap'), 'wrap')

  reader.stop()
  assert.equal(appendedFlex.hasAttribute('style'), false)
})

test('placeAfter parent mirrors hidden, inert, and aria-hidden onto sibling hosts with zero extra translations', async () => {
  const calls: string[] = []
  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      calls.push(text)
      return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
    }
    return { ok: true, value: undefined }
  }

  const outer = el('div', {}, [])
  outer.computedStyle = { display: 'block' }
  const panel = el('div', { id: 'panel' }, ['Panel first segment.', el('img'), 'Panel second segment.'])
  panel.computedStyle = { display: 'grid' }
  outer.appendChild(panel)
  resetBody(outer)

  const reader = new Reader(makeSettings({ mode: 'dual' }), undefined, () => {})
  const obs = observers.at(-1)!
  const io = intersectionObservers.at(-1)!

  reader.start('full')
  io.intersect(panel)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(calls.length, 2)

  const siblingHosts = () =>
    outer.childNodes.filter(
      (n): n is FakeHTMLElement =>
        n instanceof FakeHTMLElement && n.dataset.openTranslate === 'translation',
    )
  assert.equal(siblingHosts().length, 2)

  for (const [attr, value] of [
    ['hidden', ''],
    ['inert', ''],
    ['aria-hidden', 'true'],
  ] as const) {
    panel.setAttribute(attr, value)
    obs.emit([
      {
        type: 'attributes',
        target: panel as unknown as Node,
        attributeName: attr,
        addedNodes: [] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
    ])
    await waitFlush()

    for (const host of siblingHosts()) {
      assert.equal(host.getAttribute(attr), value, `sibling host must mirror ${attr}`)
      if (attr === 'hidden') {
        assert.equal(host.style.getPropertyValue('display'), 'none')
      }
    }
    assert.equal(calls.length, 2, `setting ${attr} must not trigger re-translation`)

    panel.removeAttribute(attr)
    obs.emit([
      {
        type: 'attributes',
        target: panel as unknown as Node,
        attributeName: attr,
        addedNodes: [] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
    ])
    await waitFlush()

    for (const host of siblingHosts()) {
      assert.equal(host.hasAttribute(attr), false, `removing ${attr} must restore sibling host`)
      if (attr === 'hidden') {
        assert.equal(host.style.getPropertyValue('display'), 'block')
      }
    }
    assert.equal(calls.length, 2, `removing ${attr} must not trigger re-translation`)
  }

  reader.stop()
})

test('Reader probes one paragraph and stops after three network retries', async () => {
  const priorWindow = window
  const priorDocument = document
  const priorSend = sendMessageImpl
  const callbacks: Array<() => void> = []
  const delays: number[] = []
  const events = new EventTarget()
  const listen = events.addEventListener.bind(events)
  Object.assign(globalThis, {
    document: { ...fakeDocument, addEventListener: listen },
    window: {
      ...priorWindow,
      addEventListener: listen,
      setTimeout(fn: () => void, ms: number) {
        if (![2000, 6000, 15000].includes(ms)) return priorWindow.setTimeout(fn, ms)
        callbacks.push(fn)
        delays.push(ms)
        return -1
      },
    },
  })
  const notices: string[] = []
  const reader = new Reader(makeSettings({ provider: 'bing' }), undefined, (error) => {
    if (error) notices.push(error)
  })
  try {
    const elements = Array.from({ length: 8 }, (_, i) => el('p', {}, [`A short test paragraph ${i}.`]))
    resetBody(...elements)
    const io = intersectionObservers.at(-1)!
    let calls = 0
    sendMessageImpl = async (msg) => {
      if (msg.type !== 'translate') return { ok: true }
      calls++
      return { ok: false, error: 'network' }
    }
    reader.start('full')
    for (const element of elements) io.intersect(element)
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
    await settle()
    assert.equal(calls, 4)
    for (const expected of [5, 6, 7]) {
      assert.equal(callbacks.length, 1)
      callbacks.shift()!()
      await settle()
      assert.equal(calls, expected)
    }
    assert.deepEqual(delays, [2000, 6000, 15000])
    assert.equal(callbacks.length, 0)
    assert.equal(reader.lastError, 'network')
    assert.deepEqual(notices, ['networkRetry', 'network'])
    sendMessageImpl = async () => ({ ok: true, value: { text: '已经重新连接。' } })
    reader.retry()
    await settle()
    assert.equal(reader.stats.done, 8)
    assert.equal(reader.stats.failed, 0)
  } finally {
    reader.stop()
    sendMessageImpl = priorSend
    Object.assign(globalThis, { window: priorWindow, document: priorDocument })
  }
})

test('Reader.paragraphContext populates webPrevious in translation-only mode after replaceSimpleText and conceal', async () => {
  const priorSend = sendMessageImpl
  try {
    for (const provider of ['openai', 'deepl'] as const) {
      const requests: Array<{ text: string; webPrevious?: string }> = []
      sendMessageImpl = async (msg) => {
        if (msg.type === 'translate') {
          const data = msg.data as { text: string; webPrevious?: string }
          requests.push({ text: data.text, webPrevious: data.webPrevious })
          return { ok: true, value: { text: `ZH:${data.text}`, detected: 'en' } }
        }
        return { ok: true, value: undefined }
      }

      const p1 = el('p', {}, ['First plain paragraph for replacement.'])
      const p2 = el('p', {}, ['Second ', el('em', {}, ['emphasized']), ' paragraph for conceal.'])
      const p3 = el('p', {}, ['Third paragraph following concealed sibling.'])
      resetBody(el('article', {}, [p1, p2, p3]))

      const base = defaults()
      const s = makeSettings({
        mode: 'only' as const,
        provider,
        profiles: {
          ...base.profiles,
          [provider]: { ...base.profiles[provider], pageContext: true },
        },
      })

      const reader = new Reader(s, undefined, () => {})
      const io = intersectionObservers.at(-1)!
      reader.start('full')

      io.intersect(p1)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(p1.querySelector('[data-open-translate]'), null, 'p1 should use replaceSimpleText')
      assert.equal(p1.textContent, 'ZH:First plain paragraph for replacement.')

      io.intersect(p2)
      await new Promise((r) => setTimeout(r, 20))
      assert.ok(p2.querySelector('[data-open-translate]'), 'p2 should use conceal with host')
      assert.equal(p2.querySelector('em')?.getAttribute('data-ot-concealed'), 'true')

      io.intersect(p3)
      await new Promise((r) => setTimeout(r, 20))

      assert.equal(requests.length, 3)
      assert.equal(requests[0].webPrevious, undefined)
      assert.equal(
        requests[1].webPrevious,
        'First plain paragraph for replacement.',
        `${provider} must receive verified replaceSimpleText source in webPrevious`,
      )
      assert.equal(
        requests[2].webPrevious,
        'Second ⟦0⟧emphasized⟦1⟧ paragraph for conceal.',
        `${provider} must receive verified conceal source in webPrevious`,
      )
      reader.stop()
    }
  } finally {
    sendMessageImpl = priorSend
  }
})

test('Reader.paragraphContext skips placeAfter translation hosts for flex-nowrap and grid headings and paragraphs', async () => {
  const priorSend = sendMessageImpl
  try {
    const headingStyles: Array<Record<string, string>> = [
      { display: 'flex', flexDirection: 'row', flexWrap: 'nowrap' },
      { display: 'grid' },
    ]
    for (const headingStyle of headingStyles) {
      const llmRequests: Array<{ text: string; webPrevious?: string }> = []
      sendMessageImpl = async (msg) => {
        if (msg.type === 'translate') {
          const data = msg.data as { text: string; webPrevious?: string }
          llmRequests.push({ text: data.text, webPrevious: data.webPrevious })
          return { ok: true, value: { text: `ZH:${data.text}`, detected: 'en' } }
        }
        return { ok: true, value: undefined }
      }

      const h2 = el('h2', {}, ['River kayaking guide'])
      h2.computedStyle = headingStyle
      const p1 = el('p', {}, ['The bank was muddy after rain.'])
      const article = el('article', {}, [h2, p1])
      article.computedStyle = { display: 'block' }
      resetBody(article)

      const base = defaults()
      const llmSettings = makeSettings({
        mode: 'dual' as const,
        provider: 'openai' as const,
        profiles: {
          ...base.profiles,
          openai: { ...base.profiles.openai, pageContext: true },
        },
      })
      const llmReader = new Reader(llmSettings, undefined, () => {})
      const llmIo = intersectionObservers.at(-1)!
      llmReader.start('full')

      llmIo.intersect(h2)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        (h2.nextElementSibling as FakeHTMLElement | null)?.dataset.openTranslate,
        'translation',
        'heading must render with placeAfter sibling host',
      )

      llmIo.intersect(p1)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(llmRequests[1].webPrevious, 'River kayaking guide')
      llmReader.stop()

      // Verify web provider localContext and sense extraction after placeAfter heading.
      const webRequests: Array<{ text: string; senses?: string[] }> = []
      sendMessageImpl = async (msg) => {
        if (msg.type === 'translate') {
          const data = msg.data as { text: string; senses?: string[] }
          webRequests.push({ text: data.text, senses: data.senses })
          return { ok: true, value: { text: `ZH:${data.text}`, detected: 'en' } }
        }
        return { ok: true, value: undefined }
      }

      const webH2 = el('h2', {}, ['River kayaking guide'])
      webH2.computedStyle = headingStyle
      const webP1 = el('p', {}, ['The bank was muddy after rain.'])
      const webArticle = el('article', {}, [webH2, webP1])
      webArticle.computedStyle = { display: 'block' }
      resetBody(webArticle)

      const webReader = new Reader(
        makeSettings({ mode: 'dual', provider: 'google', enhance: true }),
        undefined,
        () => {},
      )
      const webIo = intersectionObservers.at(-1)!
      webReader.start('full')

      webIo.intersect(webH2)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        (webH2.nextElementSibling as FakeHTMLElement | null)?.dataset.openTranslate,
        'translation',
      )

      webIo.intersect(webP1)
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(webRequests[1].senses, ['river'])
      webReader.stop()
    }

    // Unrelated sibling elements still act as section boundaries and are not skipped.
    const boundaryH2 = el('h2', {}, ['River kayaking guide'])
    boundaryH2.computedStyle = { display: 'grid' }
    const divider = el('div', {}, ['Section divider'])
    const afterDivider = el('p', {}, ['The bank was steep.'])
    const boundaryArticle = el('article', {}, [boundaryH2, divider, afterDivider])
    boundaryArticle.computedStyle = { display: 'block' }
    resetBody(boundaryArticle)

    const base = defaults()
    const boundaryRequests: Array<{ text: string; webPrevious?: string }> = []
    sendMessageImpl = async (msg) => {
      if (msg.type === 'translate') {
        const data = msg.data as { text: string; webPrevious?: string }
        boundaryRequests.push({ text: data.text, webPrevious: data.webPrevious })
        return { ok: true, value: { text: `ZH:${data.text}`, detected: 'en' } }
      }
      return { ok: true, value: undefined }
    }
    const boundaryReader = new Reader(
      makeSettings({
        mode: 'dual',
        provider: 'openai',
        profiles: { ...base.profiles, openai: { ...base.profiles.openai, pageContext: true } },
      }),
      undefined,
      () => {},
    )
    const boundaryIo = intersectionObservers.at(-1)!
    boundaryReader.start('full')
    boundaryIo.intersect(boundaryH2)
    await new Promise((r) => setTimeout(r, 20))
    boundaryIo.intersect(afterDivider)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(boundaryRequests[1].webPrevious, undefined)
    boundaryReader.stop()

    // When a rendered <p> itself uses placeAfter, following-sibling localContext skips its translation host.
    sendMessageImpl = async (msg) => {
      if (msg.type === 'translate') {
        const text = (msg.data as { text: string }).text
        return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
      }
      return { ok: true, value: undefined }
    }
    const flexP1 = el('p', {}, ['The bank was steep.'])
    flexP1.computedStyle = { display: 'flex', flexDirection: 'row', flexWrap: 'nowrap' }
    const nextP2 = el('p', {}, ['The river flooded overnight.'])
    const flexArticle = el('article', {}, [flexP1, nextP2])
    flexArticle.computedStyle = { display: 'block' }
    resetBody(flexArticle)

    const followReader = new Reader(
      makeSettings({ mode: 'dual', provider: 'google', enhance: true }),
      undefined,
      () => {},
    )
    const followIo = intersectionObservers.at(-1)!
    followReader.start('full')
    followIo.intersect(flexP1)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(
      (flexP1.nextElementSibling as FakeHTMLElement | null)?.dataset.openTranslate,
      'translation',
      'flex-nowrap paragraph must render with placeAfter sibling host',
    )

    const p1Item = (
      followReader as unknown as {
        tasks: Map<HTMLElement, Array<{ item: unknown }>>
        paragraphContext: (item: unknown) => { localContext?: string } | undefined
      }
    ).tasks.get(flexP1 as unknown as HTMLElement)![0].item
    const ctx = (
      followReader as unknown as {
        paragraphContext: (item: unknown) => { localContext?: string } | undefined
      }
    ).paragraphContext(p1Item)
    assert.equal(ctx?.localContext, 'The river flooded overnight.')
    followReader.stop()
  } finally {
    sendMessageImpl = priorSend
  }
})

test('Reader.paragraphContext omits mutated, hidden, excluded, or editable rendered siblings in translation-only mode', async () => {
  const priorSend = sendMessageImpl
  try {
    sendMessageImpl = async (msg) => {
      if (msg.type === 'translate') {
        const text = (msg.data as { text: string }).text
        return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
      }
      return { ok: true, value: undefined }
    }

    const base = defaults()
    const llmSettings = makeSettings({
      mode: 'only' as const,
      provider: 'openai' as const,
      profiles: {
        ...base.profiles,
        openai: { ...base.profiles.openai, pageContext: true },
      },
    })
    const rule = { domain: 'example.com', action: 'auto' as const, exclude: '.secret' }

    const runCase = async (
      makeSibling: () => FakeHTMLElement,
      mutate: (sibling: FakeHTMLElement) => void,
    ) => {
      const p1 = makeSibling()
      const p2 = el('p', {}, ['Following paragraph checking context.'])
      resetBody(el('article', {}, [p1, p2]))

      const reader = new Reader(llmSettings, rule, () => {})
      const io = intersectionObservers.at(-1)!
      reader.start('full')
      io.intersect(p1)
      await new Promise((r) => setTimeout(r, 20))

      const p2Item = (
        reader as unknown as {
          tasks: Map<HTMLElement, Array<{ item: unknown }>>
        }
      ).tasks.get(p2 as unknown as HTMLElement)![0].item
      const getCtx = () =>
        (
          reader as unknown as {
            paragraphContext: (item: unknown) => { webPrevious?: string } | undefined
          }
        ).paragraphContext(p2Item)

      // Control: before mutation, webPrevious is populated.
      assert.ok(getCtx()?.webPrevious, 'control should populate webPrevious before mutation')

      mutate(p1)
      const after = getCtx()?.webPrevious
      reader.stop()
      return after
    }

    // 1. Overwriting a replaceSimpleText text node
    assert.equal(
      await runCase(
        () => el('p', {}, ['Simple replaced paragraph.']),
        (p1) => {
          ;(p1.firstChild as FakeText).data = 'Page overwrote this text.'
        },
      ),
      undefined,
    )

    // 2. Editing a concealed text node
    assert.equal(
      await runCase(
        () => el('p', {}, ['Concealed ', el('em', {}, ['italic']), ' paragraph.']),
        (p1) => {
          ;(p1.firstChild as FakeText).data = 'Injected text'
        },
      ),
      undefined,
    )

    // 3. Editing a concealed HTMLElement's text
    assert.equal(
      await runCase(
        () => el('p', {}, ['Concealed ', el('em', {}, ['italic']), ' paragraph.']),
        (p1) => {
          p1.querySelector('em')!.textContent = 'mutated'
        },
      ),
      undefined,
    )

    // 4. Removing data-ot-concealed from a concealed HTMLElement
    assert.equal(
      await runCase(
        () => el('p', {}, ['Concealed ', el('em', {}, ['italic']), ' paragraph.']),
        (p1) => {
          p1.querySelector('em')!.removeAttribute('data-ot-concealed')
        },
      ),
      undefined,
    )

    // 5. Marking rendered sibling hidden, aria-hidden, inert, translate=no, .notranslate, rule-excluded, or contenteditable
    for (const mutate of [
      (p1: FakeHTMLElement) => p1.setAttribute('hidden', ''),
      (p1: FakeHTMLElement) => p1.setAttribute('aria-hidden', 'true'),
      (p1: FakeHTMLElement) => p1.setAttribute('inert', ''),
      (p1: FakeHTMLElement) => p1.setAttribute('translate', 'no'),
      (p1: FakeHTMLElement) => p1.setAttribute('class', 'notranslate'),
      (p1: FakeHTMLElement) => p1.setAttribute('class', 'secret'),
      (p1: FakeHTMLElement) => p1.setAttribute('contenteditable', 'true'),
      (p1: FakeHTMLElement) => {
        p1.style.display = 'none'
      },
      (p1: FakeHTMLElement) => {
        p1.style.visibility = 'hidden'
      },
      (p1: FakeHTMLElement) => {
        p1.style.opacity = '0'
      },
    ]) {
      assert.equal(await runCase(() => el('p', {}, ['Simple replaced paragraph.']), mutate), undefined)
    }

    // 6. display: contents remains eligible via shared hidden() helper
    assert.equal(
      await runCase(
        () => el('p', {}, ['Display contents paragraph.']),
        (p1) => {
          p1.style.display = 'contents'
          p1.checkVisibility = () => false
        },
      ),
      'Display contents paragraph.',
    )
  } finally {
    sendMessageImpl = priorSend
  }
})

test('Reader recovers from loading skeleton, promotes include to main, and untracks non-article chrome', async () => {
  const priorSend = sendMessageImpl
  const calls: string[] = []
  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      calls.push(text)
      return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
    }
    return { ok: true, value: undefined }
  }
  try {
    location.pathname = '/post-1'
    location.search = ''
    location.hash = ''

    const banner = el('div', { class: 'site-banner' }, [
      el('p', {}, ['Sitewide announcement banner outside main content.']),
    ])
    const oldMain = el('main', {}, [el('p', {}, ['Initial article paragraph on post one.'])])
    resetBody(banner, oldMain)

    const reader = new Reader(makeSettings({ scope: 'article' }), undefined, () => {})
    const obs = observers.at(-1)!
    const io = intersectionObservers.at(-1)!
    const internal = reader as unknown as { include: string; tasks: Map<HTMLElement, unknown[]> }

    reader.start('article')
    assert.equal(internal.include, 'main,[role=main]')
    assert.equal(reader.stats.total, 1)

    // Navigate to /post-2 with a loading skeleton (< 3 paragraphs, no <main> or <article>).
    location.pathname = '/post-2'
    oldMain.remove()
    const spinner = el('div', { class: 'skeleton' }, [el('p', {}, ['Loading next article...'])])
    fakeBody.appendChild(spinner)
    obs.emit([
      {
        type: 'childList',
        target: fakeBody as unknown as Node,
        addedNodes: [spinner] as unknown as NodeList,
        removedNodes: [oldMain] as unknown as NodeList,
      },
    ])
    await waitFlush()

    // During loading skeleton, include falls back to '' and non-article banner is temporarily tracked.
    assert.equal(internal.include, '')
    assert.ok(internal.tasks.has(banner.firstElementChild as unknown as HTMLElement))

    // New <main> mounts and skeleton unmounts.
    spinner.remove()
    const p1 = el('p', {}, ['First paragraph of the second article after loading.'])
    const p2 = el('p', {}, ['Second paragraph of the second article after loading.'])
    const newMain = el('main', {}, [p1, p2])
    fakeBody.appendChild(newMain)
    obs.emit([
      {
        type: 'childList',
        target: fakeBody as unknown as Node,
        addedNodes: [newMain] as unknown as NodeList,
        removedNodes: [spinner] as unknown as NodeList,
      },
    ])
    await waitFlush()

    assert.equal(internal.include, 'main,[role=main]')
    assert.equal(
      internal.tasks.has(banner.firstElementChild as unknown as HTMLElement),
      false,
      'non-article banner task must be untracked once main mounts',
    )
    assert.equal(reader.stats.total, 2)

    io.intersect(p1)
    io.intersect(p2)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(reader.stats.done, 2)
    assert.deepEqual(calls, [
      'First paragraph of the second article after loading.',
      'Second paragraph of the second article after loading.',
    ])
    reader.stop()
  } finally {
    location.pathname = '/article'
    location.search = ''
    location.hash = ''
    sendMessageImpl = priorSend
  }
})

test('Reader avoids synchronous region reflow and stale pre-unmount article lock-in', async () => {
  const priorSend = sendMessageImpl
  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
    }
    return { ok: true, value: undefined }
  }
  try {
    location.pathname = '/route-1'
    location.search = ''
    location.hash = ''

    const oldArticle = el('article', {}, [
      el('p', {}, ['Old article paragraph one with enough text to be substantial in length.']),
      el('p', {}, ['Old article paragraph two with enough text to be substantial in length.']),
      el('p', {}, ['Old article paragraph three with enough text to be substantial in length.']),
    ])
    resetBody(oldArticle)

    const reader = new Reader(makeSettings({ scope: 'article' }), undefined, () => {})
    const obs = observers.at(-1)!
    const io = intersectionObservers.at(-1)!
    const internal = reader as unknown as { include: string }

    reader.start('article')
    assert.equal(internal.include, 'article')

    // Route changes and progress bar mutates BEFORE old <article> unmounts.
    location.pathname = '/route-2'
    const progressBar = el('div', { class: 'progress-bar' }, [])
    fakeBody.appendChild(progressBar)
    getClientRectsCount = 0
    obs.emit([
      {
        type: 'childList',
        target: fakeBody as unknown as Node,
        addedNodes: [progressBar] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
    ])
    assert.equal(
      getClientRectsCount,
      0,
      'onMutation must not synchronously evaluate region() / getClientRects()',
    )

    // Before the debounce timer fires, old <article> unmounts and new <main> mounts.
    oldArticle.remove()
    const newP1 = el('p', {}, ['New route main paragraph one.'])
    const newP2 = el('p', {}, ['New route main paragraph two.'])
    const newMain = el('main', {}, [newP1, newP2])
    fakeBody.appendChild(newMain)
    obs.emit([
      {
        type: 'childList',
        target: fakeBody as unknown as Node,
        addedNodes: [newMain] as unknown as NodeList,
        removedNodes: [oldArticle] as unknown as NodeList,
      },
    ])
    await waitFlush()

    assert.equal(internal.include, 'main,[role=main]')
    assert.equal(reader.stats.total, 2)
    io.intersect(newP1)
    io.intersect(newP2)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(reader.stats.done, 2)

    reader.stop()
  } finally {
    location.pathname = '/article'
    location.search = ''
    location.hash = ''
    sendMessageImpl = priorSend
  }
})

test('Reader refreshes region on hash-only route transitions and detaches listeners on stop', async () => {
  const priorSend = sendMessageImpl
  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
    }
    return { ok: true, value: undefined }
  }
  try {
    location.pathname = '/spa'
    location.search = ''
    location.hash = '#/view-1'

    const oldView = el('article', {}, [el('p', {}, ['First hash view paragraph.'])])
    resetBody(oldView)

    const reader = new Reader(makeSettings({ scope: 'article' }), undefined, () => {})
    const io = intersectionObservers.at(-1)!
    const internal = reader as unknown as { include: string; path: string }

    reader.start('article')
    assert.equal(internal.include, 'article')
    assert.equal(internal.path, '/spa#/view-1')

    // Hash-only route transition: swap DOM and fire hashchange without emitting MutationObserver records.
    location.hash = '#/view-2'
    oldView.remove()
    const newP = el('p', {}, ['Second hash view paragraph inside main.'])
    const newView = el('main', {}, [newP])
    fakeBody.appendChild(newView)
    window.dispatchEvent(new Event('hashchange'))
    await waitFlush()

    assert.equal(internal.path, '/spa#/view-2')
    assert.equal(internal.include, 'main,[role=main]')
    assert.equal(reader.stats.total, 1)
    io.intersect(newP)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(reader.stats.done, 1)

    // After stop(), hashchange/popstate listeners must be detached.
    reader.stop()
    location.hash = '#/view-3'
    window.dispatchEvent(new Event('hashchange'))
    window.dispatchEvent(new Event('popstate'))
    await waitFlush()
    assert.equal(reader.stats.total, 0)
    assert.equal(internal.path, '/spa#/view-2')
  } finally {
    location.pathname = '/article'
    location.search = ''
    location.hash = ''
    sendMessageImpl = priorSend
  }
})

test('Reader retries CSS-hidden intersecting paragraphs on opacity/display reveal and caps permanently hidden polling', async () => {
  const priorSend = sendMessageImpl
  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
    }
    return { ok: true, value: undefined }
  }
  try {
    const fadeP = el('p', { style: 'opacity: 0' }, ['Fading in paragraph.'])
    const expandP = el('p', { style: 'display: none' }, ['Expanding display paragraph.'])
    resetBody(el('main', {}, [fadeP, expandP]))

    const reader = new Reader(makeSettings({ scope: 'article' }), undefined, () => {})
    const io = intersectionObservers.at(-1)!
    const internal = reader as unknown as { deferred: Map<HTMLElement, number>; revealTimer: number }

    reader.start('article')
    assert.equal(reader.stats.total, 2)

    // Both intersect while CSS-hidden -> deferred instead of stranded.
    io.intersect(fadeP)
    io.intersect(expandP)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(reader.stats.done, 0)
    assert.equal(internal.deferred.size, 2)

    // Reveal expandP via display: block + transitionend -> translates immediately.
    expandP.style.display = 'block'
    document.dispatchEvent(new Event('transitionend'))
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(reader.stats.done, 1)
    assert.equal(internal.deferred.size, 1)

    // Reveal fadeP via opacity: 1 without any DOM event -> bounded retry timer translates it automatically.
    fadeP.style.opacity = '1'
    await new Promise((r) => setTimeout(r, 220))
    assert.equal(reader.stats.done, 2)
    assert.equal(internal.deferred.size, 0)

    // Permanently hidden element stops polling after bounded checks and leaves no timer after stop().
    const permHidden = el('p', { style: 'display: none' }, ['Permanently hidden tab content.'])
    fakeBody.firstElementChild!.appendChild(permHidden)
    const obs = observers.at(-1)!
    obs.emit([
      {
        type: 'childList',
        target: fakeBody.firstElementChild as unknown as Node,
        addedNodes: [permHidden] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
    ])
    await waitFlush()
    io.intersect(permHidden)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(internal.deferred.size, 1)

    // Simulate exhausting bounded timer checks by advancing attempt count and triggering final check.
    internal.deferred.set(permHidden as unknown as HTMLElement, 3)
    ;(reader as unknown as { checkDeferred: (fromTimer: boolean) => void }).checkDeferred(true)
    assert.equal(internal.deferred.size, 0, 'permanently hidden element must be evicted after cap')

    reader.stop()
    assert.equal(internal.revealTimer, 0)
  } finally {
    sendMessageImpl = priorSend
  }
})

test('Reader.execute resets post-await invalidated tasks and Reader.flush clears detached bio when idle', async () => {
  const priorSend = sendMessageImpl
  const resolvers: Array<(value: unknown) => void> = []
  sendMessageImpl = (msg) => {
    if (msg.type === 'translate') {
      return new Promise((resolve) => {
        resolvers.push(resolve)
      })
    }
    return Promise.resolve({ ok: true, value: undefined })
  }
  try {
    const detachedP = el('p', {}, ['Paragraph that will detach in flight.'])
    const movedP = el('p', {}, ['Paragraph whose child text node will move in flight.'])
    resetBody(detachedP, movedP)

    const reader = new Reader(makeSettings({ scope: 'full' }), undefined, () => {})
    const obs = observers.at(-1)!
    const io = intersectionObservers.at(-1)!
    const internal = reader as unknown as {
      tasks: Map<HTMLElement, Array<{ state: string }>>
      bio?: HTMLElement
    }

    reader.start('full')
    io.intersect(detachedP)
    io.intersect(movedP)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(resolvers.length, 2)

    // Detach first paragraph and move child node out of second paragraph before responses resolve.
    detachedP.remove()
    const wrapper = el('span', {}, [])
    wrapper.appendChild(movedP.firstChild!)
    movedP.appendChild(wrapper)

    for (const resolve of resolvers) resolve({ ok: true, value: { text: 'ZH:late', detected: 'en' } })
    await new Promise((r) => setTimeout(r, 20))

    assert.equal(
      internal.tasks.has(detachedP as unknown as HTMLElement),
      false,
      'detached parent must be untracked after post-await invalidation',
    )
    const remainingStates = [...internal.tasks.values()].flat().map((t) => t.state)
    assert.equal(
      remainingStates.includes('working'),
      false,
      'no task may remain stuck in working after post-await invalidation',
    )

    // Stop reader, then verify flush() clears this.bio when !this.running && !this.tasks.size.
    reader.stop()
    const staleBio = el('div', {}, ['Detached bio element.'])
    internal.bio = staleBio as unknown as HTMLElement
    obs.emit([
      {
        type: 'childList',
        target: fakeBody as unknown as Node,
        addedNodes: [] as unknown as NodeList,
        removedNodes: [staleBio] as unknown as NodeList,
      },
    ])
    ;(reader as unknown as { flush: () => void }).flush()
    assert.equal(internal.bio, undefined, 'flush() must clear this.bio when idle')
  } finally {
    sendMessageImpl = priorSend
  }
})

test('Reader.restyle executes all restore() calls before getComputedStyle and all getComputedStyle calls before inserting hosts', async () => {
  const priorSend = sendMessageImpl
  const priorGetComputedStyle = globalThis.getComputedStyle
  const origInsertBefore = FakeNode.prototype.insertBefore
  const origAppendChild = FakeNode.prototype.appendChild
  const origRemoveChild = FakeNode.prototype.removeChild

  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
    }
    return { ok: true, value: undefined }
  }

  const paragraphs = Array.from({ length: 5 }, (_, i) => el('p', {}, [`Restyle paragraph ${i}.`]))
  resetBody(...paragraphs)

  const reader = new Reader(makeSettings({ mode: 'dual', style: 'plain' }), undefined, () => {})
  const io = intersectionObservers.at(-1)!
  try {
    reader.start('full')
    for (const p of paragraphs) io.intersect(p)
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(reader.stats.done, 5)

    const phases: Array<'restore' | 'style' | 'insert'> = []
    const isTranslationHost = (node: FakeNode) =>
      node instanceof FakeHTMLElement && node.dataset.openTranslate === 'translation'

    FakeNode.prototype.removeChild = function <T extends FakeNode>(this: FakeNode, child: T): T {
      if (isTranslationHost(child)) phases.push('restore')
      return origRemoveChild.call(this, child) as T
    }
    FakeNode.prototype.insertBefore = function <T extends FakeNode>(
      this: FakeNode,
      child: T,
      ref: FakeNode | null,
    ): T {
      if (ref && isTranslationHost(child)) phases.push('insert')
      return origInsertBefore.call(this, child, ref) as T
    }
    FakeNode.prototype.appendChild = function <T extends FakeNode>(this: FakeNode, child: T): T {
      if (isTranslationHost(child)) phases.push('insert')
      return origAppendChild.call(this, child) as T
    }
    Object.assign(globalThis, {
      getComputedStyle(el: FakeElement) {
        phases.push('style')
        return priorGetComputedStyle(el as unknown as Element)
      },
    })

    reader.restyle(makeSettings({ mode: 'dual', style: 'tint', accent: '#2563eb' }))

    const restoreCount = phases.filter((p) => p === 'restore').length
    const styleCount = phases.filter((p) => p === 'style').length
    const insertCount = phases.filter((p) => p === 'insert').length
    assert.equal(restoreCount, 5)
    assert.ok(styleCount >= 5)
    assert.equal(insertCount, 5)

    const lastRestore = phases.lastIndexOf('restore')
    const firstStyle = phases.indexOf('style')
    const lastStyle = phases.lastIndexOf('style')
    const firstInsert = phases.indexOf('insert')
    assert.ok(
      lastRestore < firstStyle,
      `all restores must precede getComputedStyle: ${phases.join(',')}`,
    )
    assert.ok(lastStyle < firstInsert, `all getComputedStyle must precede inserts: ${phases.join(',')}`)
  } finally {
    FakeNode.prototype.insertBefore = origInsertBefore
    FakeNode.prototype.appendChild = origAppendChild
    FakeNode.prototype.removeChild = origRemoveChild
    Object.assign(globalThis, { getComputedStyle: priorGetComputedStyle })
    sendMessageImpl = priorSend
    reader.stop()
  }
})

test('Reader.execute batches up to 4 concurrent completions in one frame with one readingPosition and one resume scroll adjustment', async () => {
  const priorSend = sendMessageImpl
  const priorDocument = globalThis.document
  const priorWindow = globalThis.window
  const priorRaf = (globalThis as Record<string, unknown>).requestAnimationFrame
  const priorCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame
  const priorInnerWidth = (globalThis as Record<string, unknown>).innerWidth

  const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = []
  let rafSeq = 0
  let elementFromPointCalls = 0
  const scrollByCalls: Array<{ top: number; behavior?: string }> = []

  const paragraphs = Array.from({ length: 4 }, (_, i) => el('p', {}, [`Batch paragraph ${i}.`]))
  resetBody(...paragraphs)

  // Make each paragraph's bounding rect shift down by 20px once a translation host is inserted.
  for (const p of paragraphs) {
    p.getBoundingClientRect = () => {
      const hasHost = p.childNodes.some(
        (n) => n instanceof FakeHTMLElement && n.dataset.openTranslate === 'translation',
      )
      const top = hasHost ? 220 : 200
      return { top, bottom: top + 40, left: 0, right: 400, width: 400, height: 40 }
    }
  }

  const scroller = {
    isConnected: true,
    scrollTop: 500,
    scrollHeight: 2000,
    clientHeight: 900,
    scrollBy(opts: { top: number; behavior?: string }) {
      scrollByCalls.push(opts)
    },
  }

  const resolvers = new Map<string, (value: unknown) => void>()
  sendMessageImpl = (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      return new Promise((resolve) => {
        resolvers.set(text, resolve)
      })
    }
    return Promise.resolve({ ok: true, value: undefined })
  }

  Object.assign(globalThis, {
    innerWidth: 1000,
    window: {
      ...priorWindow,
      addEventListener() {},
      removeEventListener() {},
    },
    document: {
      ...fakeDocument,
      hidden: false,
      scrollingElement: scroller,
      elementFromPoint() {
        elementFromPointCalls++
        return paragraphs[0]
      },
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      const id = ++rafSeq
      rafQueue.push({ id, cb })
      return id
    },
    cancelAnimationFrame(id: number) {
      const idx = rafQueue.findIndex((item) => item.id === id)
      if (idx >= 0) rafQueue.splice(idx, 1)
    },
  })

  const reader = new Reader(makeSettings({ mode: 'dual' }), undefined, () => {})
  const io = intersectionObservers.at(-1)!
  try {
    reader.start('full')
    for (const p of paragraphs) io.intersect(p)
    await Promise.resolve()
    assert.equal(resolvers.size, 4)

    // Complete all 4 concurrent translations within the same frame.
    for (const [text, resolve] of resolvers) {
      resolve({ ok: true, value: { text: `ZH:${text}`, detected: 'en' } })
    }
    await new Promise((r) => setTimeout(r, 0))

    assert.equal(rafQueue.length, 1, 'all 4 completions must coalesce into a single animation frame')
    assert.equal(reader.stats.done, 0, 'commits must wait for the batched frame flush')

    const frame = rafQueue.shift()!
    frame.cb(16)
    await new Promise((r) => setTimeout(r, 0))

    assert.equal(reader.stats.done, 4)
    assert.equal(elementFromPointCalls, 1, 'readingPosition must measure once for the entire batch')
    assert.equal(scrollByCalls.length, 1, 'resume must adjust scroll once for the entire batch')
    assert.equal(scrollByCalls[0].top, 20)
  } finally {
    reader.stop()
    sendMessageImpl = priorSend
    Object.assign(globalThis, {
      document: priorDocument,
      window: priorWindow,
      requestAnimationFrame: priorRaf,
      cancelAnimationFrame: priorCaf,
      innerWidth: priorInnerWidth,
    })
  }
})

test('Reader.execute batch flush skips disconnected or changed segments and falls back to microtask when document is hidden', async () => {
  const priorSend = sendMessageImpl
  const priorDocument = globalThis.document
  const priorRaf = (globalThis as Record<string, unknown>).requestAnimationFrame
  const priorCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame

  const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = []
  let rafSeq = 0

  const pDisconnected = el('p', {}, ['Will disconnect while queued.'])
  const pChanged = el('p', {}, ['Will mutate while queued.'])
  const pValid = el('p', {}, ['Will render normally.'])
  resetBody(pDisconnected, pChanged, pValid)

  const resolvers = new Map<string, (value: unknown) => void>()
  sendMessageImpl = (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      return new Promise((resolve) => {
        resolvers.set(text, resolve)
      })
    }
    return Promise.resolve({ ok: true, value: undefined })
  }

  let hidden = false
  Object.assign(globalThis, {
    document: {
      ...fakeDocument,
      get hidden() {
        return hidden
      },
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      const id = ++rafSeq
      rafQueue.push({ id, cb })
      return id
    },
    cancelAnimationFrame(id: number) {
      const idx = rafQueue.findIndex((item) => item.id === id)
      if (idx >= 0) rafQueue.splice(idx, 1)
    },
  })

  const reader = new Reader(makeSettings({ mode: 'dual' }), undefined, () => {})
  const obs = observers.at(-1)!
  const io = intersectionObservers.at(-1)!
  try {
    reader.start('full')
    io.intersect(pDisconnected)
    io.intersect(pChanged)
    io.intersect(pValid)
    await Promise.resolve()

    for (const [text, resolve] of resolvers) {
      resolve({ ok: true, value: { text: `ZH:${text}`, detected: 'en' } })
    }
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(rafQueue.length, 1)

    // Mutate state while queued in the render batch:
    pDisconnected.remove()
    obs.pending.push({
      type: 'characterData',
      target: pChanged.firstChild as unknown as Node,
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    } as MutationRecord)

    rafQueue.shift()!.cb(16)
    await new Promise((r) => setTimeout(r, 0))

    assert.equal(pDisconnected.querySelector('[data-open-translate]'), null)
    assert.equal(pChanged.querySelector('[data-open-translate]'), null)
    assert.ok(pValid.querySelector('[data-open-translate="translation"]'))
    assert.equal(reader.stats.done, 1)

    // Hidden tab fallback: uses microtask instead of requestAnimationFrame.
    reader.stop()
    hidden = true
    const pHidden = el('p', {}, ['Hidden tab paragraph.'])
    resetBody(pHidden)
    sendMessageImpl = async (msg) => {
      if (msg.type === 'translate') {
        const text = (msg.data as { text: string }).text
        return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
      }
      return { ok: true, value: undefined }
    }
    reader.start('full')
    io.intersect(pHidden)
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(rafQueue.length, 0, 'hidden tab must not wait on requestAnimationFrame')
    assert.equal(reader.stats.done, 1)
    assert.ok(pHidden.querySelector('[data-open-translate="translation"]'))

    // A scheduled frame can be dropped when the user backgrounds or leaves the page.
    reader.stop()
    hidden = false
    const pLeaving = el('p', {}, ['Leaving the page before the next frame.'])
    resetBody(pLeaving)
    reader.start('full')
    io.intersect(pLeaving)
    await new Promise((r) => setTimeout(r, 0))
    const oldFrame = rafQueue[0]
    assert.ok(oldFrame)
    reader.stop()
    assert.equal(rafQueue.length, 0)
    const pDelayed = el('p', {}, ['A pending paragraph in the new page.'])
    resetBody(pDelayed)
    reader.start('full')
    io.intersect(pDelayed)
    await new Promise((r) => setTimeout(r, 0))
    oldFrame.cb(32)
    assert.equal(reader.stats.done, 0, 'old callback must not flush a different page')
    hidden = true
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(rafQueue.length, 0)
    assert.equal(reader.stats.done, 1)
    assert.equal(pLeaving.querySelector('[data-open-translate]'), null)
    assert.ok(pDelayed.querySelector('[data-open-translate="translation"]'))
  } finally {
    reader.stop()
    sendMessageImpl = priorSend
    Object.assign(globalThis, {
      document: priorDocument,
      requestAnimationFrame: priorRaf,
      cancelAnimationFrame: priorCaf,
    })
  }
})

test('Reader promotes curated site region on initial late hydration and avoids steady-state body rescans', async () => {
  const priorSend = sendMessageImpl
  const priorHost = location.hostname
  const priorPath = location.pathname
  const calls: string[] = []
  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      calls.push(text)
      return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
    }
    return { ok: true, value: undefined }
  }
  const reader = new Reader(makeSettings({ scope: 'article' }), undefined, () => {})
  try {
    location.hostname = 'stackoverflow.com'
    location.pathname = '/questions/100'
    location.search = ''
    location.hash = ''

    const chromeP = el('p', {}, ['Temporary header banner while the question body is loading.'])
    const mainEl = el('main', {}, [el('div', { class: 'page-chrome' }, [chromeP])])
    resetBody(mainEl)

    const obs = observers.at(-1)!
    const io = intersectionObservers.at(-1)!
    const internal = reader as unknown as {
      include: string
      tasks: Map<HTMLElement, unknown[]>
      collect: (root: HTMLElement) => void
    }

    reader.start('article')
    assert.equal(internal.include, 'main,[role=main]')
    assert.ok(internal.tasks.has(chromeP as unknown as HTMLElement))

    io.intersect(chromeP)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(reader.stats.done, 1)
    assert.ok(chromeP.querySelector('[data-open-translate="translation"]'))

    // Curated content mounts later without any route change (routePending is false).
    const curatedP1 = el('p', {}, ['First curated question paragraph mounted after hydration.'])
    const prose = el('div', { class: 's-prose' }, [curatedP1])
    mainEl.appendChild(prose)
    obs.emit([
      {
        type: 'childList',
        target: mainEl as unknown as Node,
        addedNodes: [prose] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
    ])
    await waitFlush()

    assert.ok(
      internal.include.includes('.s-prose'),
      `expected curated selector after late hydration, got ${internal.include}`,
    )
    assert.equal(
      internal.tasks.has(chromeP as unknown as HTMLElement),
      false,
      'out-of-region fallback task must be untracked when curated selector applies',
    )
    assert.equal(
      chromeP.querySelector('[data-open-translate]'),
      null,
      'restored out-of-region chrome must remove rendered translation host',
    )
    assert.ok(internal.tasks.has(curatedP1 as unknown as HTMLElement))
    assert.equal(reader.stats.total, 1)

    io.intersect(curatedP1)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(reader.stats.done, 1)
    assert.ok(curatedP1.querySelector('[data-open-translate="translation"]'))

    // Steady-state DOM mutations must not re-queue document.body or untrack active curated tasks.
    const collectedRoots: HTMLElement[] = []
    const origCollect = internal.collect.bind(reader)
    internal.collect = (root: HTMLElement) => {
      collectedRoots.push(root)
      origCollect(root)
    }

    const curatedP2 = el('p', {}, ['Second curated paragraph appended during steady state.'])
    prose.appendChild(curatedP2)
    const extraChrome = el('div', { class: 'toast' }, [el('p', {}, ['Unrelated notification toast.'])])
    fakeBody.appendChild(extraChrome)
    obs.emit([
      {
        type: 'childList',
        target: prose as unknown as Node,
        addedNodes: [curatedP2] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
      {
        type: 'childList',
        target: fakeBody as unknown as Node,
        addedNodes: [extraChrome] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
    ])
    await waitFlush()

    assert.equal(
      collectedRoots.includes(fakeBody as unknown as HTMLElement),
      false,
      'steady-state mutation must not re-queue document.body',
    )
    assert.ok(internal.tasks.has(curatedP1 as unknown as HTMLElement))
    assert.ok(internal.tasks.has(curatedP2 as unknown as HTMLElement))
    assert.equal(reader.stats.total, 2)
    assert.equal(reader.stats.done, 1)
    assert.deepEqual(calls, [
      'Temporary header banner while the question body is loading.',
      'First curated question paragraph mounted after hydration.',
    ])
  } finally {
    reader.stop()
    location.hostname = priorHost
    location.pathname = priorPath
    location.search = ''
    location.hash = ''
    sendMessageImpl = priorSend
  }
})

test('Reader promotes curated site region after slow SPA route transition (>120ms)', async () => {
  const priorSend = sendMessageImpl
  const priorHost = location.hostname
  const priorPath = location.pathname
  const calls: string[] = []
  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      calls.push(text)
      return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
    }
    return { ok: true, value: undefined }
  }
  const reader = new Reader(makeSettings({ scope: 'article' }), undefined, () => {})
  try {
    location.hostname = 'stackoverflow.com'
    location.pathname = '/questions/1'
    location.search = ''
    location.hash = ''

    const oldProse = el('div', { class: 's-prose' }, [
      el('p', {}, ['Initial question body on route one.']),
    ])
    const mainEl = el('main', {}, [oldProse])
    resetBody(mainEl)

    const obs = observers.at(-1)!
    const io = intersectionObservers.at(-1)!
    const internal = reader as unknown as {
      include: string
      routePending: boolean
      tasks: Map<HTMLElement, unknown[]>
    }

    reader.start('article')
    assert.ok(internal.include.includes('.s-prose'))
    const curatedSelector = internal.include

    // Navigate to /questions/2 where curated content takes >120ms to mount.
    location.pathname = '/questions/2'
    oldProse.remove()
    const loadingChrome = el('p', {}, ['Loading question details for route two.'])
    const skeleton = el('div', { class: 'skeleton' }, [loadingChrome])
    mainEl.appendChild(skeleton)
    obs.emit([
      {
        type: 'childList',
        target: mainEl as unknown as Node,
        addedNodes: [skeleton] as unknown as NodeList,
        removedNodes: [oldProse] as unknown as NodeList,
      },
    ])
    await waitFlush()

    // After the 120ms flush, routePending is cleared and reader falls back to main.
    assert.equal(internal.routePending, false)
    assert.equal(internal.include, 'main,[role=main]')
    assert.ok(internal.tasks.has(loadingChrome as unknown as HTMLElement))

    io.intersect(loadingChrome)
    await new Promise((r) => setTimeout(r, 20))
    assert.ok(loadingChrome.querySelector('[data-open-translate="translation"]'))

    // Curated content mounts after the 120ms debounce window with routePending === false.
    const newCuratedP = el('p', {}, ['Slow-loaded question body on route two.'])
    const newProse = el('div', { class: 's-prose' }, [newCuratedP])
    mainEl.appendChild(newProse)
    obs.emit([
      {
        type: 'childList',
        target: mainEl as unknown as Node,
        addedNodes: [newProse] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
    ])
    await waitFlush()

    assert.equal(internal.include, curatedSelector)
    assert.equal(internal.tasks.has(loadingChrome as unknown as HTMLElement), false)
    assert.equal(loadingChrome.querySelector('[data-open-translate]'), null)
    assert.ok(internal.tasks.has(newCuratedP as unknown as HTMLElement))
    assert.equal(reader.stats.total, 1)

    io.intersect(newCuratedP)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(reader.stats.done, 1)
    assert.deepEqual(calls, [
      'Loading question details for route two.',
      'Slow-loaded question body on route two.',
    ])
  } finally {
    reader.stop()
    location.hostname = priorHost
    location.pathname = priorPath
    location.search = ''
    location.hash = ''
    sendMessageImpl = priorSend
  }
})

test('Reader keeps fallback on non-matching sub-routes and preserves custom include and full scope on known hosts', async () => {
  const priorSend = sendMessageImpl
  const priorHost = location.hostname
  const priorPath = location.pathname
  sendMessageImpl = async (msg) => {
    if (msg.type === 'translate') {
      const text = (msg.data as { text: string }).text
      return { ok: true, value: { text: `ZH:${text}`, detected: 'en' } }
    }
    return { ok: true, value: undefined }
  }
  let reader: InstanceType<typeof Reader> | undefined
  try {
    location.hostname = 'stackoverflow.com'
    location.pathname = '/help'
    location.search = ''
    location.hash = ''

    // 1. Sub-route without curated elements uses generic article fallback immediately.
    const helpP = el('p', {}, ['Help center overview paragraph without curated selectors.'])
    const mainEl = el('main', {}, [helpP])
    resetBody(mainEl)

    reader = new Reader(makeSettings({ scope: 'article' }), undefined, () => {})
    const io1 = intersectionObservers.at(-1)!
    const internal1 = reader as unknown as { include: string }
    reader.start('article')
    assert.equal(internal1.include, 'main,[role=main]')
    io1.intersect(helpP)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(reader.stats.done, 1)
    assert.ok(helpP.querySelector('[data-open-translate="translation"]'))
    reader.stop()

    // 2. Custom user rule.include is preserved even when curated elements mount later.
    const customP = el('p', {}, ['Custom included paragraph on known host.'])
    const customBox = el('div', { class: 'custom-region' }, [customP])
    resetBody(customBox)
    reader = new Reader(
      makeSettings({ scope: 'article' }),
      { domain: 'stackoverflow.com', action: 'manual', include: '.custom-region' },
      () => {},
    )
    const obs2 = observers.at(-1)!
    const internal2 = reader as unknown as { include: string }
    reader.start('article')
    assert.equal(internal2.include, '.custom-region')

    const lateProse = el('div', { class: 's-prose' }, [el('p', {}, ['Late curated prose.'])])
    fakeBody.appendChild(lateProse)
    obs2.emit([
      {
        type: 'childList',
        target: fakeBody as unknown as Node,
        addedNodes: [lateProse] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
    ])
    await waitFlush()
    assert.equal(internal2.include, '.custom-region')
    reader.stop()

    // 3. Full-page scope is preserved even when curated elements mount later.
    const fullP = el('p', {}, ['Full page paragraph outside curated selector.'])
    resetBody(fullP)
    reader = new Reader(makeSettings({ scope: 'full' }), undefined, () => {})
    const obs3 = observers.at(-1)!
    const internal3 = reader as unknown as { include: string }
    reader.start('full')
    assert.equal(internal3.include, '')

    const lateProseFull = el('div', { class: 's-prose' }, [el('p', {}, ['Late curated prose.'])])
    fakeBody.appendChild(lateProseFull)
    obs3.emit([
      {
        type: 'childList',
        target: fakeBody as unknown as Node,
        addedNodes: [lateProseFull] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      },
    ])
    await waitFlush()
    assert.equal(internal3.include, '')
  } finally {
    reader?.stop()
    location.hostname = priorHost
    location.pathname = priorPath
    location.search = ''
    location.hash = ''
    sendMessageImpl = priorSend
  }
})
