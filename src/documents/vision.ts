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

/** Wrap whole words when possible, including scripts without word separators. */
function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  height: number,
  maxSize: number,
) {
  const words = text
    .split(/(\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/u)
    .filter(Boolean)
  function wrap(size: number) {
    ctx.font = `500 ${size}px sans-serif`
    const lines: string[] = []
    let line = '',
      used = 0
    function flush() {
      if (line.trim()) lines.push(line.trim())
      line = ''
      used = 0
    }
    function put(word: string, w: number) {
      if (line && used + w > width) flush()
      if (!line && !word.trim()) return
      line += word
      used += w
    }
    for (const word of words) {
      const w = ctx.measureText(word).width
      if (w <= width) put(word, w)
      else for (const c of word) put(c, ctx.measureText(c).width)
    }
    flush()
    return lines
  }
  let low = 1,
    high = Math.max(low, Math.floor(Math.min(128, maxSize, height)))
  while (low < high) {
    const size = Math.ceil((low + high) / 2)
    if (wrap(size).length * size * 1.12 <= height) low = size
    else high = size - 1
  }
  return { size: low, lines: wrap(low) }
}

/** Paint only the local text rectangles. For PDF pages, preserve paragraph alignment. */
export function drawLabels(canvas: HTMLCanvasElement, rows: Row[], values: string[], pdf = false) {
  const context = canvas.getContext('2d')!
  rows.forEach((row, i) => {
    const text = values[i]?.trim()
    const box = row.box
    if (!text || !box) return
    const x = box.x * canvas.width,
      y = box.y * canvas.height,
      w = box.width * canvas.width,
      h = box.height * canvas.height
    if (w < 1 || h < 1) return
    context.save()
    const pad = pdf ? 1 : 3
    context.fillStyle = pdf ? '#ffffff' : '#f5fff9'
    context.fillRect(x - pad, y - pad, w + 2 * pad, h + 2 * pad)
    context.beginPath()
    context.rect(x - pad, y - pad, w + pad * 2, h + pad * 2)
    context.clip()
    const { size, lines } = fitText(
      context,
      text,
      w,
      h,
      box.lineHeight ? box.lineHeight * canvas.height : h,
    )
    context.fillStyle = pdf ? '#13231e' : '#102d28'
    context.textBaseline = 'middle'
    const rtl = /^[\s\p{P}\d]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text)
    context.direction = rtl ? 'rtl' : 'ltr'
    context.textAlign = pdf ? 'start' : 'center'
    const spacing = Math.min(h / Math.max(1, lines.length), size * 1.15)
    lines.forEach((line, n) =>
      context.fillText(
        line,
        pdf ? (rtl ? x + w : x) : x + w / 2,
        y + h / 2 + (n - (lines.length - 1) / 2) * spacing,
        w,
      ),
    )
    context.restore()
  })
}

export async function overlayImage(src: string, rows: Row[], values: string[], pdf = false) {
  const image = new Image()
  image.src = src
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const context = canvas.getContext('2d')!
  context.drawImage(image, 0, 0)
  drawLabels(canvas, rows, values, pdf)
  const result = canvas.toDataURL('image/png')
  canvas.width = 0
  return result
}
