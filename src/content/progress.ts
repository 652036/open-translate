import type { Segment } from './segments'
import { addSheet } from './style'

const progressPrintRoots = new WeakSet<Document>()
const progressPrintStyle = '@media print{[data-open-translate="progress"]{display:none!important}}'

function ensureProgressPrintStyle() {
  if (typeof document === 'undefined' || progressPrintRoots.has(document)) return
  progressPrintRoots.add(document)
  addSheet(document, progressPrintStyle)
}

// Use a viewport overlay, not a child of the source. A flex item or even an
// empty inline box can rewrap a line or interfere with a recycled feed row.
export function showProgress({ parent, nodes }: Segment, accent: string) {
  if (!document.createRange || !nodes.length) return
  ensureProgressPrintStyle()
  const first = nodes[0]
  const last = nodes[nodes.length - 1]
  let range: Range | undefined
  let marker: HTMLElement | undefined
  let resize: ResizeObserver | undefined
  let events: AbortController | undefined
  let frame = 0
  function lastVisibleLine() {
    if (!parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return
    range ??= document.createRange()
    range.setStartBefore(first)
    range.setEndAfter(last)
    const lines = range.getClientRects()
    const root = parent.getRootNode()
    const surface = root instanceof ShadowRoot ? root : document
    for (let i = lines.length - 1; i >= 0; i--) {
      const r = lines[i]
      const y = r.top + r.height / 2
      if (!r.width || !r.height || y < 0 || y >= innerHeight || r.right <= 0 || r.left >= innerWidth)
        continue
      // A range can be inside the viewport yet scrolled out of a nested
      // reading pane or occluded by a sticky header.
      const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2
      const hit = surface.elementFromPoint?.(x, y)
      if (!hit || parent.contains(hit)) return r
    }
  }
  function position() {
    frame = 0
    if (!parent.isConnected || first.parentNode !== parent || last.parentNode !== parent) {
      stop()
      return
    }
    const line = lastVisibleLine()
    if (!line) {
      marker?.style.setProperty('visibility', 'hidden', 'important')
      return
    }
    const rtl = getComputedStyle(parent).direction === 'rtl'
    const box = parent.getBoundingClientRect()
    const trailing = rtl ? line.left : innerWidth - line.right
    const margin = rtl ? innerWidth - box.right : box.left
    const after = trailing >= 20 || trailing >= margin
    const space = Math.floor(after ? trailing : margin)
    const size = Math.max(7, Math.min(14, space - 2))
    const gap = Math.max(1, Math.min(after ? 5 : 3, space - size - 1))
    const edge = after ? line : box
    const x = after !== rtl ? edge.right + gap : edge.left - gap - size
    const left = Math.max(1, Math.min(innerWidth - size - 1, x))
    const top = line.top + (line.height - size) / 2
    if (!marker) {
      marker = document.createElement('span')
      marker.dataset.openTranslate = 'progress'
      marker.setAttribute('aria-hidden', 'true')
      marker.style.cssText = `
        all:initial;position:fixed!important;display:block!important;pointer-events:none!important;
        user-select:none!important;box-sizing:border-box!important;z-index:2147483630!important;
        border-radius:50%!important;
        border:2px solid color-mix(in srgb,${accent} 25%,transparent)!important;
        border-top-color:${accent}!important;border-right-color:${accent}!important;
        box-shadow:0 0 0 1px #ffffff80!important;
      `
      document.documentElement.append(marker)
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
        marker.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], {
          duration: 760,
          iterations: Infinity,
        })
    }
    marker.style.setProperty('width', size + 'px', 'important')
    marker.style.setProperty('height', size + 'px', 'important')
    marker.style.setProperty('left', Math.round(left) + 'px', 'important')
    marker.style.setProperty('top', Math.round(top) + 'px', 'important')
    marker.style.setProperty('visibility', 'visible', 'important')
  }
  function update() {
    if (events && !frame) frame = requestAnimationFrame(position)
  }
  // Avoid flashing on cache hits and other fast translations.
  const timer = window.setTimeout(() => {
    events = new AbortController()
    const options = { signal: events.signal, capture: true, passive: true }
    window.addEventListener('scroll', update, options)
    window.addEventListener('resize', update, options)
    const root = parent.getRootNode()
    if (root instanceof ShadowRoot) root.addEventListener('scroll', update, options)
    resize = new ResizeObserver(update)
    resize.observe(parent)
    resize.observe(document.documentElement)
    update()
  }, 140)
  function stop() {
    clearTimeout(timer)
    events?.abort()
    events = undefined
    resize?.disconnect()
    if (frame) cancelAnimationFrame(frame)
    marker?.remove()
  }
  return stop
}
