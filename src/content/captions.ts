import type { Rule, Settings } from '../shared/settings'
import { cancel, newGroup } from '../shared/messages'
import { translate } from '../shared/translate'
import { validSelector } from './segments'
import { compact, unspacedScript } from '../shared/text-utils'
import { twitter } from './twitter'
import { captionRow, CaptionAnchor, visibleRect, type ControlRect } from './media'
import { CaptionBuffer, cueText, translatable } from './caption-buffer'
import { players, meetingSelector, xCaptions } from './caption-selectors'

export function supportsPageCaptions(rule?: Rule) {
  return (
    !rule?.captionSelector &&
    !meetingSelector(location.hostname) &&
    !/(?:^|\.)webex\.com$/i.test(location.hostname)
  )
}
export function hasCaptionSource(rule?: Rule, linked = false) {
  if (document.querySelector('video')) return true
  if (linked) return false
  if (meetingSelector(location.hostname)) return true
  return !!(rule?.captionSelector && validSelector(rule.captionSelector))
}
function showingCaptionTrack(track: TextTrack) {
  return track.mode === 'showing' && (track.kind === 'captions' || track.kind === 'subtitles')
}
function activeText(video: HTMLVideoElement): Cue | undefined {
  let gap: Cue | undefined
  for (const track of Array.from(video.textTracks)) {
    if (!showingCaptionTrack(track)) continue
    let cues: TextTrackCue[]
    try {
      cues = Array.from(track.activeCues ?? [])
    } catch {
      // Some embedded players expose the track but withhold the cue list.
      continue
    }
    const text = compact(cues.map(cueText).join(' '))
    const current = {
      text,
      hint: track.language,
      track,
      video,
      rect: video.getBoundingClientRect(),
      unit: cues.length === 1 ? cues[0] : undefined,
    }
    if (text) return current
    gap ??= current
  }
  return gap
}
const RUBY_SKIP_TAGS = new Set(['RT', 'RP'])

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DETAILS',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'SUMMARY',
  'TABLE',
  'TBODY',
  'TD',
  'TFOOT',
  'TH',
  'THEAD',
  'TR',
  'UL',
])

const BLOCK_DISPLAY = new Set([
  'block',
  'flex',
  'flow-root',
  'grid',
  'list-item',
  'table',
  'table-caption',
  'table-footer-group',
  'table-header-group',
  'table-row',
  'table-row-group',
])

function isBlockElement(el: Element) {
  const display = getComputedStyle(el).display
  if (display) return BLOCK_DISPLAY.has(display)
  return BLOCK_TAGS.has(el.tagName.toUpperCase())
}

export function captionText(el: HTMLElement, exclude?: string) {
  const output: string[] = []
  const pushSpace = () => {
    if (output.length && !/\s$/.test(output[output.length - 1])) output.push(' ')
  }
  const walk = (node: Node, isRoot: boolean) => {
    if (node.nodeType === 3) {
      const p = node.parentElement
      if (p && visibleRect(p) && (!exclude || !p.closest(exclude))) {
        const text = node.textContent ?? ''
        if (text) output.push(text)
      }
      return
    }
    if (node.nodeType !== 1) return
    const element = node as Element
    const tag = element.tagName.toUpperCase()
    if (RUBY_SKIP_TAGS.has(tag)) return
    if (exclude && element.closest(exclude)) return
    if (tag === 'BR') {
      if (
        element.parentElement &&
        visibleRect(element.parentElement) &&
        getComputedStyle(element).display !== 'none'
      ) {
        pushSpace()
      }
      return
    }
    const block = !isRoot && isBlockElement(element)
    if (block) {
      const before = output.length
      for (const child of Array.from(element.childNodes)) walk(child, false)
      if (output.length > before) {
        if (before > 0 && !/\s$/.test(output[before - 1])) output.splice(before, 0, ' ')
        if (!/\s$/.test(output[output.length - 1])) output.push(' ')
      }
      return
    }
    for (const child of Array.from(element.childNodes)) walk(child, false)
  }
  walk(el, true)
  return compact(output.join(''))
}
type Cue = {
  text: string
  hint?: string
  rect: DOMRect
  originalTop?: number
  video?: HTMLVideoElement
  track?: TextTrack
  unit?: TextTrackCue
  container?: Element
}
function ownerOf(el: Element) {
  const scope = twitter ? el.closest('[data-testid=videoComponent], article') : null
  // Never associate a cue with the first video on the page. A caption is
  // scoped by its nearest player, including paused or off-screen players.
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const videos = p.querySelectorAll('video')
    if (videos.length) return videos.length === 1 ? videos[0] : null
    if (p === scope) return null
  }
}
const PLAYER_CONTAINERS =
  '[data-testid=videoPlayer],[data-testid=videoComponent],.html5-video-player,.video-js,.plyr,.bpx-player-container,.bilibili-player-video-wrap,.dplayer'

