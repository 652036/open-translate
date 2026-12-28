import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults } from '../../src/shared/settings'
import type { Segment } from '../../src/content/segments'
import { installChromeFake } from './helpers/chrome'
import { installGMFake } from './helpers/gm'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

test('blur mode supports tap/click and Enter/Space to pin and unpin revealed state', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/reading' })
  try {
    const { renderSegment } = await import('../../src/content/render')
    const p = document.createElement('p')
    p.textContent = 'Original paragraph'
    document.body.append(p)

    const segment: Segment = {
      parent: p,
      nodes: [p.firstChild!],
      text: 'Original paragraph',
      marks: [],
      hint: '',
    }
    const settings = { ...defaults('en-US'), style: 'blur' as const, mode: 'dual' as const }
    const rendered = renderSegment(segment, { text: '翻译段落' }, settings)
    assert.ok(rendered.host?.shadowRoot)

    const content = rendered.host.shadowRoot.querySelector('span.blur') as HTMLElement | null
    assert.ok(content)
    assert.equal(content.tabIndex, 0)
    assert.equal(content.dataset.otRevealed, undefined)

    // Tap/click pins revealed state
    content.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    assert.equal(content.dataset.otRevealed, 'true')

    // Tap/click again unpins (re-blurs)
    content.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    assert.equal(content.dataset.otRevealed, undefined)

    // Enter key pins revealed state
    content.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    assert.equal(content.dataset.otRevealed, 'true')

    // Space key unpins revealed state
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    content.dispatchEvent(space)
    assert.equal(space.defaultPrevented, true)
    assert.equal(content.dataset.otRevealed, undefined)

    rendered.restore()
  } finally {
    await dom.restore()
  }
})

test('Overlay.preview passes captured sentence, pageTitle, and url to rpc add', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/articles/srs' })
  const chromeEnv = installChromeFake()
  try {
    document.title = 'Spaced Repetition Guide'
    const addCalls: unknown[] = []
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      if (m.type === 'translate') return { ok: true, value: { text: '间隔重复' } }
      if (m.type === 'add') {
        addCalls.push(m.data)
        return { ok: true, value: true }
      }
      return { ok: true, value: true }
    })

    const { Overlay } = await import('../../src/content/overlay')
    const overlay = new Overlay(defaults('en-US'))
    const root = dom.closedRoots.get(overlay.host)!
    await overlay.preview('spaced repetition', new DOMRect(10, 10, 80, 20), undefined, {
      sentence: 'Learners use spaced repetition to retain vocabulary.',
    })

    const saveBtn = [...root.querySelectorAll('.panel .buttons button')].find((b) =>
      /Save|收藏/.test(b.textContent ?? ''),
    ) as HTMLButtonElement | undefined
    assert.ok(saveBtn)
    saveBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(15)

    assert.equal(addCalls.length, 1)
    assert.deepEqual(addCalls[0], {
      original: 'spaced repetition',
      translation: '间隔重复',
      source: 'auto',
      target: 'en',
      context: 'Learners use spaced repetition to retain vocabulary.',
      pageTitle: 'Spaced Repetition Guide',
      url: 'https://example.com/articles/srs',
    })
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Userscript ManagerRuntime handles updateBookmark for SM-2 grades and tags', async () => {
  const gm = installGMFake({ hostname: 'example.com' })
  try {
    const { ManagerRuntime } = await import('../../src/userscript/runtime')
    const runtime = new ManagerRuntime()
    await runtime.send({
      type: 'add',
      data: {
        original: 'ubiquitous',
        translation: '无处不在的',
        source: 'en',
        target: 'zh-CN',
        context: 'Smartphones have become ubiquitous.',
        pageTitle: 'Tech Essay',
        url: 'https://example.com/tech',
      },
    })
    const items = (await runtime.send({ type: 'items', data: undefined })) as Array<{
      id: string
      context?: string
      tags?: string[]
      reps?: number
      interval?: number
      due?: number
    }>
    assert.equal(items.length, 1)
    assert.equal(items[0].context, 'Smartphones have become ubiquitous.')

    const updated = (await runtime.send({
      type: 'updateBookmark',
      data: {
        id: items[0].id,
        tags: ['essay', 'vocab'],
        reps: 1,
        interval: 1,
        ease: 2.5,
        due: 1_800_000_000_000,
        lapses: 0,
      },
    })) as typeof items
    assert.deepEqual(updated[0].tags, ['essay', 'vocab'])
    assert.equal(updated[0].reps, 1)
    assert.equal(updated[0].interval, 1)
    assert.equal(updated[0].due, 1_800_000_000_000)
  } finally {
    gm.restore()
  }
})
