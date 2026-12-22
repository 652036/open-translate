import test from 'node:test'
import assert from 'node:assert/strict'
import { upcoming, cueText } from '../../src/content/caption-buffer'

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
