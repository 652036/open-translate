import { rubyAnnotations, shadowHost, type Segment } from './segments'
import type { Rendered } from './render'
import { twitter } from './twitter'

type Block = { item: Segment; rendered?: Rendered }
export type Tasks = ReadonlyMap<HTMLElement, readonly Block[]>

function parentOf(el: Element) {
  return el.parentElement ?? shadowHost(el)
}

// Probe the reading column, not every paragraph of a book. A translation can
// be inside the source, in an open shadow tree, or just after a flex/grid row.
function atPoint(tasks: Tasks, x: number, y: number) {
  let hit = document.elementFromPoint(x, y)
  if (hit?.matches('[data-open-translate]:not([data-open-translate=translation])'))
    hit =
      document
        .elementsFromPoint(x, y)
        .find((el) => !el.matches('[data-open-translate]:not([data-open-translate=translation])')) ??
      null
  while (hit?.shadowRoot && !hit.hasAttribute('data-open-translate')) {
    const child = hit.shadowRoot.elementFromPoint?.(x, y)
    if (!child || child === hit || child.getRootNode() !== hit.shadowRoot) break
    hit = child
  }
  return readingNode(tasks, hit)
}

export function readingNode(tasks: Tasks, hit: Element | null) {
  for (let el = hit; el; el = parentOf(el)) {
    if (!(el instanceof HTMLElement)) continue
    if (el.dataset.openTranslate === 'translation') {
      const parent = el.parentElement
      const group = parent && tasks.get(parent)
      const own = group?.find((t) => t.rendered?.host === el)
      if (own) return own
      let prev = el.previousElementSibling
      while (prev?.matches('[data-open-translate=translation]')) prev = prev.previousElementSibling
      if (prev instanceof HTMLElement) {
        const sibling = tasks.get(prev)?.find((t) => t.rendered?.host === el)
        if (sibling) return sibling
      }
    }
    const group = tasks.get(el)
    if (group) return group.find((t) => t.item.nodes.some((n) => n.contains(hit))) ?? group[0]
  }
}

export function scrollContainer(parent: HTMLElement, allowTop = false) {
  const root = document.scrollingElement
  for (let node: HTMLElement | null = parent; node && node !== root; node = parentOf(node)) {
    const css = getComputedStyle(node)
    if (
      /^(auto|scroll|overlay)$/.test(css.overflowY) &&
      node.scrollHeight > node.clientHeight &&
      (allowTop || node.scrollTop > 0)
    )
      return node
    if (css.position === 'fixed' || css.position === 'sticky') return
  }
  return root && (allowTop || root.scrollTop > 0) ? root : undefined
}

// Adding a bilingual copy changes the height of the paragraph, even if
// the source text on screen did not move. Measure only its original nodes.
function textBox(item: Segment) {
  const range = document.createRange()
  range.setStartBefore(item.nodes[0])
  range.setEndAfter(item.nodes.at(-1)!)
  return range.getBoundingClientRect()
}

// On X a whole thread-sized post can be one text node. Use logical
// paragraphs (newlines and BRs), never visual wrapping or character counts
// across languages. The translation shadow tree already represents breaks
// with BRs and may also contain whitespace from the service.
function paragraphs(item: Segment, host?: HTMLElement) {
  const rows: Range[] = []
  let current: Range | undefined
  const newline = !host && item.marks.some((m) => m.type === 'newline')
  function read(node: Node) {
    if (node instanceof HTMLBRElement) current = undefined
    else if (node instanceof Text) {
      for (const match of node.data.matchAll(newline ? /[^\r\n]+|[\r\n]+/g : /.+/gs)) {
        const part = match[0]
        if (newline && /^[\r\n]/.test(part)) current = undefined
        if (!part.trim()) continue
        if (!current) {
          current = document.createRange()
          current.setStart(node, match.index + part.length - part.trimStart().length)
          rows.push(current)
        }
        current.setEnd(node, match.index + part.trimEnd().length)
      }
    } else if (
      node instanceof HTMLElement &&
      !node.matches('button,[role=button],[data-open-translate],' + rubyAnnotations)
    ) {
      node.childNodes.forEach(read)
    }
  }
  if (host) host.shadowRoot?.querySelector('.text')?.childNodes.forEach(read)
  else item.nodes.forEach(read)
  return rows
}

