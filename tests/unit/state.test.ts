import test from 'node:test'
import assert from 'node:assert/strict'
import {
  approved,
  publicConfig,
  secret,
  signature,
  withBookmark,
  withBookmarkUpdate,
  withSettings,
  type State,
} from '../../src/shared/state'
import { defaults, importPreferences, normalizeSettings } from '../../src/shared/settings'

function baseState(overrides: Partial<State> = {}): State {
  return {
    settings: normalizeSettings(undefined, 'en-US'),
    vault: {},
    approved: '',
    connectionId: 'conn-1',
    ...overrides,
  }
}

test('state signature, secret binding, approval, and publicConfig', () => {
  const initial = baseState()
  assert.equal(approved(initial), false)
  assert.equal(secret(initial, 'openai'), undefined)

  const nativeState = withSettings(initial, { patch: { provider: 'native' } })
  assert.equal(approved(nativeState), true)
  assert.equal(publicConfig(nativeState).approved, true)
  assert.deepEqual(publicConfig(nativeState).configured, [])

  const withKey = withSettings(initial, {
    patch: {
      provider: 'custom',
      profiles: { custom: { url: 'https://api.a.example/v1/chat/completions', model: 'm1' } },
    },
    secret: '  sk-test-123  ',
    approve: true,
  })
  assert.equal(secret(withKey, 'custom'), 'sk-test-123')
  assert.equal(approved(withKey), true)
  assert.equal(withKey.approved, signature(withKey.settings))
  assert.notEqual(withKey.connectionId, initial.connectionId)
  assert.deepEqual(publicConfig(withKey).configured, ['custom'])

  // Changing endpoint invalidates the stored credential bound to the old URL.
  const movedEndpoint = withSettings(withKey, {
    patch: {
      profiles: { custom: { url: 'https://api.b.example/v1/chat/completions', model: 'm1' } },
    },
  })
  assert.equal(secret(movedEndpoint, 'custom'), undefined)
  assert.equal(approved(movedEndpoint), false)
  assert.notEqual(movedEndpoint.connectionId, withKey.connectionId)

  // Clearing a secret deletes it from the vault.
  const cleared = withSettings(withKey, { patch: {}, secret: '   ' })
  assert.equal(secret(cleared, 'custom'), undefined)

  // Revoking consent clears approval and rotates connectionId.
  const revoked = withSettings(withKey, { patch: {} }, true)
  assert.equal(approved(revoked), false)
  assert.notEqual(revoked.connectionId, withKey.connectionId)
})

test('withSettings rejects invalid keys and unconfigured paid approvals', () => {
  const initial = baseState()
  assert.throws(
    () => withSettings(initial, { patch: { provider: 'openai' }, secret: 'bad\nkey' }),
    /key/,
  )
  assert.throws(
    () => withSettings(initial, { patch: { provider: 'openai' }, secret: 'x'.repeat(4097) }),
    /key/,
  )
  assert.throws(() => withSettings(initial, { patch: { provider: 'openai' }, approve: true }), /key/)

  // Non-connection settings change preserves approval and connectionId.
  const approvedGoogle = withSettings(initial, { patch: { provider: 'google' }, approve: true })
  const renamed = withSettings(approvedGoogle, { patch: { target: 'ja' } })
  assert.equal(renamed.connectionId, approvedGoogle.connectionId)
  assert.equal(approved(renamed), true)
})

test('withBookmark deduplicates, validates length, and enforces collection limits', () => {
  const first = withBookmark([], {
    original: 'Hello',
    translation: '你好',
    source: 'en',
    target: 'zh-CN',
  })
  assert.equal(first.length, 1)
  assert.equal(first[0].original, 'Hello')

  // Same original + target replaces older entry and moves to front.
  const second = withBookmark(first, {
    original: 'World',
    translation: '世界',
    source: 'en',
    target: 'zh-CN',
  })
  const updated = withBookmark(second, {
    original: 'Hello',
    translation: '您好',
    source: 'en',
    target: 'zh-CN',
  })
  assert.equal(updated.length, 2)
  assert.equal(updated[0].translation, '您好')
  assert.equal(updated[1].original, 'World')

  assert.throws(
    () => withBookmark([], { original: '   ', translation: 'x', source: 'en', target: 'zh-CN' }),
    /empty/,
  )
  assert.throws(
    () =>
      withBookmark([], {
        original: 'a'.repeat(5001),
        translation: 'x',
        source: 'en',
        target: 'zh-CN',
      }),
    /length/,
  )
  assert.throws(
    () =>
      withBookmark([], {
        original: 'a',
        translation: 'b'.repeat(10001),
        source: 'en',
        target: 'zh-CN',
      }),
    /length/,
  )

  const full = Array.from({ length: 2000 }, (_, i) => ({
    id: String(i),
    original: 'o' + i,
    translation: 't' + i,
    source: 'en' as const,
    target: 'zh-CN' as const,
    created: i,
  }))
  assert.throws(
    () =>
      withBookmark(full, {
        original: 'new-item',
        translation: '新条目',
        source: 'en',
        target: 'zh-CN',
      }),
    /large/,
  )
})

