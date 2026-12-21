import type { PDFPageProxy, PDFDocumentProxy } from 'pdfjs-dist'
import { compact, hasWords } from '../shared/text'
import {
  asText,
  checkRows,
  MAX_ROWS,
  type DocumentModel,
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
  for (const row of columnOrder(lines)) {
    const text = compact(row.text)
    if (!text) continue
    const newParagraph =
      !last ||
      last.y <= row.y ||
      last.y - row.y > Math.max(row.height, last.height) * 1.68 ||
      Math.abs(row.height - last.height) > last.height * 0.17 ||
      Math.abs(row.left - last.left) > row.height * 2.4 ||
      /^\s*(?:[•●◉▪]|\d+\. )/.test(text) ||
      paragraphs.at(-1)!.source.length > 1700
    // PDF text positions are baselines. Include approximate ascent and descent.
    const top = row.y + row.height * 0.88
    const bottom = row.y - row.height * 0.24
    if (newParagraph)
      paragraphs.push({
        source: text,
        left: row.left,
        right: row.right,
        top,
        bottom,
        fontHeight: row.height,
        lines: [row],
      })
    else {
      const prior = paragraphs.at(-1)!
      prior.lines.push(row)
      if (/[a-z]-$/i.test(prior.source) && /^[a-z]/.test(text))
        prior.source = prior.source.slice(0, -1) + text
      else prior.source += (/[\p{Script=Han}ぁ-ヿ]$/u.test(prior.source) ? '' : ' ') + text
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
async function renderPage(page: PDFPageProxy, desiredWidth: number) {
  const size = page.getViewport({ scale: 1 })
  const scale = Math.min(4, desiredWidth / size.width, 3000 / size.height)
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('invalid')
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))
  await page.render({ canvas, viewport, annotationMode: 0 }).promise
  return canvas
}

const SPARSE_TEXT_CHARS = 80
const LARGE_IMAGE_COVERAGE = 0.35

export function pageImageCoverage(
  ops: { fnArray: number[]; argsArray: unknown[][] },
  pageArea: number,
  OPS: Partial<Record<string, number>>,
) {
  if (!Number.isFinite(pageArea) || pageArea <= 0) return 0
  const imageOps = new Set(
    [
      OPS.paintImageXObject,
      OPS.paintInlineImageXObject,
      OPS.paintImageXObjectRepeat,
      OPS.paintJpegXObject,
    ].filter((op): op is number => typeof op === 'number'),
  )
  type Matrix = [number, number, number, number, number, number]
  const stack: Matrix[] = []
  let ctm: Matrix = [1, 0, 0, 1, 0, 0]
  let totalArea = 0
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i]
    if (fn === OPS.save) {
      stack.push([...ctm])
    } else if (fn === OPS.restore) {
      ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0]
    } else if (fn === OPS.transform) {
      const m = ops.argsArray[i]
      if (Array.isArray(m) && m.length >= 6 && m.every((v) => typeof v === 'number')) {
        const [a, b, c, d, e, f] = m as Matrix
        ctm = [
          ctm[0] * a + ctm[2] * b,
          ctm[1] * a + ctm[3] * b,
          ctm[0] * c + ctm[2] * d,
          ctm[1] * c + ctm[3] * d,
          ctm[0] * e + ctm[2] * f + ctm[4],
          ctm[1] * e + ctm[3] * f + ctm[5],
        ]
      }
    } else if (imageOps.has(fn)) {
      const area = Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])
      if (Number.isFinite(area) && area > 0) totalArea += Math.min(pageArea, area)
    }
  }
  return Math.min(1, totalArea / pageArea)
}

export function shouldAutoOCR(paragraphs: Row[], imageCoverage: number) {
  if (!paragraphs.length) return true
  const chars = paragraphs.reduce((sum, row) => sum + row.source.replace(/\s+/g, '').length, 0)
  return chars < SPARSE_TEXT_CHARS && imageCoverage >= LARGE_IMAGE_COVERAGE
}

