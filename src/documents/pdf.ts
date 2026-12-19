import type { PDFPageProxy } from 'pdfjs-dist'
import { compact, hasWords } from '../shared/text'
import { asText, checkRows, MAX_ROWS, type DocumentModel, type Row } from './model'
import { Recognizer, type OCRLanguage, type Progress } from './vision'

type Word = { str: string; transform: number[]; width: number; height: number; hasEOL: boolean }
interface Line {
  text: string
  left: number
  right: number
  y: number
  height: number
}
export function pdfParagraphs(items: Word[]) {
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
  const paragraphs: string[] = []
  let last: Line | undefined
  for (const row of lines) {
    const text = compact(row.text)
    if (!text) continue
    const newParagraph =
      !last ||
      last.y <= row.y ||
      last.y - row.y > Math.max(row.height, last.height) * 1.68 ||
      Math.abs(row.height - last.height) > last.height * 0.17 ||
      Math.abs(row.left - last.left) > row.height * 2.4 ||
      /^\s*(?:[•●◉▪]|\d+\. )/.test(text) ||
      paragraphs.at(-1)!.length > 1700
    if (newParagraph) paragraphs.push(text)
    else {
      const prior = paragraphs.at(-1)!
      if (/[a-z]-$/i.test(prior) && /^[a-z]/.test(text))
        paragraphs[paragraphs.length - 1] = prior.slice(0, -1) + text
      else paragraphs[paragraphs.length - 1] += (/[\p{Script=Han}ぁ-ヿ]$/u.test(prior) ? '' : ' ') + text
    }
    last = row
  }
  return paragraphs.filter(hasWords)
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
      const text = forceOCR
        ? []
        : ((await page.getTextContent()).items.filter((item) => 'str' in item) as Word[])
      const paragraphs = pdfParagraphs(text)
      if (paragraphs.length) rows.push(...paragraphs.map((source) => ({ source, section: n })))
      else {
        const image = await renderPage(page, 1750)
        const recognized = await reader.read(image, (p) => progress((n - 1 + p) / doc.numPages), signal)
        rows.push(...recognized.map((r) => ({ ...r, section: n })))
        image.width = 0
      }
      page.cleanup()
      progress(n / doc.numPages)
      if (rows.length > MAX_ROWS) throw new Error('large')
    }
    checkRows(rows)
    return {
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
      serialize: (values, mode) => asText(rows, values, mode),
    }
  } catch (e) {
    await task.destroy()
    if (signal.aborted) throw new Error('cancelled')
    if (e instanceof Error && e.name === 'PasswordException') throw new Error('encrypted')
    throw e
  } finally {
    await reader.close()
  }
}
