import type { Rule, Settings } from '../shared/settings'
import { cancel, newGroup, translate } from '../shared/messages'
import { own, validSelector } from './segments'
import { compact } from '../shared/text'
import { twitter } from './twitter'
import { captionRow, CaptionAnchor, visibleRect, type ControlRect } from './media'
import { CaptionBuffer, cueText, translatable } from './caption-buffer'
import { players, meetings, xCaptions } from './caption-selectors'
import type { TranscriptLog } from './transcript'

export function supportsPageCaptions(rule?: Rule) {
  return (
    !rule?.captionSelector &&
    !Object.hasOwn(meetings, location.hostname) &&
    !/(?:^|\.)(?:zoom\.us|teams\.cloud\.microsoft|webex\.com)$/.test(location.hostname)
  )
}
export function hasCaptionSource(rule?: Rule, linked = false) {
  if (document.querySelector('video')) return true
  if (linked) return false
  if (Object.hasOwn(meetings, location.hostname)) return true
  return !!(rule?.captionSelector && validSelector(rule.captionSelector))
}
function isOwnElement(node: unknown) {
  if (!node || typeof node !== 'object') return false
  const el = node as Partial<HTMLElement>
  if (el.dataset?.openTranslate !== undefined) return true
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('data-open-translate')) return true
  if (typeof el.closest === 'function' && el.closest(own)) return true
  return false
}
function containsVideo(node: unknown) {
  if (!node || typeof node !== 'object') return false
  const el = node as Partial<HTMLElement>
  if (typeof el.tagName !== 'string') return false
  if (isOwnElement(el)) return false
  if (el.tagName.toUpperCase() === 'VIDEO') return true
  return typeof el.querySelector === 'function' && !!el.querySelector('video')
}
function hasAddedVideo(records: MutationRecord[]) {
  for (const record of records) {
    if (record.type && record.type !== 'childList') continue
    if (isOwnElement(record.target)) continue
    const added = record.addedNodes
    if (!added?.length) continue
    for (const node of Array.from(added)) {
      if (containsVideo(node)) return true
    }
  }
  return false
}
function activeText(video: HTMLVideoElement): Cue | undefined {
  let gap: Cue | undefined
  for (const track of Array.from(video.textTracks)) {
    if (track.mode !== 'showing' || !['captions', 'subtitles'].includes(track.kind)) continue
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
const captionSubtrees =
  '.ytp-caption-window-container,.caption-window,.player-timedtext,.vjs-text-track-display,.bpx-player-subtitle-panel,.bilibili-player-video-subtitle-panel,.dplayer-subtitle,.plyr__captions,[data-testid=videoCaptions],[data-testid=videoCaption],[data-testid=videoSubtitle],[data-testid=videoSubtitles]'

function currentRoute() {
  return location.pathname + location.search
}

function currentCue(rule?: Rule, linked = false, manual = false): Cue | undefined {
  const skip = rule?.exclude
  const include = linked && rule?.include
  if (include && !validSelector(include)) return
  const selectorOverride = rule?.captionSelector
  if ((skip && !validSelector(skip)) || (selectorOverride && !validSelector(selectorOverride))) return
  const rawVideos = Array.from(document.querySelectorAll('video'))
  const meeting = Object.hasOwn(meetings, location.hostname) ? meetings[location.hostname] : undefined
  if (!rawVideos.length && (linked || (!manual && !meeting && !selectorOverride))) return
  const videos = rawVideos.filter(
    (video) =>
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
  const selectors = selectorOverride
    ? [selectorOverride]
    : twitter
      ? [xCaptions, ...players]
      : meeting
        ? [meeting, ...players]
        : players
  for (const selector of selectors) {
    const parts = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(visibleRect)
    if (!parts.length) continue
    let video: HTMLVideoElement | undefined
    let container: Element | undefined
    let originalTop: number | undefined
    const lines: string[] = []
    for (const el of meeting === selector ? parts.slice(-1) : parts) {
      if (meeting !== selector && el.parentElement?.closest(selector)) continue
      if (include && !el.closest(include)) continue
      const owner = ownerOf(el)
      if (owner === null || (owner && !selected.includes(owner))) continue
      if (
        !owner &&
        (linked ||
          (twitter && !selectorOverride) ||
          (videos.length > 1 && !selectorOverride && meeting !== selector))
      )
        continue
      if (lines.length && owner !== video) continue
      const line = captionText(el, skip)
      if (!line.trim()) continue
      video = owner
      if (owner) originalTop = Math.min(originalTop ?? Infinity, el.getBoundingClientRect().top)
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
  if (gap) return gap
  const video = selected[0]
  if (video) {
    const player = video.closest(
      '[data-testid=videoPlayer],[data-testid=videoComponent],.html5-video-player,.video-js,.plyr',
    )
    return {
      text: '',
      video,
      rect: video.getBoundingClientRect(),
      container: player?.querySelector(captionSubtrees) ?? undefined,
    }
  }
}

const DISCRETE_SETTLE_MS = 40
const ROLLING_CADENCE_MS = 300
const STABILIZE_PAUSE_MS = 1200

function normalizeCaption(text: string) {
  return compact(text)
    .toLowerCase()
    .replace(/[.!?,;:…，。！？；：]+$/u, '')
    .trim()
}

function captionWords(text: string) {
  return normalizeCaption(text).match(/[\p{L}\p{N}]+/gu) ?? []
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
  if (wa.length <= 1 && wb.length <= 1 && /[^\x00-\x7f]/.test(a) && /[^\x00-\x7f]/.test(b)) {
    const minChars = Math.max(4, Math.ceil(a.length * 0.4))
    for (let k = Math.min(a.length, b.length); k >= minChars; k--) {
      if (b.startsWith(a.slice(-k))) return true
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
  private standbyObserver = new MutationObserver((records) => {
    if (hasAddedVideo(records)) this.scheduleCoalesced(0)
  })
  private standingBy = false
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
  private rolling = false
  private pendingSince = 0
  private staleTimer = 0
  private revision = 0
  private changed = 0
  private group = ''
  private lastError = 0
  private missingSince = 0
  private hinted = false
  private cueSeq = 0
  private activeCueKey = ''
  private activeMediaTime?: number
  private focus?: {
    video: HTMLVideoElement
    track?: TextTrack
    src: string
    page: string
    time: number
    last: number
    text: string
  }
  private wake = (event: Event) => {
    if (!this.enabled) return
    if (document.hidden) {
      this.cancelTimer()
      this.stopStandby()
      this.reset()
      return
    }
    if (event.target === this.focus?.video && ['seeking', 'emptied', 'loadstart'].includes(event.type))
      this.reset()
    this.schedule(0)
  }
  private events = [
    'seeking',
    'seeked',
    'playing',
    'pause',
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
    private transcript?: TranscriptLog,
    private avoid?: ControlRect,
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
    this.stopStandby()
    this.reset()
    this.cancelTimer()
    if (before !== this.enabled) {
      if (this.enabled) window.addEventListener('resize', this.wake)
      else window.removeEventListener('resize', this.wake)
      for (const event of this.events) {
        if (this.enabled) document.addEventListener(event, this.wake, true)
        else document.removeEventListener(event, this.wake, true)
      }
      this.hinted = false
    }
    if (this.enabled && !document.hidden) this.update()
  }
  private shouldStandby() {
    return (this.mode === 'auto' || this.mode === 'page') && !hasCaptionSource(this.rule, this.linked)
  }
  private enterStandby() {
    this.cancelTimer()
    this.reset()
    if (!this.standingBy && document.documentElement) {
      this.standbyObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
      })
      this.standingBy = true
    }
  }
  private stopStandby() {
    if (!this.standingBy) return
    this.standbyObserver.disconnect()
    this.standingBy = false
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
  private cancelPending() {
    if (this.group) cancel(this.group)
    this.group = ''
    this.revision++
  }
  private clear() {
    this.cancelPending()
    clearTimeout(this.staleTimer)
    this.source = ''
    this.dispatchedSource = ''
    this.rolling = false
    this.pendingSince = 0
    this.activeCueKey = ''
    this.activeMediaTime = undefined
    this.changed = performance.now()
    this.line.textContent = ''
    this.anchor.remove()
  }
  private reset() {
    this.watch()
    this.focus = undefined
    this.missingSince = 0
    this.buffer.clear()
    this.clear()
  }
  private current() {
    return document.hidden ? undefined : currentCue(this.rule, this.linked, this.mode === 'manual')
  }
  private position(cue: Cue) {
    this.anchor.place(
      cue.video,
      cue.rect,
      this.settings.captionScale,
      this.control,
      'captions',
      cue.originalTop,
      this.avoid,
    )
  }
  reposition() {
    if (!this.enabled || !this.line.textContent) return
    const cue = this.current()
    if (cue) this.position(cue)
  }
  private update() {
    if (!this.enabled) return
    if (document.hidden) {
      this.cancelTimer()
      this.stopStandby()
      this.reset()
      return
    }
    if (this.shouldStandby()) {
      this.enterStandby()
      return
    }
    this.stopStandby()
    // Events handle timed cues and DOM edits. The timer is a fallback for
    // newly mounted players, scroll, layout and sites replacing their controls.
    this.schedule(180)
    const cue = this.current()
    const video = cue?.video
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
    this.watch(cue)
    const nextText = cue?.text ?? ''
    if (this.source !== nextText) {
      if (!nextText) {
        if (!cue?.track && this.source && this.focus) this.focus.text = this.source.slice(-240)
        this.clear()
      } else if (!cue?.track && this.source && isRollingUpdate(this.source, nextText)) {
        this.source = nextText
        this.changed = now
        this.rolling = true
        if (!this.activeCueKey) this.activeCueKey = 'cap-' + ++this.cueSeq
        if (!this.pendingSince) this.pendingSince = now
      } else {
        if (!cue?.track && this.source && this.focus) this.focus.text = this.source.slice(-240)
        this.cancelPending()
        // Never show the previous timed cue over a new one. For live DOM
        // captions allow a short hand-off, bounded even on a failed request.
        clearTimeout(this.staleTimer)
        if (cue?.track) {
          this.line.textContent = ''
          this.anchor.remove()
        } else if (this.line.textContent) {
          this.staleTimer = window.setTimeout(() => {
            this.line.textContent = ''
            this.anchor.remove()
          }, 500)
        }
        this.source = nextText
        this.dispatchedSource = ''
        this.rolling = false
        this.pendingSince = 0
        this.activeCueKey = 'cap-' + ++this.cueSeq
        this.activeMediaTime =
          cue?.unit && Number.isFinite(cue.unit.startTime)
            ? cue.unit.startTime
            : cue?.video && Number.isFinite(cue.video.currentTime)
              ? cue.video.currentTime
              : undefined
        this.changed = now
      }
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
      if (this.line.textContent) this.position(cue)
      if (this.focus) this.focus.last = now
      if (
        !track &&
        this.focus &&
        !this.group &&
        this.source === this.dispatchedSource &&
        now - this.changed >= STABILIZE_PAUSE_MS
      ) {
        this.focus.text = text.slice(-240)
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
        this.dispatchedSource = text
        this.pendingSince = 0
        const cueKey = this.activeCueKey || (this.activeCueKey = 'cap-' + ++this.cueSeq)
        const mediaTime =
          cue.unit && Number.isFinite(cue.unit.startTime)
            ? cue.unit.startTime
            : (this.activeMediaTime ??
              (cue.video && Number.isFinite(cue.video.currentTime) ? cue.video.currentTime : undefined))
        const result =
          preview?.result ?? translate(s, text, group, { hint, localContext: previous, realtime: true })
        this.display(cue, group, result, cueKey, mediaTime)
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
    cueKey: string,
    mediaTime?: number,
  ) {
    const rev = this.revision
    try {
      const result = await response
      if (this.group === group) this.group = ''
      if (rev !== this.revision || !this.enabled) return
      const live = this.current()
      if (
        !live ||
        live.video !== cue.video ||
        live.track !== cue.track ||
        (!live.video && live.container !== cue.container) ||
        (live.text !== cue.text && (cue.track || !isRollingUpdate(cue.text, live.text)))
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
        live.video &&
        (this.focus?.src !== live.video.currentSrc || this.focus.page !== currentRoute())
      )
        return
      clearTimeout(this.staleTimer)
      this.line.textContent = result
      this.line.lang = this.settings.target
      this.position(live)
      const mediaEnd = cue.unit && Number.isFinite(cue.unit.endTime) ? cue.unit.endTime : undefined
      this.transcript?.record({
        key: cueKey,
        source: cue.text,
        translation: result,
        origin: 'captions',
        media: cue.video,
        mediaTime,
        mediaEnd,
      })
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
