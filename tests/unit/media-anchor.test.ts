import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CAPTION_OFFSET_MAX,
  CAPTION_OFFSET_MIN,
  clampCaptionOffset,
  defaults,
  normalizeSettings,
} from '../../src/shared/settings'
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

function extractTranslateY(host: HTMLElement): number {
  const match = host.style.transform.match(/translate3d\([^,]+,\s*([-\d.]+)px/)
  assert.ok(match, `expected translate3d transform, got: ${host.style.transform}`)
  return Number(match[1])
}

test('normalizeSettings validates and clamps optional captionOffset', () => {
  const base = normalizeSettings({})
  assert.equal('captionOffset' in base, false)
  assert.equal(clampCaptionOffset(undefined), undefined)
  assert.equal(clampCaptionOffset(Number.NaN), undefined)
  assert.equal(clampCaptionOffset(Number.POSITIVE_INFINITY), undefined)
  assert.equal(clampCaptionOffset('0.5'), undefined)

  assert.equal(normalizeSettings({ captionOffset: 0.45 }).captionOffset, 0.45)
  assert.equal(normalizeSettings({ captionOffset: -1 }).captionOffset, CAPTION_OFFSET_MIN)
  assert.equal(normalizeSettings({ captionOffset: 5 }).captionOffset, CAPTION_OFFSET_MAX)
  assert.equal(normalizeSettings({ captionOffset: 0.333333 }).captionOffset, 0.333)
})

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
    const lineA = document.createElement('div')
    const anchorA = new CaptionAnchor(hostA, lineA)
    assert.doesNotThrow(() => anchorA.place(video, fsRect, 100, () => undefined, 'captions'))
    assert.equal(hostA.parentElement, document.documentElement)
    assert.equal(hostA.getAttribute('popover'), 'manual')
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
    assert.doesNotThrow(() => anchorB.remove())
    assert.equal(hostB.hasAttribute('popover'), false)
  } finally {
    env.restore()
  }
})

test('CaptionAnchor drags vertically with clamping, persists ratio across updates, stops click propagation, and resets on dblclick', async () => {
  const env = installHappyDOM({ url: 'https://video.example/drag' })
  try {
    window.localStorage.clear()
    const { CaptionAnchor, DEFAULT_CAPTION_RATIO, DEFAULT_VOICE_RATIO, readStoredCaptionOffset } =
      await import('../../src/content/media')

    const video = document.createElement('video')
    document.body.append(video)
    const videoRect = makeRect(100, 100, 640, 400)
    video.getBoundingClientRect = () => videoRect

    const host = document.createElement('div')
    const line = document.createElement('div')
    host.append(line)
    host.getBoundingClientRect = () => makeRect(200, 380, 240, 32)

    let capturedId: number | null = null
    let releasedId: number | null = null
    line.setPointerCapture = (id: number) => {
      capturedId = id
    }
    line.releasePointerCapture = (id: number) => {
      releasedId = id
    }

    let parentClicks = 0
    host.addEventListener('click', () => parentClicks++)

    const anchor = new CaptionAnchor(host, line)
    anchor.place(video, videoRect, 100, () => undefined, 'captions')

    // Default captions ratio = 0.78 -> top = 100 + 400 * 0.78 = 412
    const initialY = extractTranslateY(host)
    assert.equal(initialY, 100 + 400 * DEFAULT_CAPTION_RATIO)

    // Drag upward by 160px -> target top = 252 -> ratio = (252 - 100) / 400 = 0.38
    line.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        isPrimary: true,
        pointerId: 7,
        clientY: 412,
      }),
    )
    assert.equal(capturedId, 7)

    line.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        cancelable: true,
        pointerId: 7,
        clientY: 252,
      }),
    )
    const draggedY = extractTranslateY(host)
    assert.equal(draggedY, 252)

    line.dispatchEvent(
      new PointerEvent('pointerup', {
        bubbles: true,
        cancelable: true,
        pointerId: 7,
        clientY: 252,
      }),
    )
    assert.equal(releasedId, 7)
    assert.equal(readStoredCaptionOffset(), 0.38)

    // Click on caption box does not bubble to parent/video
    line.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    assert.equal(parentClicks, 0)

    // Subsequent resize preserves the 0.38 relative ratio
    const resizedRect = makeRect(0, 0, 1280, 720)
    video.getBoundingClientRect = () => resizedRect
    anchor.place(video, resizedRect, 100, () => undefined, 'captions')
    assert.ok(Math.abs(extractTranslateY(host) - 720 * 0.38) < 1)

    // Drag way above top clamps cleanly inside video bounds
    line.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        isPrimary: true,
        pointerId: 8,
        clientY: 273,
      }),
    )
    line.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        cancelable: true,
        pointerId: 8,
        clientY: -500,
      }),
    )
    line.dispatchEvent(
      new PointerEvent('pointerup', {
        bubbles: true,
        cancelable: true,
        pointerId: 8,
        clientY: -500,
      }),
    )
    assert.equal(readStoredCaptionOffset(), CAPTION_OFFSET_MIN)
    assert.ok(extractTranslateY(host) >= 32)

    // Double-click resets captions to default 0.78 ratio and clears storage
    line.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    assert.equal(readStoredCaptionOffset(), undefined)
    assert.ok(Math.abs(extractTranslateY(host) - 720 * DEFAULT_CAPTION_RATIO) < 1)

    // Voice mode defaults to 0.84 after reset
    anchor.place(video, resizedRect, 100, () => undefined, 'voice')
    assert.ok(Math.abs(extractTranslateY(host) - 720 * DEFAULT_VOICE_RATIO) < 1)

    // Settings captionOffset is respected when no per-origin drag override exists
    const voiceHost = document.createElement('div')
    const voiceLine = document.createElement('div')
    const voiceAnchor = new CaptionAnchor(voiceHost, voiceLine)
    const s = { ...defaults('en'), captionOffset: 0.5 }
    voiceAnchor.place(
      video,
      resizedRect,
      s.captionScale,
      () => undefined,
      'voice',
      undefined,
      s.captionOffset,
    )
    assert.ok(Math.abs(extractTranslateY(voiceHost) - 720 * 0.5) < 1)

    // Double-click on voiceAnchor resets to 0.84 default
    voiceLine.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    assert.ok(Math.abs(extractTranslateY(voiceHost) - 720 * DEFAULT_VOICE_RATIO) < 1)

    anchor.remove()
    voiceAnchor.remove()
  } finally {
    env.restore()
  }
})

