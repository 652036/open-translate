import { createWorker, OEM, type Worker } from 'tesseract.js'
import { asText, checkRows, type DocumentModel, type Row } from './model'
import { compact, hasWords } from '../shared/text'

export const ocrLanguages = {
  eng: 'English',
  chi_sim: '简体中文',
  jpn: '日本語',
  kor: '한국어',
  fra: 'Français',
  deu: 'Deutsch',
  spa: 'Español',
  rus: 'Русский',
}
export type OCRLanguage = keyof typeof ocrLanguages
export type Progress = (fraction: number) => void

export class Recognizer {
  private worker?: Worker
  private report: Progress = () => {}
  constructor(private lang: OCRLanguage) {}
  async read(canvas: HTMLCanvasElement, progress: Progress, signal: AbortSignal) {
    try {
      this.report = progress
      signal.throwIfAborted()
      this.worker ??= await createWorker(this.lang, OEM.LSTM_ONLY, {
        workerPath: chrome.runtime.getURL('ocr/worker.min.js'),
        corePath: chrome.runtime.getURL('ocr/tesseract-core-simd-lstm.wasm.js'),
        langPath: chrome.runtime.getURL('ocr'),
        workerBlobURL: false,
        cacheMethod: 'none',
        gzip: true,
        logger: (msg) => {
          if (msg.status === 'recognizing text') this.report(msg.progress)
        },
        errorHandler: () => {},
      })
      signal.throwIfAborted()
      const { data } = await this.worker.recognize(canvas, {}, { text: true, blocks: true })
      signal.throwIfAborted()
      const rows: Row[] = []
      for (const block of data.blocks ?? [])
        for (const p of block.paragraphs) {
          const source = compact(p.text)
          if (!hasWords(source)) continue
          const { x0, y0, x1, y1 } = p.bbox
          rows.push({
            source,
            box: {
              x: x0 / canvas.width,
              y: y0 / canvas.height,
              width: (x1 - x0) / canvas.width,
              height: (y1 - y0) / canvas.height,
            },
          })
        }
      if (!rows.length && hasWords(data.text)) rows.push({ source: data.text.trim() })
      return rows
    } catch {
      throw new Error(signal.aborted ? 'cancelled' : 'ocr')
    }
  }
  async close() {
    await this.worker?.terminate()
    this.worker = undefined
  }
}

export async function imageDocument(
  blob: Blob,
  lang: OCRLanguage,
  progress: Progress,
  signal: AbortSignal,
): Promise<DocumentModel> {
  const bitmap = await createImageBitmap(blob)
  if (bitmap.width * bitmap.height > 48000000) {
    bitmap.close()
    throw new Error('large')
  }
  const canvas = document.createElement('canvas')
  const scale = Math.min(
    2,
    Math.max(1, 1550 / bitmap.width),
    3100 / Math.max(bitmap.width, bitmap.height),
  )
  canvas.width = bitmap.width * scale
  canvas.height = bitmap.height * scale
  const context = canvas.getContext('2d')!
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const ocr = new Recognizer(lang)
  try {
    const rows = await ocr.read(canvas, progress, signal)
    checkRows(rows)
    const url = canvas.toDataURL('image/png')
    return {
      rows,
      pages: 1,
      image: async () => url,
      serialize: (values, mode) => asText(rows, values, mode),
    }
  } finally {
    await ocr.close()
    canvas.width = 0
  }
}

/** Render translated labels only within the OCR rectangles. Source pixels elsewhere stay intact. */
export async function overlayImage(src: string, rows: Row[], values: string[]) {
  const image = new Image()
  image.src = src
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const context = canvas.getContext('2d')!
  context.drawImage(image, 0, 0)
  rows.forEach((row, i) => {
    const text = values[i]
    const box = row.box
    if (!text || !box) return
    const x = box.x * image.width,
      y = box.y * image.height,
      w = box.width * image.width,
      h = box.height * image.height
    context.fillStyle = '#f5fff9'
    context.fillRect(x - 3, y - 3, w + 6, h + 6)
    const split = (size: number) => {
      context.font = `500 ${size}px sans-serif`
      const lines: string[] = []
      let line = ''
      for (const c of text) {
        if (line && context.measureText(line + c).width > w) {
          lines.push(line)
          line = ''
        }
        line += c
      }
      if (line) lines.push(line)
      return lines
    }
    let size = Math.min(100, Math.max(7, Math.floor(h * 0.96)))
    let lines = split(size)
    while (size > 6 && lines.length * size * 1.12 > h) lines = split(--size)
    context.fillStyle = '#102d28'
    context.textBaseline = 'middle'
    context.textAlign = 'center'
    const spacing = Math.min(h / lines.length, size * 1.15)
    lines.forEach((line, n) =>
      context.fillText(line, x + w / 2, y + h / 2 + (n - (lines.length - 1) / 2) * spacing, w),
    )
  })
  return canvas.toDataURL('image/png')
}
