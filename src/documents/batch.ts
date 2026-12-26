import { engine, type Engine, type EngineId } from '../shared/catalog'
import type { Row } from './model'

export type BatchStatus = 'queued' | 'parsing' | 'ready' | 'translating' | 'done' | 'error'

export interface BatchItem {
  id: string
  file: File
  name: string
  ext: string
  size: number
  heavy: boolean
  status: BatchStatus
  rows?: Row[]
  segmentCount: number
  charCount: number
  tokenCount: number
  translations: string[]
  errors: Record<number, string>
  error?: string
  dirty: boolean
}

const HEAVY_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'bmp'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp'])
const LLM_KINDS = new Set<Engine['kind']>(['chat', 'gemini', 'claude', 'qwen-mt'])
const CJK_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/gu

let seq = 1

export function nextBatchId(): string {
  return `batch-${Date.now().toString(36)}-${seq++}`
}

export function fileExt(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

export function isHeavyExt(ext: string): boolean {
  return HEAVY_EXTS.has(ext.toLowerCase())
}

export function isImageExt(ext: string): boolean {
  return IMAGE_EXTS.has(ext.toLowerCase())
}

export function isLlmKind(kind: Engine['kind']): boolean {
  return LLM_KINDS.has(kind)
}

export function isLlmProvider(id: EngineId): boolean {
  return isLlmKind(engine(id).kind)
}

export function isMeteredProvider(id: EngineId): boolean {
  return !engine(id).free
}

export function countChars(rows: readonly Row[]): number {
  let total = 0
  for (let i = 0; i < rows.length; i++) total += rows[i].source.length
  return total
}

/**
 * Deterministic local token approximation for LLM providers.
 * CJK ideographs/kana/hangul average ~1 token per character; Latin and other
 * scripts average ~4 characters per token.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0
  const cjkMatches = text.match(CJK_RE)
  const cjk = cjkMatches ? cjkMatches.length : 0
  const other = text.length - cjk
  return Math.max(1, Math.ceil(cjk + other / 4))
}

export function estimateTokens(rows: readonly Row[]): number {
  let total = 0
  for (let i = 0; i < rows.length; i++) total += estimateTextTokens(rows[i].source)
  return total
}

export function createBatchItem(file: File): BatchItem {
  const ext = fileExt(file.name)
  return {
    id: nextBatchId(),
    file,
    name: file.name,
    ext,
    size: file.size,
    heavy: isHeavyExt(ext),
    status: 'queued',
    segmentCount: 0,
    charCount: 0,
    tokenCount: 0,
    translations: [],
    errors: {},
    dirty: false,
  }
}

export function enqueueFiles(items: readonly BatchItem[], files: Iterable<File>): BatchItem[] {
  const added: BatchItem[] = []
  for (const file of files) added.push(createBatchItem(file))
  return added.length ? [...items, ...added] : [...items]
}

export function removeQueueItem(items: readonly BatchItem[], id: string): BatchItem[] {
  return items.filter((item) => item.id !== id)
}

export function moveQueueItem(items: readonly BatchItem[], id: string, delta: -1 | 1): BatchItem[] {
  const index = items.findIndex((item) => item.id === id)
  if (index < 0) return [...items]
  const target = index + delta
  if (target < 0 || target >= items.length) return [...items]
  const copy = items.slice()
  const [moved] = copy.splice(index, 1)
  copy.splice(target, 0, moved)
  return copy
}

export function updateQueueItem(
  items: readonly BatchItem[],
  id: string,
  updater: (item: BatchItem) => BatchItem,
): BatchItem[] {
  let changed = false
  const next = items.map((item) => {
    if (item.id !== id) return item
    changed = true
    return updater(item)
  })
  return changed ? next : [...items]
}

export function completedSegments(item: Pick<BatchItem, 'translations'>): number {
  let count = 0
  for (let i = 0; i < item.translations.length; i++) {
    if (item.translations[i]) count++
  }
  return count
}

export function completedChars(item: Pick<BatchItem, 'rows' | 'translations'>): number {
  if (!item.rows) return 0
  let chars = 0
  for (let i = 0; i < item.rows.length; i++) {
    if (item.translations[i]) chars += item.rows[i].source.length
  }
  return chars
}

export function itemHasWork(item: Pick<BatchItem, 'translations' | 'dirty'>): boolean {
  return item.dirty || completedSegments(item) > 0
}

export function isItemPending(item: Pick<BatchItem, 'status'>): boolean {
  return item.status === 'queued' || item.status === 'ready' || item.status === 'error'
}

export interface WorkloadSummary {
  fileCount: number
  parsedFiles: number
  pendingParseFiles: number
  doneFiles: number
  errorFiles: number
  totalSegments: number
  doneSegments: number
  totalChars: number
  doneChars: number
  remainingChars: number
  totalTokens: number
  remainingTokens: number
  isLlm: boolean
  metered: boolean
  unit: 'tokens' | 'chars'
  estimatedCost: number | null
}

/**
 * Computes exact source character counts, approximate LLM token counts, and
 * estimated cost strictly from a user-entered unit rate (per 1M chars or 1M tokens).
 */
export function summarizeQueue(
  items: readonly BatchItem[],
  providerId: EngineId,
  unitRatePerMillion?: number,
): WorkloadSummary {
  const isLlm = isLlmProvider(providerId)
  const metered = isMeteredProvider(providerId)
  let parsedFiles = 0
  let pendingParseFiles = 0
  let doneFiles = 0
  let errorFiles = 0
  let totalSegments = 0
  let doneSegments = 0
  let totalChars = 0
  let doneChars = 0
  let totalTokens = 0
  let doneTokens = 0

  for (const item of items) {
    if (item.status === 'done') doneFiles++
    else if (item.status === 'error') errorFiles++
    if (item.segmentCount > 0 || item.rows) {
      parsedFiles++
      totalSegments += item.segmentCount
      totalChars += item.charCount
      totalTokens += item.tokenCount
      const itemDone = completedSegments(item)
      doneSegments += itemDone
      if (item.rows) {
        for (let i = 0; i < item.rows.length; i++) {
          if (item.translations[i]) {
            doneChars += item.rows[i].source.length
            doneTokens += estimateTextTokens(item.rows[i].source)
          }
        }
      } else if (item.segmentCount > 0 && itemDone > 0) {
        const ratio = Math.min(1, itemDone / item.segmentCount)
        doneChars += Math.round(item.charCount * ratio)
        doneTokens += Math.round(item.tokenCount * ratio)
      }
    } else if (item.status === 'queued' || item.status === 'parsing') {
      pendingParseFiles++
    }
  }

  const remainingChars = Math.max(0, totalChars - doneChars)
  const remainingTokens = Math.max(0, totalTokens - doneTokens)
  const unit: 'tokens' | 'chars' = isLlm ? 'tokens' : 'chars'
  const billableUnits = isLlm ? totalTokens : totalChars
  const validRate =
    metered &&
    typeof unitRatePerMillion === 'number' &&
    Number.isFinite(unitRatePerMillion) &&
    unitRatePerMillion > 0
  const estimatedCost = validRate ? (billableUnits / 1_000_000) * unitRatePerMillion : null

  return {
    fileCount: items.length,
    parsedFiles,
    pendingParseFiles,
    doneFiles,
    errorFiles,
    totalSegments,
    doneSegments,
    totalChars,
    doneChars,
    remainingChars,
    totalTokens,
    remainingTokens,
    isLlm,
    metered,
    unit,
    estimatedCost,
  }
}

export function formatCost(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '$0.00'
  if (amount < 0.01) return `$${amount.toFixed(4)}`
  return `$${amount.toFixed(2)}`
}

export function parseRateInput(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) && value > 0 ? value : undefined
}