const captionSubtrees =
  '.ytp-caption-window-container,.caption-window,.player-timedtext,.vjs-text-track-display,.bpx-player-subtitle-panel,.bilibili-player-video-subtitle-panel,.dplayer-subtitle,.plyr__captions,[data-testid=videoCaptions],[data-testid=videoCaption],[data-testid=videoSubtitle],[data-testid=videoSubtitles]'

function currentRoute() {
  return location.pathname + location.search
}

function currentCue(
  rule?: Rule,
  linked = false,
  manual = false,
  allowPaused = false,
  observed?: Element,
): Cue | undefined {
  const skip = rule?.exclude
  const include = linked && rule?.include
  if (include && !validSelector(include)) return
  const selectorOverride = rule?.captionSelector
  if ((skip && !validSelector(skip)) || (selectorOverride && !validSelector(selectorOverride))) return
  const rawVideos = Array.from(document.querySelectorAll('video'))
  const meeting = meetingSelector(location.hostname)
  const alwaysScan = manual || !!meeting || !!selectorOverride
  if (!rawVideos.length && (linked || !alwaysScan)) return
  const allowIdle = !linked && (alwaysScan || allowPaused)
  const videos = rawVideos.filter(
    (video) =>
      (allowIdle ||
        (!video.ended &&
          (!video.paused || (linked && Array.from(video.textTracks).some(showingCaptionTrack))))) &&
      (!linked || !video.srcObject) &&
      (!include || video.closest(include)) &&
      (!skip || !video.closest(skip)) &&
      visibleRect(video),
  )
  const playing = videos.filter((v) => !v.paused && !v.ended)
  const audible = playing.filter((v) => !v.muted && v.volume > 0)
  const selected = (audible.length ? audible : playing.length ? playing : videos).filter(
    (v) => !v.seeking,
  )
  if (linked && !selected.length) return
  let gap: Cue | undefined
  if (!selectorOverride) {
    for (const video of selected) {
      const cue = activeText(video)
      if (cue?.text) return cue
      gap ??= cue
    }
  }
  // A paused linked player can expose a native track, but must not trigger a DOM scan.
  if (linked && !playing.length) return gap
  const canScanPlayers = manual || allowPaused || playing.length > 0
  const selectors = selectorOverride
    ? [selectorOverride]
    : twitter
      ? canScanPlayers
        ? [xCaptions, ...players]
        : []
      : meeting
        ? canScanPlayers
          ? [meeting, ...players]
          : [meeting]
        : canScanPlayers
          ? players
          : []
  const scopedRoots: Element[] = []
  if (observed && observed.isConnected !== false && selected.length) {
    scopedRoots.push(observed)
  }
  for (const video of selected) {
    const player = video.closest(PLAYER_CONTAINERS)
    if (player && !scopedRoots.includes(player)) scopedRoots.push(player)
  }
  const collectCue = (selector: string, roots: Array<ParentNode>): Cue | undefined => {
    const seen = new Set<HTMLElement>()
    const parts: HTMLElement[] = []
    for (const root of roots) {
      if (
        root !== document &&
        typeof (root as Element).matches === 'function' &&
        (root as Element).matches(selector)
      ) {
        const self = root as HTMLElement
        if (!seen.has(self)) {
          seen.add(self)
          if (visibleRect(self)) parts.push(self)
        }
      }
      for (const el of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
        if (seen.has(el)) continue
        seen.add(el)
        if (visibleRect(el)) parts.push(el)
      }
    }
    if (!parts.length) return
    let video: HTMLVideoElement | undefined
    let container: Element | undefined
    let originalTop: number | undefined
    const lines: string[] = []
    const pageLevel = !linked && (meeting === selector || !!selectorOverride)
    for (const el of meeting === selector ? parts.slice(-1) : parts) {
      if (meeting !== selector && el.parentElement?.closest(selector)) continue
      if (include && !el.closest(include)) continue
      const detected = ownerOf(el)
      const owner = detected === null && pageLevel ? undefined : detected
      if (owner === null || (owner && !selected.includes(owner))) continue
      if (!owner && !pageLevel && (linked || twitter || videos.length > 1)) continue
      if (lines.length && owner !== video) continue
      const line = captionText(el, skip)
      if (!line.trim()) continue
      video = owner
      originalTop = Math.min(originalTop ?? Infinity, el.getBoundingClientRect().top)
      container ??= el.parentElement && el.parentElement !== document.body ? el.parentElement : el
      lines.push(line)
    }
    const text = compact(lines.join(' '))
    if (text)
      return {
        text,
        video,
        container,
        originalTop,
        rect: video?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight),
      }
  }
  for (const selector of selectors) {
    const useScoped = selector !== meeting && selector !== selectorOverride && scopedRoots.length > 0
    if (useScoped) {
      const scoped = collectCue(selector, scopedRoots)
      if (scoped) return scoped
    }
    const found = collectCue(selector, [document])
    if (found) return found
  }
  if (gap) return gap
  const video = selected[0]
  if (video) {
    const player = video.closest(PLAYER_CONTAINERS)
    return {
      text: '',
      video,
      rect: video.getBoundingClientRect(),
      container: player?.querySelector(captionSubtrees) ?? undefined,
    }
  }
}

