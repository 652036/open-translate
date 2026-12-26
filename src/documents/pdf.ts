import type { PDFPageProxy, PDFDocumentProxy } from 'pdfjs-dist'
import { compact, hasWords } from '../shared/text'
import {
  asText,
  createRowLimiter,
  isRowMuted,
  type DocumentModel,
  type ExportOptions,
  type LayoutPdfOptions,
  type Row,
  type Box,
  type SearchLine,
  type Output,
  type Mode,
} from './model'
import { drawLabels, Recognizer, type OCRLanguage, type Progress } from './vision'

type Word = { str: string; transform: number[]; width: number; height: number; hasEOL: boolean }
interface Line {
  text: string
  left: number
  right: number
  y: number
  height: number
}
interface Bounds {
  left: number
  bottom: number
  right: number
  top: number
}
interface TextBlock extends Bounds {
  source: string
  fontHeight: number
  lines: Line[]
}
/** Some producers alternate the left and right column on every baseline. Keep
 * full-width headings as separators and only regroup substantial parallel prose. */
function columnOrder(lines: Line[]) {
  if (lines.length < 6) return lines
  const start = lines.reduce((a, l) => Math.min(a, l.left), Infinity)
  const end = lines.reduce((a, l) => Math.max(a, l.right), -Infinity)
  const span = end - start
  if (!Number.isFinite(span) || span <= 0) return lines
  const middle = start + span / 2
  const result: Line[] = []
  let pending: Line[] = []
  function flush() {
    const group = pending
    pending = []
    const left = group.filter((l) => l.left < middle)
    const right = group.filter((l) => l.left >= middle)
    function prose(column: Line[]) {
      let pairs = 0
      for (let i = 1; i < column.length; i++) {
        const prev = column[i - 1],
          row = column[i]
        const distance = (prev.y - row.y) / row.height
        if (
          distance > 0.75 &&
          distance <= 1.75 &&
          Math.abs(prev.left - row.left) < row.height * 2.4 &&
          prev.right - prev.left > span * 0.28 &&
          prev.text.trim().length >= 12 &&
          hasWords(prev.text)
        )
          pairs++
      }
      return pairs >= 2
    }
    const overlap =
      left.length &&
      right.length &&
      Math.min(left[0].y, right[0].y) > Math.max(left.at(-1)!.y, right.at(-1)!.y)
    if (!overlap || !prose(left) || !prose(right)) {
      for (const row of group) result.push(row)
      return
    }
    const rtl = /^[\s\p{P}\d]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(left[0].text)
    for (const column of rtl ? [right, left] : [left, right]) for (const row of column) result.push(row)
  }
  for (const row of lines) {
    if (row.left < middle && row.right > middle - span * 0.01) {
      flush()
      result.push(row)
    } else pending.push(row)
  }
  flush()
  return result
}
const hyphenatedEnd = /\p{L}\p{M}*[-\u00ad\u2010\u2011]$/u
const softHyphenEnd = /\p{L}\p{M}*\u00ad$/u
const hardHyphenEnd = /\p{L}\p{M}*[-\u2010\u2011]$/u
const cjkNoSpaceAfter =
  /[\p{Script=Han}\u3040-\u30ff\u3001-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]$/u
