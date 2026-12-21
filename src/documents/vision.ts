import { createWorker, OEM, type Worker } from 'tesseract.js'
import { asText, checkRows, type DocumentModel, type Row, type SearchLine } from './model'
import { ocrLanguages, type OCRLanguage } from '../shared/ocr'
import { compact, hasWords } from '../shared/text'
import { labelPalette } from './palette'

export { ocrLanguages, type OCRLanguage }
export type Progress = (fraction: number) => void

export function formatOCRError(err: unknown, stage: 'init' | 'recognize'): Error {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
          ? err.message
          : ''
  const detail = raw.replace(/\s+/g, ' ').trim().slice(0, 140)
  if (/traineddata|lang|404|not found|failed to load/i.test(detail)) {
    return new Error(detail ? `ocrLang:${detail}` : 'ocrLang')
  }
  if (stage === 'init' || /worker|wasm|webassembly|memory|abort/i.test(detail)) {
    return new Error(detail ? `ocrWorker:${detail}` : 'ocrWorker')
  }
  return new Error(detail ? `ocr:${detail}` : 'ocr')
}

export class Recognizer {
  private worker?: Worker
  private workerError?: unknown
  private report: Progress = () => {}
  constructor(private lang: OCRLanguage) {}
  async read(canvas: HTMLCanvasElement, progress: Progress, signal: AbortSignal) {
    let stage: 'init' | 'recognize' = 'init'
    this.workerError = undefined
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
        errorHandler: (err) => {
          this.workerError = err
        },
      })
      signal.throwIfAborted()
      stage = 'recognize'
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
            lines: p.lines.flatMap((line) => {
              const { x0, y0, x1, y1 } = line.bbox
              const text = compact(line.text)
              return text && x1 > x0 && y1 > y0
                ? [
                    {
                      text,
                      box: {
                        x: x0 / canvas.width,
                        y: y0 / canvas.height,
                        width: (x1 - x0) / canvas.width,
                        height: (y1 - y0) / canvas.height,
                      },
                    },
                  ]
                : []
            }),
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
    } catch (err) {
      if (stage === 'init') this.worker = undefined
      if (signal.aborted) throw new Error('cancelled')
      throw formatOCRError(this.workerError ?? err, stage)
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

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const wordBreaks = new Map<string, Intl.Segmenter>()
/** Avoid leaving closing punctuation at the beginning of the next CJK line. */
export function labelWords(text: string) {
  if (!cjk.test(text)) return text.split(/(\s+)/u).filter(Boolean)
  const lang = /[ぁ-ヿ]/u.test(text) ? 'ja' : 'zh'
  let segmenter = wordBreaks.get(lang)
  if (!segmenter) {
    segmenter = new Intl.Segmenter(lang, { granularity: 'word' })
    wordBreaks.set(lang, segmenter)
  }
  const words: string[] = []
  let opening = ''
  for (const { segment } of segmenter.segment(text)) {
    if (/^[（【《「『“‘]$/u.test(segment)) opening += segment
    else if (!opening && words.length && /^[，。、；：？！）》】」』”’…,.!?]$/u.test(segment))
      words[words.length - 1] += segment
    else {
      words.push(opening + segment)
      opening = ''
    }
  }
  if (opening) words.push(opening)
  return words
}

/** Wrap whole words when possible, including scripts without word separators. */
function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  height: number,
  maxSize: number,
) {
  const words = labelWords(text)
  function wrap(size: number, limit = width) {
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
      if (line && used + w > limit) flush()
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
  let lines = wrap(low)
  if (
    lines.length > 1 &&
    lines.length <= 8 &&
    cjk.test(text) &&
    ctx.measureText(lines.at(-1)!).width < width * 0.6
  ) {
    // Balance short labels without reducing font size or growing the footprint.
    let min = width * 0.5,
      max = width
    for (let i = 0; i < 5; i++) {
      const limit = (min + max) / 2
      const balanced = wrap(low, limit)
      if (balanced.length <= lines.length) {
        lines = balanced
        max = limit
      } else min = limit
    }
  }
  return { size: low, lines }
}

/** Paint only the local text rectangles. For PDF pages, preserve paragraph alignment. */
export function drawLabels(
  canvas: HTMLCanvasElement,
  rows: Row[],
  values: string[],
  pdf = false,
  index?: SearchLine[],
) {
  const context = canvas.getContext('2d')!
  const original = context.getImageData(0, 0, canvas.width, canvas.height)
  rows.forEach((row, i) => {
    const text = values[i]?.trim()
    const box = row.box
    if (!box) return
    if (row.excluded || !text) {
      if (index) index.push(...(row.lines?.length ? row.lines : [{ text: row.source, box }]))
      return
    }
    const x = box.x * canvas.width,
      y = box.y * canvas.height,
      w = box.width * canvas.width,
      h = box.height * canvas.height
    if (w < 1 || h < 1) return
    context.save()
    const pad = pdf ? 1 : 3
    const palette = labelPalette(original, x, y, w, h)
    context.fillStyle = palette.background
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
    context.fillStyle = palette.foreground
    context.textBaseline = 'middle'
    const rtl = /^[\s\p{P}\d]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text)
    context.direction = rtl ? 'rtl' : 'ltr'
    context.textAlign = pdf ? 'start' : 'center'
    const spacing = Math.min((h - size) / Math.max(1, lines.length - 1), size * 1.45)
    lines.forEach((line, n) => {
      const center = y + h / 2 + (n - (lines.length - 1) / 2) * spacing
      context.fillText(line, pdf ? (rtl ? x + w : x) : x + w / 2, center, w)
      if (index) {
        const width = Math.min(w, context.measureText(line).width)
        index.push({
          text: line,
          box: {
            x: (rtl ? x + w - width : x) / canvas.width,
            y: (center - size / 2) / canvas.height,
            width: width / canvas.width,
            height: size / canvas.height,
          },
        })
      }
    })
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
