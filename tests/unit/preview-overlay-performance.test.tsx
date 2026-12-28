import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults } from '../../src/shared/settings'
import type { Config } from '../../src/shared/messages'
import type { DocumentModel, Row } from '../../src/documents/model'
import {
  DEFAULT_OVERLAY_STYLE,
  type OverlayOptions,
  type OverlayStyle,
} from '../../src/documents/vision'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM } from './helpers/happy-dom'

const SRC_PNG_A =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const SRC_PNG_B =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function makeSession(
  overrides: {
    toast?: (message: string, error?: boolean) => void
    error?: (e: unknown) => void
  } = {},
) {
  const s = defaults('en-US')
  const config: Config = { settings: s, configured: ['google'], approved: true }
  return {
    config,
    s,
    t: (_zh: string, en: string) => en,
    save: async () => config,
    reload: async () => config,
    toast: overrides.toast ?? (() => {}),
    error: overrides.error ?? (() => {}),
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function installCanvasInstrumentation(
  doc: Document,
  options: {
    bgRgb?: [number, number, number]
    toBlobDelayMs?: number
    onToBlob?: () => void
    onToDataURL?: () => void
  } = {},
) {
  const bg = options.bgRgb ?? [240, 235, 220]
  let getImageDataCalls = 0
  let drawImageCalls = 0
  let fillTextCalls: string[] = []
  let toBlobCalls = 0
  let toDataURLCalls = 0

  const proto = (globalThis as unknown as { HTMLCanvasElement?: { prototype: Record<string, unknown> } })
    .HTMLCanvasElement?.prototype
  const makeCtx = () => ({
    fillStyle: '#000',
    strokeStyle: '#000',
    font: '500 12px sans-serif',
    textAlign: 'start',
    textBaseline: 'middle',
    direction: 'ltr',
    lineJoin: 'miter',
    lineWidth: 1,
    globalAlpha: 1,
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    fillRect() {},
    drawImage() {
      drawImageCalls++
    },
    getImageData(_x: number, _y: number, w: number, h: number) {
      getImageDataCalls++
      const data = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < data.length; i += 4) {
        data[i] = bg[0]
        data[i + 1] = bg[1]
        data[i + 2] = bg[2]
        data[i + 3] = 255
      }
      return { width: w, height: h, data }
    },
    measureText(text: string) {
      return { width: text.length * 8 }
    },
    fillText(text: string) {
      fillTextCalls.push(text)
    },
    strokeText() {},
  })
  const patchCanvas = (target: Record<string, unknown>) => {
    target.getContext = () => makeCtx()
    target.toDataURL = () => {
      toDataURLCalls++
      options.onToDataURL?.()
      return SRC_PNG_A
    }
    target.toBlob = (cb: (blob: Blob | null) => void, type = 'image/png') => {
      toBlobCalls++
      options.onToBlob?.()
      const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type })
      if (options.toBlobDelayMs) setTimeout(() => cb(blob), options.toBlobDelayMs)
      else setTimeout(() => cb(blob), 0)
    }
  }
  if (proto) patchCanvas(proto)
  const origCreate = doc.createElement.bind(doc)
  doc.createElement = ((tag: string, opts?: ElementCreationOptions) => {
    const el = origCreate(tag, opts)
    if (tag.toLowerCase() === 'canvas') patchCanvas(el as unknown as Record<string, unknown>)
    return el
  }) as typeof doc.createElement

  return {
    get counts() {
      return {
        getImageData: getImageDataCalls,
        drawImage: drawImageCalls,
        fillText: fillTextCalls.slice(),
        toBlob: toBlobCalls,
        toDataURL: toDataURLCalls,
      }
    },
    resetText() {
      fillTextCalls = []
    },
  }
}

