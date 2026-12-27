import test from 'node:test'
import assert from 'node:assert/strict'
import { CaptionBuffer, upcoming, cueText } from '../../src/content/caption-buffer'
import { defaults } from '../../src/shared/settings'
import { installChromeFake } from './helpers/chrome'
import { flush } from './helpers/happy-dom'

function cue(startTime: number, endTime: number, text = 'Line') {
  return { startTime, endTime, text } as VTTCue
}
function track(cues: TextTrackCue[], activeCues: TextTrackCue[] = []) {
  return { mode: 'showing', kind: 'subtitles', cues, activeCues } as unknown as TextTrack
}

test('Lookahead uses a bounded search and reads no historical cue text', () => {
  const count = 100000
  let reads = 0
  const list = new Proxy(
    { length: count },
    {
      get(target, key) {
        if (key === 'length') return target.length
        const start = Number(key)
        reads++
        return {
          startTime: start,
          endTime: start + 0.8,
          get text() {
            return assert.fail('No transcript access')
          },
        }
      },
    },
  ) as unknown as TextTrackCue[]
  const result = upcoming(track(list), 87000.1)
  assert.deepEqual(
    result.map((c) => c.startTime),
    [87001, 87002, 87003],
  )
  assert.ok(reads <= 25)
})

test('Lookahead skips simultaneous speakers, stops at 10 seconds and tolerates unreadable cues', () => {
  const near = cue(2, 4)
  assert.deepEqual(upcoming(track([near, cue(5, 8), cue(7, 9)]), 0), [near])
  assert.deepEqual(upcoming(track([near], [cue(0, 3)]), 1), [])
  const edge = cue(10, 11)
  assert.deepEqual(upcoming(track([edge, cue(11, 13)]), 0), [edge])
  const blocked = track([])
  Object.defineProperty(blocked, 'cues', {
    get() {
      throw new Error('unavailable')
    },
  })
  assert.deepEqual(upcoming(blocked, 2), [])
  assert.equal(cueText(cue(0, 1, ' <b>Hello</b>    world ')), 'Hello world')
  const inaccessible = cue(0, 1)
  inaccessible.getCueAsHTML = () => {
    throw new Error('unavailable')
  }
  assert.equal(cueText(inaccessible), '')
})

function textNode(text: string) {
  return { nodeType: 3, textContent: text }
}

function elemNode(tagName: string, childNodes: unknown[] = []) {
  return {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    childNodes,
    get textContent(): string {
      return (childNodes as Array<{ textContent?: string }>).map((n) => n.textContent ?? '').join('')
    },
  }
}

function fragment(childNodes: unknown[]) {
  return {
    nodeType: 11,
    childNodes,
    get textContent(): string {
      return (childNodes as Array<{ textContent?: string }>).map((n) => n.textContent ?? '').join('')
    },
  }
}

test('cueText strips <rt> and <rp> and preserves <br> in getCueAsHTML DocumentFragment', () => {
  const rubyCue = cue(0, 1, '<ruby>漢字<rt>かんじ</rt></ruby>')
  rubyCue.getCueAsHTML = () =>
    fragment([
      elemNode('ruby', [textNode('漢字'), elemNode('rt', [textNode('かんじ')])]),
    ]) as unknown as DocumentFragment
  assert.equal(cueText(rubyCue), '漢字')

  const rubyRpCue = cue(0, 1, '<ruby>漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>を読む')
  rubyRpCue.getCueAsHTML = () =>
    fragment([
      elemNode('ruby', [
        textNode('漢字'),
        elemNode('rp', [textNode('(')]),
        elemNode('rt', [textNode('かんじ')]),
        elemNode('rp', [textNode(')')]),
      ]),
      textNode('を読む'),
    ]) as unknown as DocumentFragment
  assert.equal(cueText(rubyRpCue), '漢字を読む')

  const brCue = cue(0, 1, 'Hello<br>world')
  brCue.getCueAsHTML = () =>
    fragment([
      elemNode('span', [textNode('Hello')]),
      elemNode('br'),
      elemNode('span', [textNode('world')]),
    ]) as unknown as DocumentFragment
  assert.equal(cueText(brCue), 'Hello world')

  const inlineCue = cue(0, 1, '<span>Hel</span><span>lo</span>')
  inlineCue.getCueAsHTML = () =>
    fragment([
      elemNode('span', [textNode('Hel')]),
      elemNode('span', [textNode('lo')]),
    ]) as unknown as DocumentFragment
  assert.equal(cueText(inlineCue), 'Hello')
})

