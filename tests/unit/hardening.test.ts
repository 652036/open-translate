import test from 'node:test'
import assert from 'node:assert/strict'
import { h, options, render } from 'preact'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import type { Worker } from 'tesseract.js'
import { Recognizer, imageDocument, overlayImage } from '../../src/documents/vision'
import { createPdfLifecycle, layoutPdf, pdfDocument, renderPage } from '../../src/documents/pdf'
import type { DocumentModel, Row } from '../../src/documents/model'
import { Preview, pageOverlayEntries, pageOverlaySignature, transferHost } from '../../src/ui/documents'
import { ErrorBoundary, Session } from '../../src/ui/common'
import { Privacy } from '../../src/ui/preferences'
import { defaults } from '../../src/shared/settings'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

class FakeNode {
  nodeType: number
  nodeName: string
  parentNode: FakeNode | null = null
  childNodes: FakeNode[] = []
  attrs = new Map<string, string>()
  listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  style: Record<string, string> = {}
  _data = ''
  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }
  get firstChild() {
    return this.childNodes[0] ?? null
  }
  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null
  }
  get data() {
    return this._data
  }
  set data(v: string) {
    this._data = String(v)
  }
  get textContent(): string {
    if (this.nodeType === 3) return this._data
    return this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(v: string) {
    this.childNodes = []
    if (v) this.appendChild(new FakeNode(3, '#text'))
    if (this.childNodes[0]) this.childNodes[0].data = v
  }
  appendChild(child: FakeNode) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }
  insertBefore(child: FakeNode, ref: FakeNode | null) {
    if (!ref) return this.appendChild(child)
    if (child.parentNode) child.parentNode.removeChild(child)
    const idx = this.childNodes.indexOf(ref)
    child.parentNode = this
    if (idx < 0) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }
  removeChild(child: FakeNode) {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }
  remove() {
    this.parentNode?.removeChild(this)
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value))
  }
  removeAttribute(name: string) {
    this.attrs.delete(name)
  }
  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(fn)
  }
  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    this.listeners.get(type)?.delete(fn)
  }
  dispatch(type: string, extra: Record<string, unknown> = {}) {
    const event = { type, target: this, currentTarget: this, ...extra }
    for (const fn of this.listeners.get(type) ?? []) fn.call(this, event)
  }
  click() {
    this.dispatch('click')
  }
  find(predicate: (node: FakeNode) => boolean): FakeNode | undefined {
    if (predicate(this)) return this
    for (const child of this.childNodes) {
      const found = child.find(predicate)
      if (found) return found
    }
    return undefined
  }
}

function withFakeDom<T>(fn: (root: FakeNode) => Promise<T> | T): Promise<T> {
  const prevDoc = globalThis.document
  const prevPreRaf = options.requestAnimationFrame
  const doc = {
    documentElement: { lang: 'en' },
    createElement: (tag: string) => new FakeNode(1, tag.toUpperCase()),
    createElementNS: (_ns: string, tag: string) => new FakeNode(1, tag.toUpperCase()),
    createTextNode: (text: string) => {
      const n = new FakeNode(3, '#text')
      n.data = text
      return n
    },
  }
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true })
  options.requestAnimationFrame = (cb) => setTimeout(cb, 0)
  const root = new FakeNode(1, 'DIV')
  return Promise.resolve()
    .then(() => fn(root))
    .finally(() => {
      render(null, root as unknown as Element)
      options.requestAnimationFrame = prevPreRaf
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document')
      else
        Object.defineProperty(globalThis, 'document', {
          value: prevDoc,
          configurable: true,
          writable: true,
        })
    })
}

const flush = () => new Promise((r) => setTimeout(r, 10))

