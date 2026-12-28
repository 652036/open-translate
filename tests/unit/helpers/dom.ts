export const NodeFilter = {
  SHOW_ELEMENT: 1,
  SHOW_TEXT: 4,
  FILTER_ACCEPT: 1,
  FILTER_REJECT: 2,
  FILTER_SKIP: 3,
} as const

export class FakeNode {
  static readonly ELEMENT_NODE = 1
  static readonly TEXT_NODE = 3
  static readonly COMMENT_NODE = 8
  static readonly DOCUMENT_NODE = 9
  static readonly DOCUMENT_FRAGMENT_NODE = 11
  static readonly DOCUMENT_POSITION_DISCONNECTED = 1
  static readonly DOCUMENT_POSITION_PRECEDING = 2
  static readonly DOCUMENT_POSITION_FOLLOWING = 4
  static readonly DOCUMENT_POSITION_CONTAINS = 8
  static readonly DOCUMENT_POSITION_CONTAINED_BY = 16

  readonly nodeType: number
  parentNode: FakeNode | null = null
  childNodes: FakeNode[] = []
  ownerDocument: FakeDocument | null = null

  constructor(nodeType: number, ownerDocument: FakeDocument | null = null) {
    this.nodeType = nodeType
    this.ownerDocument = ownerDocument
  }

  get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null
  }

  get firstElementChild(): FakeElement | null {
    return this.childNodes.find((child): child is FakeElement => child instanceof FakeElement) ?? null
  }

  get nextElementSibling(): FakeElement | null {
    for (let node = this.nextSibling; node; node = node.nextSibling) {
      if (node instanceof FakeElement) return node
    }
    return null
  }

  get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null
  }

  get previousSibling(): FakeNode | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return i > 0 ? this.parentNode.childNodes[i - 1] : null
  }

  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return i >= 0 && i + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[i + 1] : null
  }

  get isConnected(): boolean {
    let cur: FakeNode | null = this
    while (cur) {
      if (cur instanceof FakeDocument) return true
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
    let cur: FakeNode | null = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }

  compareDocumentPosition(other: FakeNode): number {
    if (this === other) return 0
    if (this.contains(other))
      return FakeNode.DOCUMENT_POSITION_CONTAINED_BY | FakeNode.DOCUMENT_POSITION_FOLLOWING
    if (other.contains(this))
      return FakeNode.DOCUMENT_POSITION_CONTAINS | FakeNode.DOCUMENT_POSITION_PRECEDING
    const root = this.getRootNode()
    if (root !== other.getRootNode()) return FakeNode.DOCUMENT_POSITION_DISCONNECTED
    const order: FakeNode[] = []
    const walk = (n: FakeNode) => {
      order.push(n)
      for (const c of n.childNodes) walk(c)
    }
    walk(root)
    return order.indexOf(this) < order.indexOf(other)
      ? FakeNode.DOCUMENT_POSITION_FOLLOWING
      : FakeNode.DOCUMENT_POSITION_PRECEDING
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('')
  }

  set textContent(value: string) {
    for (const c of this.childNodes) c.parentNode = null
    this.childNodes = []
    if (value) this.appendChild(new FakeText(value, this.ownerDocument))
  }

  appendChild<T extends FakeNode>(child: T): T {
    return this.insertBefore(child, null)
  }

  insertBefore<T extends FakeNode>(child: T, ref: FakeNode | null): T {
    if (child instanceof FakeDocumentFragment && !(child instanceof FakeShadowRoot)) {
      const items = [...child.childNodes]
      for (const item of items) this.insertBefore(item, ref)
      return child
    }
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    if (ref === null) {
      this.childNodes.push(child)
    } else {
      const idx = this.childNodes.indexOf(ref)
      if (idx === -1) this.childNodes.push(child)
      else this.childNodes.splice(idx, 0, child)
    }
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

  append(...nodes: Array<FakeNode | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        this.appendChild(new FakeText(node, this.ownerDocument))
      } else {
        this.appendChild(node)
      }
    }
  }

  remove(): void {
    this.parentNode?.removeChild(this)
  }

  replaceWith(...nodes: Array<FakeNode | string>): void {
    const parent = this.parentNode
    if (!parent) return
    for (const node of nodes) {
      const item = typeof node === 'string' ? new FakeText(node, this.ownerDocument) : node
      parent.insertBefore(item, this)
    }
    parent.removeChild(this)
  }
}

export class FakeText extends FakeNode {
  data: string
  constructor(data: string, ownerDocument: FakeDocument | null = null) {
    super(FakeNode.TEXT_NODE, ownerDocument)
    this.data = data
  }
  override get textContent(): string {
    return this.data
  }
  override set textContent(value: string) {
    this.data = value
  }
}

export class FakeComment extends FakeNode {
  data: string
  constructor(data: string, ownerDocument: FakeDocument | null = null) {
    super(FakeNode.COMMENT_NODE, ownerDocument)
    this.data = data
  }
  override get textContent(): string {
    return this.data
  }
  override set textContent(value: string) {
    this.data = value
  }
}

class FakeStyle {
  private props = new Map<string, { value: string; priority: string }>()
  private el: FakeElement

  constructor(el: FakeElement) {
    this.el = el
  }

  private syncAttr() {
    const parts: string[] = []
    for (const [k, v] of this.props) {
      parts.push(`${k}:${v.value}${v.priority ? '!' + v.priority : ''}`)
    }
    if (parts.length) this.el._setRawAttr('style', parts.join(';'))
    else this.el._removeRawAttr('style')
  }

