import type { Rule, Settings } from '../shared/settings'
import { cancel, newGroup, translate } from '../shared/messages'
import { composedClosest, own, validSelector } from './segments'
import { compact } from '../shared/text'
import { twitter } from './twitter'
import { captionBackground, captionRow, placeCaption, visibleRect, type ControlRect } from './media'
import { CaptionBuffer, cueText, translatable } from './caption-buffer'
import { players, meetingSelector, xCaptions } from './caption-selectors'

const MAX_SHADOW_DEPTH = 6

export function queryComposedAll<T extends Element = Element>(
  selector: string,
  root: Document | ShadowRoot | Element = document,
  maxDepth = MAX_SHADOW_DEPTH,
): T[] {
  const results: T[] = []
  const visited = new Set<Document | ShadowRoot | Element>()
  const queue: Array<{ node: Document | ShadowRoot | Element; depth: number }> = [
    { node: root, depth: 0 },
  ]
  for (let i = 0; i < queue.length; i++) {
    const { node, depth } = queue[i]
    if (visited.has(node)) continue
    visited.add(node)
    if (node instanceof Element && node.matches(own)) continue
    for (const match of node.querySelectorAll<T>(selector)) {
      if (!composedClosest(match, own)) results.push(match)
    }
    if (depth >= maxDepth) continue
    if (node instanceof HTMLElement && node.shadowRoot) {
      queue.push({ node: node.shadowRoot, depth: depth + 1 })
    }
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT, {
      acceptNode(candidate) {
        return (candidate as Element).matches(own) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
      },
    })
    for (let cur = walker.nextNode(); cur; cur = walker.nextNode()) {
      const el = cur as Element
      if (el instanceof HTMLElement && el.shadowRoot) {
        queue.push({ node: el.shadowRoot, depth: depth + 1 })
      }
    }
  }
  return results
}

export function hasVideo() {
  return queryComposedAll('video').length > 0
}

