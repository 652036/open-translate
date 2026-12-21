import type { Rule, Settings } from '../shared/settings'
import { cancel, newGroup, translate } from '../shared/messages'
import { validSelector } from './segments'
import { compact } from '../shared/text'
import { twitter } from './twitter'
import { captionRow, placeCaption, visibleRect, type ControlRect } from './media'
import { CaptionBuffer, cueText, translatable } from './caption-buffer'
import { players, meetings, xCaptions } from './caption-selectors'

export function supportsPageCaptions(rule?: Rule) {
  return (
    !rule?.captionSelector &&
    !Object.hasOwn(meetings, location.hostname) &&
    !/(?:^|\.)(?:zoom\.us|teams\.cloud\.microsoft|webex\.com)$/.test(location.hostname)
  )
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
function captionText(el: HTMLElement, exclude?: string) {
  const output: string[] = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const p = node.parentElement
    if (p && visibleRect(p) && (!exclude || !p.closest(exclude))) output.push(node.textContent ?? '')
  }
  return output.join('')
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

function currentCue(rule?: Rule, linked = false): Cue | undefined {
  const skip = rule?.exclude
  const include = linked && rule?.include
  if (include && !validSelector(include)) return
  const selectorOverride = rule?.captionSelector
  if ((skip && !validSelector(skip)) || (selectorOverride && !validSelector(selectorOverride))) return
  const rawVideos = Array.from(document.querySelectorAll('video'))
  if (linked && !rawVideos.length) return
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
  const meeting = Object.hasOwn(meetings, location.hostname) ? meetings[location.hostname] : undefined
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

export type CaptionMode = 'off' | 'page' | 'manual' | 'auto'
/** Follow one player. The page action excludes meetings and custom text feeds. */
export class Captions {
  private mode: CaptionMode = 'off'
  private timer = 0
  private timerDue = 0
  private observer = new MutationObserver(() => this.scheduleCoalesced(60))
  private observed?: Element
  private boundTrack?: TextTrack
  private trackList?: TextTrackList
  private buffer = new CaptionBuffer()
  private host = document.createElement('div')
  private line = document.createElement('div')
  private source = ''
  private revision = 0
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
  private wake = (event: Event) => {
    if (!this.enabled) return
    if (document.hidden) {
      this.cancelTimer()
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
  ) {
    this.host.dataset.openTranslate = 'captions'
    this.host.translate = false
    this.host.style.cssText =
      'all:initial!important;position:fixed!important;pointer-events:none!important;z-index:2147483645!important;text-align:center!important;text-wrap:balance!important;transform:translate(-50%,-100%)!important'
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
  private clear() {
    if (this.group) cancel(this.group)
    this.group = ''
    this.revision++
    this.source = ''
    this.changed = performance.now()
    this.line.textContent = ''
    this.host.remove()
  }
  private reset() {
    this.watch()
    this.focus = undefined
    this.missingSince = 0
    this.buffer.clear()
    this.clear()
  }
  private current() {
    return document.hidden ? undefined : currentCue(this.rule, this.linked)
  }
  private position(cue: Cue) {
    placeCaption(
      this.host,
      this.line,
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
    // Events handle timed cues and DOM edits. The timer is a fallback for
    // newly mounted players, scroll, layout and sites replacing their controls.
    this.schedule(this.linked && !document.querySelector('video') ? 900 : 180)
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
    if (this.source !== (cue?.text ?? '')) {
      this.clear()
      this.source = cue?.text ?? ''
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
    if (translatable(text, s, hint)) {
      const parent = document.fullscreenElement ?? document.documentElement
      if (this.line.textContent && this.host.parentElement !== parent) parent.append(this.host)
      this.position(cue)
      if (this.focus) this.focus.last = now
      if (!this.group) {
        // Live regions may assemble a single sentence in several DOM writes.
        // Native cuechange already gives us an atomic snapshot.
        const wait = 40 - (now - this.changed)
        if (!track && wait > 0) return this.schedule(Math.ceil(wait))
        const previous = this.focus?.text ?? ''
        const preview = unit && this.buffer.take(unit, text, hint ?? '', previous)
        if (this.focus) this.focus.text = text.slice(-240)
        const group = (this.group = preview?.group ?? newGroup())
        const result =
          preview?.result ?? translate(s, text, group, { hint, localContext: previous, realtime: true })
        this.display(cue, result)
      }
    }
    if (video && track && this.mode !== 'auto' && supportsPageCaptions(this.rule)) {
      this.buffer.fill(video, track, s, this.focus?.text ?? '')
    } else this.buffer.clear()
  }
  private async display(cue: Cue, response: Promise<string>) {
    const rev = this.revision
    try {
      const result = await response
      if (rev !== this.revision || !this.enabled) return
      const live = this.current()
      if (!live || live.video !== cue.video || live.track !== cue.track || live.text !== cue.text) return
      if (
        live.video &&
        (this.focus?.src !== live.video.currentSrc || this.focus.page !== currentRoute())
      )
        return
      this.line.textContent = result
      this.line.lang = this.settings.target
      this.position(live)
      ;(document.fullscreenElement ?? document.documentElement).append(this.host)
    } catch (err) {
      if (rev === this.revision && Date.now() - this.lastError > 15000) {
        this.error(err)
        this.lastError = Date.now()
      }
    }
  }
}
