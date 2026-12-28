import { createWorker, OEM, type Worker } from 'tesseract.js'
import {
  asText,
  checkRows,
  isRowMuted,
  type DocumentModel,
  type ExportOptions,
  type MutedRows,
  type Row,
  type SearchLine,
} from './model'
import { compact, hasWords } from '../shared/text-utils'
import { labelPalette, type LabelPalette, type RGB } from './palette'

export type OverlayBackgroundMode = 'opaque' | 'translucent' | 'halo'
export type OverlayFontFamily = 'sans-serif' | 'serif' | 'monospace'
export type OverlayPadding = 'tight' | 'normal' | 'loose'
export type OverlayAlign = 'auto' | 'start' | 'center'

export interface OverlayStyle {
  background: OverlayBackgroundMode
  opacity: number
  fontFamily: OverlayFontFamily
  fontScale: number
  padding: OverlayPadding
  align: OverlayAlign
  backgroundColor?: string
  textColor?: string
}

export const DEFAULT_OVERLAY_STYLE: OverlayStyle = {
  background: 'opaque',
  opacity: 0.85,
  fontFamily: 'sans-serif',
  fontScale: 1,
  padding: 'normal',
  align: 'auto',
}

export interface OverlayOptions {
  style?: Partial<OverlayStyle>
  muted?: MutedRows
  signal?: AbortSignal
  palettes?: ReadonlyArray<LabelPalette | undefined>
}

function resolveStyle(style?: Partial<OverlayStyle>): OverlayStyle {
  if (!style) return DEFAULT_OVERLAY_STYLE
  return {
    background: style.background ?? DEFAULT_OVERLAY_STYLE.background,
    opacity:
      typeof style.opacity === 'number' && Number.isFinite(style.opacity)
        ? Math.max(0, Math.min(1, style.opacity))
        : DEFAULT_OVERLAY_STYLE.opacity,
    fontFamily: style.fontFamily ?? DEFAULT_OVERLAY_STYLE.fontFamily,
    fontScale:
      typeof style.fontScale === 'number' && Number.isFinite(style.fontScale)
        ? Math.max(0.5, Math.min(2, style.fontScale))
        : DEFAULT_OVERLAY_STYLE.fontScale,
    padding: style.padding ?? DEFAULT_OVERLAY_STYLE.padding,
    align: style.align ?? DEFAULT_OVERLAY_STYLE.align,
    backgroundColor: style.backgroundColor?.trim() || undefined,
    textColor: style.textColor?.trim() || undefined,
  }
}

function rgba([r, g, b]: RGB, alpha: number) {
  return `rgba(${r},${g},${b},${Math.round(alpha * 1000) / 1000})`
}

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

function defaultWorker(lang: OCRLanguage, onProgress: Progress) {
  return createWorker(lang, OEM.LSTM_ONLY, {
    workerPath: chrome.runtime.getURL('ocr/worker.min.js'),
    corePath: chrome.runtime.getURL('ocr/tesseract-core-simd-lstm.wasm.js'),
    langPath: chrome.runtime.getURL('ocr'),
    workerBlobURL: false,
    cacheMethod: 'none',
    gzip: true,
    logger: (msg) => {
      if (msg.status === 'recognizing text') onProgress(msg.progress)
    },
    errorHandler: () => {},
  })
}

const ocrCjkChar =
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3001-\\u30ff\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65'
const ocrCjkSpace = new RegExp(`(?<=[${ocrCjkChar}]) (?=[${ocrCjkChar}])`, 'gu')
const ocrCjkStart = new RegExp(`^[${ocrCjkChar}]`, 'u')
const ocrCjkEnd = new RegExp(`[${ocrCjkChar}]$`, 'u')

function normalizeOcrLine(text: string) {
  return compact(text).replace(ocrCjkSpace, '')
}

function normalizeOcrParagraph(text: string) {
  const lines = text
    .split(/\r\n|\r|\n/u)
    .map(normalizeOcrLine)
    .filter(Boolean)
  if (!lines.length) return ''
  let result = lines[0]
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (/[\p{Lu}\p{Ll}]-$/u.test(result) && /^\p{Ll}/u.test(line)) result = result.slice(0, -1) + line
    else result += (ocrCjkEnd.test(result) && ocrCjkStart.test(line) ? '' : ' ') + line
  }
  return result
}

