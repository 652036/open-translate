import { clampCaptionOffset } from '../shared/settings'
import { twitter } from './twitter'

export type ControlRect = () => DOMRect | undefined

export const DEFAULT_CAPTION_RATIO = 0.78
export const DEFAULT_VOICE_RATIO = 0.84
const CAPTION_OFFSET_KEY = 'open-translate:caption-offset'

// A padded inline element can leave WebKit's last line off-center on wrap.
// Keep the background in one centered box and balance its text independently.
export const captionRow =
  'display:block;box-sizing:border-box;width:fit-content;max-width:100%;margin-inline:auto;text-align:center;white-space:pre-line;overflow-wrap:anywhere;text-wrap:balance;'

export function isMediaFullscreen(node: Element | null | undefined): boolean {
  if (!node) return false
  if (typeof HTMLMediaElement !== 'undefined' && node instanceof HTMLMediaElement) return true
  if (typeof HTMLVideoElement !== 'undefined' && node instanceof HTMLVideoElement) return true
  if (typeof HTMLAudioElement !== 'undefined' && node instanceof HTMLAudioElement) return true
  const tag = node.tagName?.toUpperCase()
  return tag === 'VIDEO' || tag === 'AUDIO'
}

function captionStorage(): Storage | undefined {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
    if (typeof localStorage !== 'undefined') return localStorage
  } catch {
    // Ignore storage access errors in sandboxed iframes or restricted contexts.
  }
  return undefined
}

export function readStoredCaptionOffset(): number | undefined {
  try {
    const storage = captionStorage()
    if (!storage) return undefined
    const raw = storage.getItem(CAPTION_OFFSET_KEY)
    if (raw === null) return undefined
    return clampCaptionOffset(Number(raw))
  } catch {
    return undefined
  }
}

export function writeStoredCaptionOffset(ratio: number | undefined) {
  try {
    const storage = captionStorage()
    if (!storage) return
    if (ratio === undefined) storage.removeItem(CAPTION_OFFSET_KEY)
    else {
      const clamped = clampCaptionOffset(ratio)
      if (clamped !== undefined) storage.setItem(CAPTION_OFFSET_KEY, String(clamped))
    }
  } catch {
    // Ignore storage errors in sandboxed iframes or restricted contexts.
  }
}

export function visibleRect(node: Element) {
  if (document.fullscreenElement && !document.fullscreenElement.contains(node)) return
  if (
    twitter &&
    (/^\/(?:i\/)?(?:messages|chat|compose)(?:\/|$)/i.test(location.pathname) ||
      node.closest(
        '[data-testid^="dm" i],[data-testid=conversation],[data-testid=tweetText],[data-testid=UserDescription]',
      ))
  )
    return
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
// Prefer a player-sized containing block. In a virtualised feed the browser
// then moves both layers together, including while JS is busy or a row is
// translated. Never restyle a site element to manufacture a containing block.
function playerBox(media: HTMLMediaElement, rect: DOMRect) {
  const parent = media.offsetParent
  if (!parent || parent === document.body || parent === document.documentElement) return
  if (!(parent instanceof HTMLElement) || getComputedStyle(parent).position === 'static') return
  const box = parent.getBoundingClientRect()
  if (
    Math.abs(box.width - parent.offsetWidth) > 1 ||
    Math.abs(box.height - parent.offsetHeight) > 1 ||
    Math.abs(box.left - rect.left) > 8 ||
    Math.abs(box.top - rect.top) > 8 ||
    Math.abs(box.right - rect.right) > 8 ||
    Math.abs(box.bottom - rect.bottom) > 8
  )
    return
  for (let node = media.parentElement; node && node !== parent; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth) return
  }
  return {
    parent,
    left: box.left + parent.clientLeft - parent.scrollLeft,
    top: box.top + parent.clientTop - parent.scrollTop,
  }
}