test('Recognizer.read terminates worker when aborted during createWorker and removes listener', async () => {
  const created = createDeferred<Worker>()
  let terminated = 0
  const fakeWorker = {
    recognize: async () => ({ data: { text: 'Hello', blocks: [] } }),
    terminate: async () => {
      terminated++
    },
  } as unknown as Worker

  const controller = new AbortController()
  let activeListeners = 0
  const origAdd = controller.signal.addEventListener.bind(controller.signal)
  const origRemove = controller.signal.removeEventListener.bind(controller.signal)
  controller.signal.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: boolean | AddEventListenerOptions,
  ) => {
    if (type === 'abort') activeListeners++
    return origAdd(type, listener, opts)
  }) as typeof controller.signal.addEventListener
  controller.signal.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: boolean | EventListenerOptions,
  ) => {
    if (type === 'abort') activeListeners--
    return origRemove(type, listener, opts)
  }) as typeof controller.signal.removeEventListener

  const ocr = new Recognizer('eng', () => created.promise)
  const canvas = { width: 100, height: 100 } as HTMLCanvasElement
  const pending = ocr.read(canvas, () => {}, controller.signal)
  controller.abort()
  await assert.rejects(pending, /cancelled/)
  assert.equal(activeListeners, 0)
  // Resolve createWorker after abort: worker must still be terminated so no orphan remains.
  created.resolve(fakeWorker)
  await flush()
  assert.equal(terminated, 1)
})

test('Recognizer.read terminates worker immediately when aborted during recognize and cleans up listeners across pages', async () => {
  const recognizeGate = createDeferred<{ data: { text: string; blocks: [] } }>()
  let terminated = 0
  let calls = 0
  const fakeWorker = {
    recognize: () => {
      calls++
      if (calls === 1) return Promise.resolve({ data: { text: 'Page one', blocks: [] } })
      return recognizeGate.promise
    },
    terminate: async () => {
      terminated++
    },
  } as unknown as Worker

  const controller = new AbortController()
  let added = 0
  let removed = 0
  const origAdd = controller.signal.addEventListener.bind(controller.signal)
  const origRemove = controller.signal.removeEventListener.bind(controller.signal)
  controller.signal.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: boolean | AddEventListenerOptions,
  ) => {
    if (type === 'abort') added++
    return origAdd(type, listener, opts)
  }) as typeof controller.signal.addEventListener
  controller.signal.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: boolean | EventListenerOptions,
  ) => {
    if (type === 'abort') removed++
    return origRemove(type, listener, opts)
  }) as typeof controller.signal.removeEventListener

  const ocr = new Recognizer('eng', async () => fakeWorker)
  const canvas = { width: 100, height: 100 } as HTMLCanvasElement
  const first = await ocr.read(canvas, () => {}, controller.signal)
  assert.equal(first[0].source, 'Page one')
  assert.equal(added, 1)
  assert.equal(removed, 1)

  const second = ocr.read(canvas, () => {}, controller.signal)
  await flush()
  controller.abort()
  await assert.rejects(second, /cancelled/)
  assert.equal(terminated, 1)
  assert.equal(added, 2)
  assert.equal(removed, 2)
})

test('imageDocument and overlayImage always close bitmaps and reset canvas width on errors', async () => {
  const prevBitmap = globalThis.createImageBitmap
  const prevDoc = globalThis.document
  const prevImage = globalThis.Image

  let closed = 0
  const canvases: Array<{ width: number; height: number }> = []
  try {
    // 1. imageDocument closes bitmap and resets canvas when drawImage throws
    Object.defineProperty(globalThis, 'createImageBitmap', {
      configurable: true,
      writable: true,
      value: async () => ({
        width: 200,
        height: 100,
        close: () => {
          closed++
        },
      }),
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement: () => {
          const c = {
            width: 0,
            height: 0,
            getContext: () => ({
              fillStyle: '',
              fillRect: () => {},
              drawImage: () => {
                throw new Error('draw-failed')
              },
            }),
            toDataURL: () => 'data:image/png;base64,',
          }
          canvases.push(c)
          return c
        },
      },
    })

    const controller = new AbortController()
    await assert.rejects(
      imageDocument(new Blob([]), 'eng', () => {}, controller.signal),
      /draw-failed/,
    )
    assert.equal(closed, 1)
    assert.equal(canvases[0].width, 0)

    // 2. overlayImage resets canvas.width = 0 even if toDataURL throws
    Object.defineProperty(globalThis, 'Image', {
      configurable: true,
      writable: true,
      value: class {
        src = ''
        width = 320
        height = 180
        async decode() {}
      },
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement: () => {
          const c = {
            width: 0,
            height: 0,
            getContext: () => ({
              drawImage: () => {},
              getImageData: () => ({
                width: 320,
                height: 180,
                data: new Uint8ClampedArray(320 * 180 * 4),
              }),
            }),
            toDataURL: () => {
              throw new Error('encode-failed')
            },
          }
          canvases.push(c)
          return c
        },
      },
    })
    await assert.rejects(overlayImage('data:image/png;base64,xx', [], []), /encode-failed/)
    assert.equal(canvases[1].width, 0)
  } finally {
    Object.defineProperty(globalThis, 'createImageBitmap', {
      configurable: true,
      writable: true,
      value: prevBitmap,
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: prevDoc,
    })
    Object.defineProperty(globalThis, 'Image', {
      configurable: true,
      writable: true,
      value: prevImage,
    })
  }
})

