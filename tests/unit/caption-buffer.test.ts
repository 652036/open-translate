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
