import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults } from '../../src/shared/settings'
import type { Config, PageState } from '../../src/shared/messages'
import type { DockOptions, DockPanel } from '../../src/userscript/dock'
import { installChromeFake } from './helpers/chrome'
import { installGMFake } from './helpers/gm'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

function makePage(overrides: Partial<PageState> = {}): PageState {
  return {
    running: false,
    busy: false,
    total: 0,
    done: 0,
    failed: 0,
    captions: false,
    blocked: false,
    scope: 'article',
    host: 'example.com',
    ...overrides,
  }
}

function makePointer(
  type: string,
  opts: {
    pointerId?: number
    pointerType?: string
    isPrimary?: boolean
    button?: number
    buttons?: number
    clientX?: number
    clientY?: number
    trusted?: boolean
  } = {},
) {
  const bubbles = type !== 'pointerenter' && type !== 'pointerleave'
  const ev = new PointerEvent(type, {
    bubbles,
    cancelable: true,
    pointerId: opts.pointerId ?? 1,
    pointerType: opts.pointerType ?? 'mouse',
    button: opts.button ?? 0,
    buttons: opts.buttons ?? 0,
    clientX: opts.clientX ?? 0,
    clientY: opts.clientY ?? 0,
  })
  Object.defineProperty(ev, 'isPrimary', {
    value: opts.isPrimary ?? true,
    configurable: true,
  })
  return opts.trusted === false ? ev : trustedEvent(ev)
}

function mountConfig(
  chromeEnv: ReturnType<typeof installChromeFake>,
  overrides: { approved?: boolean; settings?: Partial<Config['settings']> } = {},
) {
  const config: Config = {
    settings: { ...defaults('en-US'), ...overrides.settings },
    approved: overrides.approved ?? true,
    configured: [],
  }
  chromeEnv.setRuntimeSendHandler((msg) => {
    const m = msg as { type: string }
    if (m.type === 'config') return { ok: true, value: structuredClone(config) }
    return { ok: true, value: true }
  })
}

function installControlledTimers() {
  const origWinSet = window.setTimeout.bind(window)
  const origWinClear = window.clearTimeout.bind(window)
  const origGlobalClear = globalThis.clearTimeout
  const pending = new Map<number, { fn: () => void; delay: number }>()
  let nextId = 50000

  window.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
    if ((delay === 170 || delay === 500) && typeof fn === 'function') {
      const id = ++nextId
      pending.set(id, { fn: () => fn(...args), delay })
      return id
    }
    return origWinSet(fn, delay, ...args)
  }) as typeof window.setTimeout

  const clear = (id?: number) => {
    if (typeof id === 'number' && pending.has(id)) {
      pending.delete(id)
      return
    }
    origGlobalClear(id)
  }
  window.clearTimeout = clear as typeof window.clearTimeout
  globalThis.clearTimeout = clear as typeof globalThis.clearTimeout

  return {
    pending,
    fire(delay: number) {
      for (const [id, entry] of [...pending]) {
        if (entry.delay === delay) {
          pending.delete(id)
          entry.fn()
        }
      }
    },
    restore() {
      pending.clear()
      window.setTimeout = origWinSet
      window.clearTimeout = origWinClear
      globalThis.clearTimeout = origGlobalClear
    },
  }
}

