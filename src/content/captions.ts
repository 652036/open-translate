import type { Rule, Settings } from '../shared/settings'
import { cancel, newGroup, translate } from '../shared/messages'
import { validSelector } from './segments'
import { compact, hasWords } from '../shared/text'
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
    if (text) return { text, hint: track.language }
  }
}
function visibleRect(node: Element) {
  const r = node.getBoundingClientRect()
  if (
    !r.width ||
    !r.height ||
    r.top >= innerHeight ||
    r.bottom <= 0 ||
    r.left >= innerWidth ||
    r.right <= 0 ||
    !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
    node.closest(
      '[data-open-translate],[hidden],[inert],[aria-hidden=true],[translate=no],textarea,input,[contenteditable]:not([contenteditable=false])',
    ) ||
    getComputedStyle(node).visibility === 'hidden'
  )
    return
  return r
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
function currentCue(rule?: Rule) {
  const skip = rule?.exclude
  const selectorOverride = rule?.captionSelector
  if ((skip && !validSelector(skip)) || (selectorOverride && !validSelector(selectorOverride))) return
  const videos = Array.from(document.querySelectorAll('video')).filter(visibleRect)
  for (const video of videos) {
    if (selectorOverride || (skip && video.closest(skip))) continue
    const cue = activeText(video)
    if (cue) return { ...cue, rect: video.getBoundingClientRect() }
  }
  const meeting = meetings[location.hostname]
  for (const selector of selectorOverride
    ? [selectorOverride]
    : meeting
      ? [meeting, ...players]
      : players) {
    const parts = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(visibleRect)
    if (!parts.length) continue
    const text = compact(
      (meeting === selector ? parts.slice(-1) : parts).map((el) => captionText(el, skip)).join(' '),
    )
    if (!text) continue
    const video = videos.find((v) => v.parentElement?.parentElement?.contains(parts[0])) ?? videos[0]
    return {
      text,
      hint: undefined,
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
  rule?: Rule
  constructor(
    public settings: Settings,
    private error: (err: unknown) => void,
  ) {
    this.host.dataset.openTranslate = 'captions'
    this.host.translate = false
    this.host.style.cssText =
      'all:initial!important;position:fixed!important;pointer-events:none!important;z-index:2147483645!important;text-align:center!important;transform:translate(-50%,-100%)!important'
    this.line.dir = 'auto'
    this.line.style.cssText =
      'display:inline;box-decoration-break:clone;background:#091b18e6;border-radius:5px;color:#fff;font:550 21px/1.6 system-ui,sans-serif;padding:.08em .36em;white-space:pre-wrap;text-shadow:0 1px 1px #000'
    this.host.attachShadow({ mode: 'open' }).append(this.line)
  }
  get enabled() {
    return !!this.timer
  }
  toggle(enabled: boolean) {
    if (enabled === this.enabled) return
    if (enabled) {
      this.group = newGroup()
      this.timer = window.setInterval(() => this.update(), 170)
      this.update()
    } else {
      clearInterval(this.timer)
      this.timer = 0
      cancel(this.group)
      this.revision++
      this.source = ''
      this.submitted = false
      this.host.remove()
      this.line.textContent = ''
    }
  }
  private update() {
    const cue = document.hidden ? undefined : currentCue(this.rule)
    if (this.source !== (cue?.text ?? '')) {
      // Do not spend a future request on an expired cue while the queue is full.
      if (this.submitted && !this.line.textContent) {
        cancel(this.group)
        this.group = newGroup()
      }
      this.revision++
      this.source = cue?.text ?? ''
      this.submitted = false
      this.changed = performance.now()
      this.line.textContent = ''
      this.host.remove()
    }
    if (!cue || cue.text.length > 1200 || !hasWords(cue.text)) return
    const { rect, text, hint } = cue
    const s = this.settings
    if (s.skipTarget && isTargetText(text, s.target, hint)) return
    const parent = document.fullscreenElement ?? document.documentElement
    if (this.line.textContent && this.host.parentElement !== parent) parent.append(this.host)
    this.host.style.setProperty('left', rect.left + rect.width / 2 + 'px', 'important')
    this.host.style.setProperty('width', Math.min(rect.width * 0.94, 1120) + 'px', 'important')
    this.host.style.setProperty(
      'top',
      Math.min(innerHeight - 30, rect.top + rect.height * 0.78) + 'px',
      'important',
    )
    this.line.style.fontSize =
      (Math.max(14, Math.min(30, rect.width / 42)) * s.captionScale) / 100 + 'px'
    if (this.submitted || performance.now() - this.changed < 130) return
    this.submitted = true
    const rev = this.revision
    translate(s, text, this.group, { hint })
      .then((result) => {
        if (rev !== this.revision || !this.enabled) return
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
