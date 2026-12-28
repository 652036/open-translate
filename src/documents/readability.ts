export const MAX_SUBTITLE_CPS = 20
export const MAX_SUBTITLE_LINE_CHARS = 42

export type SubtitleReadability = {
  durationSec: number
  cps: number
  maxLineLength: number
  overCps: boolean
  overLine: boolean
  hasWarning: boolean
}

const TIMESTAMP_PART = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/

function parseTimestampMs(raw: string): number | null {
  const match = TIMESTAMP_PART.exec(raw.trim())
  if (!match) return null
  const hours = match[1] ? Number(match[1]) : 0
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  const ms = Number(match[4].padEnd(3, '0'))
  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds) ||
    !Number.isFinite(ms)
  )
    return null
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + ms
}

export function parseCueDurationSec(label?: string): number | null {
  if (!label) return null
  const arrow = label.indexOf('→')
  if (arrow < 0) return null
  const startMs = parseTimestampMs(label.slice(0, arrow))
  const endMs = parseTimestampMs(label.slice(arrow + 1))
  if (startMs === null || endMs === null) return null
  const diff = endMs - startMs
  if (diff <= 0) return null
  return diff / 1000
}

export function subtitleReadability(
  label: string | undefined,
  text: string,
): SubtitleReadability | null {
  const durationSec = parseCueDurationSec(label)
  if (durationSec === null) return null
  const lines = text
    .split(/\r?\n|\\N/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const maxLineLength = lines.reduce((max, line) => Math.max(max, [...line].length), 0)
  const charCount = lines.reduce((sum, line) => sum + [...line].length, 0)
  const cps = charCount / durationSec
  const overCps = cps > MAX_SUBTITLE_CPS
  const overLine = maxLineLength > MAX_SUBTITLE_LINE_CHARS
  return {
    durationSec,
    cps,
    maxLineLength,
    overCps,
    overLine,
    hasWarning: overCps || overLine,
  }
}