export function supportsPageCaptions(rule?: Rule, hostname = location.hostname) {
  return !rule?.captionSelector && !meetingSelector(hostname)
}
function activeText(video: HTMLVideoElement, hiddenTracks?: Set<TextTrack>): Cue | undefined {
  let gap: Cue | undefined
  for (const track of Array.from(video.textTracks)) {
    const visible = track.mode === 'showing' || (track.mode === 'hidden' && !!hiddenTracks?.has(track))
    if (!visible || !['captions', 'subtitles'].includes(track.kind)) continue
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
function hasOwnZeroOpacity(p: HTMLElement, stopAt: HTMLElement) {
  for (let cur: HTMLElement | null = p; cur && cur !== stopAt; cur = cur.parentElement) {
    if (getComputedStyle(cur).opacity === '0') return true
  }
  return false
}
function captionText(el: HTMLElement, exclude?: string, ignoreRootOpacity = false) {
  const output: string[] = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const p = node.parentElement
    if (
      p &&
      visibleRect(p, ignoreRootOpacity) &&
      (!ignoreRootOpacity || !hasOwnZeroOpacity(p, el)) &&
      (!exclude || !composedClosest(p, exclude))
    )
      output.push(node.textContent ?? '')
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
  container?: Node
  elements?: HTMLElement[]
  isMeeting?: boolean
}
function ownerOf(el: Element) {
  const scope = twitter ? composedClosest(el, '[data-testid=videoComponent], article') : null
  // Never associate a cue with the first video on the page. A caption is
  // scoped by its nearest player, including paused or off-screen players.
  for (
    let p: Node | null = el.parentNode;
    p && p !== document.body && p !== document;
    p = p instanceof ShadowRoot ? p.host : p.parentNode
  ) {
    if (p instanceof Element || p instanceof ShadowRoot) {
      const videos = queryComposedAll<HTMLVideoElement>('video', p)
      if (videos.length) return videos.length === 1 ? videos[0] : null
      if (p === scope) return null
    }
  }
}
function currentCue(
  rule?: Rule,
  linked = false,
  hiddenTracks?: Set<TextTrack>,
  hiddenElements?: ReadonlyMap<HTMLElement, { opacity: string; priority: string }>,
): Cue | undefined {
  const skip = rule?.exclude
  const include = linked && rule?.include
  if (include && !validSelector(include)) return
  const selectorOverride = rule?.captionSelector
  if ((skip && !validSelector(skip)) || (selectorOverride && !validSelector(selectorOverride))) return
  const videos = queryComposedAll<HTMLVideoElement>('video').filter(
    (video) =>
      (!linked || !video.srcObject) &&
      (!include || composedClosest(video, include)) &&
      visibleRect(video) &&
      (!skip || !composedClosest(video, skip)),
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
      const cue = activeText(video, hiddenTracks)
      if (cue?.text) return cue
      gap ??= cue
    }
  }
  const meeting = meetingSelector(location.hostname)
  const selectors = selectorOverride
    ? [selectorOverride]
    : twitter
      ? [xCaptions, ...players]
      : meeting
        ? [meeting, ...players]
        : players
  for (const selector of selectors) {
    const parts = queryComposedAll<HTMLElement>(selector).filter((el) =>
      visibleRect(el, !!hiddenElements?.has(el)),
    )
    if (!parts.length) continue
    let video: HTMLVideoElement | undefined
    let container: Node | undefined
    let originalTop: number | undefined
    const lines: string[] = []
    const elements: HTMLElement[] = []
    for (const el of meeting === selector ? parts.slice(-1) : parts) {
      if (meeting !== selector && el.parentElement?.closest(selector)) continue
      if (include && !composedClosest(el, include)) continue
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
      const line = captionText(el, skip, !!hiddenElements?.has(el))
      if (!line.trim()) continue
      video = owner
      if (owner) originalTop = Math.min(originalTop ?? Infinity, el.getBoundingClientRect().top)
      container ??=
        el.parentElement && el.parentElement !== document.body
          ? el.parentElement
          : el.parentNode instanceof ShadowRoot
            ? el.parentNode
            : el
      lines.push(line)
      elements.push(el)
    }
    const text = compact(lines.join(' '))
    if (text)
      return {
        text,
        video,
        container,
        originalTop,
        elements,
        isMeeting: meeting === selector,
        rect: video?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight),
      }
  }
  if (gap) return gap
  const video = selected[0]
  if (video)
    return {
      text: '',
      video,
      rect: video.getBoundingClientRect(),
      container:
        composedClosest(
          video,
          '[data-testid=videoPlayer],[data-testid=videoComponent],.html5-video-player,.video-js,.plyr',
        ) ?? (video.getRootNode() instanceof ShadowRoot ? video.getRootNode() : undefined),
    }
}