  loadFromAttr(css: string) {
    this.props.clear()
    for (const part of css.split(';')) {
      const idx = part.indexOf(':')
      if (idx === -1) continue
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

  get left(): string {
    return this.getPropertyValue('left')
  }

  set left(value: string) {
    if (value) this.setProperty('left', value)
    else this.removeProperty('left')
  }

  get top(): string {
    return this.getPropertyValue('top')
  }

  set top(value: string) {
    if (value) this.setProperty('top', value)
    else this.removeProperty('top')
  }

  get width(): string {
    return this.getPropertyValue('width')
  }

  set width(value: string) {
    if (value) this.setProperty('width', value)
    else this.removeProperty('width')
  }

  get height(): string {
    return this.getPropertyValue('height')
  }

  set height(value: string) {
    if (value) this.setProperty('height', value)
    else this.removeProperty('height')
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

function camelToDataAttr(prop: string): string {
  return 'data-' + prop.replace(/[A-Z]/g, (ch) => '-' + ch.toLowerCase())
}

function dataAttrToCamel(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

export class FakeElement extends FakeNode {
  readonly tagName: string
  readonly localName: string
  readonly prefix: string | null
  readonly namespaceURI: string | null
  readonly isXML: boolean
  readonly attrs = new Map<string, string>()
  readonly style: FakeStyle
  readonly dataset: Record<string, string | undefined>
  shadowRoot: FakeShadowRoot | null = null
  private listeners = new Map<string, Set<(event: unknown) => void>>()

  constructor(
    tagName: string,
    ownerDocument: FakeDocument | null = null,
    namespaceURI: string | null = 'http://www.w3.org/1999/xhtml',
    isXML = false,
  ) {
    super(FakeNode.ELEMENT_NODE, ownerDocument)
    this.isXML = isXML
    this.namespaceURI = namespaceURI
    const colon = tagName.indexOf(':')
    if (colon >= 0) {
      this.prefix = tagName.slice(0, colon)
      this.localName = tagName.slice(colon + 1)
      this.tagName = tagName
    } else {
      this.prefix = null
      this.localName = isXML ? tagName : tagName.toLowerCase()
      this.tagName = isXML ? tagName : tagName.toUpperCase()
    }
    this.style = new FakeStyle(this)
    this.dataset = new Proxy({} as Record<string, string | undefined>, {
      get: (_, prop: string) => this.getAttribute(camelToDataAttr(prop)) ?? undefined,
      set: (_, prop: string, value: string) => {
        this.setAttribute(camelToDataAttr(prop), String(value))
        return true
      },
      deleteProperty: (_, prop: string) => {
        this.removeAttribute(camelToDataAttr(prop))
        return true
      },
      ownKeys: () =>
        Array.from(this.attrs.keys())
          .filter((k) => k.startsWith('data-'))
          .map(dataAttrToCamel),
    })
  }

  _setRawAttr(name: string, value: string) {
    this.attrs.set(this.isXML ? name : name.toLowerCase(), value)
  }

  _removeRawAttr(name: string) {
    this.attrs.delete(this.isXML ? name : name.toLowerCase())
  }

  getAttribute(name: string): string | null {
    const key = this.isXML ? name : name.toLowerCase()
    return this.attrs.has(key) ? this.attrs.get(key)! : null
  }

  setAttribute(name: string, value: string): void {
    const key = this.isXML ? name : name.toLowerCase()
    this.attrs.set(key, String(value))
    if (key === 'style') this.style.loadFromAttr(String(value))
  }

  hasAttribute(name: string): boolean {
    const key = this.isXML ? name : name.toLowerCase()
    return this.attrs.has(key)
  }

  removeAttribute(name: string): void {
    const key = this.isXML ? name : name.toLowerCase()
    this.attrs.delete(key)
    if (key === 'style') this.style.loadFromAttr('')
  }

  get id(): string {
    return this.getAttribute('id') ?? ''
  }
  set id(v: string) {
    this.setAttribute('id', v)
  }

  get className(): string {
    return this.getAttribute('class') ?? ''
  }
  set className(v: string) {
    this.setAttribute('class', v)
  }

  get lang(): string {
    return this.getAttribute('lang') ?? ''
  }
  set lang(v: string) {
    this.setAttribute('lang', v)
  }

  get dir(): string {
    return this.getAttribute('dir') ?? ''
  }
  set dir(v: string) {
    this.setAttribute('dir', v)
  }

  get translate(): boolean {
    return this.getAttribute('translate') !== 'no'
  }
  set translate(v: boolean) {
    this.setAttribute('translate', v ? 'yes' : 'no')
  }

  get tabIndex(): number {
    const raw = this.getAttribute('tabindex')
    return raw === null ? -1 : Number(raw)
  }
  set tabIndex(v: number) {
    this.setAttribute('tabindex', String(v))
  }

  get isContentEditable(): boolean {
    for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) {
      const ce = cur.getAttribute('contenteditable')
      if (ce === 'false') return false
      if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true
    }
    return false
  }

  scrollHeight = 20
  clientHeight = 20
  offsetWidth = 0
  offsetHeight = 0
  visible = true
  private pointerCaptures = new Set<number>()

  checkVisibility(): boolean {
    return this.visible && this.style.display !== 'none'
  }

  getBoundingClientRect() {
    return { x: 10, y: 20, width: 200, height: 30, top: 20, left: 10, right: 210, bottom: 50 }
  }

  setPointerCapture(pointerId: number): void {
    this.pointerCaptures.add(pointerId)
  }

  releasePointerCapture(pointerId: number): void {
    this.pointerCaptures.delete(pointerId)
  }

  hasPointerCapture(pointerId: number): boolean {
    return this.pointerCaptures.has(pointerId)
  }

  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this
  }

  addEventListener(type: string, cb: (event: unknown) => void) {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(cb)
  }

  dispatchEvent(event: unknown): boolean {
    const type = (event as { type?: string })?.type
    if (!type) return true
    const inlineHandler = (this as unknown as Record<string, unknown>)['on' + type]
    if (typeof inlineHandler === 'function') inlineHandler.call(this, event)
    for (const cb of this.listeners.get(type) ?? []) cb(event)
    return true
  }

  attachShadow(_init: { mode: 'open' | 'closed' }): FakeShadowRoot {
    this.shadowRoot = new FakeShadowRoot(this, this.ownerDocument)
    return this.shadowRoot
  }

  matches(selector: string): boolean {
    return matchesSelector(this, selector)
  }

  closest(selector: string): FakeElement | null {
    for (let cur: FakeElement | null = this; cur; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur
    }
    return null
  }

  querySelector(selector: string): FakeElement | null {
    return queryAll(this, selector, true)[0] ?? null
  }

  querySelectorAll(selector: string): FakeElement[] {
    return queryAll(this, selector, false)
  }

  getElementsByTagName(name: string): FakeElement[] {
    const target = this.isXML ? name : name.toLowerCase()
    const out: FakeElement[] = []
    const walk = (n: FakeNode) => {
      for (const c of n.childNodes) {
        if (c instanceof FakeElement) {
          if (name === '*' || (c.isXML ? c.tagName === target : c.localName === target)) out.push(c)
          walk(c)
        }
      }
    }
    walk(this)
    return out
  }

  getElementsByTagNameNS(ns: string | null, localName: string): FakeElement[] {
    const out: FakeElement[] = []
    const walk = (n: FakeNode) => {
      for (const c of n.childNodes) {
        if (c instanceof FakeElement) {
          const nsOk = ns === '*' || c.namespaceURI === ns
          const nameOk = localName === '*' || c.localName === localName
          if (nsOk && nameOk) out.push(c)
          walk(c)
        }
      }
    }
    walk(this)
    return out
  }
}

export class FakeHTMLElement extends FakeElement {}

export class FakeHTMLAnchorElement extends FakeHTMLElement {
  get href(): string {
    return this.getAttribute('href') ?? ''
  }
  set href(v: string) {
    this.setAttribute('href', v)
  }
  get rel(): string {
    return this.getAttribute('rel') ?? ''
  }
  set rel(v: string) {
    this.setAttribute('rel', v)
  }
  private parsedURL(): URL | null {
    try {
      const base =
        (globalThis as { location?: { href?: string } }).location?.href ?? 'https://example.com/'
      return new URL(this.href, base)
    } catch {
      return null
    }
  }
  get protocol(): string {
    return this.parsedURL()?.protocol ?? ''
  }
  get origin(): string {
    return this.parsedURL()?.origin ?? ''
  }
  get pathname(): string {
    return this.parsedURL()?.pathname ?? ''
  }
}

export class FakeHTMLBRElement extends FakeHTMLElement {}

export class FakeHTMLImageElement extends FakeHTMLElement {
  get alt(): string {
    return this.getAttribute('alt') ?? ''
  }
  set alt(v: string) {
    this.setAttribute('alt', v)
  }
}

export class FakeHTMLInputElement extends FakeHTMLElement {
  value = ''
  disabled = false
  readOnly = false
  selectionStart: number | null = 0
  selectionEnd: number | null = 0
  get type(): string {
    return (this.getAttribute('type') ?? 'text').toLowerCase()
  }
  set type(v: string) {
    this.setAttribute('type', v)
  }
  setRangeText(replacement: string, start: number, end: number, selectMode?: string) {
    this.value = this.value.slice(0, start) + replacement + this.value.slice(end)
    if (selectMode === 'end') {
      this.selectionStart = start + replacement.length
      this.selectionEnd = start + replacement.length
    }
  }
}

export class FakeHTMLTextAreaElement extends FakeHTMLElement {
  value = ''
  disabled = false
  readOnly = false
  selectionStart: number | null = 0
  selectionEnd: number | null = 0
  setRangeText(replacement: string, start: number, end: number, selectMode?: string) {
    this.value = this.value.slice(0, start) + replacement + this.value.slice(end)
    if (selectMode === 'end') {
      this.selectionStart = start + replacement.length
      this.selectionEnd = start + replacement.length
    }
  }
}

export class FakeDocumentFragment extends FakeNode {
  constructor(ownerDocument: FakeDocument | null = null) {
    super(FakeNode.DOCUMENT_FRAGMENT_NODE, ownerDocument)
  }
  querySelector(selector: string): FakeElement | null {
    return queryAll(this, selector, true)[0] ?? null
  }
  querySelectorAll(selector: string): FakeElement[] {
    return queryAll(this, selector, false)
  }
}

export class FakeShadowRoot extends FakeDocumentFragment {
  readonly host: FakeElement
  adoptedStyleSheets: FakeCSSStyleSheet[] = []
  constructor(host: FakeElement, ownerDocument: FakeDocument | null = null) {
    super(ownerDocument)
    this.host = host
  }
}

export class FakeCSSStyleSheet {
  cssText = ''
  replaceSync(text: string) {
    this.cssText = text
  }
}

export class FakeInputEvent {
  readonly type: string
  readonly inputType: string
  readonly bubbles: boolean
  readonly composed: boolean
  readonly data: string | null
  constructor(
    type: string,
    init: { inputType?: string; bubbles?: boolean; composed?: boolean; data?: string | null } = {},
  ) {
    this.type = type
    this.inputType = init.inputType ?? ''
    this.bubbles = !!init.bubbles
    this.composed = !!init.composed
    this.data = init.data ?? null
  }
}

export class FakeRange {
  private target: FakeNode | null = null
  private startAfter: FakeNode | null = null
  private endBefore: FakeNode | null = null
  private selectedText: string | null = null
  collapsed = true

  get commonAncestorContainer(): FakeNode {
    return this.target ?? this.startAfter?.parentNode ?? new FakeDocumentFragment()
  }

  selectNodeContents(node: FakeNode) {
    this.target = node
    this.selectedText = null
    this.collapsed = !node.textContent.length
  }

  setSelection(node: FakeNode, text: string) {
    this.target = node
    this.selectedText = text
    this.collapsed = !text.length
  }

  setStartAfter(node: FakeNode) {
    this.startAfter = node
    this.target = node.parentNode
  }

  setEndBefore(node: FakeNode) {
    this.endBefore = node
  }

  cloneRange(): FakeRange {
    const copy = new FakeRange()
    copy.target = this.target
    copy.startAfter = this.startAfter
    copy.endBefore = this.endBefore
    copy.selectedText = this.selectedText
    copy.collapsed = this.collapsed
    return copy
  }

  toString(): string {
    if (this.selectedText !== null) return this.selectedText
    if (this.startAfter && this.endBefore && this.startAfter.parentNode) {
      let cur = this.startAfter.nextSibling
      let out = ''
      while (cur && cur !== this.endBefore) {
        out += cur.textContent
        cur = cur.nextSibling
      }
      return out
    }
    return this.target?.textContent ?? ''
  }

  deleteContents() {
    if (this.target) this.target.textContent = ''
    this.selectedText = ''
    this.collapsed = true
  }

  insertNode(node: FakeNode) {
    if (this.target) this.target.appendChild(node)
  }

  collapse(_toStart?: boolean) {
    this.collapsed = true
  }
}

export class FakeSelection {
  private ranges: FakeRange[] = []
  get rangeCount(): number {
    return this.ranges.length
  }
  getRangeAt(index: number): FakeRange {
    return this.ranges[index]
  }
  removeAllRanges() {
    this.ranges = []
  }
  addRange(range: FakeRange) {
    this.ranges.push(range)
  }
}

export class FakeDOMRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  constructor(x = 0, y = 0, width = 0, height = 0) {
    this.x = x
    this.y = y
    this.width = width
    this.height = height
  }
  get left(): number {
    return this.x
  }
  get top(): number {
    return this.y
  }
  get right(): number {
    return this.x + this.width
  }
  get bottom(): number {
    return this.y + this.height
  }
}

export class FakeDocument extends FakeNode {
  documentElement: FakeElement
  head: FakeElement
  body: FakeElement
  activeElement: FakeElement | null = null
  adoptedStyleSheets: FakeCSSStyleSheet[] = []
  execCommandHandler?: (cmd: string, showUI: boolean, value?: string) => boolean
  readonly isXML: boolean
  private listeners = new Map<string, Set<(event: unknown) => void>>()

  constructor(isXML = false) {
    super(FakeNode.DOCUMENT_NODE, null)
    this.ownerDocument = this
    this.isXML = isXML
    if (isXML) {
      this.documentElement = new FakeElement('root', this, null, true)
      this.head = new FakeElement('head', this, null, true)
      this.body = new FakeElement('body', this, null, true)
    } else {
      this.documentElement = this.createElement('html')
      this.head = this.createElement('head')
      this.body = this.createElement('body')
      this.documentElement.append(this.head, this.body)
      this.appendChild(this.documentElement)
    }
  }

  createElement(tag: string): FakeHTMLElement {
    const lower = tag.toLowerCase()
    if (lower === 'a') return new FakeHTMLAnchorElement(tag, this)
    if (lower === 'br') return new FakeHTMLBRElement(tag, this)
    if (lower === 'img') return new FakeHTMLImageElement(tag, this)
    if (lower === 'input') return new FakeHTMLInputElement(tag, this)
    if (lower === 'textarea') return new FakeHTMLTextAreaElement(tag, this)
    return new FakeHTMLElement(tag, this)
  }

  createElementNS(ns: string | null, qualifiedName: string): FakeElement {
    return new FakeElement(qualifiedName, this, ns, this.isXML)
  }

  createTextNode(data: string): FakeText {
    return new FakeText(data, this)
  }

  createDocumentFragment(): FakeDocumentFragment {
    return new FakeDocumentFragment(this)
  }

  createRange(): FakeRange {
    return new FakeRange()
  }

  execCommand(cmd: string, showUI = false, value?: string): boolean {
    if (this.execCommandHandler) return this.execCommandHandler(cmd, showUI, value)
    return false
  }

  createTreeWalker(
    root: FakeNode,
    whatToShow = NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    filter?: { acceptNode: (node: FakeNode) => number },
  ) {
    const nodes: FakeNode[] = []
    const visit = (node: FakeNode) => {
      for (const child of node.childNodes) {
        const wantsElement = (whatToShow & NodeFilter.SHOW_ELEMENT) !== 0
        const wantsText = (whatToShow & NodeFilter.SHOW_TEXT) !== 0
        const matchesType =
          (child.nodeType === FakeNode.ELEMENT_NODE && wantsElement) ||
          (child.nodeType === FakeNode.TEXT_NODE && wantsText)
        let verdict: number = matchesType ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
        if (matchesType && filter) verdict = filter.acceptNode(child)
        if (verdict === NodeFilter.FILTER_REJECT) continue
        if (verdict === NodeFilter.FILTER_ACCEPT) nodes.push(child)
        visit(child)
      }
    }
    visit(root)
    let index = -1
    return {
      nextNode(): FakeNode | null {
        index++
        return index < nodes.length ? nodes[index] : null
      },
    }
  }

  querySelector(selector: string): FakeElement | null {
    return queryAll(this, selector, true)[0] ?? null
  }

  querySelectorAll(selector: string): FakeElement[] {
    return queryAll(this, selector, false)
  }

  getElementsByTagName(name: string): FakeElement[] {
    const target = this.isXML ? name : name.toLowerCase()
    const out: FakeElement[] = []
    const walk = (n: FakeNode) => {
      for (const c of n.childNodes) {
        if (c instanceof FakeElement) {
          if (name === '*' || (c.isXML ? c.tagName === target : c.localName === target)) out.push(c)
          walk(c)
        }
      }
    }
    walk(this)
    return out
  }

  getElementsByTagNameNS(ns: string | null, localName: string): FakeElement[] {
    const out: FakeElement[] = []
    const walk = (n: FakeNode) => {
      for (const c of n.childNodes) {
        if (c instanceof FakeElement) {
          const nsOk = ns === '*' || c.namespaceURI === ns
          const nameOk = localName === '*' || c.localName === localName
          if (nsOk && nameOk) out.push(c)
          walk(c)
        }
      }
    }
    walk(this)
    return out
  }

  addEventListener(type: string, cb: (event: unknown) => void) {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(cb)
  }

  removeEventListener(type: string, cb: (event: unknown) => void) {
    this.listeners.get(type)?.delete(cb)
  }

  dispatchEvent(event: unknown): boolean {
    const type = (event as { type?: string })?.type
    if (!type) return true
    for (const cb of this.listeners.get(type) ?? []) cb(event)
    return true
  }
}

// --- Lightweight CSS Selector Engine ---

function splitTopLevel(input: string, separator: string): string[] {
  const parts: string[] = []
  let depthParen = 0
  let depthBracket = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quote) {
      if (ch === quote && input[i - 1] !== '\\') quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '(') depthParen++
    else if (ch === ')') depthParen--
    else if (ch === '[') depthBracket++
    else if (ch === ']') depthBracket--
    if (depthParen < 0 || depthBracket < 0) throw new SyntaxError('Invalid selector: ' + input)
    if (ch === separator && depthParen === 0 && depthBracket === 0) {
      parts.push(input.slice(start, i))
      start = i + 1
    }
  }
  if (quote || depthParen !== 0 || depthBracket !== 0)
    throw new SyntaxError('Invalid selector: ' + input)
  parts.push(input.slice(start))
  return parts
}

