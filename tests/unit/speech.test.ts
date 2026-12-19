import assert from 'node:assert/strict'
import test from 'node:test'
import { SpeechPhrases } from '../../src/content/speech-phrases'

test('speech previews use audio duration, withhold fragments and preserve short complete answers', () => {
  const turns = new SpeechPhrases()
  for (let i = 0; i < 40; i++) assert.equal(turns.accept('the', false, 0), false)
  assert.equal(turns.accept('the', true, 0), false)
  assert.equal(turns.accept('yes', true, 0), true)
  assert.equal(turns.accept('stop now', true, 0), true)
  for (let i = 0; i < 25; i++) assert.equal(turns.accept('ready for the', false, 0), false)
  assert.equal(turns.accept('ready for the train', true, 0), true)
})
test('speech waits for recognition to catch up, deduplicates previews and forgets them on seek', () => {
  const turns = new SpeechPhrases()
  const phrase = 'we should be there in twenty minutes'
  for (let i = 0; i < 16; i++) assert.equal(turns.accept(phrase, false, 5), false)
  assert.equal(turns.accept(phrase, false, 0), true)
  for (let i = 0; i < 32; i++) assert.equal(turns.accept(phrase, false, 0), false)
  turns.reset()
  for (let i = 0; i < 7; i++) assert.equal(turns.accept(phrase, false, 0), false)
  assert.equal(turns.accept(phrase, false, 0), true)
  assert.equal(turns.accept('we should be there in thirty minutes', true, 0), true)
})