test('OverlayCache reuses decoded image and per-box palettes across style/text updates and supports AbortSignal', async () => {
  const dom = installHappyDOM()
  const prevImage = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  let decodeCalls = 0
  let pendingDecode: ReturnType<typeof createDeferred<void>> | null = null

  try {
    const metrics = installCanvasInstrumentation(document)
    Object.defineProperty(globalThis, 'Image', {
      configurable: true,
      writable: true,
      value: class FakeImage {
        src = ''
        width = 400
        height = 200
        async decode() {
          decodeCalls++
          if (pendingDecode) await pendingDecode.promise
        }
      },
    })

    const { createOverlayCache, overlayBlob, overlayImage, renderOverlayToCanvas } =
      await import('../../src/documents/vision')

    const rows: Row[] = [
      { source: 'Heading', box: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 } },
      { source: 'Body', box: { x: 0.1, y: 0.45, width: 0.6, height: 0.25 } },
    ]
    const cache = createOverlayCache()
    const canvas = document.createElement('canvas')

    // First render decodes once and extracts palettes once via getImageData
    await renderOverlayToCanvas(
      canvas,
      SRC_PNG_A,
      rows,
      ['标题', '正文'],
      false,
      { style: DEFAULT_OVERLAY_STYLE },
      cache,
    )
    assert.equal(decodeCalls, 1)
    assert.equal(metrics.counts.getImageData, 1)
    assert.equal(metrics.counts.toDataURL, 0, 'Live canvas render must not call toDataURL')
    assert.equal(metrics.counts.toBlob, 0, 'Live canvas render must not call toBlob')

    // Repeated style and text updates reuse decoded image and cached palettes (0 extra getImageData)
    await renderOverlayToCanvas(
      canvas,
      SRC_PNG_A,
      rows,
      ['标题更新', '正文更新'],
      false,
      { style: { ...DEFAULT_OVERLAY_STYLE, background: 'translucent', opacity: 0.6 } },
      cache,
    )
    await renderOverlayToCanvas(
      canvas,
      SRC_PNG_A,
      rows,
      ['标题再次更新', '正文再次更新'],
      false,
      { style: { ...DEFAULT_OVERLAY_STYLE, background: 'halo', opacity: 0.9, textColor: '#112233' } },
      cache,
    )
    assert.equal(decodeCalls, 1, 'Same page image must not be re-decoded')
    assert.equal(metrics.counts.getImageData, 1, 'Repeated style updates must skip getImageData')

    // Async PNG export via overlayBlob reuses the cache and uses canvas.toBlob
    const blob = await overlayBlob(
      SRC_PNG_A,
      rows,
      ['标题再次更新', '正文再次更新'],
      false,
      { style: DEFAULT_OVERLAY_STYLE },
      cache,
    )
    assert.equal(blob.type, 'image/png')
    assert.equal(decodeCalls, 1)
    assert.equal(metrics.counts.getImageData, 1)
    assert.equal(metrics.counts.toBlob, 1)
    assert.equal(metrics.counts.toDataURL, 0)

    // Switching to a new source image invalidates cache
    await renderOverlayToCanvas(canvas, SRC_PNG_B, rows, ['新页面', ''], false, {}, cache)
    assert.equal(decodeCalls, 2)
    assert.equal(metrics.counts.getImageData, 2)

    // Aborting during decode exits early without drawing or encoding
    pendingDecode = createDeferred<void>()
    const abortController = new AbortController()
    const abortedPromise = overlayImage(SRC_PNG_A, rows, ['取消'], false, {
      signal: abortController.signal,
    })
    abortController.abort()
    await assert.rejects(abortedPromise, /cancelled/)
    pendingDecode.resolve()
    pendingDecode = null
    assert.equal(metrics.counts.toDataURL, 0, 'Aborted overlayImage must not call toDataURL')
  } finally {
    if (prevImage) Object.defineProperty(globalThis, 'Image', prevImage)
    else Reflect.deleteProperty(globalThis, 'Image')
    await dom.restore()
  }
})