function tokenizeComplex(selector: string): Array<{ combinator: ' ' | '>' | ''; compound: string }> {
  const trimmed = selector.trim()
  if (!trimmed) throw new SyntaxError('Empty selector')
  const tokens: Array<{ combinator: ' ' | '>' | ''; compound: string }> = []
  let i = 0
  let nextComb: ' ' | '>' | '' = ''
  while (i < trimmed.length) {
    while (i < trimmed.length && /\s/.test(trimmed[i])) i++
    if (trimmed[i] === '>') {
      if (!tokens.length) throw new SyntaxError('Invalid combinator')
      nextComb = '>'
      i++
      while (i < trimmed.length && /\s/.test(trimmed[i])) i++
    }
    const start = i
    let depthParen = 0
    let depthBracket = 0
    let quote = ''
    while (i < trimmed.length) {
      const ch = trimmed[i]
      if (quote) {
        if (ch === quote && trimmed[i - 1] !== '\\') quote = ''
        i++
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        i++
        continue
      }
      if (ch === '(') depthParen++
      else if (ch === ')') depthParen--
      else if (ch === '[') depthBracket++
      else if (ch === ']') depthBracket--
      if (depthParen === 0 && depthBracket === 0 && (ch === '>' || /\s/.test(ch))) break
      i++
    }
    const compound = trimmed.slice(start, i)
    if (!compound) throw new SyntaxError('Invalid selector: ' + selector)
    tokens.push({ combinator: nextComb, compound })
    nextComb = ' '
  }
  return tokens
}