test('getDock normalizes defaults, clamps y/opacity, validates viewport, and filters hidden hosts', async () => {
  const gm = installGMFake({ hostname: 'example.com' })
  // Install Happy DOM before first import of dock.tsx so preact/hooks sees requestAnimationFrame.
  const dom = installHappyDOM({ url: 'https://example.com/' })
  try {
    const { getDock } = await import('../../src/userscript/dock')
    const { dockKey } = await import('../../src/userscript/runtime')

    // Defaults when storage is empty
    assert.deepEqual(getDock(), {
      side: 'right',
      y: 0.43,
      viewport: undefined,
      opacity: 70,
      small: false,
      click: 'translate',
      hidden: [],
    })

    // Valid values with clamping and viewport validation
    gm.values.set(
      dockKey,
      JSON.stringify({
        side: 'left',
        y: 1.5,
        viewport: { width: 390, height: 844 },
        opacity: 10,
        small: true,
        click: 'panel',
        hidden: ['a.com', 123, null, 'b.com'],
      }),
    )
    assert.deepEqual(getDock(), {
      side: 'left',
      y: 1,
      viewport: { width: 390, height: 844 },
      opacity: 30,
      small: true,
      click: 'panel',
      hidden: ['a.com', 'b.com'],
    })

    // Invalid viewport rejected and hidden capped at last 500
    const many = Array.from({ length: 505 }, (_, i) => `h${i}.example`)
    gm.values.set(
      dockKey,
      JSON.stringify({
        y: -0.5,
        opacity: 250,
        viewport: { width: 0, height: 40000 },
        hidden: many,
      }),
    )
    const normalized = getDock()
    assert.equal(normalized.y, 0)
    assert.equal(normalized.opacity, 100)
    assert.equal(normalized.viewport, undefined)
    assert.equal(normalized.hidden.length, 500)
    assert.equal(normalized.hidden[0], 'h5.example')
  } finally {
    await dom.restore()
    gm.restore()
  }
})

