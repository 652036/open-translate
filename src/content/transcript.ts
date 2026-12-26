export const MAX_TRANSCRIPT_ENTRIES = 2000

export type TranscriptOrigin = 'captions' | 'voice'
export type TranscriptMode = 'dual' | 'only'
export type TranscriptFormat = 'srt' | 'vtt' | 'txt'

export type TranscriptEntry = {
  id: string
  key: string
  source: string
  translation: string
  origin: TranscriptOrigin
  mediaTime?: number
  mediaEnd?: number
  wallTime: number
  media?: WeakRef<HTMLMediaElement>
}

export type TranscriptRecordInput = {
  key: string
  source: string
  translation: string
  origin: TranscriptOrigin
  media?: HTMLMediaElement
  mediaTime?: number
  mediaEnd?: number
  wallTime?: number
}

export type SerializedTranscript = {
  content: string
  mime: string
  extension: TranscriptFormat
}

export class TranscriptLog {
  private items: TranscriptEntry[] = []
  private listeners = new Set<() => void>()
  private seq = 0

  constructor(readonly limit = MAX_TRANSCRIPT_ENTRIES) {}

  get count() {
    return this.items.length
  }

  entries(): readonly TranscriptEntry[] {
    return this.items
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify() {
    for (const listener of this.listeners) listener()
  }

  record(input: TranscriptRecordInput): TranscriptEntry | undefined {
    const source = input.source.trim()
    const translation = input.translation.trim()
    if (!source && !translation) return undefined

    const mediaTime =
      typeof input.mediaTime === 'number' && Number.isFinite(input.mediaTime) && input.mediaTime >= 0
        ? input.mediaTime
        : undefined
    const mediaEnd =
      typeof input.mediaEnd === 'number' &&
      Number.isFinite(input.mediaEnd) &&
      mediaTime !== undefined &&
      input.mediaEnd > mediaTime
        ? input.mediaEnd
        : undefined

    for (let i = this.items.length - 1; i >= 0; i--) {
      const existing = this.items[i]
      if (existing.key !== input.key) continue
      const sameText = existing.source === source && existing.translation === translation
      const sameEnd = mediaEnd === undefined || existing.mediaEnd === mediaEnd
      if (sameText && sameEnd) return existing
      existing.source = source
      existing.translation = translation
      if (mediaEnd !== undefined) existing.mediaEnd = mediaEnd
      if (input.media) existing.media = new WeakRef(input.media)
      this.notify()
      return existing
    }

    const entry: TranscriptEntry = {
      id: `tr-${++this.seq}`,
      key: input.key,
      source,
      translation,
      origin: input.origin,
      mediaTime,
      mediaEnd,
      wallTime: input.wallTime ?? Date.now(),
      media: input.media ? new WeakRef(input.media) : undefined,
    }
    this.items.push(entry)
    if (this.items.length > this.limit) {
      this.items.splice(0, this.items.length - this.limit)
    }
    this.notify()
    return entry
  }

  filter(query: string): TranscriptEntry[] {
    const needle = query.trim().toLowerCase()
    if (!needle) return this.items.slice()
    return this.items.filter(
      (entry) =>
        entry.source.toLowerCase().includes(needle) || entry.translation.toLowerCase().includes(needle),
    )
  }

  clear() {
    if (!this.items.length) return
    this.items.length = 0
    this.notify()
  }
}

export function canSeekEntry(entry: TranscriptEntry): boolean {
  if (entry.mediaTime === undefined) return false
  const media = entry.media?.deref()
  return !!media && media.isConnected
}

export function seekEntry(entry: TranscriptEntry): boolean {
  if (entry.mediaTime === undefined) return false
  const media = entry.media?.deref()
  if (!media || !media.isConnected) return false
  const max = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : Infinity
  media.currentTime = Math.max(0, Math.min(entry.mediaTime, max))
  return true
}

function pad2(n: number) {
  return String(n).padStart(2, '0')
}

function pad3(n: number) {
  return String(n).padStart(3, '0')
}

function formatSubtitleTime(seconds: number, decimalSep: ',' | '.') {
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const totalMs = Math.round(clamped * 1000)
  const ms = totalMs % 1000
  const totalSeconds = Math.floor(totalMs / 1000)
  const sec = totalSeconds % 60
  const totalMinutes = Math.floor(totalSeconds / 60)
  const min = totalMinutes % 60
  const hr = Math.floor(totalMinutes / 60)
  return `${pad2(hr)}:${pad2(min)}:${pad2(sec)}${decimalSep}${pad3(ms)}`
}

export function formatSrtTimestamp(seconds: number) {
  return formatSubtitleTime(seconds, ',')
}

export function formatVttTimestamp(seconds: number) {
  return formatSubtitleTime(seconds, '.')
}

export function formatDisplayTimestamp(entry: TranscriptEntry) {
  if (entry.mediaTime !== undefined) {
    const totalSeconds = Math.max(0, Math.floor(entry.mediaTime))
    const sec = totalSeconds % 60
    const totalMinutes = Math.floor(totalSeconds / 60)
    const min = totalMinutes % 60
    const hr = Math.floor(totalMinutes / 60)
    return hr > 0 ? `${pad2(hr)}:${pad2(min)}:${pad2(sec)}` : `${pad2(min)}:${pad2(sec)}`
  }
  const date = new Date(entry.wallTime)
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

function cleanSubtitleLine(text: string) {
  return text.replace(/\r?\n/g, ' ').replace(/-->/g, '→').trim()
}

function entryLines(entry: TranscriptEntry, mode: TranscriptMode, subtitle: boolean) {
  const source = subtitle ? cleanSubtitleLine(entry.source) : entry.source.trim()
  const translation = subtitle ? cleanSubtitleLine(entry.translation) : entry.translation.trim()
  if (mode === 'only') {
    const value = translation || source
    return value ? [value] : []
  }
  if (source && translation && source !== translation) return [source, translation]
  const value = translation || source
  return value ? [value] : []
}

function resolveStartSeconds(entry: TranscriptEntry, baseWallTime: number) {
  if (entry.mediaTime !== undefined) return Math.max(0, entry.mediaTime)
  return Math.max(0, (entry.wallTime - baseWallTime) / 1000)
}

export function serializeTranscript(
  entries: readonly TranscriptEntry[],
  format: TranscriptFormat,
  mode: TranscriptMode,
): SerializedTranscript {
  if (format === 'txt') {
    const blocks: string[] = []
    for (const entry of entries) {
      const lines = entryLines(entry, mode, false)
      if (!lines.length) continue
      const ts = formatDisplayTimestamp(entry)
      if (lines.length === 1) blocks.push(`[${ts}] ${lines[0]}`)
      else blocks.push(`[${ts}] ${lines[0]}\n${lines[1]}`)
    }
    const separator = mode === 'dual' ? '\n\n' : '\n'
    return {
      content: blocks.length ? blocks.join(separator) + '\n' : '',
      mime: 'text/plain;charset=utf-8',
      extension: 'txt',
    }
  }

  const baseWallTime = entries[0]?.wallTime ?? 0
  const starts = entries.map((entry) => resolveStartSeconds(entry, baseWallTime))
  const isSrt = format === 'srt'
  const formatTime = isSrt ? formatSrtTimestamp : formatVttTimestamp
  const blocks: string[] = []
  let index = 1

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const lines = entryLines(entry, mode, true)
    if (!lines.length) continue
    const start = starts[i]
    let end: number
    if (entry.mediaEnd !== undefined && entry.mediaEnd > start) {
      end = entry.mediaEnd
    } else if (i + 1 < entries.length && starts[i + 1] > start) {
      end = Math.min(starts[i + 1], start + 5)
    } else {
      end = start + 3
    }
    if (end <= start) end = start + 1
    const cueHeader = `${formatTime(start)} --> ${formatTime(end)}`
    blocks.push(
      isSrt ? `${index++}\n${cueHeader}\n${lines.join('\n')}` : `${cueHeader}\n${lines.join('\n')}`,
    )
  }

  if (isSrt) {
    return {
      content: blocks.length ? blocks.join('\n\n') + '\n' : '',
      mime: 'application/x-subrip;charset=utf-8',
      extension: 'srt',
    }
  }
  return {
    content: blocks.length ? `WEBVTT\n\n${blocks.join('\n\n')}\n` : 'WEBVTT\n',
    mime: 'text/vtt;charset=utf-8',
    extension: 'vtt',
  }
}

export function formatClipboardText(entries: readonly TranscriptEntry[], mode: TranscriptMode) {
  return serializeTranscript(entries, 'txt', mode).content.trim()
}