function matchesCompound(el: FakeElement, compound: string): boolean {
  let i = 0
  while (i < compound.length) {
    const ch = compound[i]
    if (ch === '*') {
      i++
    } else if (ch === '#') {
      i++
      const start = i
      while (i < compound.length && /[\w-]/.test(compound[i])) i++
      const id = compound.slice(start, i)
      if (!id) throw new SyntaxError('Invalid id selector')
      if (el.id !== id) return false
    } else if (ch === '.') {
      i++
      const start = i
      while (i < compound.length && /[\w-]/.test(compound[i])) i++
      const cls = compound.slice(start, i)
      if (!cls) throw new SyntaxError('Invalid class selector')
      const classes = el.className.split(/\s+/).filter(Boolean)
      if (!classes.includes(cls)) return false
    } else if (ch === '[') {
      let depth = 1
      let quote = ''
      const start = ++i
      while (i < compound.length && depth > 0) {
        const c = compound[i]
        if (quote) {
          if (c === quote && compound[i - 1] !== '\\') quote = ''
        } else if (c === '"' || c === "'") {
          quote = c
        } else if (c === ']') {
          depth--
          if (depth === 0) break
        }
        i++
      }
      if (depth !== 0) throw new SyntaxError('Unclosed attribute selector')
      const body = compound.slice(start, i).trim()
      i++
      const m = /^([\w:-]+)(?:\s*([~^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))(?:\s+([iI]))?)?$/.exec(
        body,
      )
      if (!m) throw new SyntaxError('Invalid attribute selector: ' + body)
      const [, attr, op, dq, sq, bare, flag] = m
      const actual = el.getAttribute(attr)
      if (actual === null) return false
      if (op) {
        const expected = dq ?? sq ?? bare ?? ''
        const a = flag ? actual.toLowerCase() : actual
        const b = flag ? expected.toLowerCase() : expected
        if (op === '=' && a !== b) return false
        if (op === '*=' && !a.includes(b)) return false
        if (op === '^=' && !a.startsWith(b)) return false
        if (op === '$=' && !a.endsWith(b)) return false
        if (op === '~=' && !a.split(/\s+/).includes(b)) return false
      }
    } else if (ch === ':') {
      i++
      const start = i
      while (i < compound.length && /[\w-]/.test(compound[i])) i++
      const pseudo = compound.slice(start, i)
      if (!pseudo) throw new SyntaxError('Invalid pseudo selector')
      if (compound[i] === '(') {
        let depth = 1
        let quote = ''
        const argStart = ++i
        while (i < compound.length && depth > 0) {
          const c = compound[i]
          if (quote) {
            if (c === quote && compound[i - 1] !== '\\') quote = ''
          } else if (c === '"' || c === "'") {
            quote = c
          } else if (c === '(') depth++
          else if (c === ')') {
            depth--
            if (depth === 0) break
          }
          i++
        }
        if (depth !== 0) throw new SyntaxError('Unclosed pseudo selector')
        const arg = compound.slice(argStart, i)
        i++
        if (pseudo === 'not') {
          if (matchesSelector(el, arg)) return false
        } else if (pseudo === 'is') {
          if (!matchesSelector(el, arg)) return false
        } else if (pseudo === 'has') {
          if (!el.querySelector(arg)) return false
        } else if (pseudo === 'nth-child') {
          const n = Number.parseInt(arg.trim(), 10)
          const siblings = el.parentNode
            ? el.parentNode.childNodes.filter((c) => c instanceof FakeElement)
            : []
          if (siblings.indexOf(el) + 1 !== n) return false
        } else {
          return false
        }
      } else {
        return false
      }
    } else if (/[a-zA-Z]/.test(ch)) {
      const start = i
      while (i < compound.length && /[\w-]/.test(compound[i])) i++
      const tag = compound.slice(start, i)
      if (el.localName.toLowerCase() !== tag.toLowerCase()) return false
    } else {
      throw new SyntaxError('Unexpected token in selector: ' + compound)
    }
  }
  return true
}

