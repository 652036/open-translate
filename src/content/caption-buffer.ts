import { cancel, newGroup } from '../shared/messages'
import { translate } from '../shared/translate'
import { isTargetText } from '../shared/languages'
import type { Settings } from '../shared/settings'
import { compact, hasWords } from '../shared/text-utils'

function fragmentText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? ''
  if (node.nodeType === 1) {
    const tag = (node as Element).tagName?.toUpperCase()
    if (tag === 'RT' || tag === 'RP') return ''
    if (tag === 'BR') return ' '
  }
  const children = node.childNodes
  if (!children?.length) return node.nodeType === 1 ? '' : (node.textContent ?? '')
  let out = ''
  for (const child of Array.from(children)) out += fragmentText(child)
  return out
}

function stripCueMarkup(text: string) {
  return text
    .replace(/<rp(?=[\s./>])[^>]*>[\s\S]*?(?:<\/rp\s*>|(?=<(?:rt|\/ruby)(?=[\s./>]))|$)/gi, '')
    .replace(/<rt(?=[\s./>])[^>]*>[\s\S]*?(?:<\/rt\s*>|(?=<(?:rt|rp|\/ruby)(?=[\s./>]))|$)/gi, '')
    .replace(/<br(?=[\s/>])[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
}

export function cueText(cue: TextTrackCue) {
  try {
    const vtt = cue as VTTCue
    if (typeof vtt.text !== 'string') return ''
    const fragment = vtt.getCueAsHTML?.()
    return compact(fragment ? fragmentText(fragment) : stripCueMarkup(vtt.text))
  } catch {
    return ''
  }
}

export function translatable(text: string, settings: Settings, hint?: string) {
  return (
    text.length <= 1200 &&
    hasWords(text) &&
    !(settings.skipTarget && settings.source === 'auto' && isTargetText(text, settings.target, hint))
  )
}

// TextTrackCueList is ordered by start time. Never copy a whole movie's cues,
// walk its history or request a transcript. Only inspect a short forward window.
export function upcoming(track: TextTrack, time: number) {
  const result: TextTrackCue[] = []
  if (track.mode !== 'showing' || !Number.isFinite(time)) return result
  let list: TextTrackCueList | null
  try {
    list = track.cues
  } catch {
    return result
  }
  if (!list?.length) return result
  let lo = 0,
    hi = list.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (list[mid].startTime <= time) lo = mid + 1
    else hi = mid
  }
  // Skip overlaps (karaoke, simultaneous speakers). The live renderer
  // translates them together and a single cue could never be a valid hit.
  let end = time
  for (const cue of Array.from(track.activeCues ?? [])) end = Math.max(end, cue.endTime)
  for (let i = lo; i < Math.min(lo + 3, list.length); i++) {
    const cue = list[i]
    if (cue.startTime > time + 10 || cue.startTime < end || cue.endTime <= cue.startTime) break
    if (i + 1 < list.length && list[i + 1].startTime < cue.endTime) break
    result.push(cue)
    end = cue.endTime
  }
  return result
}

type Preview = {
  text: string
  hint: string
  start: number
  end: number
  previous: string
  group: string
  result: Promise<string>
  settled: boolean
}

// Scoped by the caller to a single player, source, track and uninterrupted
// playback. An in-flight request can become the current line without a retry.
export class CaptionBuffer {
  private entries = new Map<TextTrackCue, Preview>()

  clear() {
    for (const entry of this.entries.values()) if (!entry.settled) cancel(entry.group)
    this.entries.clear()
  }

  take(cue: TextTrackCue, text: string, hint: string, previous: string) {
    const entry = this.entries.get(cue)
    if (!entry) return
    this.entries.delete(cue)
    if (
      entry.text === text &&
      entry.hint === hint &&
      entry.previous === previous &&
      entry.start === cue.startTime &&
      entry.end === cue.endTime
    )
      return entry
    if (!entry.settled) cancel(entry.group)
  }

  fill(video: HTMLVideoElement, track: TextTrack, settings: Settings, previous: string) {
    if (
      !settings.captionPreload ||
      video.paused ||
      video.ended ||
      video.seeking ||
      video.playbackRate <= 0 ||
      video.srcObject ||
      video.mediaKeys ||
      !Number.isFinite(video.duration) ||
      video.duration <= 0
    )
      return this.clear()
    const desired = new Set(upcoming(track, video.currentTime))
    const hint = track.language
    for (const [cue, entry] of this.entries) {
      if (
        desired.has(cue) &&
        entry.text === cueText(cue) &&
        entry.hint === hint &&
        entry.start === cue.startTime &&
        entry.end === cue.endTime
      )
        continue
      if (!entry.settled) cancel(entry.group)
      this.entries.delete(cue)
    }
    let pending = [...this.entries.values()].filter((e) => !e.settled).length
    for (const cue of desired) {
      const text = cueText(cue)
      if (!translatable(text, settings, hint)) continue
      if (!this.entries.has(cue)) {
        if (pending >= 2) break
        const group = newGroup()
        const result = translate(settings, text, group, { hint, localContext: previous })
        const entry: Preview = {
          text,
          hint,
          previous,
          group,
          result,
          start: cue.startTime,
          end: cue.endTime,
          settled: false,
        }
        this.entries.set(cue, entry)
        pending++
        // A speculative failure is only shown if this cue actually comes up.
        // Keep the rejected result to avoid repeating a potentially billed call.
        const done = () => {
          entry.settled = true
        }
        result.then(done, done)
      }
      previous = text.slice(-240)
    }
  }
}