test('cueText strips <rt>/<rp> (including unclosed WebVTT shorthand) and preserves <br> in string fallback', () => {
  assert.equal(cueText(cue(0, 1, '<ruby>漢字<rt>かんじ</rt></ruby>')), '漢字')
  assert.equal(
    cueText(cue(0, 1, '<ruby>漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>を読む')),
    '漢字を読む',
  )
  // Valid WebVTT shorthand omitting </rt> before </ruby> or next <rt>
  assert.equal(cueText(cue(0, 1, '<ruby>漢字<rt>かんじ</ruby>を読む')), '漢字を読む')
  assert.equal(cueText(cue(0, 1, '<ruby>漢<rt>かん</rt>字<rt>じ</ruby>')), '漢字')
  assert.equal(cueText(cue(0, 1, '<ruby>漢<rt>かん<rt>じ</ruby>')), '漢')
  assert.equal(cueText(cue(0, 1, '<ruby>漢字<rt.furigana><i>かんじ</i></ruby>')), '漢字')
  assert.equal(cueText(cue(0, 1, '<ruby>漢字<rt>かんじ')), '漢字')
  // Line breaks in string fallback
  assert.equal(cueText(cue(0, 1, 'Hello<br>world')), 'Hello world')
  assert.equal(cueText(cue(0, 1, 'Hello<br/>world')), 'Hello world')
  assert.equal(cueText(cue(0, 1, '<ruby>漢字<rt>かんじ</ruby><br>次の行')), '漢字 次の行')
})

function makeVideo(overrides: Partial<HTMLVideoElement> = {}) {
  return {
    paused: false,
    ended: false,
    seeking: false,
    playbackRate: 1,
    srcObject: null,
    mediaKeys: null,
    duration: 120,
    currentTime: 0,
    ...overrides,
  } as unknown as HTMLVideoElement
}

function makeTrack(cues: TextTrackCue[], language = 'en') {
  return { mode: 'showing', kind: 'subtitles', language, cues, activeCues: [] } as unknown as TextTrack
}