function matchesComplex(el: FakeElement, selector: string): boolean {
  const tokens = tokenizeComplex(selector)
  let idx = tokens.length - 1
  if (!matchesCompound(el, tokens[idx].compound)) return false
  let cur: FakeElement | null = el
  while (idx > 0) {
    const comb = tokens[idx].combinator
    idx--
    const target = tokens[idx].compound
    if (comb === '>') {
      cur = cur?.parentElement ?? null
      if (!cur || !matchesCompound(cur, target)) return false
    } else {
      let found: FakeElement | null = null
      for (let anc: FakeElement | null = cur?.parentElement ?? null; anc; anc = anc.parentElement) {
        if (matchesCompound(anc, target)) {
          found = anc
          break
        }
      }
      if (!found) return false
      cur = found
    }
  }
  return true
}

export function matchesSelector(el: FakeElement, selector: string): boolean {
  const groups = splitTopLevel(selector, ',')
  if (!groups.length || groups.some((g) => !g.trim()))
    throw new SyntaxError('Invalid selector: ' + selector)
  return groups.some((group) => matchesComplex(el, group))
}

function queryAll(root: FakeNode, selector: string, firstOnly: boolean): FakeElement[] {
  // Validate selector eagerly even when root has no element children.
  const groups = splitTopLevel(selector, ',')
  if (!groups.length || groups.some((g) => !g.trim()))
    throw new SyntaxError('Invalid selector: ' + selector)
  for (const g of groups) tokenizeComplex(g)

  const out: FakeElement[] = []
  const walk = (node: FakeNode): boolean => {
    for (const child of node.childNodes) {
      if (child instanceof FakeElement) {
        if (groups.some((g) => matchesComplex(child, g))) {
          out.push(child)
          if (firstOnly) return true
        }
        if (walk(child)) return true
      }
    }
    return false
  }
  walk(root)
  return out
}

