import type { Bookmark } from './settings'

export type ReviewGrade = 'again' | 'hard' | 'good' | 'easy'

export type Sm2State = {
  reps: number
  interval: number
  ease: number
  due: number
  lapses: number
}

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const AGAIN_STEP_MS = 10 * MINUTE_MS
const DEFAULT_EASE = 2.5
const MIN_EASE = 1.3
const MAX_INTERVAL_DAYS = 36500

function roundEase(value: number) {
  return Math.round(Math.max(MIN_EASE, value) * 100) / 100
}

export function sm2(
  card: Pick<Bookmark, 'reps' | 'interval' | 'ease' | 'lapses'>,
  grade: ReviewGrade,
  now = Date.now(),
): Sm2State {
  const prevReps = typeof card.reps === 'number' && card.reps >= 0 ? Math.floor(card.reps) : 0
  const prevInterval = typeof card.interval === 'number' && card.interval >= 0 ? card.interval : 0
  const prevEase =
    typeof card.ease === 'number' && Number.isFinite(card.ease) && card.ease >= MIN_EASE
      ? card.ease
      : DEFAULT_EASE
  const prevLapses = typeof card.lapses === 'number' && card.lapses >= 0 ? Math.floor(card.lapses) : 0

  if (grade === 'again') {
    return {
      reps: 0,
      interval: 0,
      ease: roundEase(prevEase - 0.2),
      due: now + AGAIN_STEP_MS,
      lapses: prevLapses + 1,
    }
  }

  let interval: number
  let ease = prevEase
  if (grade === 'hard') {
    ease = roundEase(prevEase - 0.15)
    interval = prevReps === 0 ? 1 : Math.max(prevInterval + 1, Math.round(prevInterval * 1.2))
  } else if (grade === 'good') {
    if (prevReps === 0) interval = 1
    else if (prevReps === 1) interval = 6
    else interval = Math.max(prevInterval + 1, Math.round(prevInterval * prevEase))
  } else {
    ease = roundEase(prevEase + 0.15)
    if (prevReps === 0) interval = 4
    else if (prevReps === 1) interval = Math.max(7, Math.round(6 * 1.3))
    else interval = Math.max(prevInterval + 2, Math.round(prevInterval * prevEase * 1.3))
  }

  interval = Math.min(MAX_INTERVAL_DAYS, interval)
  return {
    reps: prevReps + 1,
    interval,
    ease,
    due: now + interval * DAY_MS,
    lapses: prevLapses,
  }
}

export function isDue(card: Pick<Bookmark, 'due'>, now = Date.now()): boolean {
  return typeof card.due !== 'number' || !Number.isFinite(card.due) || card.due <= now
}

export function buildReviewQueue(items: readonly Bookmark[], now = Date.now()): Bookmark[] {
  const byDue = (a: Bookmark, b: Bookmark) => {
    const da = typeof a.due === 'number' && Number.isFinite(a.due) ? a.due : 0
    const db = typeof b.due === 'number' && Number.isFinite(b.due) ? b.due : 0
    return da - db || a.created - b.created
  }
  const dueItems = items.filter((item) => isDue(item, now)).sort(byDue)
  if (dueItems.length) return dueItems
  return [...items].sort(byDue)
}

export function formatInterval(days: number, locale: 'zh' | 'en'): string {
  if (days <= 0) return locale === 'zh' ? '10 分钟' : '10m'
  if (days === 1) return locale === 'zh' ? '1 天' : '1d'
  if (days < 30) return locale === 'zh' ? `${days} 天` : `${days}d`
  if (days < 365) {
    const months = Math.round((days / 30) * 10) / 10
    return locale === 'zh' ? `${months} 个月` : `${months}mo`
  }
  const years = Math.round((days / 365) * 10) / 10
  return locale === 'zh' ? `${years} 年` : `${years}y`
}

export function safeHttpUrl(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    return url.href
  } catch {
    return undefined
  }
}

export function formatBookmarksCSV(items: readonly Bookmark[]): string {
  const cell = (value: string) =>
    '"' + (/^\s*[=+\-@]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"'
  const header = 'Original,Translation,From,To,Date,Context,Source URL,Tags,Next Review Date'
  const rows = items.map((i) =>
    [
      i.original,
      i.translation,
      i.source,
      i.target,
      new Date(i.created).toISOString(),
      i.context ?? '',
      i.url ?? '',
      (i.tags ?? []).join('; '),
      typeof i.due === 'number' && Number.isFinite(i.due) ? new Date(i.due).toISOString() : '',
    ]
      .map(cell)
      .join(','),
  )
  return '\ufeff' + header + '\r\n' + rows.join('\r\n')
}