export async function pdfDocument(
  bytes: Uint8Array,
  lang: OCRLanguage,
  progress: Progress,
  signal: AbortSignal,
  forceOCR = false,
): Promise<DocumentModel> {
  const pdf: typeof import('pdfjs-dist') = await import('./pdf/pdf.min.mjs')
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
  const reader = new Recognizer(lang)
  try {
    const doc = await task.promise
    if (doc.numPages > 500) throw new Error('large')
    const rows: Row[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      signal.throwIfAborted()
      const page = await doc.getPage(n)
      const viewport = page.getViewport({ scale: 1 })
      const text = forceOCR
        ? []
        : ((await page.getTextContent()).items.filter((item) => 'str' in item) as Word[])
      const paragraphs = pdfRows(text, viewport, n)
      let needsOCR = forceOCR || !paragraphs.length
      if (!needsOCR) {
        const chars = paragraphs.reduce((sum, row) => sum + row.source.replace(/\s+/g, '').length, 0)
        if (chars < SPARSE_TEXT_CHARS) {
          const ops = await page.getOperatorList()
          const coverage = pageImageCoverage(ops, viewport.width * viewport.height, pdf.OPS)
          needsOCR = shouldAutoOCR(paragraphs, coverage)
        }
      }
      if (!needsOCR) rows.push(...paragraphs)
      else {
        const image = await renderPage(page, 1750)
        const recognized = await reader.read(image, (p) => progress((n - 1 + p) / doc.numPages), signal)
        rows.push(...(recognized.length ? recognized.map((r) => ({ ...r, section: n })) : paragraphs))
        image.width = 0
      }
      page.cleanup()
      progress(n / doc.numPages)
      if (rows.length > MAX_ROWS) throw new Error('large')
    }
    checkRows(rows)
    const model: DocumentModel = {
      rows,
      pages: doc.numPages,
      dispose: () => {
        void task.destroy()
      },
      async image(n) {
        const page = await doc.getPage(n)
        const canvas = await renderPage(page, 1300)
        const data = canvas.toDataURL('image/jpeg', 0.92)
        canvas.width = 0
        page.cleanup()
        return data
      },
      async ocrPage(n, pageLang, onProgress, pageSignal) {
        const pageReader = new Recognizer(pageLang)
        const page = await doc.getPage(n)
        const image = await renderPage(page, 1750)
        try {
          const recognized = await pageReader.read(image, onProgress, pageSignal)
          return recognized.map((r) => ({ ...r, section: n }))
        } finally {
          image.width = 0
          page.cleanup()
          await pageReader.close()
        }
      },
      layoutPdf: (values, mode, onProgress, abort, searchable) =>
        layoutPdf(doc, model.rows, values, mode, onProgress, abort, searchable),
      serialize: (values, mode) => asText(model.rows, values, mode),
    }
    return model
  } catch (e) {
    await task.destroy()
    if (signal.aborted) throw new Error('cancelled')
    if (e instanceof Error && e.name === 'PasswordException') throw new Error('encrypted')
    throw e
  } finally {
    await reader.close()
  }
}
/** Rebuild locally without inheriting links, scripts, fonts or attachments from the source. */
async function layoutPdf(
  doc: PDFDocumentProxy,
  rows: Row[],
  values: string[],
  mode: Mode,
  progress: Progress,
  signal: AbortSignal,
  searchable: boolean,
): Promise<Output> {
  const { PDFDocument } = await import('pdf-lib')
  const search = searchable ? await import('./pdf-layer') : undefined
  const output = await PDFDocument.create()
  output.setCreator('Open Translate')
  const dual = mode === 'dual'
  let remaining = 120 * 1024 * 1024
  async function embed(canvas: HTMLCanvasElement) {
    const jpeg = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('large'))), 'image/jpeg', 0.94),
    )
    remaining -= jpeg.size
    if (remaining < 0) throw new Error('large')
    signal.throwIfAborted()
    return output.embedJpg(await jpeg.arrayBuffer())
  }
  const byPage = new Map<number, number[]>()
  for (const [i, row] of rows.entries()) {
    const number = row.section ?? 1
    if (!byPage.has(number)) byPage.set(number, [])
    byPage.get(number)!.push(i)
  }
  for (let n = 1; n <= doc.numPages; n++) {
    signal.throwIfAborted()
    const page = await doc.getPage(n)
    const { width, height } = page.getViewport({ scale: 1 })
    const factor = Math.min(1, 14000 / Math.max(width * (dual ? 2 : 1), height))
    const w = width * factor,
      h = height * factor
    const canvas = await renderPage(page, 1800)
    try {
      const dest = output.addPage([dual ? w * 2 : w, h])
      if (dual) dest.drawImage(await embed(canvas), { x: 0, y: 0, width: w, height: h })
      const indices = byPage.get(n) ?? []
      const pageRows = indices.map((i) => rows[i])
      const translatedLines: SearchLine[] | undefined = search ? [] : undefined
      drawLabels(
        canvas,
        pageRows,
        indices.map((i) => values[i]),
        true,
        translatedLines,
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
      canvas.width = 0
      page.cleanup()
    }
  }
  signal.throwIfAborted()
  return {
    content: await output.save({ objectsPerTick: 30 }),
    extension: 'pdf',
    mime: 'application/pdf',
  }
}