// A virtual feed can reposition absolutely positioned rows after the DOM
// write. Allow two frames for that layout, dropping the correction on input,
// scroll, a new render, navigation or row recycling. No permanent listener.
const settling = new WeakMap<Element, () => void>()
function followLayout(parent: HTMLElement, scroller: Element, adjust: () => void) {
  const controller = new AbortController()
  const route = location.href
  const contents = parent.textContent
  let expected = scroller.scrollTop
  let frame = 0
  const stop = () => {
    cancelAnimationFrame(frame)
    controller.abort()
    settling.delete(scroller)
  }
  settling.set(scroller, stop)
  for (const type of ['pointerdown', 'touchmove', 'wheel', 'keydown', 'pagehide', 'visibilitychange'])
    window.addEventListener(type, stop, { signal: controller.signal, passive: true, capture: true })
  const check = () => {
    if (
      location.href !== route ||
      parent.textContent !== contents ||
      !parent.isConnected ||
      Math.abs(scroller.scrollTop - Math.min(expected, scroller.scrollHeight - scroller.clientHeight)) >=
        1
    )
      return stop()
    adjust()
    expected = scroller.scrollTop
  }
  frame = requestAnimationFrame(() => {
    check()
    if (!controller.signal.aborted)
      frame = requestAnimationFrame(() => {
        check()
        stop()
      })
  })
}

export function readingBlock(tasks: Tasks, changing?: HTMLElement) {
  if (!tasks.size || !document.elementFromPoint || !document.scrollingElement || document.hidden) return
  const view = window.visualViewport
  const height = view?.height ?? innerHeight
  const width = view?.width ?? innerWidth
  const x = (view?.offsetLeft ?? 0) + width / 2
  const y = (view?.offsetTop ?? 0) + height * 0.3
  if (changing && changing.getBoundingClientRect().top > y + 48) return
  const block =
    atPoint(tasks, x, y) ??
    atPoint(tasks, x, y + 48) ??
    atPoint(tasks, x, y - 48) ??
    atPoint(tasks, x - width * 0.2, y) ??
    atPoint(tasks, x + width * 0.2, y)
  if (block) return { block, y }
}

// Measure around each mutation, not when a network request was dispatched.
// Compensate only for movement left after the browser's own scroll anchoring.
export function readingPosition(tasks: Tasks, changing?: HTMLElement) {
  const hit = readingBlock(tasks, changing)
  if (!hit) return
  const { block, y } = hit
  const { item } = block
  const parent = item.parent
  const scroller = scrollContainer(parent)
  if (!scroller) return
  settling.get(scroller)?.()
  const changingSelf = !changing || changing === parent
  const parentBox = parent.getBoundingClientRect()
  const host = block.rendered?.host
  const hostBox = host?.getBoundingClientRect()
  const onTranslation = hostBox && hostBox.top <= y && hostBox.bottom >= y
  let box = parentBox
  let row = -1,
    count = 0
  if (changingSelf && item.marks.some((m) => m.type === 'newline' || m.type === 'br')) {
    const ranges = paragraphs(item, onTranslation ? host : undefined)
    count = ranges.length
    for (const [i, range] of ranges.entries()) {
      const r = range.getBoundingClientRect()
      if (r.top > y && row >= 0) break
      if (!r.height) continue
      row = i
      box = r
      if (r.bottom >= y) break
    }
  }
  const trackText =
    row < 0 && changingSelf && (parentBox.top < 0 || (onTranslation && !parent.contains(host!)))
  if (trackText) box = onTranslation ? hostBox : textBox(item)
  if (!box.height) return
  const portion = changingSelf && box.top < 0 ? Math.min(1, (y - box.top) / box.height) : 0
  const before = box.top + portion * box.height
  const adjust = () => {
    if (!parent.isConnected || !scroller.isConnected || item.nodes.some((n) => n.parentNode !== parent))
      return
    const next = block.rendered?.host
    const active =
      next?.isConnected && (onTranslation || next.style.display === 'inline') ? next : undefined
    let rect = parent.getBoundingClientRect()
    if (row >= 0) {
      const ranges = paragraphs(item, active)
      if (ranges.length !== count) return
      rect = ranges[row].getBoundingClientRect()
    } else if (trackText) rect = active ? active.getBoundingClientRect() : textBox(item)
    if (!rect.height) return
    // Round the two positions separately. Rounding each small height change
    // would accumulate error as a page of translations arrives one at a time.
    const delta = Math.round(rect.top + portion * rect.height) - Math.round(before)
    if (delta) scroller.scrollBy({ top: delta, behavior: 'instant' })
  }
  return () => {
    adjust()
    if ((!changing || twitter) && parent.isConnected) followLayout(parent, scroller, adjust)
  }
}
