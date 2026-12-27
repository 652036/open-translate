import { Window } from 'happy-dom'

export type CheckVisibilityHandler = (
  el: Element,
  options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean },
) => boolean
export type ElementFromPointHandler = (
  x: number,
  y: number,
  root: Document | ShadowRoot,
) => Element | null
export type ElementsFromPointHandler = (x: number, y: number, root: Document | ShadowRoot) => Element[]
export type RangeClientRectsHandler = (range: Range) => DOMRect[]
export type ElementAnimateCall = {
  element: Element
  keyframes: Keyframe[] | PropertyIndexedKeyframes | null
  options?: number | KeyframeAnimationOptions
}
export type ElementAnimateHandler = (
  element: Element,
  keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
  options?: number | KeyframeAnimationOptions,
) => Partial<Animation> | void

export interface HappyDOMOptions {
  url?: string
  width?: number
  height?: number
  isSecureContext?: boolean
  mediaMatches?: (query: string) => boolean
  confirmResult?: boolean
  checkVisibility?: CheckVisibilityHandler
  elementFromPoint?: ElementFromPointHandler
  elementsFromPoint?: ElementsFromPointHandler
  rangeClientRects?: RangeClientRectsHandler
  animate?: ElementAnimateHandler
}

class PolyfillDOMRect {
  x: number
  y: number
  width: number
  height: number
  left: number
  top: number
  right: number
  bottom: number
  constructor(x = 0, y = 0, width = 0, height = 0) {
    this.x = x
    this.y = y
    this.width = width
    this.height = height
    this.left = width < 0 ? x + width : x
    this.right = width < 0 ? x : x + width
    this.top = height < 0 ? y + height : y
    this.bottom = height < 0 ? y : y + height
  }
  toJSON() {
    return {
      x: this.x,
      y: this.y,
      width: this.width,
      height: this.height,
      left: this.left,
      top: this.top,
      right: this.right,
      bottom: this.bottom,
    }
  }
}

class PolyfillResizeObserver {
  constructor(_cb: ResizeObserverCallback) {}
  observe(_target: Element) {}
  unobserve(_target: Element) {}
  disconnect() {}
}

export function trustedEvent<T extends Event>(event: T): T {
  Object.defineProperty(event, 'isTrusted', {
    value: true,
    configurable: true,
  })
  return event
}

export async function flush(ms = 20) {
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, ms))
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