test('Voice enables drag on inner caption box, keeps status button clickable, and promotes popover on fullscreenchange', async () => {
  const env = installHappyDOM({ url: 'https://video.example/voice-drag' })
  try {
    window.localStorage.clear()
    const { Voice } = await import('../../src/content/voice')
    const { trustedEvent } = await import('./helpers/happy-dom')

    const video = document.createElement('video')
    Object.defineProperty(video, 'currentSrc', {
      value: 'https://video.example/clip.mp4',
      configurable: true,
    })
    video.getBoundingClientRect = () => makeRect(20, 40, 640, 360)
    video.checkVisibility = () => true
    document.body.append(video)

    let closed = 0
    const voice = new Voice(
      video,
      defaults('en'),
      undefined,
      () => {
        closed++
        voice.stop()
      },
      () => undefined,
    )

    // Stub AudioContext and Worker so voice.start() stays active without closing
    const { installChromeFake } = await import('./helpers/chrome')
    const chromeEnv = installChromeFake()
    chromeEnv.setRuntimeSendHandler((msg) => {
      if ((msg as { type: string }).type === 'speechWorker')
        return { ok: true, value: 'self.onmessage=()=>{}' }
      return { ok: true, value: true }
    })
    const prevAudioCtx = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
    const prevWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
    const prevWorklet = Object.getOwnPropertyDescriptor(globalThis, '__OT_AUDIO_WORKLET__')
    const prevSpeech = Object.getOwnPropertyDescriptor(globalThis, '__OT_SPEECH__')
    const origCreateURL = URL.createObjectURL
    const origRevokeURL = URL.revokeObjectURL
    URL.createObjectURL = () => 'blob:mock-voice-worker'
    URL.revokeObjectURL = () => {}
    Object.defineProperty(globalThis, '__OT_AUDIO_WORKLET__', {
      value: '',
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, '__OT_SPEECH__', {
      value: '',
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'AudioContext', {
      value: class {
        sampleRate = 16000
        async resume() {}
        async close() {}
        createScriptProcessor() {
          return {}
        }
      },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(globalThis, 'Worker', {
      value: class {
        terminate() {}
      },
      configurable: true,
      writable: true,
    })

    try {
      await voice.start()
      const host = document.querySelector('[data-open-translate="voice"]') as HTMLElement
      assert.ok(host)
      assert.match(host.style.cssText, /pointer-events:\s*none/)

      const root = env.closedRoots.get(host)!
      assert.ok(root)
      const statusBtn = root.querySelector('button') as HTMLButtonElement
      const line = root.querySelector('div') as HTMLDivElement
      assert.match(line.style.cssText, /pointer-events:\s*auto/)
      assert.match(line.style.cssText, /touch-action:\s*none/)

      let showCalls = 0
      let hideCalls = 0
      Object.assign(host, {
        showPopover() {
          showCalls++
        },
        hidePopover() {
          hideCalls++
        },
      })

      // Native <video> fullscreenchange promotes voice host to documentElement with popover="manual"
      Object.defineProperty(document, 'fullscreenElement', { value: video, configurable: true })
      video.getBoundingClientRect = () => makeRect(0, 0, 1280, 720)
      document.dispatchEvent(new Event('fullscreenchange'))
      assert.equal(host.parentElement, document.documentElement)
      assert.equal(host.getAttribute('popover'), 'manual')
      assert.equal(showCalls, 1)

      // Clicking status button stops voice cleanly and cleans up popover without initiating drag
      statusBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
      assert.equal(closed, 1)
      assert.equal(hideCalls, 1)
      assert.equal(host.hasAttribute('popover'), false)
    } finally {
      URL.createObjectURL = origCreateURL
      URL.revokeObjectURL = origRevokeURL
      if (prevAudioCtx) Object.defineProperty(globalThis, 'AudioContext', prevAudioCtx)
      else delete (globalThis as Record<string, unknown>).AudioContext
      if (prevWorker) Object.defineProperty(globalThis, 'Worker', prevWorker)
      else delete (globalThis as Record<string, unknown>).Worker
      if (prevWorklet) Object.defineProperty(globalThis, '__OT_AUDIO_WORKLET__', prevWorklet)
      else delete (globalThis as Record<string, unknown>).__OT_AUDIO_WORKLET__
      if (prevSpeech) Object.defineProperty(globalThis, '__OT_SPEECH__', prevSpeech)
      else delete (globalThis as Record<string, unknown>).__OT_SPEECH__
      chromeEnv.restore()
    }
  } finally {
    env.restore()
  }
})
