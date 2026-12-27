import { twitter } from './twitter'

export type ControlRect = () => DOMRect | undefined

// A padded inline element can leave WebKit's last line off-center on wrap.
// Keep the background in one centered box and balance its text independently.
export const captionRow =
  'display:block;box-sizing:border-box;width:fit-content;max-width:100%;margin-inline:auto;text-align:center;white-space:pre-line;overflow-wrap:anywhere;text-wrap:balance;'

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
function captionBox(
  rect: DOMRect,
  scale: number,
  control: ControlRect,
  mode: 'captions' | 'audio' | 'voice',
  inline: boolean,
  originalTop?: number,
) {
  const audio = mode === 'audio'
  const y = audio
    ? rect.top >= 148
      ? rect.top - 6
      : rect.bottom + 136
    : rect.top + rect.height * (mode === 'voice' ? 0.84 : 0.78)
  let top = inline ? y : Math.min(innerHeight - 12, Math.max(82, y))
  // DOM captions can wrap above the usual bottom margin. Ignore full-height
  // player containers and captions positioned in the upper part of the frame.
  if (
    originalTop !== undefined &&
    originalTop > rect.top + rect.height * 0.35 &&
    originalTop < rect.bottom
  )
    top = Math.min(top, inline ? originalTop - 6 : Math.max(82, originalTop - 6))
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
    } else if (overlaps && ball.top >= 90 && (!inline || ball.top >= rect.top + 70))
      top = Math.min(top, ball.top - 8)
  }
  const width = Math.max(1, Math.min(half * 2, audio ? 560 : Math.max(140, rect.width * 0.94), 1120))
  const font = (Math.max(14, Math.min(30, (audio ? width : rect.width) / 42)) * scale) / 100
  return { x, top, width, font }
}

export function isMediaFullscreen(node: Element | null | undefined): boolean {
  if (!node) return false
  if (typeof HTMLMediaElement !== 'undefined' && node instanceof HTMLMediaElement) return true
  if (typeof HTMLVideoElement !== 'undefined' && node instanceof HTMLVideoElement) return true
  if (typeof HTMLAudioElement !== 'undefined' && node instanceof HTMLAudioElement) return true
  const tag = node.tagName?.toUpperCase()
  return tag === 'VIDEO' || tag === 'AUDIO'
}

export class CaptionAnchor {
  private topLayerFullscreen?: Element
  private fallback?: { media: HTMLMediaElement; x: number; y: number }
  constructor(
    private host: HTMLElement,
    private line: HTMLElement,
  ) {}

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
  private resetTopLayer() {
    if (!this.topLayerFullscreen) return
    this.topLayerFullscreen = undefined
    try {
      this.host.hidePopover?.()
    } catch {
      // Leaving fullscreen may already have dismissed the popover.
    }
    this.host.removeAttribute('popover')
  }
  private showTopLayer(fullscreen: Element) {
    // A native video does not paint child DOM. Keep captions as a sibling
    // above it, without intercepting the player's pointer or scroll events.
    if (typeof this.host.showPopover !== 'function') return
    try {
      if (this.topLayerFullscreen === fullscreen && this.host.matches(':popover-open')) return
      this.resetTopLayer()
      this.host.setAttribute('popover', 'manual')
      this.host.showPopover()
      this.topLayerFullscreen = fullscreen
    } catch {
      this.resetTopLayer()
      this.host.removeAttribute('popover')
    }
  }
  remove() {
    this.resetTopLayer()
    this.unbind()
    this.host.remove()
  }
  place(
    media: HTMLMediaElement | undefined,
    rect: DOMRect,
    scale: number,
    control: ControlRect,
    mode: 'captions' | 'audio' | 'voice',
    originalTop?: number,
  ) {
    const fullscreen = document.fullscreenElement
    const video = !fullscreen && mode !== 'audio' ? media : undefined
    const local = video && playerBox(video, rect)
    const { x, top, width, font } = captionBox(rect, scale, control, mode, !!video, originalTop)
    const mediaFullscreen = isMediaFullscreen(fullscreen)
    const parent =
      local?.parent ??
      (mediaFullscreen ? document.documentElement : (fullscreen ?? document.documentElement))
    if (!mediaFullscreen) this.resetTopLayer()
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
  }
}
