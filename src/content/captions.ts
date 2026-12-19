import type { Rule, Settings } from '../shared/settings'
import { cancel, newGroup, translate } from '../shared/messages'
import { validSelector } from './segments'
import { compact, hasWords } from '../shared/text'
import { twitter } from './twitter'
import { placeCaption, visibleRect, type ControlRect } from './media'
import { isTargetText } from '../shared/languages'

const players = [
  '.ytp-caption-segment',
  '.player-timedtext-text-container',
  '.vjs-text-track-display .vjs-text-track-cue',
  '.bpx-player-subtitle-panel-text',
  '.bilibili-player-video-subtitle-panel-text',
  '.dplayer-subtitle',
  '.plyr__captions .plyr__caption',
  '[data-purpose="captions-cue-text"]',
]
const meetings: Record<string, string> = {
  'meet.google.com': '.iOzk7,.ygicle',
  'teams.microsoft.com': '[data-tid="closed-caption-text"]',
  'teams.live.com': '[data-tid="closed-caption-text"]',
  'app.zoom.us': '.live-transcription-subtitle__item,.closed-caption-subtitle__item',
}
function activeText(video: HTMLVideoElement) {
  for (const track of Array.from(video.textTracks)) {
    if (track.mode !== 'showing' || !['captions', 'subtitles'].includes(track.kind)) continue
    const cues = Array.from(track.activeCues ?? []) as VTTCue[]
    const text = compact(cues.map((cue) => cue.text?.replace(/<[^>]*>/g, '') || '').join(' '))
    if (text) return { text, hint: track.language, track }
  }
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
const xCaptions =
  ':is([data-testid=videoPlayer],[data-testid=videoComponent]) :is([data-testid=videoCaptions],[data-testid=videoCaption],[data-testid=videoSubtitle],[data-testid=videoSubtitles])'
type Cue = { text: string; hint?: string; rect: DOMRect; video?: HTMLVideoElement; track?: TextTrack }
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
function currentCue(rule?: Rule): Cue | undefined {
  const skip = rule?.exclude
  const selectorOverride = rule?.captionSelector
  if ((skip && !validSelector(skip)) || (selectorOverride && !validSelector(selectorOverride))) return
  const videos = Array.from(document.querySelectorAll('video')).filter(
    (video) => visibleRect(video) && (!skip || !video.closest(skip)),
  )
  const playing = videos.filter((v) => !v.paused && !v.ended)
  const audible = playing.filter((v) => !v.muted && v.volume > 0)
  const selected = (audible.length ? audible : playing.length ? playing : videos).filter(
    (v) => !v.seeking,
  )
  if (!selectorOverride) {
    for (const video of selected) {
      const cue = activeText(video)
      if (cue) return { ...cue, video, rect: video.getBoundingClientRect() }
    }
  }
  const meeting = meetings[location.hostname]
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
    const lines: string[] = []
    for (const el of meeting === selector ? parts.slice(-1) : parts) {
      if (meeting !== selector && el.parentElement?.closest(selector)) continue
      const owner = ownerOf(el)
      if (owner === null || (owner && !selected.includes(owner))) continue
      if (
        !owner &&
        ((twitter && !selectorOverride) ||
          (videos.length > 1 && !selectorOverride && meeting !== selector))
      )
        continue
      if (lines.length && owner !== video) continue
      const line = captionText(el, skip)
      if (!line.trim()) continue
      video = owner
      lines.push(line)
    }
    const text = compact(lines.join(' '))
    if (text)
      return {
        text,
        video,
        rect: video?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight),
      }
  }
}