export class ThroughputTracker {
  private startedAt = 0
  private samples: Array<{ at: number; chars: number }> = []
  private totalChars = 0

  constructor(private readonly windowMs = 30_000) {}

  start(now = Date.now()): void {
    this.startedAt = now
    this.samples = []
    this.totalChars = 0
  }

  record(chars: number, now = Date.now()): void {
    if (!this.startedAt) this.startedAt = now
    if (chars <= 0) return
    this.totalChars += chars
    this.samples.push({ at: now, chars })
    this.prune(now)
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs
    while (this.samples.length > 1 && this.samples[0].at < cutoff) {
      this.samples.shift()
    }
  }

  elapsedMs(now = Date.now()): number {
    return this.startedAt ? Math.max(0, now - this.startedAt) : 0
  }

  charsPerSecond(now = Date.now()): number {
    if (!this.startedAt || this.totalChars <= 0) return 0
    this.prune(now)
    const elapsedSec = Math.max(0.25, (now - this.startedAt) / 1000)
    if (this.samples.length >= 2) {
      const spanSec = (now - this.samples[0].at) / 1000
      if (spanSec >= 0.5) {
        let windowChars = 0
        for (let i = 0; i < this.samples.length; i++) windowChars += this.samples[i].chars
        return windowChars / spanSec
      }
    }
    return this.totalChars / elapsedSec
  }

  etaSeconds(remainingChars: number, now = Date.now()): number | null {
    if (remainingChars <= 0) return 0
    const rate = this.charsPerSecond(now)
    if (rate <= 0) return null
    return remainingChars / rate
  }
}

export function formatEta(seconds: number | null, locale: 'zh' | 'en'): string {
  if (seconds === null || !Number.isFinite(seconds)) return locale === 'zh' ? '计算中…' : 'Estimating…'
  if (seconds <= 0) return locale === 'zh' ? '0 秒' : '0s'
  if (seconds < 1) return locale === 'zh' ? '< 1 秒' : '< 1s'
  const rounded = Math.ceil(seconds)
  const h = Math.floor(rounded / 3600)
  const m = Math.floor((rounded % 3600) / 60)
  const s = rounded % 60
  if (h > 0) return locale === 'zh' ? `${h} 小时 ${m} 分` : `${h}h ${m}m`
  if (m > 0) return locale === 'zh' ? `${m} 分 ${s} 秒` : `${m}m ${s}s`
  return locale === 'zh' ? `${s} 秒` : `${s}s`
}

export function formatCount(n: number): string {
  return n.toLocaleString('en-US')
}