export function installHappyDOM(options: HappyDOMOptions = {}) {
  const width = options.width ?? 1280
  const height = options.height ?? 800
  const win = new Window({
    url: options.url ?? 'https://example.com/',
    width,
    height,
  })
  const doc = win.document

  let mediaMatcher = options.mediaMatches ?? (() => false)
  let confirmResult = options.confirmResult ?? true
  let confirmCalls: string[] = []
  let closed = false
  let checkVisibilityHandler: CheckVisibilityHandler | null = options.checkVisibility ?? null
  let elementFromPointHandler: ElementFromPointHandler | null = options.elementFromPoint ?? null
  let elementsFromPointHandler: ElementsFromPointHandler | null = options.elementsFromPoint ?? null
  let rangeClientRectsHandler: RangeClientRectsHandler | null = options.rangeClientRects ?? null
  let animateHandler: ElementAnimateHandler | null = options.animate ?? null
  const animateCalls: ElementAnimateCall[] = []
  const resizeObservers = new Set<{
    cb: ResizeObserverCallback
    targets: Set<Element>
    disconnected: boolean
  }>()

  const matchMedia = (query: string) => ({
    matches: mediaMatcher(query),
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false
    },
  })

  const DOMRectCtor = (win as unknown as Record<string, unknown>).DOMRect ?? PolyfillDOMRect
  class TrackedResizeObserver extends PolyfillResizeObserver {
    #record: { cb: ResizeObserverCallback; targets: Set<Element>; disconnected: boolean }
    constructor(cb: ResizeObserverCallback) {
      super(cb)
      this.#record = { cb, targets: new Set(), disconnected: false }
      resizeObservers.add(this.#record)
    }
    override observe(target: Element) {
      this.#record.targets.add(target)
    }
    override unobserve(target: Element) {
      this.#record.targets.delete(target)
    }
    override disconnect() {
      this.#record.disconnected = true
      this.#record.targets.clear()
      resizeObservers.delete(this.#record)
    }
  }
  const ResizeObserverCtor = TrackedResizeObserver
  const PointerEventCtor =
    (win as unknown as Record<string, unknown>).PointerEvent ??
    class PointerEvent extends (win.MouseEvent as unknown as typeof MouseEvent) {
      pointerId: number
      pointerType: string
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 1
        this.pointerType = init.pointerType ?? 'mouse'
      }
    }

  // Ensure common browser APIs exist on happy-dom Window / Element prototypes.
  Object.defineProperty(win, 'matchMedia', { value: matchMedia, configurable: true, writable: true })
  Object.defineProperty(win, 'DOMRect', { value: DOMRectCtor, configurable: true, writable: true })
  Object.defineProperty(win, 'PointerEvent', {
    value: PointerEventCtor,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(win, 'ResizeObserver', {
    value: ResizeObserverCtor,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(win, 'isSecureContext', {
    value: options.isSecureContext ?? true,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(win, 'confirm', {
    value: (message = '') => {
      confirmCalls.push(String(message))
      return confirmResult
    },
    configurable: true,
    writable: true,
  })
  Object.defineProperty(win, 'close', {
    value: () => {
      closed = true
    },
    configurable: true,
    writable: true,
  })
  Object.defineProperty(win, 'scrollTo', {
    value: () => {},
    configurable: true,
    writable: true,
  })

  const rafTimers = new Map<number, ReturnType<typeof setTimeout>>()
  let rafId = 0
  const raf = (cb: FrameRequestCallback) => {
    const id = ++rafId
    const handle = setTimeout(() => {
      rafTimers.delete(id)
      cb(performance.now())
    }, 0)
    rafTimers.set(id, handle)
    return id
  }
  const caf = (id: number) => {
    const handle = rafTimers.get(id)
    if (handle !== undefined) {
      clearTimeout(handle)
      rafTimers.delete(id)
    }
  }
  Object.defineProperty(win, 'requestAnimationFrame', { value: raf, configurable: true, writable: true })
  Object.defineProperty(win, 'cancelAnimationFrame', { value: caf, configurable: true, writable: true })

  const elProto = win.Element.prototype as unknown as Record<string, unknown>
  const defaultCheckVisibility = function checkVisibility(
    this: Element & { hidden?: boolean; style?: CSSStyleDeclaration },
    opts?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean },
  ) {
    if (!this.isConnected || this.hidden) return false
    const style = win.getComputedStyle(this as unknown as Parameters<typeof win.getComputedStyle>[0])
    if (style.display === 'none') return false
    if (opts?.checkVisibilityCSS && (style.visibility === 'hidden' || style.visibility === 'collapse'))
      return false
    if (opts?.checkOpacity && style.opacity === '0') return false
    return true
  }
  elProto.checkVisibility = function checkVisibility(
    this: Element & { hidden?: boolean; style?: CSSStyleDeclaration },
    opts?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean },
  ) {
    if (checkVisibilityHandler) return checkVisibilityHandler(this, opts)
    return defaultCheckVisibility.call(this, opts)
  }
  elProto.animate = function animate(
    this: Element,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    opts?: number | KeyframeAnimationOptions,
  ) {
    animateCalls.push({ element: this, keyframes, options: opts })
    const custom = animateHandler?.(this, keyframes, opts)
    return {
      cancel() {},
      finish() {},
      play() {},
      pause() {},
      finished: Promise.resolve(),
      ...custom,
    }
  }
  if (typeof elProto.setPointerCapture !== 'function') {
    elProto.setPointerCapture = function setPointerCapture() {}
  }
  if (typeof elProto.scrollIntoView !== 'function') {
    elProto.scrollIntoView = function scrollIntoView() {}
  }
  if (typeof elProto.scrollTo !== 'function') {
    elProto.scrollTo = function scrollTo() {}
  }

  const installPointStubs = (target: object) => {
    const p = target as Record<string, unknown>
    const origFromPoint =
      typeof p.elementFromPoint === 'function'
        ? (p.elementFromPoint as (x: number, y: number) => Element | null)
        : null
    const origAllFromPoint =
      typeof p.elementsFromPoint === 'function'
        ? (p.elementsFromPoint as (x: number, y: number) => Element[])
        : null
    Object.defineProperty(p, 'elementFromPoint', {
      value: function elementFromPoint(this: Document | ShadowRoot, x: number, y: number) {
        if (elementFromPointHandler) return elementFromPointHandler(x, y, this)
        return origFromPoint ? origFromPoint.call(this, x, y) : null
      },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(p, 'elementsFromPoint', {
      value: function elementsFromPoint(this: Document | ShadowRoot, x: number, y: number) {
        if (elementsFromPointHandler) return elementsFromPointHandler(x, y, this)
        return origAllFromPoint ? origAllFromPoint.call(this, x, y) : []
      },
      configurable: true,
      writable: true,
    })
  }
  installPointStubs(win.Document.prototype)
  installPointStubs(win.ShadowRoot.prototype)
  installPointStubs(doc)

  const rangeProto = win.Range.prototype as unknown as Record<string, unknown>
  const origRangeClientRects =
    typeof rangeProto.getClientRects === 'function'
      ? (rangeProto.getClientRects as () => DOMRectList)
      : null
  rangeProto.getClientRects = function getClientRects(this: Range) {
    if (rangeClientRectsHandler) {
      const rects = rangeClientRectsHandler(this)
      return Object.assign(rects.slice(), {
        item: (index: number) => rects[index] ?? null,
      })
    }
    return origRangeClientRects
      ? origRangeClientRects.call(this)
      : Object.assign([] as DOMRect[], { item: () => null })
  }

  // Happy DOM returns altKey for getModifierState('AltGraph'); fix so Alt+key shortcuts work.
  for (const ctor of [win.KeyboardEvent, win.MouseEvent]) {
    const proto = ctor?.prototype as unknown as {
      getModifierState?: (key: string) => boolean
      altKey?: boolean
      ctrlKey?: boolean
      shiftKey?: boolean
      metaKey?: boolean
    }
    if (proto) {
      proto.getModifierState = function (key: string) {
        if (key === 'Alt') return !!this.altKey
        if (key === 'Control') return !!this.ctrlKey
        if (key === 'Shift') return !!this.shiftKey
        if (key === 'Meta') return !!this.metaKey
        return false
      }
    }
  }

  // Happy DOM requires quoted attribute values when the case-insensitive `i` flag is used.
  const normalizeSelector = (sel: string) =>
    sel.replace(/\[([a-zA-Z0-9_-]+)=([^\s\]"'=]+)\s+([iIsS])\]/g, '[$1="$2" $3]')
  for (const proto of [win.Element.prototype, win.Document.prototype, win.ShadowRoot.prototype]) {
    const p = proto as unknown as Record<string, ((s: string) => unknown) | undefined>
    for (const method of ['matches', 'closest', 'querySelector', 'querySelectorAll']) {
      const orig = p[method]
      if (typeof orig === 'function') {
        p[method] = function (this: unknown, selector: string) {
          return orig.call(this, normalizeSelector(selector))
        }
      }
    }
  }

  // Ensure shadow roots expose attachShadow closed roots via a test-only WeakMap if needed.
  const closedRoots = new WeakMap<Element, ShadowRoot>()
  const origAttachShadow = win.Element.prototype.attachShadow
  win.Element.prototype.attachShadow = function attachShadow(init: ShadowRootInit) {
    const root = origAttachShadow.call(this, init)
    if (init.mode === 'closed')
      closedRoots.set(this as unknown as Element, root as unknown as ShadowRoot)
    return root
  }

  const globals: Record<string, unknown> = {
    window: win,
    document: doc,
    location: win.location,
    navigator: win.navigator,
    history: win.history,
    innerWidth: width,
    innerHeight: height,
    isSecureContext: options.isSecureContext ?? true,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLAudioElement: win.HTMLAudioElement,
    HTMLVideoElement: win.HTMLVideoElement,
    HTMLMediaElement: win.HTMLMediaElement,
    HTMLAnchorElement: win.HTMLAnchorElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLSelectElement: win.HTMLSelectElement,
    HTMLCanvasElement: win.HTMLCanvasElement,
    HTMLImageElement: win.HTMLImageElement,
    HTMLBRElement: win.HTMLBRElement,
    Text: win.Text,
    Document: win.Document,
    ShadowRoot: win.ShadowRoot,
    Range: win.Range,
    Selection: win.Selection,
    NodeFilter: win.NodeFilter,
    CSSStyleSheet: win.CSSStyleSheet,
    DOMRect: DOMRectCtor,
    DOMParser: win.DOMParser,
    XMLSerializer: win.XMLSerializer,
    Image: win.Image,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    MouseEvent: win.MouseEvent,
    PointerEvent: PointerEventCtor,
    KeyboardEvent: win.KeyboardEvent,
    InputEvent: win.InputEvent,
    FocusEvent: win.FocusEvent,
    ResizeObserver: ResizeObserverCtor,
    MutationObserver: win.MutationObserver,
    IntersectionObserver:
      (win as unknown as Record<string, unknown>).IntersectionObserver ??
      class IntersectionObserver {
        constructor(_cb: IntersectionObserverCallback) {}
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return []
        }
      },
    getComputedStyle: win.getComputedStyle.bind(win),
    getSelection: win.getSelection.bind(win),
    matchMedia,
    requestAnimationFrame: raf,
    cancelAnimationFrame: caf,
    confirm: (win as unknown as { confirm: (m?: string) => boolean }).confirm,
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
    window: win as unknown as Window & typeof globalThis,
    document: doc as unknown as Document,
    location: win.location as unknown as Location,
    closedRoots,
    confirmCalls,
    animateCalls,
    resizeObservers,
    get windowClosed() {
      return closed
    },
    setWindowClosed(value: boolean) {
      closed = value
    },
    setConfirmResult(value: boolean) {
      confirmResult = value
    },
    setMediaMatches(fn: (query: string) => boolean) {
      mediaMatcher = fn
    },
    setCheckVisibility(fn: CheckVisibilityHandler | null) {
      checkVisibilityHandler = fn
    },
    setElementFromPoint(fn: ElementFromPointHandler | null) {
      elementFromPointHandler = fn
    },
    setElementsFromPoint(fn: ElementsFromPointHandler | null) {
      elementsFromPointHandler = fn
    },
    setRangeClientRects(fn: RangeClientRectsHandler | null) {
      rangeClientRectsHandler = fn
    },
    setAnimate(fn: ElementAnimateHandler | null) {
      animateHandler = fn
    },
    triggerResize(target?: Element) {
      for (const record of [...resizeObservers]) {
        if (target && !record.targets.has(target)) continue
        record.cb([], {} as ResizeObserver)
      }
    },
    setViewport(w: number, h: number) {
      Object.defineProperty(globalThis, 'innerWidth', { value: w, configurable: true, writable: true })
      Object.defineProperty(globalThis, 'innerHeight', { value: h, configurable: true, writable: true })
      Object.defineProperty(win, 'innerWidth', { value: w, configurable: true, writable: true })
      Object.defineProperty(win, 'innerHeight', { value: h, configurable: true, writable: true })
    },
    setSecureContext(value: boolean) {
      Object.defineProperty(globalThis, 'isSecureContext', {
        value,
        configurable: true,
        writable: true,
      })
      Object.defineProperty(win, 'isSecureContext', { value, configurable: true, writable: true })
    },
    async restore() {
      for (const handle of rafTimers.values()) clearTimeout(handle)
      rafTimers.clear()
      resizeObservers.clear()
      await win.happyDOM.close()
      for (const [key, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, key, desc)
        else delete (globalThis as Record<string, unknown>)[key]
      }
    },
  }
}