export type CaptionMode = 'off' | 'page' | 'manual' | 'auto'
/** Follow one player. The page action excludes meetings and custom text feeds. */
export class Captions {
  private mode: CaptionMode = 'off'
  private timer = 0
  private observer = new MutationObserver(() => this.schedule(0))
  private observed?: Node
  private boundTrack?: TextTrack
  private trackList?: TextTrackList
  private hiddenTracks = new Set<TextTrack>()
  private hiddenElements = new Map<HTMLElement, { opacity: string; priority: string }>()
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
    if (
      document.hidden ||
      (event.target === this.focus?.video && ['seeking', 'emptied', 'loadstart'].includes(event.type))
    )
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
      'border-radius:5px;font:550 21px/1.6 system-ui,sans-serif;padding:.08em .36em;text-shadow:0 1px 1px #000'
    this.applyStyle()
    this.host.attachShadow({ mode: 'open' }).append(this.line)
  }
  private applyStyle() {
    this.line.style.color = this.settings.captionColor
    this.line.style.background = captionBackground(this.settings.captionBgOpacity)
  }
  restyle(settings: Settings) {
    this.settings = settings
    this.applyStyle()
    if (!this.enabled) {
      this.restoreOriginal()
      return
    }
    const live = this.current()
    this.syncOriginalVisibility(live)
    if (live) this.position(live)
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
    clearTimeout(this.timer)
    if (before !== this.enabled) {
      if (this.enabled) window.addEventListener('resize', this.wake)
      else window.removeEventListener('resize', this.wake)
      for (const event of this.events) {
        if (this.enabled) document.addEventListener(event, this.wake, true)
        else document.removeEventListener(event, this.wake, true)
      }
      this.hinted = false
    }
    if (this.enabled) this.update()
  }
  private schedule(delay: number) {
    if (!this.enabled) return
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.update(), delay)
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
  private restoreTracks(keep?: TextTrack) {
    for (const track of Array.from(this.hiddenTracks)) {
      if (track === keep) continue
      if (track.mode === 'hidden') track.mode = 'showing'
      this.hiddenTracks.delete(track)
    }
  }
  private restoreElements(keep?: Set<HTMLElement>) {
    for (const [el, prev] of Array.from(this.hiddenElements.entries())) {
      if (keep?.has(el)) continue
      if (prev.opacity) el.style.setProperty('opacity', prev.opacity, prev.priority)
      else el.style.removeProperty('opacity')
      this.hiddenElements.delete(el)
    }
  }
  private restoreOriginal() {
    this.restoreTracks()
    this.restoreElements()
  }
  private syncOriginalVisibility(cue?: Cue) {
    if (!this.enabled || !this.settings.captionHideOriginal || !cue) {
      this.restoreOriginal()
      return
    }
    if (cue.track) {
      this.restoreElements()
      this.restoreTracks(cue.track)
      if (cue.track.mode === 'showing') {
        cue.track.mode = 'hidden'
        this.hiddenTracks.add(cue.track)
      }
      return
    }
    if (!cue.isMeeting && cue.elements?.length) {
      this.restoreTracks()
      const next = new Set(cue.elements)
      this.restoreElements(next)
      for (const el of next) {
        if (!this.hiddenElements.has(el)) {
          this.hiddenElements.set(el, {
            opacity: el.style.getPropertyValue('opacity'),
            priority: el.style.getPropertyPriority('opacity'),
          })
          el.style.setProperty('opacity', '0', 'important')
        }
      }
      return
    }
    this.restoreOriginal()
  }
  private reset() {
    this.restoreOriginal()
    this.watch()
    this.focus = undefined
    this.missingSince = 0
    this.buffer.clear()
    this.clear()
  }
  private current() {
    return document.hidden
      ? undefined
      : currentCue(this.rule, this.linked, this.hiddenTracks, this.hiddenElements)
  }
  private position(cue: Cue) {
    const hideOriginal = this.settings.captionHideOriginal && !cue.isMeeting
    placeCaption(
      this.host,
      this.line,
      cue.rect,
      this.settings.captionScale,
      this.control,
      'captions',
      hideOriginal ? undefined : cue.originalTop,
      this.settings.captionOffset,
    )
  }
  private update() {
    if (!this.enabled) return
    // Events handle timed cues and DOM edits. The timer is a fallback for
    // newly mounted players, scroll, layout and sites replacing their controls.
    this.schedule(document.hidden || (this.linked && !hasVideo()) ? 900 : 180)
    const cue = this.current()
    const video = cue?.video
    const now = performance.now()
    const focus = this.focus
    if (
      focus &&
      (!video ||
        focus.video !== video ||
        focus.track !== cue?.track ||
        focus.page !== location.pathname ||
        focus.src !== video.currentSrc ||
        Math.abs(focus.time - video.currentTime) >= 8)
    )
      this.reset()
    this.watch(cue)
    this.syncOriginalVisibility(cue)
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
        page: location.pathname,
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
        (this.focus?.src !== live.video.currentSrc || this.focus.page !== location.pathname)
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