test('Preview retains previous overlay, keeps export buttons mounted, coalesces slider drags, aborts superseded renders, and revokes blob URLs', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#documents' })
  const chromeEnv = installChromeFake()
  const revoked: string[] = []
  const prevRevoke = URL.revokeObjectURL

  try {
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url)
    }
    const { Preview } = await import('../../src/ui/documents')
    const { Session } = await import('../../src/ui/common')

    const errors: unknown[] = []
    const rows: Row[] = [
      { source: 'Title', section: 1, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 } },
      { source: 'Line 2', section: 2, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 } },
    ]
    const model: DocumentModel = {
      rows,
      pages: 2,
      image: async (p) => (p === 1 ? SRC_PNG_A : SRC_PNG_B),
      serialize: () => ({ content: '', extension: 'txt', mime: 'text/plain' }),
    }

    const calls: Array<{
      signal?: AbortSignal
      style?: Partial<OverlayStyle>
      values: string[]
      deferred: ReturnType<typeof createDeferred<string>>
    }> = []
    const renderOverlay = (
      _src: string,
      _rows: Row[],
      values: string[],
      _pdf?: boolean,
      options?: OverlayOptions,
    ) => {
      const deferred = createDeferred<string>()
      calls.push({ signal: options?.signal, style: options?.style, values, deferred })
      options?.signal?.addEventListener(
        'abort',
        () => {
          deferred.reject(new Error('cancelled'))
        },
        { once: true },
      )
      return deferred.promise
    }

    let currentStyle: OverlayStyle = { ...DEFAULT_OVERLAY_STYLE, background: 'translucent' }
    let currentPage = 1
    let currentValues = ['标题一', '第二页']
    const container = document.createElement('div')
    document.body.append(container)

    const draw = () =>
      render(
        <Session.Provider value={makeSession({ error: (e) => errors.push(e) })}>
          <Preview
            model={model}
            page={currentPage}
            values={currentValues}
            name="doc"
            rows={rows}
            style={currentStyle}
            onStyleChange={(next) => {
              currentStyle = next
              draw()
            }}
            renderOverlay={renderOverlay}
          />
        </Session.Provider>,
        container,
      )

    draw()
    await flush(20)

    // Switch to Overlay tab -> export buttons mount immediately even before first render resolves
    const overlayTab = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Overlay',
    ) as HTMLButtonElement
    overlayTab.click()
    await flush(30)
    assert.equal(calls.length, 1)
    assert.ok(container.querySelector('.preview-export-actions'), 'Export actions must stay mounted')

    // Resolve initial overlay with a blob: URL
    calls[0].deferred.resolve('blob:overlay-1')
    await flush(30)
    const previewImg = () => container.querySelector('.preview-canvas img') as HTMLImageElement
    assert.equal(previewImg().getAttribute('src'), 'blob:overlay-1')

    // Drag opacity slider rapidly (5 events within same burst)
    const slider = container.querySelector('input[aria-label="Background opacity"]') as HTMLInputElement
    for (const v of ['0.7', '0.6', '0.5', '0.4', '0.3']) {
      slider.value = v
      slider.dispatchEvent(new InputEvent('input', { bubbles: true }))
    }
    // Previous overlay MUST remain visible and export actions MUST remain mounted
    assert.equal(previewImg().getAttribute('src'), 'blob:overlay-1')
    assert.ok(container.querySelector('.preview-export-actions'))

    await flush(110)
    assert.ok(
      calls.length <= 3,
      `Rapid 5-event drag burst must coalesce instead of rendering every event, got ${calls.length}`,
    )
    assert.equal(calls.at(-1)?.style?.opacity, 0.3)
    const inFlightIndex = calls.length - 1

    // While the latest drag render is in-flight, trigger a discrete font change -> it must be aborted
    const fontSelect = container.querySelector('select[aria-label="Font family"]') as HTMLSelectElement
    fontSelect.value = 'serif'
    fontSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(30)
    assert.equal(
      calls[inFlightIndex].signal?.aborted,
      true,
      'Superseded render must be aborted via AbortSignal',
    )
    assert.equal(calls.length, inFlightIndex + 2)
    assert.equal(errors.length, 0, 'Aborted render must not report an error toast')
    assert.equal(previewImg().getAttribute('src'), 'blob:overlay-1', 'Previous frame stays visible')

    // Resolve latest call -> replaces blob:overlay-1 and revokes it
    calls.at(-1)!.deferred.resolve('blob:overlay-2')
    await flush(30)
    assert.equal(previewImg().getAttribute('src'), 'blob:overlay-2')
    assert.deepEqual(revoked, ['blob:overlay-1'])

    // Switching pages clears overlay and revokes blob:overlay-2
    currentPage = 2
    draw()
    await flush(20)
    assert.deepEqual(revoked, ['blob:overlay-1', 'blob:overlay-2'])

    render(null, container)
    await flush(15)
  } finally {
    URL.revokeObjectURL = prevRevoke
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Preview throttles live translation commits and flushes final state when translating finishes', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#documents' })
  const chromeEnv = installChromeFake()

  try {
    const { Preview } = await import('../../src/ui/documents')
    const { Session } = await import('../../src/ui/common')

    const rows: Row[] = [
      { source: 'One', section: 1, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 } },
      { source: 'Two', section: 1, box: { x: 0.1, y: 0.4, width: 0.5, height: 0.2 } },
      { source: 'Three', section: 1, box: { x: 0.1, y: 0.7, width: 0.5, height: 0.2 } },
    ]
    const model: DocumentModel = {
      rows,
      pages: 1,
      image: async () => SRC_PNG_A,
      serialize: () => ({ content: '', extension: 'txt', mime: 'text/plain' }),
    }
    const renderedValues: string[][] = []
    const renderOverlay = async (_src: string, _rows: Row[], values: string[]) => {
      renderedValues.push(values.slice())
      return `data:image/png;base64,${renderedValues.length}`
    }

    const container = document.createElement('div')
    document.body.append(container)
    const draw = (values: string[], translating: boolean) =>
      render(
        <Session.Provider value={makeSession()}>
          <Preview
            model={model}
            page={1}
            values={values}
            name="live"
            rows={rows}
            translating={translating}
            renderOverlay={renderOverlay}
          />
        </Session.Provider>,
        container,
      )

    draw(['一', '', ''], true)
    await flush(20)

    const overlayTab = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Overlay',
    ) as HTMLButtonElement
    overlayTab.click()
    await flush(20)
    assert.equal(renderedValues.length, 1)

    // Simulate rapid translation commits within the 260ms throttle window
    draw(['一', '二', ''], true)
    await flush(40)
    draw(['一', '二', '三'], true)
    await flush(40)
    assert.equal(
      renderedValues.length,
      1,
      'Rapid commits during translating must throttle instead of re-rendering every commit',
    )

    // Finishing translation flushes the pending latest values immediately
    draw(['一', '二', '三'], false)
    await flush(25)
    assert.equal(renderedValues.length, 2)
    assert.deepEqual(renderedValues[1], ['一', '二', '三'])

    render(null, container)
    await flush(15)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Preview live canvas defers PNG encoding until Copy PNG or PNG download via async canvas.toBlob', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#documents' })
  const chromeEnv = installChromeFake()
  const prevImage = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  const prevClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const prevClipboardItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem')
  const prevCreateObjectURL = URL.createObjectURL
  const prevRevokeObjectURL = URL.revokeObjectURL
  let decodeCalls = 0
  const createdDownloads: string[] = []

  try {
    const metrics = installCanvasInstrumentation(document, { toBlobDelayMs: 25 })
    Object.defineProperty(globalThis, 'Image', {
      configurable: true,
      writable: true,
      value: class FakeImage {
        src = ''
        width = 300
        height = 150
        async decode() {
          decodeCalls++
        }
      },
    })
    URL.createObjectURL = () => {
      const url = `blob:download-${createdDownloads.length + 1}`
      createdDownloads.push(url)
      return url
    }
    URL.revokeObjectURL = () => {}

    const writtenBlobs: Blob[] = []
    class FakeClipboardItem {
      constructor(public data: Record<string, Blob>) {}
    }
    Object.defineProperty(globalThis, 'ClipboardItem', {
      configurable: true,
      writable: true,
      value: FakeClipboardItem,
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        write: async (items: FakeClipboardItem[]) => {
          for (const item of items) writtenBlobs.push(item.data['image/png'])
        },
      },
    })

    const { Preview } = await import('../../src/ui/documents')
    const { Session } = await import('../../src/ui/common')

    const rows: Row[] = [
      { source: 'Hello', section: 1, box: { x: 0.1, y: 0.1, width: 0.6, height: 0.25 } },
    ]
    const model: DocumentModel = {
      rows,
      pages: 1,
      image: async () => SRC_PNG_A,
      serialize: () => ({ content: '', extension: 'txt', mime: 'text/plain' }),
    }

    let currentStyle: OverlayStyle = { ...DEFAULT_OVERLAY_STYLE, background: 'translucent' }
    const container = document.createElement('div')
    document.body.append(container)
    const draw = () =>
      render(
        <Session.Provider value={makeSession()}>
          <Preview
            model={model}
            page={1}
            values={['你好']}
            name="poster"
            rows={rows}
            style={currentStyle}
            onStyleChange={(next) => {
              currentStyle = next
              draw()
            }}
          />
        </Session.Provider>,
        container,
      )

    draw()
    await flush(20)

    const overlayTab = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Overlay',
    ) as HTMLButtonElement
    overlayTab.click()
    await flush(50)

    // Live canvas painted without PNG encoding
    const liveCanvas = container.querySelector('.preview-overlay-canvas') as HTMLCanvasElement
    assert.ok(liveCanvas, 'Live overlay canvas must render in default mode')
    assert.ok(liveCanvas.classList.contains('is-ready'))
    assert.equal(decodeCalls, 1)
    assert.equal(metrics.counts.getImageData, 1)
    assert.equal(metrics.counts.toBlob, 0)
    assert.equal(metrics.counts.toDataURL, 0)

    // Trigger Copy PNG -> shows aria-busy while toBlob runs, then writes PNG blob
    const copyBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Copy PNG',
    ) as HTMLButtonElement
    const downloadBtn = container.querySelector(
      '.preview-export-actions a[title="Download overlay PNG"]',
    ) as HTMLAnchorElement
    assert.ok(copyBtn && downloadBtn)

    copyBtn.click()
    await flush(5)
    assert.equal(copyBtn.getAttribute('aria-busy'), 'true')
    assert.equal(copyBtn.disabled, true)
    assert.equal(downloadBtn.getAttribute('aria-disabled'), 'true')
    await flush(45)
    assert.equal(writtenBlobs.length, 1)
    assert.equal(writtenBlobs[0].type, 'image/png')
    assert.equal(metrics.counts.toBlob, 1)
    assert.equal(metrics.counts.toDataURL, 0)
    assert.equal(copyBtn.getAttribute('aria-busy'), null)

    // Drag opacity slider (creates a pending debounced repaint) and immediately click PNG download
    const origSetTimeout = globalThis.setTimeout
    const timers: ReturnType<typeof setTimeout>[] = []
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const id = origSetTimeout(fn, ms, ...args)
      if ((ms ?? 0) >= 10000 && typeof (id as { unref?: () => void }).unref === 'function') {
        ;(id as { unref: () => void }).unref()
        timers.push(id)
      }
      return id
    }) as typeof setTimeout
    try {
      const slider = container.querySelector(
        'input[aria-label="Background opacity"]',
      ) as HTMLInputElement
      slider.value = '0.4'
      slider.dispatchEvent(new InputEvent('input', { bubbles: true }))
      slider.value = '0.2'
      slider.dispatchEvent(new InputEvent('input', { bubbles: true }))
      downloadBtn.click()
      await flush(5)
      assert.equal(downloadBtn.getAttribute('aria-busy'), 'true')
      await flush(50)
      assert.equal(createdDownloads.length, 1)
      assert.equal(metrics.counts.toBlob, 2)
      assert.equal(metrics.counts.toDataURL, 0)
      assert.equal(decodeCalls, 1, 'On-demand export must reuse cached decoded image')
      assert.equal(metrics.counts.getImageData, 1, 'On-demand export must reuse cached palettes')
    } finally {
      globalThis.setTimeout = origSetTimeout
      for (const id of timers) clearTimeout(id)
    }

    render(null, container)
    await flush(15)
  } finally {
    URL.createObjectURL = prevCreateObjectURL
    URL.revokeObjectURL = prevRevokeObjectURL
    if (prevImage) Object.defineProperty(globalThis, 'Image', prevImage)
    else Reflect.deleteProperty(globalThis, 'Image')
    if (prevClipboard) Object.defineProperty(navigator, 'clipboard', prevClipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
    if (prevClipboardItem) Object.defineProperty(globalThis, 'ClipboardItem', prevClipboardItem)
    else Reflect.deleteProperty(globalThis, 'ClipboardItem')
    chromeEnv.restore()
    await dom.restore()
  }
})