test('createPdfLifecycle waits for in-flight renders before destroying and rejects subsequent work', async () => {
  let destroyCount = 0
  const lifecycle = createPdfLifecycle(async () => {
    destroyCount++
  })
  const first = createDeferred<string>()
  const second = createDeferred<string>()
  const p1 = lifecycle.run(() => first.promise)
  const p2 = lifecycle.run(() => second.promise)

  lifecycle.dispose()
  assert.equal(destroyCount, 0)
  await assert.rejects(
    lifecycle.run(async () => 'late'),
    /cancelled/,
  )

  first.resolve('img-1')
  assert.equal(await p1, 'img-1')
  assert.equal(destroyCount, 0)

  second.resolve('pdf-out')
  assert.equal(await p2, 'pdf-out')
  await flush()
  assert.equal(destroyCount, 1)

  lifecycle.dispose()
  await flush()
  assert.equal(destroyCount, 1)
})

test('Preview only invokes overlayImage when visible page values change, not on other pages', async () => {
  const rows: Row[] = Array.from({ length: 10 }, (_, idx) => ({
    source: `Page ${idx + 1} text`,
    section: idx + 1,
    box: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 },
  }))
  const entries = pageOverlayEntries(rows, 1)
  assert.deepEqual(entries.indices, [0])
  assert.equal(
    pageOverlaySignature(entries.indices, ['P1', 'P2', '']),
    pageOverlaySignature(entries.indices, ['P1', 'P2-changed', 'P3']),
  )

  const model: DocumentModel = {
    rows,
    pages: 10,
    image: async (n) => `data:image/jpeg;base64,page-${n}`,
    serialize: () => ({ content: '', extension: 'txt', mime: 'text/plain' }),
  }

  let overlayCalls = 0
  const renderOverlay = async (_src: string, pageRows: Row[], pageValues: string[]) => {
    overlayCalls++
    assert.equal(pageRows.length, 1)
    assert.equal(pageRows[0].section, 1)
    return `data:image/png;base64,${pageValues[0]}`
  }

  const session = {
    config: { settings: defaults('en'), configured: [], approved: true, connectionId: '' },
    s: defaults('en'),
    t: (_zh: string, en: string) => en,
    save: async () => {
      throw new Error('unused')
    },
    reload: async () => {
      throw new Error('unused')
    },
    toast: () => {},
    error: () => {},
  }

  await withFakeDom(async (root) => {
    const draw = (values: string[]) =>
      render(
        h(
          Session.Provider,
          { value: session },
          h(Preview, { model, page: 1, values, name: 'doc', renderOverlay }),
        ),
        root as unknown as Element,
      )

    const values = Array(10).fill('')
    values[0] = 'Translated page 1'
    draw(values.slice())
    await flush()

    // Switch preview tab to translated overlay
    const overlayButton = root.find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Overlay')
    assert.ok(overlayButton, 'Overlay tab button should render')
    overlayButton.click()
    await flush()
    assert.equal(overlayCalls, 1)

    // Translate pages 2 through 10 while staying on page 1
    for (let p = 1; p < 10; p++) {
      values[p] = `Translated page ${p + 1}`
      draw(values.slice())
      await flush()
    }
    assert.equal(overlayCalls, 1, 'Non-visible page updates must trigger zero overlayImage calls')

    // Editing page 1 DOES trigger a new overlay render
    values[0] = 'Edited page 1'
    draw(values.slice())
    await flush()
    assert.equal(overlayCalls, 2)
  })
})

test('transferHost safely parses valid and malformed URLs', () => {
  assert.equal(transferHost('https://example.org/files/report.pdf'), 'example.org')
  assert.equal(transferHost('not-a-url'), '')
  assert.equal(transferHost('file:///tmp/sample.pdf'), '')
  assert.equal(transferHost('https://example.org/document?private=hidden'), 'example.org')
})

