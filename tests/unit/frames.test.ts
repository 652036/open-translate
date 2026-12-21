import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregatePageState, type PageState } from '../../src/shared/messages'
import { signEnvelope, verifyEnvelope } from '../../src/userscript/frames'

function makeState(overrides: Partial<PageState> = {}): PageState {
  return {
    running: false,
    busy: false,
    total: 0,
    done: 0,
    failed: 0,
    captions: false,
    blocked: false,
    scope: 'article',
    host: 'top.example',
    ...overrides,
  }
}

test('aggregatePageState sums segment counts and combines frame flags while preserving top-frame metadata', () => {
  const top = makeState({
    running: true,
    busy: false,
    total: 3,
    done: 2,
    failed: 0,
    captions: false,
    voice: undefined,
    host: 'top.example',
    detected: 'en',
  })
  const sameOrigin = makeState({
    running: true,
    busy: true,
    total: 2,
    done: 2,
    failed: 0,
    captions: false,
    voice: false,
    host: 'top.example',
  })
  const crossOrigin = makeState({
    running: true,
    busy: false,
    total: 4,
    done: 3,
    failed: 1,
    captions: true,
    voice: true,
    lastError: 'rate',
    blocked: true,
    host: 'embed.other',
  })

  const combined = aggregatePageState(top, [sameOrigin, crossOrigin])
  assert.equal(combined.total, 9)
  assert.equal(combined.done, 7)
  assert.equal(combined.failed, 1)
  assert.equal(combined.running, true)
  assert.equal(combined.busy, true)
  assert.equal(combined.captions, true)
  assert.equal(combined.voice, true)
  assert.equal(combined.lastError, 'rate')
  assert.equal(combined.host, 'top.example')
  assert.equal(combined.blocked, false)
  assert.equal(combined.detected, 'en')
})

test('aggregatePageState returns top state unchanged when there are no subframes', () => {
  const top = makeState({ running: true, total: 5, done: 5 })
  assert.equal(aggregatePageState(top, []), top)
})

test('userscript frame IPC signs and verifies envelopes and rejects forged, tampered, replayed, or wrong-tab messages', () => {
  const secret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  const seen = new Map<string, number>()

  const valid = signEnvelope(secret, 'tab-1', 'frame-a', 1, { kind: 'hello' })
  const verified = verifyEnvelope(valid, secret, 'tab-1', seen)
  assert.ok(verified)
  assert.equal(verified.frameId, 'frame-a')

  // Replay with same seq is rejected
  assert.equal(verifyEnvelope(valid, secret, 'tab-1', seen), undefined)

  // Tampered payload is rejected
  const next = signEnvelope(secret, 'tab-1', 'frame-a', 2, {
    kind: 'action',
    action: 'start',
    topHost: 'top.example',
    topBlocked: false,
  })
  const tampered = { ...next, payload: { ...next.payload, action: 'full' } }
  assert.equal(verifyEnvelope(tampered, secret, 'tab-1', seen), undefined)

  // Forged message with wrong secret is rejected
  const forged = signEnvelope(
    'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
    'tab-1',
    'frame-a',
    3,
    { kind: 'requestAction', action: 'toggle' },
  )
  assert.equal(verifyEnvelope(forged, secret, 'tab-1', seen), undefined)

  // Wrong tabId is rejected
  const otherTab = signEnvelope(secret, 'tab-2', 'frame-a', 4, {
    kind: 'requestAction',
    action: 'toggle',
  })
  assert.equal(verifyEnvelope(otherTab, secret, 'tab-1', seen), undefined)

  // Valid higher seq still succeeds because rejected messages did not advance seenSeq
  assert.ok(verifyEnvelope(next, secret, 'tab-1', seen))
})
