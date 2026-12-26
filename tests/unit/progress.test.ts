import assert from 'node:assert/strict'
import test from 'node:test'
import type { Segment } from '../../src/content/segments'
import { flush, installHappyDOM } from './helpers/happy-dom'

function makeSegment(parent: HTMLElement, nodes: Node[]): Segment {
  return {
    parent,
    nodes,
    text: parent.textContent ?? '',
    marks: [],
    hint: '',
  }
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return new DOMRect(left, top, width, height)
}

test('showProgress returns early for empty segments and cancels cleanly before delay', async () => {
  const dom = installHappyDOM()
  try {
    const { showProgress } = await import('../../src/content/progress')
    const p = document.createElement('p')
    document.body.append(p)
    assert.equal(showProgress(makeSegment(p, []), '#2563eb'), undefined)

    const text = document.createTextNode('Fast translation')
    p.append(text)
    const stop = showProgress(makeSegment(p, [text]), '#2563eb')
    assert.equal(typeof stop, 'function')
    stop!()
    await flush(170)
    assert.equal(document.querySelector('[data-open-translate="progress"]'), null)
  } finally {
    await dom.restore()
  }
})

test('showProgress handles visibility, occlusion, LTR/RTL placement, reduced motion, ResizeObserver, scroll, and stop cleanup', async () => {
  const dom = installHappyDOM({ width: 400, height: 300 })
  try {
    const { showProgress } = await import('../../src/content/progress')

    const parent = document.createElement('p')
    const text = document.createTextNode('Hello progress overlay')
    parent.append(text)
    document.body.append(parent)

    const occluder = document.createElement('div')
    document.body.append(occluder)

    let parentRect = rect(40, 80, 260, 40)
    parent.getBoundingClientRect = () => parentRect

    let visible = true
    dom.setCheckVisibility(() => visible)

    // Line 0: visible, Line 1: occluded by external element, Line 2: off-screen (y >= height)
    let clientRects: DOMRect[] = [
      rect(40, 80, 220, 20),
      rect(40, 100, 240, 20),
      rect(40, 350, 200, 20),
      rect(40, 100, 0, 20),
    ]
    dom.setRangeClientRects(() => clientRects)

    let occludedY = 110
    dom.setElementFromPoint((_x, y) => (Math.abs(y - occludedY) < 5 ? occluder : parent))

    const stop = showProgress(makeSegment(parent, [text]), '#2563eb')
    assert.ok(stop)

    // Wait past 140ms delay + rAF
    await flush(170)

    const marker = document.querySelector<HTMLElement>('[data-open-translate="progress"]')
    assert.ok(marker, 'progress marker should be mounted')
    assert.equal(marker.getAttribute('aria-hidden'), 'true')
    assert.equal(marker.style.getPropertyValue('visibility'), 'visible')
    // Line 1 was occluded, so it must pick Line 0 (top 80, right 260, trailing 140 >= 20)
    assert.equal(marker.style.getPropertyValue('left'), '265px')
    assert.equal(marker.style.getPropertyValue('top'), '83px')
    assert.equal(marker.style.getPropertyValue('width'), '14px')
    // Default matchMedia returns false -> animate() called once
    assert.equal(dom.animateCalls.length, 1)
    assert.equal(dom.animateCalls[0].element, marker)
    assert.equal(dom.resizeObservers.size, 1)

    // Full occlusion hides existing marker
    dom.setElementFromPoint(() => occluder)
    window.dispatchEvent(new Event('scroll'))
    await flush(20)
    assert.equal(marker.style.getPropertyValue('visibility'), 'hidden')

    // checkVisibility false also keeps marker hidden
    dom.setElementFromPoint(() => parent)
    visible = false
    dom.triggerResize(parent)
    await flush(20)
    assert.equal(marker.style.getPropertyValue('visibility'), 'hidden')

    // Restore visibility and test LTR margin fallback (trailing < 20 and trailing < margin)
    visible = true
    parentRect = rect(60, 100, 335, 20)
    clientRects = [rect(60, 100, 335, 20)] // right = 395 -> trailing = 5, margin = 60 -> after = false
    dom.triggerResize(parent)
    await flush(20)
    assert.equal(marker.style.getPropertyValue('visibility'), 'visible')
    // after=false, rtl=false -> x = box.left - gap - size = 60 - 3 - 14 = 43
    assert.equal(marker.style.getPropertyValue('left'), '43px')

    // Test RTL trailing placement (direction: rtl)
    parent.style.direction = 'rtl'
    parentRect = rect(60, 120, 300, 20)
    clientRects = [rect(60, 120, 300, 20)] // trailing = line.left = 60 >= 20 -> after = true
    window.dispatchEvent(new Event('resize'))
    await flush(20)
    // after=true, rtl=true -> after !== rtl is false -> x = line.left - gap - size = 60 - 5 - 14 = 41
    assert.equal(marker.style.getPropertyValue('left'), '41px')

    // Test RTL margin fallback (trailing = 5 < margin = 40 -> after = false)
    parentRect = rect(5, 120, 355, 20)
    clientRects = [rect(5, 120, 355, 20)]
    dom.triggerResize(parent)
    await flush(20)
    // after=false, rtl=true -> after !== rtl is true -> x = box.right + gap = 360 + 3 = 363
    assert.equal(marker.style.getPropertyValue('left'), '363px')

    // Stop removes marker and disconnects ResizeObserver
    stop()
    assert.equal(document.querySelector('[data-open-translate="progress"]'), null)
    assert.equal(dom.resizeObservers.size, 0)
  } finally {
    await dom.restore()
  }
})

test('showProgress skips animation under reduced motion, supports ShadowRoot, and auto-stops when detached', async () => {
  const dom = installHappyDOM({
    width: 400,
    height: 300,
    mediaMatches: (query) => query.includes('prefers-reduced-motion'),
  })
  try {
    const { showProgress } = await import('../../src/content/progress')

    const host = document.createElement('div')
    document.body.append(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const parent = document.createElement('p')
    const text = document.createTextNode('Shadow text')
    parent.append(text)
    shadow.append(parent)
    parent.getBoundingClientRect = () => rect(20, 50, 200, 20)

    let shadowLookups = 0
    dom.setRangeClientRects(() => [rect(20, 50, 200, 20)])
    dom.setElementFromPoint((_x, _y, root) => {
      if (root === shadow) shadowLookups++
      return parent
    })

    const stop = showProgress(makeSegment(parent, [text]), '#16a34a')
    assert.ok(stop)
    await flush(170)

    const marker = document.querySelector<HTMLElement>('[data-open-translate="progress"]')
    assert.ok(marker)
    assert.equal(dom.animateCalls.length, 0, 'reduced motion must skip marker.animate')
    assert.ok(shadowLookups >= 1, 'should query elementFromPoint on ShadowRoot')

    // ShadowRoot scroll listener triggers repositioning
    const prevLookups = shadowLookups
    shadow.dispatchEvent(new Event('scroll'))
    await flush(20)
    assert.ok(shadowLookups > prevLookups)

    // Detaching parent causes position() to auto-stop and remove marker
    parent.remove()
    window.dispatchEvent(new Event('scroll'))
    await flush(20)
    assert.equal(document.querySelector('[data-open-translate="progress"]'), null)
    assert.equal(dom.resizeObservers.size, 0)
  } finally {
    await dom.restore()
  }
})