test('CaptionBuffer enforces playback guards, concurrency limits, stale cancellation, take validation, and rejected promise retention', async () => {
  const chromeEnv = installChromeFake()
  try {
    const pendingResolvers = new Map<
      string,
      (reply: { ok: true; value: { text: string } } | { ok: false; error: string }) => void
    >()
    const translateCalls: Array<{ text: string; group: string; hint?: string }> = []
    const cancelCalls: string[] = []

    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      if (m.type === 'translate') {
        const data = m.data as { text: string; group: string; hint?: string }
        translateCalls.push({ text: data.text, group: data.group, hint: data.hint })
        return new Promise((resolve) => {
          pendingResolvers.set(data.group, resolve)
        })
      }
      if (m.type === 'cancel') {
        cancelCalls.push(m.data as string)
        return { ok: true, value: true }
      }
      return { ok: true, value: true }
    })

    const settings = { ...defaults('en-US'), target: 'zh-CN' as const, captionPreload: true }
    const buffer = new CaptionBuffer()

    // 1. Concurrency cap of 2: 3 upcoming cues -> only first 2 requested
    const c1 = cue(1, 2, 'First line')
    const c2 = cue(3, 4, 'Second line')
    const c3 = cue(5, 6, 'Third line')
    const t = makeTrack([c1, c2, c3], 'en')
    buffer.fill(makeVideo({ currentTime: 0 }), t, settings, 'Prev')
    assert.equal(translateCalls.length, 2)
    assert.deepEqual(
      translateCalls.map((c) => c.text),
      ['First line', 'Second line'],
    )

    // Calling fill again while both are still pending does not duplicate or exceed limit
    buffer.fill(makeVideo({ currentTime: 0 }), t, settings, 'Prev')
    assert.equal(translateCalls.length, 2)
    assert.equal(cancelCalls.length, 0)

    // Resolve first cue -> settled becomes true -> next fill starts 3rd cue
    const g1 = translateCalls[0].group
    const g2 = translateCalls[1].group
    pendingResolvers.get(g1)!({ ok: true, value: { text: '第一行' } })
    await flush(5)

    buffer.fill(makeVideo({ currentTime: 0 }), t, settings, 'Prev')
    assert.equal(translateCalls.length, 3)
    assert.equal(translateCalls[2].text, 'Third line')
    const g3 = translateCalls[2].group

    // 2. take() exact match returns entry and removes it; second take returns undefined
    const hit = buffer.take(c1, 'First line', 'en', 'Prev')
    assert.ok(hit)
    assert.equal(await hit.result, '第一行')
    assert.equal(buffer.take(c1, 'First line', 'en', 'Prev'), undefined)

    // 3. take() metadata mismatch cancels unsettled entry and returns undefined
    const mismatch = buffer.take(c2, 'Different text', 'en', 'First line')
    assert.equal(mismatch, undefined)
    assert.ok(cancelCalls.includes(g2))

    // 4. Stale cue cancellation when cue metadata changes or leaves window
    c3.text = 'Modified third line'
    buffer.fill(makeVideo({ currentTime: 0 }), makeTrack([c3], 'en'), settings, 'Prev')
    assert.ok(cancelCalls.includes(g3))
    assert.equal(translateCalls.length, 4)
    assert.equal(translateCalls[3].text, 'Modified third line')
    const g4 = translateCalls[3].group

    // 5. Rejected promise retention: reject g4, verify next fill does NOT re-request, and take() returns rejected promise
    pendingResolvers.get(g4)!({ ok: false, error: 'network' })
    await flush(5)
    buffer.fill(makeVideo({ currentTime: 0 }), makeTrack([c3], 'en'), settings, 'Prev')
    assert.equal(translateCalls.length, 4, 'rejected cue must be retained without re-requesting')
    const failedEntry = buffer.take(c3, 'Modified third line', 'en', 'Prev')
    assert.ok(failedEntry)
    await assert.rejects(() => failedEntry.result, /network/)

    // 6. Non-translatable cues are skipped (e.g. punctuation only)
    const punct = cue(1, 2, '...')
    buffer.fill(makeVideo({ currentTime: 0 }), makeTrack([punct], 'en'), settings, '')
    assert.equal(translateCalls.length, 4)

    // 7. Playback guards each clear buffer and cancel unsettled entries
    const guardCases: Array<[string, Partial<HTMLVideoElement>, typeof settings]> = [
      ['captionPreload off', {}, { ...settings, captionPreload: false }],
      ['paused', { paused: true }, settings],
      ['ended', { ended: true }, settings],
      ['seeking', { seeking: true }, settings],
      ['playbackRate <= 0', { playbackRate: 0 }, settings],
      ['srcObject set', { srcObject: {} as MediaProvider }, settings],
      ['mediaKeys set', { mediaKeys: {} as MediaKeys }, settings],
      ['non-finite duration', { duration: Number.POSITIVE_INFINITY }, settings],
      ['zero duration', { duration: 0 }, settings],
    ]
    for (const [label, videoPatch, s] of guardCases) {
      const guardCue = cue(2, 3, `Guard ${label}`)
      const guardTrack = makeTrack([guardCue], 'en')
      buffer.fill(makeVideo({ currentTime: 0 }), guardTrack, settings, '')
      const lastGroup = translateCalls.at(-1)!.group
      buffer.fill(makeVideo({ currentTime: 0, ...videoPatch }), guardTrack, s, '')
      assert.ok(cancelCalls.includes(lastGroup), `guard "${label}" should cancel unsettled group`)
    }

    // 8. clear() cancels unsettled entries but skips already-settled ones
    const sCue = cue(1, 2, 'Settled cue')
    const uCue = cue(3, 4, 'Unsettled cue')
    buffer.fill(makeVideo({ currentTime: 0 }), makeTrack([sCue, uCue], 'en'), settings, '')
    const settledGroup = translateCalls.at(-2)!.group
    const unsettledGroup = translateCalls.at(-1)!.group
    pendingResolvers.get(settledGroup)!({ ok: true, value: { text: '已完成' } })
    await flush(5)
    cancelCalls.length = 0
    buffer.clear()
    assert.deepEqual(cancelCalls, [unsettledGroup])
  } finally {
    chromeEnv.restore()
  }
})