const cjkNoSpaceBefore =
  /^[\p{Script=Han}\u3040-\u30ff\u3001-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/u

function pdfBlocks(items: Word[]) {
  const lines: Line[] = []
  let line: Line | undefined
  for (const item of items) {
    const x = item.transform[4],
      y = item.transform[5],
      height = Math.max(1, Math.abs(item.height))
    if (item.str.trim()) {
      if (
        !line ||
        Math.abs(y - line.y) > height * 0.46 ||
        x - line.right > height * 4 ||
        x < line.left - height
      ) {
        line = { text: item.str, left: x, right: x + item.width, y, height }
        lines.push(line)
      } else {
        const gap = x - line.right
        line.text += (gap > height * 0.16 ? ' ' : '') + item.str
        line.right = Math.max(line.right, x + item.width)
      }
    }
    if (item.hasEOL) line = undefined
  }
  const paragraphs: TextBlock[] = []
  let last: Line | undefined
  let bodyLeft: number | undefined
  for (const row of columnOrder(lines)) {
    const text = compact(row.text)
    if (!text) continue
    const prior = paragraphs.at(-1)
    const shift = bodyLeft !== undefined ? row.left - bodyLeft : 0
    const indentedStart = shift >= row.height * 0.5 && shift <= row.height * 3.5
    const returnedToBody = !!prior && prior.lines.length === 1 && shift < 0 && -shift <= row.height * 3.5
    const abruptShift = !returnedToBody && Math.abs(shift) > row.height * 2.4
    const newParagraph =
      !last ||
      !prior ||
      last.y <= row.y ||
      last.y - row.y > Math.max(row.height, last.height) * 1.68 ||
      Math.abs(row.height - last.height) > last.height * 0.17 ||
      indentedStart ||
      abruptShift ||
      /^\s*(?:[•●◉▪]|\d+\. )/.test(text) ||
      prior.source.length > 1700
    // PDF text positions are baselines. Include approximate ascent and descent.
    const top = row.y + row.height * 0.88
    const bottom = row.y - row.height * 0.24
    if (newParagraph) {
      paragraphs.push({
        source: text,
        left: row.left,
        right: row.right,
        top,
        bottom,
        fontHeight: row.height,
        lines: [row],
      })
      bodyLeft = row.left
    } else {
      prior.lines.push(row)
      if (returnedToBody) bodyLeft = row.left
      if (
        (hyphenatedEnd.test(prior.source) && /^\p{Ll}/u.test(text)) ||
        (softHyphenEnd.test(prior.source) && /^\p{L}/u.test(text))
      )
        prior.source = prior.source.slice(0, -1) + text
      else if (hardHyphenEnd.test(prior.source) && /^[\p{Lu}\p{Nd}]/u.test(text)) prior.source += text
      else
        prior.source +=
          (cjkNoSpaceAfter.test(prior.source) || cjkNoSpaceBefore.test(text) ? '' : ' ') + text
      prior.left = Math.min(prior.left, row.left)
      prior.right = Math.max(prior.right, row.right)
      prior.bottom = Math.min(prior.bottom, bottom)
      prior.top = Math.max(prior.top, top)
    }
    last = row
  }
  return paragraphs.filter((r) => hasWords(r.source))
}
export function pdfParagraphs(items: Word[]) {
  return pdfBlocks(items).map((p) => p.source)
}
type Viewport = ReturnType<PDFPageProxy['getViewport']>
export function pdfRows(
  items: Word[],
  viewport: Pick<Viewport, 'width' | 'height' | 'convertToViewportPoint'>,
  section: number,
): Row[] {
  const clamp = (v: number) => Math.max(0, Math.min(1, v))
  function bounds({ left, bottom, right, top }: Bounds, fontHeight: number): Box | undefined {
    const [x0, y0] = viewport.convertToViewportPoint(left, bottom)
    const [x1, y1] = viewport.convertToViewportPoint(right, top)
    const x = clamp(Math.min(x0, x1) / viewport.width)
    const y = clamp(Math.min(y0, y1) / viewport.height)
    const width = clamp(Math.max(x0, x1) / viewport.width) - x
    const height = clamp(Math.max(y0, y1) / viewport.height) - y
    const box: Box | undefined =
      width > 0 && height > 0
        ? {
            x,
            y,
            width,
            height,
            // Keep paragraph text close to its source font size across resolutions.
            lineHeight: height * Math.min(1, fontHeight / (top - bottom)),
          }
        : undefined
    return box
  }
  return pdfBlocks(items).map((block) => {
    const box = bounds(block, block.fontHeight)
    const lines = block.lines.flatMap((line) => {
      const lineBox = bounds(
        {
          ...line,
          top: line.y + line.height * 0.8,
          bottom: line.y - line.height * 0.2,
        },
        line.height,
      )
      return lineBox ? [{ text: compact(line.text), box: lineBox }] : []
    })
    return { source: block.source, section, box, lines }
  })
}
export async function renderPage(page: PDFPageProxy, desiredWidth: number, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted()
  } catch {
    throw new Error('cancelled')
  }
  const size = page.getViewport({ scale: 1 })
  const scale = Math.min(4, desiredWidth / size.width, 3000 / size.height)
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('invalid')
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))
  let renderTask: ReturnType<PDFPageProxy['render']> | undefined
  let rejectAbort: ((reason?: unknown) => void) | undefined
  const aborted = signal
    ? new Promise<never>((_, reject) => {
        rejectAbort = reject
      })
    : undefined
  aborted?.catch(() => {})
  const onAbort = () => {
    try {
      renderTask?.cancel()
    } catch {
      // Ignore cancellation errors if the render task already settled.
    }
    rejectAbort?.(new Error('cancelled'))
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    signal?.throwIfAborted()
    renderTask = page.render({ canvas, viewport, annotationMode: 0 })
    const rendering = renderTask.promise
    rendering.catch(() => {})
    await (aborted ? Promise.race([rendering, aborted]) : rendering)
    signal?.throwIfAborted()
    return canvas
  } catch (e) {
    canvas.width = 0
    if (signal?.aborted) throw new Error('cancelled')
    throw e
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

export function createPdfLifecycle(destroy: () => Promise<unknown>) {
  let active = 0
  let disposed = false
  let destroyed = false
  const controller = new AbortController()
  const finish = () => {
    if (disposed && active === 0 && !destroyed) {
      destroyed = true
      void destroy().catch(() => {})
    }
  }
  return {
    run<T>(fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (disposed || signal?.aborted) return Promise.reject(new Error('cancelled'))
      const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
      active++
      let task: Promise<T>
      try {
        task = fn(combined)
      } catch (e) {
        active--
        finish()
        return Promise.reject(e)
      }
      return task.finally(() => {
        active--
        finish()
      })
    },
    dispose() {
      disposed = true
      if (!controller.signal.aborted) controller.abort()
      finish()
    },
  }
}

export async function pdfDocument(
  bytes: Uint8Array,
  lang: OCRLanguage,
  progress: Progress,
  signal: AbortSignal,
  forceOCR = false,
  {
    loadPdf = () => import('./pdf/pdf.min.mjs'),
    makeRecognizer = (language) => new Recognizer(language),
  }: {
    loadPdf?: () => Promise<typeof import('pdfjs-dist')>
    makeRecognizer?: (language: OCRLanguage) => Recognizer
  } = {},
): Promise<DocumentModel> {
  if (signal.aborted) throw new Error('cancelled')
  const pdf = await loadPdf()
  if (signal.aborted) throw new Error('cancelled')
  pdf.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdf/pdf.worker.min.mjs')
  const task = pdf.getDocument({
    data: Uint8Array.from(bytes),
    cMapUrl: chrome.runtime.getURL('pdf/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: chrome.runtime.getURL('pdf/standard_fonts/'),
    wasmUrl: chrome.runtime.getURL('pdf/wasm/'),
    disableWorkerRendering: true,
    enableXfa: false,
    stopAtErrors: false,
    maxImageSize: 32000000,
  })
  let destroyPromise: Promise<void> | undefined
  const destroyTask = () => {
    if (!destroyPromise) {
      destroyPromise = Promise.resolve()
        .then(() => task.destroy())
        .then(
          () => {},
          () => {},
        )
    }
    return destroyPromise
  }
  const reader = makeRecognizer(lang)
  try {
    let doc: PDFDocumentProxy
    let rejectAbort: ((reason?: unknown) => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = reject
    })
    aborted.catch(() => {})
    const onAbort = () => {
      void destroyTask()
      rejectAbort?.(new Error('cancelled'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      signal.throwIfAborted()
      const docPromise = task.promise
      docPromise.catch(() => {})
      doc = await Promise.race([docPromise, aborted])
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    if (doc.numPages > 500) throw new Error('large')
    const rows: Row[] = []
    const limit = createRowLimiter()
    for (let n = 1; n <= doc.numPages; n++) {
      signal.throwIfAborted()
      const page = await doc.getPage(n)
      try {
        signal.throwIfAborted()
        const text = forceOCR
          ? []
          : ((await page.getTextContent()).items.filter((item) => 'str' in item) as Word[])
        signal.throwIfAborted()
        const paragraphs = pdfRows(text, page.getViewport({ scale: 1 }), n)
        const append = (row: Row) => {
          limit.add(row.source)
          rows.push(row)
        }
        if (paragraphs.length) paragraphs.forEach(append)
        else {
          const image = await renderPage(page, 1750, signal)
          try {
            const recognized = await reader.read(
              image,
              (p) => progress((n - 1 + p) / doc.numPages),
              signal,
            )
            for (const row of recognized) append({ ...row, section: n })
          } finally {
            image.width = 0
          }
        }
      } finally {
        page.cleanup()
      }
      progress(n / doc.numPages)
    }
    limit.finish()
    const lifecycle = createPdfLifecycle(() => destroyTask())
    return {
      rows,
      pages: doc.numPages,
      dispose: () => lifecycle.dispose(),
      image: (n, abort) =>
        lifecycle.run(async (runSignal) => {
          if (runSignal.aborted) throw new Error('cancelled')
          const page = await doc.getPage(n)
          let canvas: HTMLCanvasElement | undefined
          try {
            if (runSignal.aborted) throw new Error('cancelled')
            canvas = await renderPage(page, 1300, runSignal)
            if (runSignal.aborted) throw new Error('cancelled')
            return canvas.toDataURL('image/jpeg', 0.92)
          } finally {
            if (canvas) canvas.width = 0
            page.cleanup()
          }
        }, abort),
      layoutPdf: (values, mode, onProgress, abort, searchable, options?: LayoutPdfOptions) =>
        lifecycle.run(
          (runSignal) =>
            layoutPdf(
              doc,
              options?.rows ?? rows,
              values,
              mode,
              onProgress,
              runSignal,
              searchable,
              options,
            ),
          abort,
        ),
      serialize: (values, mode, _lang, _signal, options?: ExportOptions) =>
        asText(options?.rows ?? rows, values, mode, options?.muted),
    }
  } catch (e) {
    await destroyTask()
    if (signal.aborted) throw new Error('cancelled')
    if (e instanceof Error && e.name === 'PasswordException') throw new Error('encrypted')
    throw e
  } finally {
    await reader.close()
  }
}
/** Rebuild locally without inheriting links, scripts, fonts or attachments from the source. */
export async function layoutPdf(
  doc: PDFDocumentProxy,
  rows: Row[],
  values: string[],
  mode: Mode,
  progress: Progress,
  signal: AbortSignal,
  searchable: boolean,
  options?: LayoutPdfOptions,
): Promise<Output> {
  if (signal.aborted) throw new Error('cancelled')
  const { PDFDocument } = await import('pdf-lib')
  if (signal.aborted) throw new Error('cancelled')
  const search = searchable ? await import('./pdf-layer') : undefined
  if (signal.aborted) throw new Error('cancelled')
  const output = await PDFDocument.create()
  output.setCreator('Open Translate')
  const dual = mode === 'dual'
  let remaining = 120 * 1024 * 1024
  async function embed(canvas: HTMLCanvasElement) {
    if (signal.aborted) throw new Error('cancelled')
    const jpeg = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('large'))), 'image/jpeg', 0.94),
    )
    remaining -= jpeg.size
    if (remaining < 0) throw new Error('large')
    if (signal.aborted) throw new Error('cancelled')
    return output.embedJpg(await jpeg.arrayBuffer())
  }
  const activeRows = options?.rows ?? rows
  const muted = options?.muted
  const byPage = new Map<number, number[]>()
  for (const [i, row] of activeRows.entries()) {
    if (isRowMuted(muted, i)) continue
    const number = row.section ?? 1
    if (!byPage.has(number)) byPage.set(number, [])
    byPage.get(number)!.push(i)
  }
  for (let n = 1; n <= doc.numPages; n++) {
    if (signal.aborted) throw new Error('cancelled')
    const page = await doc.getPage(n)
    let canvas: HTMLCanvasElement | undefined
    try {
      if (signal.aborted) throw new Error('cancelled')
      const { width, height } = page.getViewport({ scale: 1 })
      const factor = Math.min(1, 14000 / Math.max(width * (dual ? 2 : 1), height))
      const w = width * factor,
        h = height * factor
      canvas = await renderPage(page, 1800, signal)
      if (signal.aborted) throw new Error('cancelled')
      const dest = output.addPage([dual ? w * 2 : w, h])
      if (dual) dest.drawImage(await embed(canvas), { x: 0, y: 0, width: w, height: h })
      const indices = byPage.get(n) ?? []
      const pageRows = indices.map((i) => activeRows[i])
      const translatedLines: SearchLine[] | undefined = search ? [] : undefined
      drawLabels(
        canvas,
        pageRows,
        indices.map((i) => values[i]),
        true,
        translatedLines,
        options?.style ? { style: options.style } : undefined,
      )
      dest.drawImage(await embed(canvas), { x: dual ? w : 0, y: 0, width: w, height: h })
      if (search && translatedLines) {
        if (dual) {
          const originals = pageRows.flatMap((row) =>
            row.lines?.length ? row.lines : row.box ? [{ text: row.source, box: row.box }] : [],
          )
          search.addTextLayer(dest, originals, w)
        }
        search.addTextLayer(dest, translatedLines, w, dual ? w : 0)
      }
      progress(n / doc.numPages)
    } finally {
      if (canvas) canvas.width = 0
      page.cleanup()
    }
  }
  if (signal.aborted) throw new Error('cancelled')
  return {
    content: await output.save({ objectsPerTick: 30 }),
    extension: 'pdf',
    mime: 'application/pdf',
  }
}
