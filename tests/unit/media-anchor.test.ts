import assert from 'node:assert/strict'
import test from 'node:test'
import { installHappyDOM } from './helpers/happy-dom'

function makeRect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    width,
    height,
    top: y,
    left: x,
    right: x + width,
    bottom: y + height,
    toJSON() {
      return { x, y, width, height, top: y, left: x, right: x + width, bottom: y + height }
    },
  } as DOMRect
}

test('CaptionAnchor uses manual top-layer popover for native video fullscreen and cleans up on exit and remove', async () => {
  const env = installHappyDOM({ url: 'https://video.example/watch' })
  try {
    const { CaptionAnchor, isMediaFullscreen } = await import('../../src/content/media')

    const wrapper = document.createElement('div')
    wrapper.style.position = 'relative'
    const video = document.createElement('video')
    wrapper.append(video)
    document.body.append(wrapper)

    const videoRect = makeRect(40, 60, 640, 360)
    video.getBoundingClientRect = () => videoRect
    wrapper.getBoundingClientRect = () => videoRect
    Object.defineProperty(wrapper, 'offsetWidth', { value: 640, configurable: true })
    Object.defineProperty(wrapper, 'offsetHeight', { value: 360, configurable: true })
    Object.defineProperty(video, 'offsetParent', { value: wrapper, configurable: true })

    assert.equal(isMediaFullscreen(video), true)
    assert.equal(isMediaFullscreen(wrapper), false)
    assert.equal(isMediaFullscreen(null), false)

    const host = document.createElement('div')
    const line = document.createElement('div')
    host.append(line)
    let popoverOpen = false
    let showCalls = 0
    let hideCalls = 0
    Object.assign(host, {
      showPopover() {
        showCalls++
        popoverOpen = true
      },
      hidePopover() {
        hideCalls++
        popoverOpen = false
      },
    })
    const origMatches = host.matches.bind(host)
    host.matches = ((selector: string) =>
      selector === ':popover-open' ? popoverOpen : origMatches(selector)) as typeof host.matches

    const anchor = new CaptionAnchor(host, line)

    // 1. Windowed mode uses playerBox (absolute inside wrapper)
    anchor.place(video, videoRect, 100, () => undefined, 'captions')
    assert.equal(host.parentElement, wrapper)
    assert.equal(host.style.position, 'absolute')
    assert.equal(host.hasAttribute('popover'), false)
    assert.equal(showCalls, 0)

    // 2. Native <video> fullscreen mounts on documentElement with popover="manual"
    Object.defineProperty(document, 'fullscreenElement', { value: video, configurable: true })
    const fsRect = makeRect(0, 0, 1280, 720)
    video.getBoundingClientRect = () => fsRect
    anchor.place(video, fsRect, 100, () => undefined, 'captions')

    assert.equal(host.parentElement, document.documentElement)
    assert.equal(video.contains(host), false)
    assert.equal(host.getAttribute('popover'), 'manual')
    assert.equal(host.style.position, 'fixed')
    assert.equal(popoverOpen, true)
    assert.equal(showCalls, 1)

    // Repeated place() in the same fullscreen does not re-call showPopover needlessly
    anchor.place(video, fsRect, 100, () => undefined, 'captions')
    assert.equal(showCalls, 1)

    // 3. Exiting fullscreen hides popover, removes attribute, restores playerBox
    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
    video.getBoundingClientRect = () => videoRect
    anchor.place(video, videoRect, 100, () => undefined, 'captions')

    assert.equal(hideCalls, 1)
    assert.equal(popoverOpen, false)
    assert.equal(host.hasAttribute('popover'), false)
    assert.equal(host.parentElement, wrapper)
    assert.equal(host.style.position, 'absolute')

    // 4. Non-media fullscreen container mounts inside container without popover
    Object.defineProperty(document, 'fullscreenElement', { value: wrapper, configurable: true })
    anchor.place(video, fsRect, 100, () => undefined, 'captions')
    assert.equal(host.parentElement, wrapper)
    assert.equal(host.hasAttribute('popover'), false)

    // 5. Re-enter native video fullscreen then call remove() -> cleans up popover cleanly
    Object.defineProperty(document, 'fullscreenElement', { value: video, configurable: true })
    anchor.place(video, fsRect, 100, () => undefined, 'captions')
    assert.equal(popoverOpen, true)
    assert.equal(host.getAttribute('popover'), 'manual')
    anchor.remove()
    assert.equal(popoverOpen, false)
    assert.equal(host.hasAttribute('popover'), false)
    assert.equal(host.parentElement, null)
  } finally {
    env.restore()
  }
})

test('CaptionAnchor degrades safely when showPopover/hidePopover are unsupported or throw', async () => {
  const env = installHappyDOM({ url: 'https://video.example/fallback' })
  try {
    const { CaptionAnchor } = await import('../../src/content/media')
    const video = document.createElement('video')
    document.body.append(video)
    const fsRect = makeRect(0, 0, 1280, 720)
    video.getBoundingClientRect = () => fsRect
    Object.defineProperty(document, 'fullscreenElement', { value: video, configurable: true })

    // Missing showPopover/hidePopover
    const hostA = document.createElement('div')
    Object.defineProperty(hostA, 'showPopover', { value: undefined })
    const lineA = document.createElement('div')
    const anchorA = new CaptionAnchor(hostA, lineA)
    assert.doesNotThrow(() => anchorA.place(video, fsRect, 100, () => undefined, 'captions'))
    assert.equal(hostA.parentElement, document.documentElement)
    assert.equal(hostA.hasAttribute('popover'), false)
    assert.doesNotThrow(() => anchorA.remove())
    assert.equal(hostA.hasAttribute('popover'), false)

    // Throwing showPopover/hidePopover
    const hostB = document.createElement('div')
    const lineB = document.createElement('div')
    Object.assign(hostB, {
      showPopover() {
        throw new Error('unsupported')
      },
      hidePopover() {
        throw new Error('unsupported')
      },
    })
    const anchorB = new CaptionAnchor(hostB, lineB)
    assert.doesNotThrow(() => anchorB.place(video, fsRect, 100, () => undefined, 'voice'))
    assert.equal(hostB.parentElement, document.documentElement)
    assert.equal(hostB.hasAttribute('popover'), false)
    assert.doesNotThrow(() => anchorB.remove())
    assert.equal(hostB.hasAttribute('popover'), false)
  } finally {
    env.restore()
  }
})