test('ErrorBoundary renders localized recovery fallback and resets on click', async () => {
  let shouldThrow = true
  function Boom() {
    if (shouldThrow) throw new Error('render-crash')
    return h('div', null, 'Recovered')
  }

  await withFakeDom(async (root) => {
    let resetCalls = 0
    render(
      h(
        ErrorBoundary,
        {
          onReset: () => {
            resetCalls++
            shouldThrow = false
          },
        },
        h(Boom, null),
      ),
      root as unknown as Element,
    )
    await flush()
    const alert = root.find((n) => n.attrs.get('role') === 'alert')
    assert.ok(alert, 'ErrorBoundary should render alert fallback')
    assert.match(alert.textContent, /Something went wrong/)
    const button = alert.find((n) => n.nodeName === 'BUTTON')
    assert.ok(button, 'Fallback should include reload button')
    assert.equal(button.textContent, 'Reload')
    button.click()
    await flush()
    assert.equal(resetCalls, 1)
    assert.match(root.textContent, /Recovered/)
  })
})

test('Privacy.importFile reports large errors instead of invalid for files over 3 MB', async () => {
  const reported: unknown[] = []
  const session = {
    config: { settings: defaults('en'), configured: [], approved: true, connectionId: '' },
    s: defaults('en'),
    t: (_zh: string, en: string) => en,
    save: async () => {
      throw new Error('unused')
    },
    reload: async () => {
      throw new Error('unused')
    },
    toast: () => {},
    error: (e: unknown) => {
      reported.push(e)
    },
  }

  await withFakeDom(async (root) => {
    render(h(Session.Provider, { value: session }, h(Privacy, null)), root as unknown as Element)
    await flush()
    const input = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')
    assert.ok(input, 'File input should render in Privacy')
    const fakeLargeFile = { size: 3_000_001, text: async () => '{}' } as unknown as File
    const target = { files: [fakeLargeFile], value: 'big.json' }
    input.dispatch('change', { currentTarget: target, target })
    await flush()
    assert.deepEqual(reported, ['large'])
  })
})

function trackAbortListeners(signal: AbortSignal) {
  let added = 0
  let removed = 0
  const origAdd = signal.addEventListener.bind(signal)
  const origRemove = signal.removeEventListener.bind(signal)
  signal.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: boolean | AddEventListenerOptions,
  ) => {
    if (type === 'abort') added++
    return origAdd(type, listener, opts)
  }) as typeof signal.addEventListener
  signal.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: boolean | AddEventListenerOptions,
  ) => {
    if (type === 'abort') removed++
    return origRemove(type, listener, opts)
  }) as typeof signal.removeEventListener
  return {
    get added() {
      return added
    },
    get removed() {
      return removed
    },
    get active() {
      return added - removed
    },
  }
}

function withFakeChrome<T>(fn: () => Promise<T>): Promise<T> {
  const prevChrome = globalThis.chrome
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: {
      runtime: {
        getURL: (path: string) => `chrome-extension://test/${path}`,
      },
    },
  })
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevChrome === undefined) Reflect.deleteProperty(globalThis, 'chrome')
      else
        Object.defineProperty(globalThis, 'chrome', {
          configurable: true,
          writable: true,
          value: prevChrome,
        })
    })
}

function withFakeCanvasDoc<T>(
  fn: (canvases: Array<{ width: number; height: number }>) => Promise<T>,
): Promise<T> {
  const prevDoc = globalThis.document
  const canvases: Array<{ width: number; height: number }> = []
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      createElement: () => {
        const c = { width: 0, height: 0 }
        canvases.push(c)
        return c
      },
    },
  })
  return Promise.resolve()
    .then(() => fn(canvases))
    .finally(() => {
      if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document')
      else
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          writable: true,
          value: prevDoc,
        })
    })
}

test('pdfDocument destroys loading task and removes abort listener when aborted during task.promise', async () => {
  const loadDeferred = createDeferred<PDFDocumentProxy>()
  let destroyCalls = 0
  const controller = new AbortController()
  const listeners = trackAbortListeners(controller.signal)

  await withFakeChrome(async () => {
    const pending = pdfDocument(
      new Uint8Array([0x25, 0x50, 0x44, 0x46]),
      'eng',
      () => {},
      controller.signal,
      false,
      {
        loadPdf: async () =>
          ({
            GlobalWorkerOptions: { workerSrc: '' },
            getDocument: () => ({
              promise: loadDeferred.promise,
              destroy: async () => {
                destroyCalls++
              },
            }),
          }) as unknown as typeof import('pdfjs-dist'),
      },
    )
    await flush()
    assert.equal(listeners.added, 1)
    assert.equal(listeners.active, 1)

    controller.abort()
    await assert.rejects(pending, /cancelled/)
    assert.equal(destroyCalls, 1)
    assert.equal(listeners.removed, 1)
    assert.equal(listeners.active, 0)
  })
})