test('Dock renders states, hover/focus reveal, delayed hide, and toolbar actions', async () => {
  const gm = installGMFake({ hostname: 'example.com' })
  const dom = installHappyDOM({ url: 'https://example.com/', width: 1200, height: 800 })
  const chromeEnv = installChromeFake()
  const timers = installControlledTimers()
  const container = document.createElement('div')
  document.body.append(container)
  try {
    mountConfig(chromeEnv, { approved: false, settings: { pageCaptions: true } })
    const { Provider } = await import('../../src/ui/common')
    const { Dock, getDock } = await import('../../src/userscript/dock')

    const panels: DockPanel[] = []
    let toggles = 0

    const baseOptions: DockOptions = { ...getDock(), small: true, side: 'left', opacity: 80 }
    const mountDock = (props: {
      options?: DockOptions
      page?: PageState
      opened?: boolean
      center?: number
    }) => {
      render(
        <Provider>
          <Dock
            options={props.options ?? baseOptions}
            page={props.page ?? makePage()}
            update={() => {}}
            toggle={() => toggles++}
            panel={(p) => panels.push(p)}
            close={() => {}}
            opened={props.opened ?? false}
            height={800}
            center={props.center ?? 40}
          />
        </Provider>,
        container,
      )
    }

    // 1. Unapproved disclosure + top < 96 (.below) + small + left
    mountDock({ center: 40 })
    await flush(25)

    const dockEl = () => container.querySelector<HTMLElement>('.ot-dock')!
    const ballEl = () => container.querySelector<HTMLButtonElement>('[data-ot-ball]')!
    assert.ok(dockEl().classList.contains('left'))
    assert.ok(dockEl().classList.contains('mini'))
    assert.ok(ballEl().getAttribute('aria-description')?.includes('captions'))

    // Non-mouse pointerenter does not reveal
    dockEl().dispatchEvent(makePointer('pointerenter', { pointerType: 'touch' }))
    await flush(10)
    assert.equal(dockEl().classList.contains('hot'), false)

    // Mouse pointerenter reveals hot state and tooltip with .below (top < 96)
    dockEl().dispatchEvent(makePointer('pointerenter', { pointerType: 'mouse' }))
    await flush(10)
    assert.equal(dockEl().classList.contains('hot'), true)
    assert.ok(container.querySelector('.ot-tip.below'))

    // pointerleave schedules 170ms delayed hide; re-entering cancels it
    dockEl().dispatchEvent(makePointer('pointerleave', { pointerType: 'mouse' }))
    assert.equal(timers.pending.size, 1)
    dockEl().dispatchEvent(makePointer('pointerenter', { pointerType: 'mouse' }))
    assert.equal(timers.pending.size, 0)
    assert.equal(dockEl().classList.contains('hot'), true)

    // pointerleave -> fire 170ms timer -> hides
    dockEl().dispatchEvent(makePointer('pointerleave', { pointerType: 'mouse' }))
    timers.fire(170)
    await flush(10)
    assert.equal(dockEl().classList.contains('hot'), false)

    // focusin on :focus-visible reveals; focusout inside does not hide; focusout outside hides
    const origMatches = ballEl().matches.bind(ballEl())
    ballEl().matches = ((sel: string) =>
      sel === ':focus-visible' ? true : origMatches(sel)) as Element['matches']
    ballEl().dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await flush(10)
    assert.equal(dockEl().classList.contains('hot'), true)

    const toolButtons = [...container.querySelectorAll<HTMLButtonElement>('.ot-tools button')]
    assert.equal(toolButtons.length, 3)

    // focusout moving to a child inside dock keeps it hot
    dockEl().dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: toolButtons[0] }))
    assert.equal(timers.pending.size, 0)

    // focusout moving outside dock schedules delayed hide
    dockEl().dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }))
    timers.fire(170)
    await flush(10)
    assert.equal(dockEl().classList.contains('hot'), false)

    // Toolbar buttons: untrusted clicks ignored, trusted clicks open quick/library/hide
    toolButtons[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    toolButtons[1].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    toolButtons[2].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    assert.deepEqual(panels, [])

    toolButtons[0].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    toolButtons[1].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    toolButtons[2].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.deepEqual(panels, ['quick', 'library', 'hide'])

    // Settings button hover 500ms menuDelay: pointerleave and pointerdown cancel; letting it fire opens quick
    panels.length = 0
    toolButtons[0].dispatchEvent(makePointer('pointerenter', { pointerType: 'mouse', buttons: 0 }))
    assert.equal(timers.pending.size, 1)
    toolButtons[0].dispatchEvent(makePointer('pointerleave', { pointerType: 'mouse' }))
    assert.equal(timers.pending.size, 0)

    toolButtons[0].dispatchEvent(makePointer('pointerenter', { pointerType: 'mouse', buttons: 0 }))
    toolButtons[0].dispatchEvent(makePointer('pointerdown', { pointerType: 'mouse' }))
    assert.equal(timers.pending.size, 0)

    toolButtons[0].dispatchEvent(makePointer('pointerenter', { pointerType: 'mouse', buttons: 0 }))
    timers.fire(500)
    await flush(10)
    assert.deepEqual(panels, ['quick'])

    // Running + busy + failed flag + opened hides tools/tip and clears pending menuDelay
    toolButtons[0].dispatchEvent(makePointer('pointerenter', { pointerType: 'mouse', buttons: 0 }))
    mountDock({
      opened: true,
      page: makePage({ running: true, busy: true, failed: 2 }),
      options: { ...baseOptions, click: 'panel' },
    })
    await flush(15)
    assert.equal(timers.pending.size, 0)
    assert.equal(container.querySelector('.ot-tools'), null)
    assert.ok(ballEl().classList.contains('active'))
    assert.ok(ballEl().classList.contains('loading-page'))
    assert.ok(ballEl().querySelector('.ot-flag'))

    // Trusted click when options.click === 'panel' opens 'quick'; untrusted ignored
    panels.length = 0
    ballEl().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    assert.deepEqual(panels, [])
    ballEl().dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    assert.deepEqual(panels, ['quick'])
  } finally {
    render(null, container)
    await flush(15)
    timers.restore()
    chromeEnv.restore()
    await dom.restore()
    gm.restore()
  }
})