// Anchor both languages to the visible player's midpoint. Reserve the side
// control's width on a scrolling player so passing it doesn't rewrap the text.
export function captionBox(
  rect: DOMRect,
  scale: number,
  control: ControlRect,
  mode: 'captions' | 'audio' | 'voice',
  inline: boolean,
  originalTop?: number,
  verticalRatio?: number,
  hostHeight = 0,
) {
  const audio = mode === 'audio'
  const customRatio = !audio ? clampCaptionOffset(verticalRatio) : undefined
  const ratio = customRatio ?? (mode === 'voice' ? DEFAULT_VOICE_RATIO : DEFAULT_CAPTION_RATIO)
  const y = audio ? (rect.top >= 148 ? rect.top - 6 : rect.bottom + 136) : rect.top + rect.height * ratio
  let top: number
  if (customRatio !== undefined) {
    const visibleTop = inline ? rect.top : Math.max(0, rect.top)
    const visibleBottom = inline ? rect.bottom : Math.min(innerHeight, rect.bottom)
    const minTop = Math.min(visibleBottom, visibleTop + Math.min(rect.height, Math.max(24, hostHeight)))
    const maxTop = Math.max(minTop, visibleBottom - 4)
    top = Math.min(maxTop, Math.max(minTop, y))
  } else {
    top = inline ? y : Math.min(innerHeight - 12, Math.max(82, y))
    // DOM captions can wrap above the usual bottom margin. Ignore full-height
    // player containers and captions positioned in the upper part of the frame.
    if (
      originalTop !== undefined &&
      originalTop > rect.top + rect.height * 0.35 &&
      originalTop < rect.bottom
    )
      top = Math.min(top, inline ? originalTop - 6 : Math.max(82, originalTop - 6))
  }
  const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2
  let half = Math.min(x, innerWidth - x) - 8
  const ball = control()
  if (ball?.width && ball.height) {
    const overlaps = ball.top < top + 6 && ball.bottom > top - (170 * scale) / 100
    const space = Math.max(ball.left - x, x - ball.right) - 12
    // A small player near the dock (or a drag across the video) can leave
    // too little room for a line. Clear the control vertically in that case.
    if (space >= 70) {
      if (inline || overlaps) half = Math.min(half, space)
    } else if (
      customRatio === undefined &&
      overlaps &&
      ball.top >= 90 &&
      (!inline || ball.top >= rect.top + 70)
    )
      top = Math.min(top, ball.top - 8)
  }
  const width = Math.max(1, Math.min(half * 2, audio ? 560 : Math.max(140, rect.width * 0.94), 1120))
  const font = (Math.max(14, Math.min(30, (audio ? width : rect.width) / 42)) * scale) / 100
  return { x, top, width, font }
}

type Placement = {
  media: HTMLMediaElement | undefined
  rect: DOMRect
  scale: number
  control: ControlRect
  mode: 'captions' | 'audio' | 'voice'
  originalTop?: number
  settingsOffset?: number
  top: number
}

type DragState = {
  pointerId: number
  startY: number
  startTop: number
  moved: boolean
}

type PopoverHost = HTMLElement & {
  showPopover?: () => void
  hidePopover?: () => void
}

export class CaptionAnchor {
  private fallback?: { media: HTMLMediaElement; x: number; y: number }
  private topLayer = false
  private topLayerFullscreen: Element | null = null
  private topLayerBound = false
  private suppressClick = false
  private drag?: DragState
  private last?: Placement
  private storedRatio?: number
  private resetDefault = false
  private loadedStorage = false

  constructor(
    private host: HTMLElement,
    private line: HTMLElement,
  ) {
    this.bindDrag()
  }

  private effectiveRatio(settingsOffset?: number): number | undefined {
    if (!this.loadedStorage) {
      this.loadedStorage = true
      this.storedRatio = readStoredCaptionOffset()
    }
    if (this.storedRatio !== undefined) return this.storedRatio
    if (this.resetDefault) return undefined
    return clampCaptionOffset(settingsOffset)
  }

  private hitLine(x: number, y: number): boolean {
    const r = this.line.getBoundingClientRect?.()
    return (
      !!r && r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
    )
  }

  private bindDrag() {
    if (typeof this.line.addEventListener !== 'function') return
    this.line.addEventListener('pointerdown', this.onPointerDown)
    this.line.addEventListener('pointermove', this.onPointerMove)
    this.line.addEventListener('pointerup', this.onPointerUp)
    this.line.addEventListener('pointercancel', this.onPointerCancel)
    this.line.addEventListener('click', this.onClick)
    this.line.addEventListener('dblclick', this.onDoubleClick)
  }

  private bindTopLayerInput() {
    if (
      this.topLayerBound ||
      typeof window === 'undefined' ||
      typeof window.addEventListener !== 'function'
    )
      return
    this.topLayerBound = true
    window.addEventListener('pointerdown', this.onTopPointerDown, true)
    window.addEventListener('pointermove', this.onTopPointerMove, true)
    window.addEventListener('pointerup', this.onTopPointerUp, true)
    window.addEventListener('pointercancel', this.onTopPointerCancel, true)
    window.addEventListener('click', this.onTopClick, true)
    window.addEventListener('dblclick', this.onTopDoubleClick, true)
  }