test('renderPage cancels RenderTask, resets canvas width, and removes abort listener on abort', async () => {
  await withFakeCanvasDoc(async (canvases) => {
    let cancelCalls = 0
    let renderCalls = 0
    const renderDeferred = createDeferred<void>()
    const fakePage = {
      getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
      render: () => {
        renderCalls++
        return {
          promise: renderDeferred.promise,
          cancel: () => {
            cancelCalls++
          },
        }
      },
    } as unknown as PDFPageProxy

    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    await assert.rejects(renderPage(fakePage, 1300, alreadyAborted.signal), /cancelled/)
    assert.equal(renderCalls, 0)

    const controller = new AbortController()
    const listeners = trackAbortListeners(controller.signal)
    const pending = renderPage(fakePage, 1300, controller.signal)
    await flush()
    assert.equal(renderCalls, 1)
    assert.equal(canvases.length, 1)
    assert.ok(canvases[0].width > 0)
    assert.equal(listeners.active, 1)

    controller.abort()
    await assert.rejects(pending, /cancelled/)
    assert.equal(cancelCalls, 1)
    assert.equal(canvases[0].width, 0)
    assert.equal(listeners.active, 0)
  })
})

test('pdfDocument cancels active renderPage during scanned-page OCR on abort', async () => {
  await withFakeChrome(async () => {
    await withFakeCanvasDoc(async (canvases) => {
      let destroyCalls = 0
      let cancelCalls = 0
      let cleanupCalls = 0
      const renderDeferred = createDeferred<void>()
      const fakePage = {
        getTextContent: async () => ({ items: [] }),
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        render: () => ({
          promise: renderDeferred.promise,
          cancel: () => {
            cancelCalls++
          },
        }),
        cleanup: () => {
          cleanupCalls++
        },
      } as unknown as PDFPageProxy
      const fakeDoc = {
        numPages: 1,
        getPage: async () => fakePage,
      } as unknown as PDFDocumentProxy

      const controller = new AbortController()
      const pending = pdfDocument(
        new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        'eng',
        () => {},
        controller.signal,
        false,
        {
          loadPdf: async () =>
            ({
              GlobalWorkerOptions: { workerSrc: '' },
              getDocument: () => ({
                promise: Promise.resolve(fakeDoc),
                destroy: async () => {
                  destroyCalls++
                },
              }),
            }) as unknown as typeof import('pdfjs-dist'),
        },
      )
      await flush()
      assert.equal(canvases.length, 1)
      assert.ok(canvases[0].width > 0)

      controller.abort()
      await assert.rejects(pending, /cancelled/)
      assert.equal(cancelCalls, 1)
      assert.equal(canvases[0].width, 0)
      assert.equal(cleanupCalls, 1)
      assert.equal(destroyCalls, 1)
    })
  })
})

test('layoutPdf cancels active page render, resets canvas width, and stops before subsequent pages on abort', async () => {
  await withFakeCanvasDoc(async (canvases) => {
    let getPageCalls = 0
    let cancelCalls = 0
    let cleanupCalls = 0
    const renderStarted = createDeferred<void>()
    const renderDeferred = createDeferred<void>()
    const fakePage = {
      getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
      render: () => {
        renderStarted.resolve()
        return {
          promise: renderDeferred.promise,
          cancel: () => {
            cancelCalls++
          },
        }
      },
      cleanup: () => {
        cleanupCalls++
      },
    } as unknown as PDFPageProxy
    const fakeDoc = {
      numPages: 2,
      getPage: async () => {
        getPageCalls++
        return fakePage
      },
    } as unknown as PDFDocumentProxy

    const controller = new AbortController()
    const pending = layoutPdf(
      fakeDoc,
      [{ source: 'Hello', section: 1 }],
      ['Bonjour'],
      'dual',
      () => {},
      controller.signal,
      false,
    )
    await renderStarted.promise
    assert.equal(getPageCalls, 1)
    assert.equal(canvases.length, 1)
    assert.ok(canvases[0].width > 0)

    controller.abort()
    await assert.rejects(pending, /cancelled/)
    assert.equal(cancelCalls, 1)
    assert.equal(canvases[0].width, 0)
    assert.equal(cleanupCalls, 1)
    assert.equal(getPageCalls, 1)
  })
})