export class Recognizer {
  private worker?: Worker
  private pending?: Promise<Worker>
  private report: Progress = () => {}
  constructor(
    private lang: OCRLanguage,
    private makeWorker: (lang: OCRLanguage, onProgress: Progress) => Promise<Worker> = defaultWorker,
  ) {}
  async read(canvas: HTMLCanvasElement, progress: Progress, signal: AbortSignal) {
    this.report = progress
    let rejectAbort: ((reason?: unknown) => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = reject
    })
    aborted.catch(() => {})
    const onAbort = () => {
      void this.close()
      rejectAbort?.(new Error('cancelled'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      signal.throwIfAborted()
      if (!this.worker) {
        const creating = this.makeWorker(this.lang, (p) => this.report(p))
        creating.catch(() => {})
        this.pending = creating
        const created = await Promise.race([creating, aborted])
        if (this.pending === creating) this.pending = undefined
        if (signal.aborted) {
          await created.terminate().catch(() => {})
          throw new Error('cancelled')
        }
        this.worker = created
      }
      signal.throwIfAborted()
      const recognizing = this.worker.recognize(canvas, {}, { text: true, blocks: true })
      recognizing.catch(() => {})
      const { data } = await Promise.race([recognizing, aborted])
      signal.throwIfAborted()
      const rows: Row[] = []
      for (const block of data.blocks ?? [])
        for (const p of block.paragraphs) {
          const source = normalizeOcrParagraph(p.text)
          if (!hasWords(source)) continue
          const { x0, y0, x1, y1 } = p.bbox
          rows.push({
            source,
            lines: p.lines.flatMap((line) => {
              const { x0, y0, x1, y1 } = line.bbox
              const text = normalizeOcrLine(line.text)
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
      if (!rows.length) {
        const source = normalizeOcrParagraph(data.text)
        if (hasWords(source)) rows.push({ source })
      }
      return rows
    } catch {
      throw new Error(signal.aborted ? 'cancelled' : 'ocr')
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
  async close() {
    const worker = this.worker
    this.worker = undefined
    const pending = this.pending
    this.pending = undefined
    const tasks: Promise<unknown>[] = []
    if (worker) tasks.push(worker.terminate().catch(() => {}))
    if (pending) {
      tasks.push(
        pending
          .then((created) => (created === worker ? undefined : created.terminate()))
          .catch(() => {}),
      )
    }
    await Promise.all(tasks)
  }
}

export async function imageDocument(
  blob: Blob,
  lang: OCRLanguage,
  progress: Progress,
  signal: AbortSignal,
  makeWorker?: (lang: OCRLanguage, onProgress: Progress) => Promise<Worker>,
): Promise<DocumentModel> {
  const bitmap = await createImageBitmap(blob)
  let canvas: HTMLCanvasElement | undefined
  try {
    if (bitmap.width * bitmap.height > 48000000) throw new Error('large')
    canvas = document.createElement('canvas')
    const scale = Math.min(
      2,
      Math.max(1, 1550 / bitmap.width),
      3100 / Math.max(bitmap.width, bitmap.height),
    )
    canvas.width = Math.max(1, Math.floor(bitmap.width * scale))
    canvas.height = Math.max(1, Math.floor(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('invalid')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  } catch (e) {
    if (canvas) canvas.width = 0
    throw e
  } finally {
    bitmap.close()
  }
  const ocr = new Recognizer(lang, makeWorker)
  try {
    const rows = await ocr.read(canvas, progress, signal)
    checkRows(rows)
    const url = canvas.toDataURL('image/png')
    return {
      rows,
      pages: 1,
      image: async () => url,
      serialize: (values, mode, _lang, _signal, options?: ExportOptions) =>
        asText(options?.rows ?? rows, values, mode, options?.muted),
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
  fontFamily: OverlayFontFamily = 'sans-serif',
  fontScale = 1,
) {
  const words = labelWords(text)
  function wrap(size: number, limit = width) {
    ctx.font = `500 ${size}px ${fontFamily}`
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
  const scaledMax = fontScale === 1 ? maxSize : maxSize * fontScale
  let low = 1,
    high = Math.max(low, Math.floor(Math.min(128, scaledMax, height)))
  while (low < high) {
    const size = Math.ceil((low + high) / 2)
    if (wrap(size).length * size * 1.12 <= height) low = size
    else high = size - 1
  }
  if (fontScale < 1) low = Math.max(1, Math.floor(low * fontScale))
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
  options?: OverlayOptions,
) {
  const signal = options?.signal
  if (signal?.aborted) throw new Error('cancelled')
  const context = canvas.getContext('2d')!
  const cachedPalettes = options?.palettes
  let original: ImageData | undefined
  const getOriginal = () => {
    if (!original) original = context.getImageData(0, 0, canvas.width, canvas.height)
    return original
  }
  const style = resolveStyle(options?.style)
  const muted = options?.muted
  for (let i = 0; i < rows.length; i++) {
    if (signal?.aborted) throw new Error('cancelled')
    const row = rows[i]
    if (isRowMuted(muted, i)) continue
    const text = values[i]?.trim()
    const box = row.box
    if (!box) continue
    if (!text) {
      if (index) index.push(...(row.lines?.length ? row.lines : [{ text: row.source, box }]))
      continue
    }
    const x = box.x * canvas.width,
      y = box.y * canvas.height,
      w = box.width * canvas.width,
      h = box.height * canvas.height
    if (w < 1 || h < 1) continue
    context.save()
    const pad = style.padding === 'tight' ? 0 : style.padding === 'loose' ? (pdf ? 4 : 7) : pdf ? 1 : 3
    const palette = cachedPalettes?.[i] ?? labelPalette(getOriginal(), x, y, w, h)
    if (style.background === 'opaque') {
      context.fillStyle = style.backgroundColor ?? palette.background
      context.fillRect(x - pad, y - pad, w + 2 * pad, h + 2 * pad)
    } else if (style.background === 'translucent') {
      if (style.backgroundColor) {
        context.save()
        context.globalAlpha = style.opacity
        context.fillStyle = style.backgroundColor
        context.fillRect(x - pad, y - pad, w + 2 * pad, h + 2 * pad)
        context.restore()
      } else {
        context.fillStyle = rgba(palette.backgroundRgb, style.opacity)
        context.fillRect(x - pad, y - pad, w + 2 * pad, h + 2 * pad)
      }
    }
    context.beginPath()
    context.rect(x - pad, y - pad, w + pad * 2, h + pad * 2)
    context.clip()
    const { size, lines } = fitText(
      context,
      text,
      w,
      h,
      box.lineHeight ? box.lineHeight * canvas.height : h,
      style.fontFamily,
      style.fontScale,
    )
    context.fillStyle = style.textColor ?? palette.foreground
    context.textBaseline = 'middle'
    const rtl = /^[\s\p{P}\d]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text)
    context.direction = rtl ? 'rtl' : 'ltr'
    const align: 'start' | 'center' = style.align === 'auto' ? (pdf ? 'start' : 'center') : style.align
    context.textAlign = align
    const drawX = align === 'start' ? (rtl ? x + w : x) : x + w / 2
    const spacing = Math.min((h - size) / Math.max(1, lines.length - 1), size * 1.45)
    if (style.background === 'halo') {
      context.lineJoin = 'round'
      context.lineWidth = Math.max(2, size * 0.22)
      context.strokeStyle = style.backgroundColor
        ? style.backgroundColor
        : rgba(palette.backgroundRgb, style.opacity)
    }
    lines.forEach((line, n) => {
      const center = y + h / 2 + (n - (lines.length - 1) / 2) * spacing
      if (style.background === 'halo') {
        if (style.backgroundColor) {
          context.save()
          context.globalAlpha = style.opacity
          context.strokeText?.(line, drawX, center, w)
          context.restore()
        } else {
          context.strokeText?.(line, drawX, center, w)
        }
      }
      context.fillText(line, drawX, center, w)
      if (index) {
        const width = Math.min(w, context.measureText(line).width)
        const left = align === 'center' ? x + (w - width) / 2 : rtl ? x + w - width : x
        index.push({
          text: line,
          box: {
            x: left / canvas.width,
            y: (center - size / 2) / canvas.height,
            width: width / canvas.width,
            height: size / canvas.height,
          },
        })
      }
    })
    context.restore()
  }
}

function boxLayoutKey(rows: Row[], width: number, height: number): string {
  let key = `${width}x${height}`
  for (let i = 0; i < rows.length; i++) {
    const b = rows[i].box
    key += b ? `|${b.x},${b.y},${b.width},${b.height}` : '|'
  }
  return key
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(new Error('cancelled'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('cancelled'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) reject(new Error('cancelled'))
        else resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(signal.aborted ? new Error('cancelled') : err)
      },
    )
  })
}

async function decodeImageSource(src: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  if (signal?.aborted) throw new Error('cancelled')
  const image = new Image()
  image.src = src
  await raceAbort(image.decode(), signal)
  if (signal?.aborted) throw new Error('cancelled')
  return image
}

/** Caches the decoded source image and per-box palettes for a single page so
 * repeated style or text updates skip image decoding and full-canvas getImageData. */
export class OverlayCache {
  private src = ''
  private image: HTMLImageElement | null = null
  private pending: Promise<HTMLImageElement> | null = null
  private paletteKey = ''
  private palettes: Array<LabelPalette | undefined> | null = null

  async getImage(src: string, signal?: AbortSignal): Promise<HTMLImageElement> {
    if (signal?.aborted) throw new Error('cancelled')
    if (this.src !== src) {
      this.clear()
      this.src = src
    }
    if (this.image) return this.image
    if (!this.pending) {
      const image = new Image()
      image.src = src
      const decoding = image.decode().then(() => image)
      decoding.catch(() => {})
      this.pending = decoding
      decoding.then(
        (decoded) => {
          if (this.pending === decoding && this.src === src) {
            this.image = decoded
            this.pending = null
          }
        },
        () => {
          if (this.pending === decoding) this.pending = null
        },
      )
    }
    const decoded = await raceAbort(this.pending, signal)
    if (signal?.aborted) throw new Error('cancelled')
    return decoded
  }

  getPalettes(
    image: HTMLImageElement,
    rows: Row[],
    signal?: AbortSignal,
  ): Array<LabelPalette | undefined> {
    if (signal?.aborted) throw new Error('cancelled')
    const width = image.width
    const height = image.height
    const key = boxLayoutKey(rows, width, height)
    if (this.paletteKey === key && this.palettes) return this.palettes
    const scratch = document.createElement('canvas')
    try {
      scratch.width = width
      scratch.height = height
      const context = scratch.getContext('2d')
      if (!context) throw new Error('invalid')
      context.drawImage(image, 0, 0)
      if (signal?.aborted) throw new Error('cancelled')
      const original = context.getImageData(0, 0, width, height)
      const palettes: Array<LabelPalette | undefined> = new Array(rows.length)
      for (let i = 0; i < rows.length; i++) {
        if (signal?.aborted) throw new Error('cancelled')
        const box = rows[i].box
        if (!box) continue
        const x = box.x * width,
          y = box.y * height,
          w = box.width * width,
          h = box.height * height
        if (w < 1 || h < 1) continue
        palettes[i] = labelPalette(original, x, y, w, h)
      }
      this.paletteKey = key
      this.palettes = palettes
      return palettes
    } finally {
      scratch.width = 0
    }
  }

  clear() {
    this.src = ''
    this.image = null
    this.pending = null
    this.paletteKey = ''
    this.palettes = null
  }
}

export function createOverlayCache() {
  return new OverlayCache()
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  type = 'image/png',
  signal?: AbortSignal,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('cancelled'))
      return
    }
    const onAbort = () => reject(new Error('cancelled'))
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      canvas.toBlob((blob) => {
        signal?.removeEventListener('abort', onAbort)
        if (signal?.aborted) {
          reject(new Error('cancelled'))
          return
        }
        if (blob) resolve(blob)
        else reject(new Error('invalid'))
      }, type)
    } catch (err) {
      signal?.removeEventListener('abort', onAbort)
      reject(err)
    }
  })
}

export async function renderOverlayToCanvas(
  canvas: HTMLCanvasElement,
  src: string,
  rows: Row[],
  values: string[],
  pdf = false,
  options?: OverlayOptions,
  cache?: OverlayCache,
) {
  const signal = options?.signal
  if (signal?.aborted) throw new Error('cancelled')
  const image = cache ? await cache.getImage(src, signal) : await decodeImageSource(src, signal)
  if (signal?.aborted) throw new Error('cancelled')
  const palettes = options?.palettes ?? (cache ? cache.getPalettes(image, rows, signal) : undefined)
  if (signal?.aborted) throw new Error('cancelled')
  if (canvas.width !== image.width) canvas.width = image.width
  if (canvas.height !== image.height) canvas.height = image.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('invalid')
  context.drawImage(image, 0, 0)
  drawLabels(canvas, rows, values, pdf, undefined, palettes ? { ...options, palettes } : options)
}

export async function overlayBlob(
  src: string,
  rows: Row[],
  values: string[],
  pdf = false,
  options?: OverlayOptions,
  cache?: OverlayCache,
): Promise<Blob> {
  const signal = options?.signal
  if (signal?.aborted) throw new Error('cancelled')
  const canvas = document.createElement('canvas')
  try {
    await renderOverlayToCanvas(canvas, src, rows, values, pdf, options, cache)
    if (signal?.aborted) throw new Error('cancelled')
    return await canvasToBlob(canvas, 'image/png', signal)
  } finally {
    canvas.width = 0
  }
}

export async function overlayImage(
  src: string,
  rows: Row[],
  values: string[],
  pdf = false,
  options?: OverlayOptions,
) {
  const signal = options?.signal
  if (signal?.aborted) throw new Error('cancelled')
  const image = await decodeImageSource(src, signal)
  if (signal?.aborted) throw new Error('cancelled')
  const canvas = document.createElement('canvas')
  try {
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('invalid')
    context.drawImage(image, 0, 0)
    drawLabels(canvas, rows, values, pdf, undefined, options)
    if (signal?.aborted) throw new Error('cancelled')
    return canvas.toDataURL('image/png')
  } finally {
    canvas.width = 0
  }
}