  private unbindTopLayerInput() {
    if (!this.topLayerBound) return
    this.topLayerBound = false
    this.suppressClick = false
    if (typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return
    window.removeEventListener('pointerdown', this.onTopPointerDown, true)
    window.removeEventListener('pointermove', this.onTopPointerMove, true)
    window.removeEventListener('pointerup', this.onTopPointerUp, true)
    window.removeEventListener('pointercancel', this.onTopPointerCancel, true)
    window.removeEventListener('click', this.onTopClick, true)
    window.removeEventListener('dblclick', this.onTopDoubleClick, true)
  }

  private onTopPointerDown = (event: PointerEvent) => {
    if (event.target === this.host) return
    if (!this.hitLine(event.clientX, event.clientY)) return
    event.stopImmediatePropagation()
    this.onPointerDown(event)
  }

  private onTopPointerMove = (event: PointerEvent) => {
    if (event.target === this.host || !this.drag || this.drag.pointerId !== event.pointerId) return
    event.stopImmediatePropagation()
    this.onPointerMove(event)
  }

  private onTopPointerUp = (event: PointerEvent) => {
    if (event.target === this.host || !this.drag || this.drag.pointerId !== event.pointerId) return
    if (this.drag.moved) this.suppressClick = true
    event.stopImmediatePropagation()
    this.onPointerUp(event)
  }

  private onTopPointerCancel = (event: PointerEvent) => {
    if (event.target === this.host || !this.drag || this.drag.pointerId !== event.pointerId) return
    this.onPointerCancel(event)
  }

  private onTopClick = (event: MouseEvent) => {
    if (event.target === this.host) return
    if (this.suppressClick || this.hitLine(event.clientX, event.clientY)) {
      this.suppressClick = false
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
    }
  }

  private onTopDoubleClick = (event: MouseEvent) => {
    if (event.target === this.host) return
    if (!this.hitLine(event.clientX, event.clientY)) return
    event.stopImmediatePropagation()
    this.onDoubleClick(event)
  }

  private onClick = (event: MouseEvent) => {
    event.stopPropagation()
  }

  private onDoubleClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    this.cancelDrag()
    this.loadedStorage = true
    this.storedRatio = undefined
    this.resetDefault = true
    writeStoredCaptionOffset(undefined)
    this.reposition()
  }