/** Read only active, already visible captions. Never request a video, audio stream or transcript. */
export class Captions {
  private group = newGroup()
  private timer = 0
  private host = document.createElement('div')
  private line = document.createElement('div')
  private source = ''
  private revision = 0
  private changed = 0
  private submitted = false
  private lastError = 0
  private focus?: {
    video: HTMLVideoElement
    track?: TextTrack
    src: string
    page: string
    time: number
    last: number
    text: string
  }
  private seeking = (event: Event) => {
    if (event.target === this.focus?.video) {
      this.focus = undefined
      this.clear()
    }
  }
  rule?: Rule
  constructor(
    public settings: Settings,
    private error: (err: unknown) => void,
    private control: ControlRect,
  ) {
    this.host.dataset.openTranslate = 'captions'
    this.host.translate = false
    this.host.style.cssText =
      'all:initial!important;position:fixed!important;pointer-events:none!important;z-index:2147483645!important;text-align:center!important;text-wrap:balance!important;transform:translate(-50%,-100%)!important'
    this.line.dir = 'auto'
    this.line.style.cssText =
      'display:inline;box-decoration-break:clone;background:#091b18e6;border-radius:5px;color:#fff;font:550 21px/1.6 system-ui,sans-serif;padding:.08em .36em;white-space:pre-wrap;overflow-wrap:anywhere;text-shadow:0 1px 1px #000'
    this.host.attachShadow({ mode: 'open' }).append(this.line)
  }
  get enabled() {
    return !!this.timer
  }
  toggle(enabled: boolean) {
    if (enabled === this.enabled) return
    if (enabled) {
      this.group = newGroup()
      document.addEventListener('seeking', this.seeking, true)
      this.timer = window.setInterval(() => this.update(), 170)
      this.update()
    } else {
      clearInterval(this.timer)
      this.timer = 0
      document.removeEventListener('seeking', this.seeking, true)
      this.focus = undefined
      this.clear()
    }
  }
  private clear() {
    if (this.submitted && !this.line.textContent) {
      cancel(this.group)
      this.group = newGroup()
    }
    this.revision++
    this.source = ''
    this.submitted = false
    this.changed = performance.now()
    this.line.textContent = ''
    this.host.remove()
  }
  private update() {
    const cue = document.hidden ? undefined : currentCue(this.rule)
    const video = cue?.video
    const now = performance.now()
    const focus = this.focus
    const same = !!(
      video &&
      focus &&
      focus.video === video &&
      focus.track === cue?.track &&
      focus.page === location.pathname &&
      focus.src === video.currentSrc &&
      Math.abs(focus.time - video.currentTime) < 8
    )
    if (
      document.hidden ||
      (focus && !focus.video.isConnected) ||
      (cue && !same) ||
      (focus && now - focus.last > 8000)
    )
      this.focus = undefined
    if (this.source !== (cue?.text ?? '') || (cue && (!!focus || !!video) && !same)) {
      this.clear()
      this.source = cue?.text ?? ''
    }
    if (!cue || cue.text.length > 1200 || !hasWords(cue.text)) return
    const { rect, text, hint } = cue
    const s = this.settings
    if (s.skipTarget && isTargetText(text, s.target, hint)) return
    if (video) {
      this.focus ??= {
        video,
        track: cue.track,
        src: video.currentSrc,
        page: location.pathname,
        time: video.currentTime,
        last: now,
        text: '',
      }
      this.focus.time = video.currentTime
      this.focus.last = now
    }
    const parent = document.fullscreenElement ?? document.documentElement
    if (this.line.textContent && this.host.parentElement !== parent) parent.append(this.host)
    placeCaption(this.host, this.line, rect, s.captionScale, this.control, 'captions')
    if (this.submitted || performance.now() - this.changed < 130) return
    this.submitted = true
    const rev = this.revision
    const localContext = this.focus?.text
    if (this.focus) this.focus.text = text.slice(-240)
    translate(s, text, this.group, { hint, localContext })
      .then((result) => {
        if (rev !== this.revision || !this.enabled || document.hidden) return
        const live = currentCue(this.rule)
        if (!live || live.video !== video || live.track !== cue.track || live.text !== text) return
        this.line.textContent = result
        this.line.lang = s.target
        parent.append(this.host)
      })
      .catch((err) => {
        if (rev === this.revision && Date.now() - this.lastError > 15000) {
          this.error(err)
          this.lastError = Date.now()
        }
      })
  }
}
