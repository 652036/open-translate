import test from 'node:test'
import assert from 'node:assert/strict'
import {
  approved,
  publicConfig,
  secret,
  signature,
  withBookmark,
  withSettings,
  withTerm,
  type State,
} from '../../src/shared/state'
import {
  defaults,
  findTermConflicts,
  importPreferences,
  normalizeSettings,
  type GlossarySet,
  type Term,
} from '../../src/shared/settings'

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

test('normalizeSettings and importPreferences support glossarySets, rule flags, and legacy flat terms', () => {
  const normalized = normalizeSettings(
    {
      glossarySets: [
        { id: 'rust', name: 'Rust', enabled: false },
        { id: 'rust', name: 'Duplicate ID', enabled: true },
        { id: '', name: 'Missing ID', enabled: true },
      ],
      glossary: [
        { from: 'Go', to: '', caseSensitive: true, doNotTranslate: true },
        { from: 'Crate', to: '包', setId: 'rust', enabled: false },
        { from: 'Orphan', to: '孤立', setId: 'unknown-set' },
        { from: 'Legacy', to: '旧词条' },
        { from: 'InvalidEmpty', to: '' },
      ],
    },
    'en-US',
  )
  assert.deepEqual(normalized.glossarySets, [{ id: 'rust', name: 'Rust', enabled: false }])
  assert.deepEqual(normalized.glossary, [
    { from: 'Go', to: '', target: undefined, caseSensitive: true, doNotTranslate: true },
    { from: 'Crate', to: '包', target: undefined, enabled: false, setId: 'rust' },
    { from: 'Orphan', to: '孤立', target: undefined },
    { from: 'Legacy', to: '旧词条', target: undefined },
  ])

  // Legacy preferences without glossarySets or rule flags import cleanly.
  const imported = importPreferences(
    { version: 1, preferences: { glossary: [{ from: 'API', to: '接口' }] } },
    defaults('en-US'),
  )
  assert.deepEqual(imported.glossarySets, [])
  assert.equal(imported.glossary.length, 1)
  assert.equal(imported.glossary[0].from, 'API')
  assert.equal(imported.glossary[0].to, '接口')
  assert.equal(imported.glossary[0].enabled, undefined)
  assert.equal(imported.glossary[0].caseSensitive, undefined)
})

test('withTerm validates, merges, preserves distinct case-sensitive/set entries, and enforces 2,000-term cap', () => {
  const sets: GlossarySet[] = [{ id: 'rust', name: 'Rust', enabled: true }]
  let glossary: Term[] = []
  glossary = withTerm(glossary, sets, { from: 'Go', to: '', doNotTranslate: true, caseSensitive: true })
  glossary = withTerm(glossary, sets, { from: 'go', to: '去' })
  assert.equal(glossary.length, 2)

  // Updating an existing term replaces it rather than duplicating.
  glossary = withTerm(glossary, sets, { from: 'go', to: '前往' })
  assert.equal(glossary.length, 2)
  assert.equal(glossary.find((g) => !g.caseSensitive)?.to, '前往')

  assert.throws(() => withTerm([], sets, { from: '', to: 'x' }), /empty/)
  assert.throws(() => withTerm([], sets, { from: 'x', to: '' }), /empty/)
  assert.throws(() => withTerm([], sets, { from: 'x', to: 'y', setId: 'missing' }), /invalid/)

  const full: Term[] = Array.from({ length: 2000 }, (_, i) => ({ from: 'term-' + i, to: '译-' + i }))
  assert.throws(() => withTerm(full, sets, { from: 'overflow', to: '超出' }), /large/)
})

test('findTermConflicts detects duplicates, shadowing, and ignores disabled terms or sets', () => {
  const sets: GlossarySet[] = [
    { id: 'on', name: 'On', enabled: true },
    { id: 'off', name: 'Off', enabled: false },
  ]
  const glossary: Term[] = [
    { from: 'Go', to: '', caseSensitive: true, doNotTranslate: true },
    { from: 'API', to: '接口', target: 'zh-CN' },
    { from: 'Muted', to: '静默', enabled: false },
    { from: 'OffSet', to: '关闭集', setId: 'off' },
  ]
  // Case-insensitive 'go' is shadowed by active case-sensitive 'Go'.
  const shadowed = findTermConflicts({ from: 'go' }, glossary, sets)
  assert.equal(shadowed[0]?.kind, 'shadowed')
  // Exact-case 'API' shadows active case-insensitive target-specific 'API'.
  const shadows = findTermConflicts({ from: 'API', caseSensitive: true }, glossary, sets)
  assert.equal(shadows[0]?.kind, 'shadows')
  // Duplicate exact rule detected.
  const dup = findTermConflicts({ from: 'Go', caseSensitive: true }, glossary, sets)
  assert.equal(dup[0]?.kind, 'duplicate')
  // Disabled term and disabled set are ignored.
  assert.deepEqual(findTermConflicts({ from: 'Muted' }, glossary, sets), [])
  assert.deepEqual(findTermConflicts({ from: 'OffSet' }, glossary, sets), [])
})