  private onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || event.isPrimary === false) return
    if (!this.last || this.last.mode === 'audio') return
    event.preventDefault()
    event.stopPropagation()
    this.drag = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startTop: this.last.top,
      moved: false,
    }
    try {
      this.line.setPointerCapture?.(event.pointerId)
    } catch {
      // Synthetic events or unsupported environments may reject pointer capture.
    }
  }

  private onPointerMove = (event: PointerEvent) => {
    const drag = this.drag
    if (!drag || drag.pointerId !== event.pointerId || !this.last) return
    const dy = event.clientY - drag.startY
    if (!drag.moved && Math.abs(dy) < 3) return
    drag.moved = true
    event.preventDefault()
    event.stopPropagation()
    const rect = this.last.media?.getBoundingClientRect() ?? this.last.rect
    if (!rect.height) return
    const nextRatio = clampCaptionOffset((drag.startTop + dy - rect.top) / rect.height)
    if (nextRatio === undefined) return
    this.loadedStorage = true
    this.resetDefault = false
    this.storedRatio = nextRatio
    this.reposition(rect)
  }

  private onPointerUp = (event: PointerEvent) => {
    const drag = this.drag
    if (!drag || drag.pointerId !== event.pointerId) return
    event.stopPropagation()
    this.releaseCapture(event.pointerId)
    this.drag = undefined
    if (drag.moved && this.storedRatio !== undefined) {
      writeStoredCaptionOffset(this.storedRatio)
    }
  }

  private onPointerCancel = (event: PointerEvent) => {
    if (!this.drag || this.drag.pointerId !== event.pointerId) return
    this.releaseCapture(event.pointerId)
    this.drag = undefined
  }

  private releaseCapture(pointerId: number) {
    try {
      this.line.releasePointerCapture?.(pointerId)
    } catch {
      // Ignore if pointer capture was not active.
    }
  }

  private cancelDrag() {
    if (!this.drag) return
    this.releaseCapture(this.drag.pointerId)
    this.drag = undefined
  }

  private reposition(rectOverride?: DOMRect) {
    const last = this.last
    if (!last) return
    const rect = rectOverride ?? last.media?.getBoundingClientRect() ?? last.rect
    this.place(
      last.media,
      rect,
      last.scale,
      last.control,
      last.mode,
      last.originalTop,
      last.settingsOffset,
    )
  }

  private isPopoverOpen(): boolean {
    let open = this.topLayer
    try {
      if (typeof this.host.matches === 'function') open = this.host.matches(':popover-open')
    } catch {
      // Environments without :popover-open selector support fall back to internal flag.
    }
    return open
  }

  private showTopLayer(fullscreen: Element) {
    if (this.host.getAttribute?.('popover') !== 'manual') {
      this.host.setAttribute?.('popover', 'manual')
    }
    this.bindTopLayerInput()
    const el = this.host as PopoverHost
    if (typeof el.showPopover !== 'function') {
      this.topLayer = true
      this.topLayerFullscreen = fullscreen
      return
    }
    const open = this.isPopoverOpen()
    if (open && this.topLayerFullscreen === fullscreen) return
    try {
      if (open && typeof el.hidePopover === 'function') el.hidePopover()
      el.showPopover()
      this.topLayer = true
      this.topLayerFullscreen = fullscreen
    } catch {
      // Degrade safely if the environment rejects manual popovers.
    }
  }

  private hideTopLayer() {
    this.unbindTopLayerInput()
    const el = this.host as PopoverHost
    if ((this.topLayer || this.isPopoverOpen()) && typeof el.hidePopover === 'function') {
      try {
        el.hidePopover()
      } catch {
        // Ignore if popover is already closed or unsupported.
      }
    }
    this.topLayer = false
    this.topLayerFullscreen = null
    if (this.host.hasAttribute?.('popover')) {
      this.host.removeAttribute?.('popover')
    }
  }

  // No suitable wrapper (for example a static container or a scaled player).
  // Only read the selected video and move the layer. Scrolling must not run
  // caption discovery, touch the cue buffer or schedule translation requests.
  private onScroll = () => {
    // Scroll events already run with rendering. Deferring the transform to
    // another callback can leave a nested scrolling container one frame ahead.
    const link = this.fallback
    if (!link) return
    if (!link.media.isConnected || !this.host.isConnected) return this.remove()
    const rect = link.media.getBoundingClientRect()
    this.move(rect.left + link.x, rect.top + link.y)
  }
  private move(x: number, y: number) {
    this.host.style.setProperty(
      'transform',
      'translate3d(' + x + 'px,' + y + 'px,0) translate(-50%,-100%)',
      'important',
    )
  }
  private unbind() {
    if (!this.fallback) return
    window.removeEventListener('scroll', this.onScroll, true)
    this.fallback = undefined
  }
  remove() {
    this.cancelDrag()
    this.unbind()
    this.hideTopLayer()
    this.last = undefined
    this.host.remove()
  }
  place(
    media: HTMLMediaElement | undefined,
    rect: DOMRect,
    scale: number,
    control: ControlRect,
    mode: 'captions' | 'audio' | 'voice',
    originalTop?: number,
    settingsOffset?: number,
  ) {
    const fullscreen = document.fullscreenElement
    const mediaFullscreen = isMediaFullscreen(fullscreen)
    const video = !fullscreen && mode !== 'audio' ? media : undefined
    const local = video && playerBox(video, rect)
    const hostHeight = this.host.getBoundingClientRect?.().height ?? 0
    const verticalRatio = this.effectiveRatio(settingsOffset)
    const { x, top, width, font } = captionBox(
      rect,
      scale,
      control,
      mode,
      !!video,
      originalTop,
      verticalRatio,
      hostHeight,
    )
    const parent =
      local?.parent ??
      (mediaFullscreen ? document.documentElement : (fullscreen ?? document.documentElement))
    if (!mediaFullscreen) this.hideTopLayer()
    if (video && !local) {
      if (!this.fallback)
        window.addEventListener('scroll', this.onScroll, { passive: true, capture: true })
      this.fallback = { media: video, x: x - rect.left, y: top - rect.top }
    } else this.unbind()
    this.host.style.setProperty('position', local ? 'absolute' : 'fixed', 'important')
    this.host.style.setProperty('width', width + 'px', 'important')
    this.line.style.fontSize = font + 'px'
    this.move(x - (local?.left ?? 0), top - (local?.top ?? 0))
    if (this.host.parentElement !== parent) parent.append(this.host)
    if (mediaFullscreen && fullscreen) this.showTopLayer(fullscreen)
    this.last = { media, rect, scale, control, mode, originalTop, settingsOffset, top }
  }
}