test('createPdfLifecycle.dispose aborts active renders before destroy while external abort keeps lifecycle alive', async () => {
  await withFakeCanvasDoc(async (canvases) => {
    let destroyCalls = 0
    let cancelCalls = 0
    const lifecycle = createPdfLifecycle(async () => {
      destroyCalls++
    })

    const makePage = () => {
      const renderDeferred = createDeferred<void>()
      return {
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        render: () => ({
          promise: renderDeferred.promise,
          cancel: () => {
            cancelCalls++
          },
        }),
      } as unknown as PDFPageProxy
    }

    // 1. External abort cancels only that render without disposing lifecycle.
    const external = new AbortController()
    const first = lifecycle.run((signal) => renderPage(makePage(), 1300, signal), external.signal)
    await flush()
    external.abort()
    await assert.rejects(first, /cancelled/)
    assert.equal(cancelCalls, 1)
    assert.equal(canvases[0].width, 0)
    assert.equal(destroyCalls, 0)

    // 2. dispose() aborts in-flight render and destroys once it settles.
    const second = lifecycle.run((signal) => renderPage(makePage(), 1300, signal))
    await flush()
    assert.equal(destroyCalls, 0)
    assert.ok(canvases[1].width > 0)

    lifecycle.dispose()
    await assert.rejects(second, /cancelled/)
    await flush()
    assert.equal(cancelCalls, 2)
    assert.equal(canvases[1].width, 0)
    assert.equal(destroyCalls, 1)
  })
})

test('Preview aborts prior model.image on page switch and unmount without triggering invalid error', async () => {
  const reported: unknown[] = []
  const requests: Array<{
    page: number
    signal?: AbortSignal
    deferred: ReturnType<typeof createDeferred<string>>
  }> = []
  const model: DocumentModel = {
    rows: [
      { source: 'Page 1', section: 1 },
      { source: 'Page 2', section: 2 },
      { source: 'Page 3', section: 3 },
    ],
    pages: 3,
    image: (page, signal) => {
      const deferred = createDeferred<string>()
      signal?.addEventListener(
        'abort',
        () => {
          deferred.reject(new Error('cancelled'))
        },
        { once: true },
      )
      requests.push({ page, signal, deferred })
      return deferred.promise
    },
    serialize: () => ({ content: '', extension: 'txt', mime: 'text/plain' }),
  }
  const session = {
    config: { settings: defaults('en'), configured: [], approved: true, connectionId: '' },
    s: defaults('en'),
    t: (_zh: string, en: string) => en,
    save: async () => {
      throw new Error('unused')
    },
    reload: async () => {
      throw new Error('unused')
    },
    toast: () => {},
    error: (e: unknown) => {
      reported.push(e)
    },
  }

  await withFakeDom(async (root) => {
    const draw = (page: number) =>
      render(
        h(
          Session.Provider,
          { value: session },
          h(Preview, { model, page, values: ['', '', ''], name: 'doc' }),
        ),
        root as unknown as Element,
      )

    draw(1)
    await flush()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].page, 1)
    assert.equal(requests[0].signal?.aborted, false)

    // Switch to page 2 while page 1 is still rendering.
    draw(2)
    await flush()
    assert.equal(requests[0].signal?.aborted, true)
    assert.equal(requests.length, 2)
    assert.equal(requests[1].page, 2)
    assert.equal(requests[1].signal?.aborted, false)
    assert.deepEqual(reported, [])

    requests[1].deferred.resolve('data:image/jpeg;base64,page-2')
    await flush()
    const img = root.find((n) => n.nodeName === 'IMG')
    assert.ok(img, 'Page 2 preview image should render')

    // Start page 3 and unmount before it settles.
    draw(3)
    await flush()
    assert.equal(requests.length, 3)
    assert.equal(requests[2].signal?.aborted, false)

    render(null, root as unknown as Element)
    await flush()
    assert.equal(requests[2].signal?.aborted, true)
    assert.deepEqual(reported, [])
  })
})