// --- Lightweight XML Parser & Serializer ---

const xmlBuiltins: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9._-]*);/g, (_, ref: string) => {
    if (ref.startsWith('#x')) return String.fromCodePoint(Number.parseInt(ref.slice(2), 16))
    if (ref.startsWith('#')) return String.fromCodePoint(Number.parseInt(ref.slice(1), 10))
    if (Object.hasOwn(xmlBuiltins, ref)) return xmlBuiltins[ref]
    throw new Error('Unknown XML entity: &' + ref + ';')
  })
}

function escapeXmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeXmlAttr(text: string): string {
  return escapeXmlText(text).replace(/"/g, '&quot;')
}

function parserErrorDoc(reason: string): FakeDocument {
  const doc = new FakeDocument(true)
  const err = doc.createElementNS(null, 'parsererror')
  err.textContent = reason
  doc.appendChild(err)
  doc.documentElement = err
  return doc
}

export class FakeDOMParser {
  parseFromString(input: string, _mime: string): FakeDocument {
    try {
      return parseXml(input)
    } catch (e) {
      return parserErrorDoc(String(e))
    }
  }
}

function parseXml(input: string): FakeDocument {
  const doc = new FakeDocument(true)
  let pos = 0
  const len = input.length
  const stack: Array<{ el: FakeElement; ns: Map<string, string> }> = []
  let root: FakeElement | null = null

  const currentNs = () => stack[stack.length - 1]?.ns ?? new Map<string, string>()

  while (pos < len) {
    const lt = input.indexOf('<', pos)
    if (lt === -1) {
      const text = input.slice(pos)
      if (text.trim()) {
        if (!stack.length) throw new Error('Trailing text outside root')
        stack[stack.length - 1].el.appendChild(new FakeText(decodeXmlEntities(text), doc))
      }
      break
    }
    if (lt > pos) {
      const text = input.slice(pos, lt)
      if (stack.length) {
        stack[stack.length - 1].el.appendChild(new FakeText(decodeXmlEntities(text), doc))
      } else if (text.trim()) {
        throw new Error('Text outside root')
      }
    }
    pos = lt
    if (input.startsWith('<?', pos)) {
      const end = input.indexOf('?>', pos + 2)
      if (end === -1) throw new Error('Unclosed processing instruction')
      pos = end + 2
    } else if (input.startsWith('<!--', pos)) {
      const end = input.indexOf('-->', pos + 4)
      if (end === -1) throw new Error('Unclosed comment')
      if (stack.length)
        stack[stack.length - 1].el.appendChild(new FakeComment(input.slice(pos + 4, end), doc))
      pos = end + 3
    } else if (input.startsWith('<![CDATA[', pos)) {
      const end = input.indexOf(']]>', pos + 9)
      if (end === -1) throw new Error('Unclosed CDATA')
      if (stack.length)
        stack[stack.length - 1].el.appendChild(new FakeText(input.slice(pos + 9, end), doc))
      pos = end + 3
    } else if (input.startsWith('<!DOCTYPE', pos)) {
      const end = input.indexOf('>', pos + 9)
      if (end === -1) throw new Error('Unclosed DOCTYPE')
      pos = end + 1
    } else if (input.startsWith('</', pos)) {
      const end = input.indexOf('>', pos + 2)
      if (end === -1) throw new Error('Unclosed end tag')
      const name = input.slice(pos + 2, end).trim()
      const top = stack.pop()
      if (!top || top.el.tagName !== name) throw new Error('Mismatched tag: ' + name)
      pos = end + 1
    } else {
      // Start tag
      pos++
      const nameStart = pos
      while (pos < len && !/[\s/>]/.test(input[pos])) pos++
      const tagName = input.slice(nameStart, pos)
      if (!tagName) throw new Error('Empty tag name')
      const rawAttrs: Array<[string, string]> = []
      let selfClosing = false
      while (pos < len) {
        while (pos < len && /\s/.test(input[pos])) pos++
        if (input[pos] === '/' && input[pos + 1] === '>') {
          selfClosing = true
          pos += 2
          break
        }
        if (input[pos] === '>') {
          pos++
          break
        }
        const attrStart = pos
        while (pos < len && !/[\s=/>]/.test(input[pos])) pos++
        const attrName = input.slice(attrStart, pos)
        if (!attrName) throw new Error('Invalid attribute')
        while (pos < len && /\s/.test(input[pos])) pos++
        if (input[pos] !== '=') throw new Error('Expected = after attribute ' + attrName)
        pos++
        while (pos < len && /\s/.test(input[pos])) pos++
        const quote = input[pos]
        if (quote !== '"' && quote !== "'") throw new Error('Expected quote for attribute ' + attrName)
        pos++
        const valStart = pos
        const valEnd = input.indexOf(quote, pos)
        if (valEnd === -1) throw new Error('Unclosed attribute value')
        const attrVal = decodeXmlEntities(input.slice(valStart, valEnd))
        pos = valEnd + 1
        rawAttrs.push([attrName, attrVal])
      }
      const ns = new Map(currentNs())
      for (const [k, v] of rawAttrs) {
        if (k === 'xmlns') ns.set('', v)
        else if (k.startsWith('xmlns:')) ns.set(k.slice(6), v)
      }
      const colon = tagName.indexOf(':')
      const prefix = colon >= 0 ? tagName.slice(0, colon) : ''
      const uri = ns.get(prefix) ?? null
      const el = new FakeElement(tagName, doc, uri, true)
      for (const [k, v] of rawAttrs) el.setAttribute(k, v)
      if (stack.length) {
        stack[stack.length - 1].el.appendChild(el)
      } else {
        if (root) throw new Error('Multiple root elements')
        root = el
        doc.appendChild(el)
        doc.documentElement = el
      }
      if (!selfClosing) stack.push({ el, ns })
    }
  }

  if (stack.length || !root) throw new Error('Malformed XML document')
  return doc
}

export class FakeXMLSerializer {
  serializeToString(node: FakeNode): string {
    if (node instanceof FakeDocument) {
      return node.childNodes.map((c) => this.serializeToString(c)).join('')
    }
    if (node instanceof FakeText) return escapeXmlText(node.data)
    if (node instanceof FakeComment) return `<!--${node.data}-->`
    if (node instanceof FakeElement) {
      const attrs = Array.from(node.attrs.entries())
        .map(([k, v]) => ` ${k}="${escapeXmlAttr(v)}"`)
        .join('')
      if (!node.childNodes.length) return `<${node.tagName}${attrs}/>`
      const inner = node.childNodes.map((c) => this.serializeToString(c)).join('')
      return `<${node.tagName}${attrs}>${inner}</${node.tagName}>`
    }
    return ''
  }
}

export interface DOMFakeOptions {
  hostname?: string
  pathname?: string
  origin?: string
}

export function installDOMFake(options: DOMFakeOptions = {}) {
  const hostname = options.hostname ?? 'example.com'
  const pathname = options.pathname ?? '/'
  const origin = options.origin ?? `https://${hostname}`
  const document = new FakeDocument(false)
  const selection = new FakeSelection()
  const computedStyles = new WeakMap<FakeElement, Record<string, string>>()

  const loc = {
    hostname,
    pathname,
    origin,
    href: origin + pathname,
  }
  const winListeners = new Map<string, Set<(event: unknown) => void>>()
  const win = {
    location: loc,
    document,
    innerWidth: 1280,
    innerHeight: 720,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    getComputedStyle(el: FakeElement) {
      const overrides = computedStyles.get(el) ?? {}
      const styleMap: Record<string, string> = {
        display: overrides.display ?? (el.style.display || 'block'),
        position: overrides.position ?? (el.style.getPropertyValue('position') || 'static'),
        'flex-direction':
          overrides.flexDirection ?? (el.style.getPropertyValue('flex-direction') || 'row'),
        'flex-wrap': overrides.flexWrap ?? (el.style.getPropertyValue('flex-wrap') || 'nowrap'),
        visibility: overrides.visibility ?? 'visible',
        opacity: overrides.opacity ?? '1',
        contentVisibility: overrides.contentVisibility ?? 'visible',
        fontSize: overrides.fontSize ?? '16px',
        lineHeight: overrides.lineHeight ?? '24px',
        color: overrides.color ?? 'rgb(0, 0, 0)',
        whiteSpace: overrides.whiteSpace ?? 'normal',
        '-webkit-line-clamp':
          overrides.webkitLineClamp ??
          overrides['-webkit-line-clamp'] ??
          el.style.getPropertyValue('-webkit-line-clamp'),
        'line-clamp':
          overrides.lineClamp ?? overrides['line-clamp'] ?? el.style.getPropertyValue('line-clamp'),
        'max-height':
          overrides.maxHeight ??
          overrides['max-height'] ??
          (el.style.getPropertyValue('max-height') || 'none'),
        'overflow-y':
          overrides.overflowY ??
          overrides['overflow-y'] ??
          (el.style.getPropertyValue('overflow-y') || 'visible'),
      }
      return {
        display: styleMap.display,
        position: styleMap.position,
        flexDirection: styleMap['flex-direction'],
        flexWrap: styleMap['flex-wrap'],
        visibility: styleMap.visibility,
        opacity: styleMap.opacity,
        contentVisibility: styleMap.contentVisibility,
        fontSize: styleMap.fontSize,
        lineHeight: styleMap.lineHeight,
        color: styleMap.color,
        whiteSpace: styleMap.whiteSpace,
        webkitLineClamp: styleMap['-webkit-line-clamp'],
        lineClamp: styleMap['line-clamp'],
        maxHeight: styleMap['max-height'],
        overflowY: styleMap['overflow-y'],
        getPropertyValue(prop: string) {
          return styleMap[prop] ?? overrides[prop] ?? ''
        },
      }
    },
    getSelection: () => selection,
    addEventListener(type: string, cb: (event: unknown) => void) {
      let set = winListeners.get(type)
      if (!set) {
        set = new Set()
        winListeners.set(type, set)
      }
      set.add(cb)
    },
    removeEventListener(type: string, cb: (event: unknown) => void) {
      winListeners.get(type)?.delete(cb)
    },
    dispatchEvent(event: unknown): boolean {
      const type = (event as { type?: string })?.type
      if (!type) return true
      for (const cb of winListeners.get(type) ?? []) cb(event)
      return true
    },
  }

  const globals: Record<string, unknown> = {
    document,
    window: win,
    location: loc,
    innerWidth: win.innerWidth,
    innerHeight: win.innerHeight,
    DOMRect: FakeDOMRect,
    DOMParser: FakeDOMParser,
    XMLSerializer: FakeXMLSerializer,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    Text: FakeText,
    Document: FakeDocument,
    ShadowRoot: FakeShadowRoot,
    NodeFilter,
    HTMLAnchorElement: FakeHTMLAnchorElement,
    HTMLBRElement: FakeHTMLBRElement,
    HTMLImageElement: FakeHTMLImageElement,
    HTMLInputElement: FakeHTMLInputElement,
    HTMLTextAreaElement: FakeHTMLTextAreaElement,
    CSSStyleSheet: FakeCSSStyleSheet,
    InputEvent: FakeInputEvent,
    getComputedStyle: win.getComputedStyle,
    getSelection: win.getSelection,
  }

  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const [key, value] of Object.entries(globals)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    })
  }

  return {
    document,
    window: win,
    location: loc,
    selection,
    setComputedStyle(el: FakeElement, style: Record<string, string>) {
      computedStyles.set(el, style)
    },
    resetDocument() {
      document.head.childNodes = []
      document.body.childNodes = []
      document.activeElement = null
      document.adoptedStyleSheets = []
      document.execCommandHandler = undefined
      selection.removeAllRanges()
    },
    restore() {
      for (const [key, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, key, desc)
        else delete (globalThis as Record<string, unknown>)[key]
      }
    },
  }
}