const ACTIVE_POLL_MS = 180
const SAFETY_POLL_MS = 1000
const DISCOVERY_FAST_CHECKS = 5
const DISCRETE_SETTLE_MS = 40
const ROLLING_CADENCE_MS = 300
const ROLLING_STALE_MS = 2000
const STABILIZE_PAUSE_MS = 1200

function normalizeCaption(text: string) {
  return compact(text)
    .toLowerCase()
    .replace(/[.!?,;:…，。！？；：]+$/u, '')
    .trim()
}

let wordSegmenter: Intl.Segmenter | undefined

function getWordSegmenter() {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') return undefined
  return (wordSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'word' }))
}

function captionWords(text: string) {
  const normalized = normalizeCaption(text)
  if (!normalized) return []
  const segmenter = getWordSegmenter()
  if (segmenter) {
    const words: string[] = []
    for (const { segment, isWordLike } of segmenter.segment(normalized)) {
      if (isWordLike) words.push(segment)
    }
    return words
  }
  return normalized.match(/[\p{L}\p{N}]+/gu) ?? []
}

function commonPrefixLength(a: string, b: string) {
  const limit = Math.min(a.length, b.length)
  let i = 0
  while (i < limit && a[i] === b[i]) i++
  return i
}

export function hasSentenceBoundary(text: string) {
  return /[.!?。！？…]["'”’)\]]*$/u.test(text.trim())
}

export function isRollingUpdate(previous: string, next: string) {
  if (!previous || !next || previous === next) return false
  const a = normalizeCaption(previous)
  const b = normalizeCaption(next)
  if (!a || !b) return false
  if (a === b) return true
  if (b.startsWith(a) && (a.length >= 2 || b[a.length] === ' ' || /[^\x00-\x7f]/.test(a))) return true
  if (a.startsWith(b) && b.length >= Math.max(2, Math.ceil(a.length * 0.6))) return true
  const prefixChars = commonPrefixLength(a, b)
  if (prefixChars >= Math.max(8, Math.floor(Math.min(a.length, b.length) * 0.6))) return true
  const wa = captionWords(a)
  const wb = captionWords(b)
  if (wa.length && wb.length) {
    let lead = 0
    while (lead < wa.length && lead < wb.length && wa[lead] === wb[lead]) lead++
    if (lead >= 2 && lead >= Math.ceil(wa.length * 0.5)) return true
    const maxOverlap = Math.min(wa.length, wb.length)
    for (let k = maxOverlap; k >= 2; k--) {
      let match = true
      for (let i = 0; i < k; i++) {
        if (wa[wa.length - k + i] !== wb[i]) {
          match = false
          break
        }
      }
      if (match && (k >= 3 || k >= Math.ceil(wa.length * 0.4))) return true
    }
    if (wa.length >= 3 && wb.length >= 3) {
      const counts = new Map<string, number>()
      for (const word of wa) counts.set(word, (counts.get(word) ?? 0) + 1)
      let shared = 0
      for (const word of wb) {
        const count = counts.get(word) ?? 0
        if (count > 0) {
          shared++
          counts.set(word, count - 1)
        }
      }
      if (shared >= 3 && shared / Math.min(wa.length, wb.length) >= 0.6) return true
    }
  }
  if (unspacedScript.test(a) && unspacedScript.test(b)) {
    const ca = a.replace(/[^\p{L}\p{M}\p{N}]+/gu, '')
    const cb = b.replace(/[^\p{L}\p{M}\p{N}]+/gu, '')
    const shorter = Math.min(ca.length, cb.length)
    const minChars = Math.max(4, Math.ceil(shorter * 0.4))
    for (let k = shorter; k >= minChars; k--) {
      if (cb.startsWith(ca.slice(-k))) return true
    }
  }
  return false
}

export type CaptionMode = 'off' | 'page' | 'manual' | 'auto'
/** Follow one player. The page action excludes meetings and custom text feeds. */
export class Captions {
  private mode: CaptionMode = 'off'
  private timer = 0
  private timerDue = 0
  private discoveryMisses = 0
  // Coalesce idle player churn, but process changes to an active cue immediately.
  private observer = new MutationObserver(() => this.scheduleCoalesced(this.source ? 0 : 60))
  private observed?: Element
  private boundTrack?: TextTrack
  private trackList?: TextTrackList
  private buffer = new CaptionBuffer()
  private host = document.createElement('div')
  private line = document.createElement('div')
  private anchor = new CaptionAnchor(this.host, this.line)
  private source = ''
  private dispatchedSource = ''
  private renderedSource = ''
  private rolling = false
  private pendingSince = 0
  private staleTimer = 0
  private revision = 0
  private streamEpoch = 0
  private dispatchSeq = 0
  private renderedSeq = 0
  private changed = 0
  private group = ''
  private lastError = 0
  private missingSince = 0
  private hinted = false
  private focus?: {
    video: HTMLVideoElement
    track?: TextTrack
    src: string
    page: string
    time: number
    last: number
    text: string
  }
  // A playing video can enter the viewport without another play event, particularly
  // when a feed reuses an existing player. Watch only players that are advancing.
  private standingBy = false
  private visibility?: IntersectionObserver
  private nextFallback = 0
  private playback = (event: Event) => {
    if (!this.standingBy || document.hidden) return
    const video = event.target as HTMLVideoElement | null
    if (video?.tagName !== 'VIDEO' || video.paused || video.ended) return
    if (typeof IntersectionObserver === 'undefined') {
      const now = performance.now()
      if (now >= this.nextFallback) {
        this.nextFallback = now + SAFETY_POLL_MS
        this.scheduleCoalesced(0)
      }
      return
    }
    this.visibility ??= new IntersectionObserver((entries, observer) => {
      if (!this.standingBy || observer !== this.visibility || document.hidden) return
      for (const entry of entries) {
        if (!entry.target.isConnected) observer.unobserve(entry.target)
        else if (entry.isIntersecting) this.scheduleCoalesced(0)
      }
    })
    this.visibility.observe(video)
  }
  private stopStandby() {
    this.standingBy = false
    this.visibility?.disconnect()
    this.visibility = undefined
  }
  private wake = (event: Event) => {
    if (!this.enabled) return
    if (document.hidden) {
      this.cancelTimer()
      this.reset()
      return
    }
    if (event.target === this.focus?.video && ['seeking', 'emptied', 'loadstart'].includes(event.type))
      this.reset()
    this.discoveryMisses = 0
    this.schedule(0)
  }
  private events = [
    'play',
    'playing',
    'pause',
    'ended',
    'seeking',
    'seeked',
    'emptied',
    'loadstart',
    'loadedmetadata',
    'visibilitychange',
    'fullscreenchange',
  ]
  rule?: Rule
  constructor(
    public settings: Settings,
    private error: (err: unknown) => void,
    private control: ControlRect,
    private missing: () => void,
  ) {
    this.host.dataset.openTranslate = 'captions'
    this.host.translate = false
    this.host.style.cssText =
      'all:initial!important;left:0!important;top:0!important;pointer-events:none!important;z-index:2147483645!important;text-align:center!important;text-wrap:balance!important'
    this.line.dir = 'auto'
    this.line.style.cssText =
      captionRow +
      'background:#091b18e6;border-radius:5px;color:#fff;font:550 21px/1.6 system-ui,sans-serif;padding:.08em .36em;text-shadow:0 1px 1px #000'
    this.host.attachShadow({ mode: 'open' }).append(this.line)
  }
  get enabled() {
    return this.mode !== 'off'
  }
  get linked() {
    return this.mode === 'page'
  }
  setMode(mode: CaptionMode, restart = false) {
    if (mode === this.mode && !restart) return
    const before = this.enabled
    this.mode = mode
    this.discoveryMisses = 0
    this.reset()
    this.cancelTimer()
    if (before !== this.enabled) {
      if (this.enabled) {
        window.addEventListener('resize', this.wake)
        document.addEventListener('timeupdate', this.playback, true)
      } else {
        window.removeEventListener('resize', this.wake)
        document.removeEventListener('timeupdate', this.playback, true)
      }
      for (const event of this.events) {
        if (this.enabled) document.addEventListener(event, this.wake, true)
        else document.removeEventListener(event, this.wake, true)
      }
      this.hinted = false
    }
    if (this.enabled && !document.hidden) this.update()
  }
  private alwaysActive() {
    if (this.mode === 'manual') return true
    if (this.linked) return false
    if (meetingSelector(location.hostname)) return true
    return !!(this.rule?.captionSelector && validSelector(this.rule.captionSelector))
  }
  private hasActiveOverlay() {
    return Boolean(this.line.textContent || this.group)
  }
  private enterStandby() {
    this.cancelTimer()
    if (this.standingBy) return
    this.reset()
    this.standingBy = true
  }
  private cancelTimer() {
    clearTimeout(this.timer)
    this.timer = 0
    this.timerDue = 0
  }
  private schedule(delay: number) {
    if (!this.enabled || document.hidden) {
      this.cancelTimer()
      return
    }
    this.cancelTimer()
    this.timerDue = performance.now() + delay
    this.timer = window.setTimeout(() => {
      this.timer = 0
      this.timerDue = 0
      this.update()
    }, delay)
  }
  private scheduleCoalesced(delay: number) {
    if (!this.enabled || document.hidden) return
    const now = performance.now()
    if (this.timer && this.timerDue <= now + delay) return
    this.schedule(delay)
  }
  private watch(cue?: Cue) {
    const tracks = cue?.video?.textTracks
    if (tracks !== this.trackList) {
      this.trackList?.removeEventListener?.('change', this.wake)
      this.trackList = tracks
      tracks?.addEventListener?.('change', this.wake)
    }
    if (cue?.track !== this.boundTrack) {
      this.boundTrack?.removeEventListener('cuechange', this.wake)
      this.boundTrack = cue?.track
      this.boundTrack?.addEventListener('cuechange', this.wake)
    }
    if (this.observed !== cue?.container) {
      this.observer.disconnect()
      this.observed = cue?.container
      if (this.observed)
        this.observer.observe(this.observed, {
          subtree: true,
          characterData: true,
          childList: true,
        })
    }
  }
  private clearStaleTimer() {
    clearTimeout(this.staleTimer)
    this.staleTimer = 0
  }
  private syncRollingStaleTimer(text: string, track?: TextTrack) {
    if (track || !this.line.textContent || !this.renderedSource || !text) return
    if (text === this.renderedSource || isRollingUpdate(this.renderedSource, text)) {
      this.clearStaleTimer()
      return
    }
    if (!this.staleTimer) {
      this.staleTimer = window.setTimeout(() => {
        this.staleTimer = 0
        this.renderedSource = ''
        this.line.textContent = ''
        this.anchor.remove()
      }, ROLLING_STALE_MS)
    }
  }
  private cancelPending() {
    if (this.group) cancel(this.group)
    this.group = ''
    this.revision++
    this.streamEpoch++
  }
  private clear() {
    this.cancelPending()
    this.clearStaleTimer()
    this.source = ''
    this.dispatchedSource = ''
    this.renderedSource = ''
    this.rolling = false
    this.pendingSince = 0
    this.changed = performance.now()
    this.line.textContent = ''
    this.anchor.remove()
  }
  private reset() {
    this.stopStandby()
    this.watch()
    this.focus = undefined
    this.missingSince = 0
    this.discoveryMisses = 0
    this.buffer.clear()
    this.clear()
  }
  private current() {
    return document.hidden
      ? undefined
      : currentCue(
          this.rule,
          this.linked,
          this.mode === 'manual',
          this.mode === 'manual' || this.hasActiveOverlay(),
          this.observed,
        )
  }
  private nextPollDelay(cue?: Cue) {
    if (this.boundTrack || this.observed) {
      this.discoveryMisses = 0
      return SAFETY_POLL_MS
    }
    if (cue?.text) {
      this.discoveryMisses = 0
      return ACTIVE_POLL_MS
    }
    if (this.alwaysActive()) {
      this.discoveryMisses = 0
      return ACTIVE_POLL_MS
    }
    if (cue?.video && (cue.video.paused || cue.video.ended)) {
      return SAFETY_POLL_MS
    }
    this.discoveryMisses++
    return this.discoveryMisses <= DISCOVERY_FAST_CHECKS ? ACTIVE_POLL_MS : SAFETY_POLL_MS
  }
  private position(cue: Cue) {
    this.anchor.place(
      cue.video,
      cue.rect,
      this.settings.captionScale,
      this.control,
      'captions',
      cue.originalTop,
    )
  }
  private update() {
    if (!this.enabled) return
    if (document.hidden) {
      this.cancelTimer()
      this.reset()
      return
    }
    const persistent = this.alwaysActive()
    if (!persistent && !document.querySelector('video')) {
      this.enterStandby()
      return
    }
    const cue = this.current()
    const video = cue?.video
    if (!persistent && !cue) {
      this.enterStandby()
      return
    }
    this.stopStandby()
    const now = performance.now()
    const route = currentRoute()
    const focus = this.focus
    if (
      focus &&
      (!video ||
        focus.video !== video ||
        focus.track !== cue?.track ||
        focus.page !== route ||
        focus.src !== video.currentSrc ||
        Math.abs(focus.time - video.currentTime) >= 8)
    )
      this.reset()
    const containerChanged = Boolean(this.source && this.observed && cue?.container !== this.observed)
    this.watch(cue)
    const nextText = cue?.text ?? ''
    if (this.source !== nextText || containerChanged) {
      if (!nextText) {
        if (!cue?.track && this.source && this.focus) this.focus.text = this.source.slice(-240)
        this.clear()
      } else if (
        !containerChanged &&
        !cue?.track &&
        this.source &&
        isRollingUpdate(this.source, nextText)
      ) {
        this.source = nextText
        this.changed = now
        this.rolling = true
        if (!this.pendingSince) this.pendingSince = now
      } else {
        if (!cue?.track && this.source && this.focus) this.focus.text = this.source.slice(-240)
        this.cancelPending()
        // Never show the previous timed cue over a new one. For live DOM
        // captions allow a short hand-off, bounded even on a failed request.
        this.clearStaleTimer()
        this.renderedSource = ''
        if (cue?.track) {
          this.line.textContent = ''
          this.anchor.remove()
        } else if (this.line.textContent) {
          this.staleTimer = window.setTimeout(() => {
            this.staleTimer = 0
            this.renderedSource = ''
            this.line.textContent = ''
            this.anchor.remove()
          }, 500)
        }
        this.source = nextText
        this.dispatchedSource = ''
        this.rolling = false
        this.pendingSince = 0
        this.changed = now
      }
    }
    if (this.linked && video?.paused && cue?.track) {
      // Keep cuechange subscribed across gaps, without polling a paused player.
      this.cancelTimer()
    } else if (!persistent && (!video || video.paused || video.ended) && !this.hasActiveOverlay()) {
      this.enterStandby()
      return
    } else {
      this.schedule(this.nextPollDelay(cue))
    }
    if (!cue) return
    if (video) {
      this.focus ??= {
        video,
        track: cue.track,
        src: video.currentSrc,
        page: route,
        time: video.currentTime,
        last: now,
        text: '',
      }
      this.focus.time = video.currentTime
      if (now - this.focus.last > 8000) this.focus.text = ''
      if (
        !cue.text &&
        !cue.track &&
        !video.paused &&
        !video.ended &&
        !this.hinted &&
        this.mode !== 'auto'
      ) {
        if (!this.missingSince) this.missingSince = now
        else if (now - this.missingSince > 5000) {
          this.hinted = true
          this.missing()
        }
      } else this.missingSince = 0
    }
    const { text, hint, track, unit } = cue
    const s = this.settings
    const eligible = translatable(text, s, hint)
    if (text && !eligible) {
      this.clear()
      this.source = text
    } else if (eligible) {
      this.syncRollingStaleTimer(text, track)
      if (this.line.textContent) this.position(cue)
      if (this.focus) this.focus.last = now
      if (!track && this.focus && !this.group && this.source === this.dispatchedSource) {
        const elapsed = now - this.changed
        const snapshotText = text.slice(-240)
        if (elapsed >= STABILIZE_PAUSE_MS) {
          this.focus.text = snapshotText
        } else if (this.focus.text !== snapshotText) {
          this.scheduleCoalesced(Math.ceil(STABILIZE_PAUSE_MS - elapsed))
        }
      }
      if (!this.group && text !== this.dispatchedSource) {
        // Live regions may assemble a single sentence in several DOM writes.
        // Native cuechange already gives us an atomic snapshot.
        if (!track) {
          const wait = this.rolling
            ? ROLLING_CADENCE_MS - (now - (this.pendingSince || this.changed))
            : DISCRETE_SETTLE_MS - (now - this.changed)
          if (wait > 0) return this.schedule(Math.ceil(wait))
        }
        const previous = this.focus?.text ?? ''
        const preview = unit && this.buffer.take(unit, text, hint ?? '', previous)
        if (this.focus && (track || hasSentenceBoundary(text))) this.focus.text = text.slice(-240)
        const group = (this.group = preview?.group ?? newGroup())
        const epoch = this.streamEpoch
        const seq = ++this.dispatchSeq
        this.dispatchedSource = text
        this.pendingSince = 0
        const result =
          preview?.result ?? translate(s, text, group, { hint, localContext: previous, realtime: true })
        this.display(cue, group, result, epoch, seq, route)
      }
    }
    if (video && track && this.mode !== 'auto' && supportsPageCaptions(this.rule)) {
      this.buffer.fill(video, track, s, this.focus?.text ?? '')
    } else this.buffer.clear()
  }
  private async display(
    cue: Cue,
    group: string,
    response: Promise<string>,
    epoch: number,
    seq: number,
    route: string,
  ) {
    const rev = this.revision
    try {
      const result = await response
      if (this.group === group) this.group = ''
      if (
        rev !== this.revision ||
        epoch !== this.streamEpoch ||
        seq <= this.renderedSeq ||
        !this.enabled
      )
        return
      const live = this.current()
      const sameEpochLive =
        !cue.track &&
        epoch === this.streamEpoch &&
        Boolean(live?.text) &&
        (live!.text === cue.text ||
          live!.text === this.source ||
          isRollingUpdate(this.source, live!.text))
      if (
        !live ||
        live.video !== cue.video ||
        live.track !== cue.track ||
        live.container !== cue.container ||
        (cue.track ? live.text !== cue.text : !sameEpochLive)
      ) {
        if (
          !cue.track &&
          ((this.source && this.source !== this.dispatchedSource) ||
            (live?.text && live.text !== this.dispatchedSource))
        )
          this.schedule(0)
        return
      }
      if (
        route !== currentRoute() ||
        (live.video && (this.focus?.src !== live.video.currentSrc || this.focus.page !== route))
      )
        return
      this.clearStaleTimer()
      this.renderedSeq = seq
      this.renderedSource = cue.text
      this.line.textContent = result
      this.line.lang = this.settings.target
      this.position(live)
      if (
        !cue.track &&
        ((this.source && this.source !== this.dispatchedSource) ||
          (live.text && live.text !== this.dispatchedSource))
      )
        this.schedule(0)
    } catch (err) {
      if (this.group === group) this.group = ''
      if (rev === this.revision && Date.now() - this.lastError > 15000) {
        this.error(err)
        this.lastError = Date.now()
      }
      if (
        this.enabled &&
        rev === this.revision &&
        !cue.track &&
        this.source &&
        this.source !== this.dispatchedSource
      ) {
        this.schedule(0)
      }
    }
  }
}