test('Dock handles pointer drag threshold, edge snapping, coarse-pointer viewport, hold, touch, cancel, contextmenu, and keyboard click', async () => {
  const gm = installGMFake({ hostname: 'example.com' })
  const dom = installHappyDOM({ url: 'https://example.com/', width: 1000, height: 800 })
  const chromeEnv = installChromeFake()
  const timers = installControlledTimers()
  const container = document.createElement('div')
  document.body.append(container)
  try {
    mountConfig(chromeEnv, { approved: false, settings: { pageCaptions: false } })
    const { Provider } = await import('../../src/ui/common')
    const { Dock, getDock } = await import('../../src/userscript/dock')

    const updates: Array<Partial<DockOptions>> = []
    const panels: DockPanel[] = []
    let toggles = 0
    let closes = 0

    render(
      <Provider>
        <Dock
          options={getDock()}
          page={makePage()}
          update={(patch) => updates.push(patch)}
          toggle={() => toggles++}
          panel={(p) => panels.push(p)}
          close={() => closes++}
          opened={false}
          height={800}
          center={350}
        />
      </Provider>,
      container,
    )
    await flush(25)

    const dock = container.querySelector<HTMLElement>('.ot-dock')!
    const ball = container.querySelector<HTMLButtonElement>('[data-ot-ball]')!
    ball.getBoundingClientRect = () => new DOMRect(956, 328, 44, 44)

    const capturedPointers: number[] = []
    ball.setPointerCapture = (id: number) => {
      capturedPointers.push(id)
    }

    // 1. PointerDown guards: untrusted, non-left button, and non-primary are ignored
    ball.dispatchEvent(makePointer('pointerdown', { trusted: false, pointerId: 10 }))
    ball.dispatchEvent(makePointer('pointerdown', { button: 2, pointerId: 11 }))
    ball.dispatchEvent(makePointer('pointerdown', { isPrimary: false, pointerId: 12 }))
    assert.deepEqual(capturedPointers, [])

    // 2. Movement below 7px threshold does NOT start drag or call close/update
    ball.dispatchEvent(makePointer('pointerdown', { pointerId: 1, clientX: 970, clientY: 350 }))
    assert.deepEqual(capturedPointers, [1])
    // Mismatched pointerId ignored
    ball.dispatchEvent(makePointer('pointermove', { pointerId: 99, clientX: 500, clientY: 500 }))
    ball.dispatchEvent(makePointer('pointermove', { pointerId: 1, clientX: 974, clientY: 353 })) // hypot(4,3) = 5 < 7
    await flush(10)
    assert.equal(dock.classList.contains('dragging'), false)
    assert.equal(closes, 0)
    ball.dispatchEvent(makePointer('pointerup', { pointerId: 1, clientX: 974, clientY: 353 }))
    assert.equal(updates.length, 0)

    // Mouse click immediately after non-drag pointerup activates toggle()
    ball.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    assert.equal(toggles, 1)

    // 3. Drag >= 7px snaps to left edge, records coarse viewport when matched, suppresses mouse click, allows keyboard click
    dom.setMediaMatches((q) => q === '(pointer: coarse)')
    ball.dispatchEvent(makePointer('pointerdown', { pointerId: 2, clientX: 970, clientY: 350 }))
    ball.dispatchEvent(makePointer('pointermove', { pointerId: 2, clientX: 120, clientY: 200 }))
    await flush(10)
    assert.equal(closes, 1)
    assert.equal(dock.classList.contains('dragging'), true)
    assert.equal(timers.pending.size, 0, 'dragging must cancel 500ms hold timer')

    ball.dispatchEvent(makePointer('pointerup', { pointerId: 2, clientX: 120, clientY: 200 }))
    await flush(10)
    assert.equal(dock.classList.contains('dragging'), false)
    assert.equal(updates.length, 1)
    assert.equal(updates[0].side, 'left')
    assert.deepEqual(updates[0].viewport, { width: 1000, height: 800 })

    // Mouse click suppressed during skip window after drag
    ball.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    assert.equal(toggles, 1)
    // Keyboard click (detail === 0) is NOT suppressed
    ball.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true, detail: 0 })))
    assert.equal(toggles, 2)

    // 4. Touch drag snaps to right edge (viewport undefined when fine pointer) AND opens quick panel on release
    dom.setMediaMatches(() => false)
    ball.dispatchEvent(
      makePointer('pointerdown', { pointerId: 3, pointerType: 'touch', clientX: 970, clientY: 350 }),
    )
    ball.dispatchEvent(
      makePointer('pointermove', { pointerId: 3, pointerType: 'touch', clientX: 850, clientY: 420 }),
    )
    ball.dispatchEvent(
      makePointer('pointerup', { pointerId: 3, pointerType: 'touch', clientX: 850, clientY: 420 }),
    )
    await flush(10)
    assert.equal(updates.at(-1)?.side, 'right')
    assert.equal(updates.at(-1)?.viewport, undefined)
    assert.deepEqual(panels, ['quick'])

    // 5. onTouchStart prevents default only when trusted & cancelable; touch tap activates and suppresses click
    const untrustedTouch = new Event('touchstart', { bubbles: true, cancelable: true })
    ball.dispatchEvent(untrustedTouch)
    assert.equal(untrustedTouch.defaultPrevented, false)

    const trustedTouch = trustedEvent(new Event('touchstart', { bubbles: true, cancelable: true }))
    ball.dispatchEvent(trustedTouch)
    assert.equal(trustedTouch.defaultPrevented, true)

    ball.dispatchEvent(
      makePointer('pointerdown', { pointerId: 4, pointerType: 'touch', clientX: 970, clientY: 350 }),
    )
    ball.dispatchEvent(
      makePointer('pointerup', { pointerId: 4, pointerType: 'touch', clientX: 970, clientY: 350 }),
    )
    assert.equal(toggles, 3)
    // Delayed compatibility mouse click is suppressed
    ball.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    assert.equal(toggles, 3)

    // 6. 500ms long-press hold opens 'quick', blocks pointermove, contextmenu, and follow-up click
    panels.length = 0
    ball.dispatchEvent(makePointer('pointerdown', { pointerId: 5, clientX: 970, clientY: 350 }))
    timers.fire(500)
    await flush(10)
    assert.deepEqual(panels, ['quick'])

    // pointermove after hold is ignored
    ball.dispatchEvent(makePointer('pointermove', { pointerId: 5, clientX: 200, clientY: 200 }))
    assert.equal(dock.classList.contains('dragging'), false)

    // contextmenu while held is suppressed
    const heldMenu = trustedEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    ball.dispatchEvent(heldMenu)
    assert.equal(heldMenu.defaultPrevented, true)
    assert.deepEqual(panels, ['quick'])

    ball.dispatchEvent(makePointer('pointerup', { pointerId: 5, clientX: 970, clientY: 350 }))
    ball.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    assert.equal(toggles, 3)

    // 7. Standalone trusted contextmenu opens 'quick'; untrusted contextmenu does not
    panels.length = 0
    const untrustedMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    ball.dispatchEvent(untrustedMenu)
    assert.equal(untrustedMenu.defaultPrevented, true)
    assert.deepEqual(panels, [])

    const trustedMenu = trustedEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    ball.dispatchEvent(trustedMenu)
    assert.deepEqual(panels, ['quick'])

    // 8. onPointerCancel clears hold/dragging and suppresses subsequent click
    ball.dispatchEvent(makePointer('pointerdown', { pointerId: 6, clientX: 970, clientY: 350 }))
    ball.dispatchEvent(makePointer('pointermove', { pointerId: 6, clientX: 500, clientY: 400 }))
    await flush(10)
    assert.equal(dock.classList.contains('dragging'), true)
    ball.dispatchEvent(makePointer('pointercancel', { pointerId: 6 }))
    await flush(10)
    assert.equal(dock.classList.contains('dragging'), false)
    ball.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    assert.equal(toggles, 3)

    // Unmount cleans up any active timers
    ball.dispatchEvent(makePointer('pointerdown', { pointerId: 7, clientX: 970, clientY: 350 }))
    assert.equal(timers.pending.size, 1)
    render(null, container)
    await flush(15)
    assert.equal(timers.pending.size, 0)
  } finally {
    render(null, container)
    await flush(15)
    timers.restore()
    chromeEnv.restore()
    await dom.restore()
    gm.restore()
  }
})