test('autoTranslate defaults to false, normalizes booleans, and is preserved across importPreferences', () => {
  assert.equal(defaults('en-US').autoTranslate, false)
  assert.equal(normalizeSettings({ autoTranslate: true }, 'en-US').autoTranslate, true)
  assert.equal(normalizeSettings({ autoTranslate: 'yes' }, 'en-US').autoTranslate, false)

  const localOff = defaults('en-US')
  const importedFromRemoteOn = importPreferences(
    { version: 1, preferences: { autoTranslate: true, tone: 'concise' } },
    localOff,
  )
  assert.equal(importedFromRemoteOn.autoTranslate, false)
  assert.equal(importedFromRemoteOn.tone, 'concise')

  const localOn = { ...defaults('en-US'), autoTranslate: true }
  const importedFromRemoteOff = importPreferences(
    { version: 1, preferences: { autoTranslate: false } },
    localOn,
  )
  assert.equal(importedFromRemoteOff.autoTranslate, true)
})

test('withBookmark sanitizes context, pageTitle, URL, and tags and preserves SM-2 stats on re-save', () => {
  const longQueryUrl = 'https://example.com/article?q=' + 'x'.repeat(600) + '#section'
  const saved = withBookmark([], {
    original: 'resilient',
    translation: '有韧性的',
    source: 'en',
    target: 'zh-CN',
    context: '  The system remained resilient under heavy load.  ' + 'a'.repeat(400),
    pageTitle: '  Architecture Notes  ' + 'b'.repeat(200),
    url: longQueryUrl,
    tags: ['  tech ', 'Tech', 'reading', ''],
  })
  assert.equal(saved.length, 1)
  assert.equal(saved[0].context?.length, 320)
  assert.equal(saved[0].pageTitle?.length, 160)
  assert.equal(saved[0].url, 'https://example.com/article')
  assert.deepEqual(saved[0].tags, ['tech', 'reading'])

  // Non-HTTP(S) internal extension URLs are never saved
  const internal = withBookmark([], {
    original: 'local',
    translation: '本地',
    source: 'en',
    target: 'zh-CN',
    url: 'chrome-extension://abcdef/app.html#text',
  })
  assert.equal(internal[0].url, undefined)

  // Updating SM-2 stats and then re-saving the same phrase preserves SM-2 stats and tags
  const reviewed = withBookmarkUpdate(saved, {
    id: saved[0].id,
    reps: 2,
    interval: 6,
    ease: 2.65,
    due: 1_900_000_000_000,
    lapses: 1,
    tags: ['architecture', 'core'],
  })
  assert.equal(reviewed[0].reps, 2)
  assert.equal(reviewed[0].interval, 6)
  assert.equal(reviewed[0].ease, 2.65)
  assert.equal(reviewed[0].due, 1_900_000_000_000)
  assert.equal(reviewed[0].lapses, 1)
  assert.deepEqual(reviewed[0].tags, ['architecture', 'core'])

  const resaved = withBookmark(reviewed, {
    original: 'resilient',
    translation: '有弹性的',
    source: 'en',
    target: 'zh-CN',
    url: 'https://example.com/updated',
  })
  assert.equal(resaved.length, 1)
  assert.equal(resaved[0].translation, '有弹性的')
  assert.equal(resaved[0].url, 'https://example.com/updated')
  assert.equal(resaved[0].reps, 2)
  assert.equal(resaved[0].interval, 6)
  assert.equal(resaved[0].ease, 2.65)
  assert.equal(resaved[0].due, 1_900_000_000_000)
  assert.equal(resaved[0].lapses, 1)
  assert.deepEqual(resaved[0].tags, ['architecture', 'core'])
})
