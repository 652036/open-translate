import test from 'node:test'
import assert from 'node:assert/strict'
import {
  approved,
  publicConfig,
  secret,
  signature,
  withBookmark,
  withSettings,
  type State,
} from '../../src/shared/state'
import { normalizeSettings } from '../../src/shared/settings'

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

test('named custom profiles, legacy migration, and decoupled inactive saves preserve active connection', () => {
  // Legacy bec8110 storage shape migrates cleanly with intact approval and vault keys.
  const legacySettings = normalizeSettings(
    {
      provider: 'openai',
      profiles: {
        openai: { model: 'gpt-4.1-mini', guide: 'Keep terms' },
        custom: { url: 'https://legacy.example/v1', model: 'legacy-m' },
      },
    },
    'en-US',
  )
  const legacyState: State = {
    settings: legacySettings,
    vault: {
      openai: { url: 'https://api.openai.com/v1/chat/completions', key: 'sk-legacy-openai' },
      custom: { url: 'https://legacy.example/v1', key: 'sk-legacy-custom' },
    },
    approved: signature(legacySettings),
    connectionId: 'conn-legacy',
  }
  assert.equal(approved(legacyState), true)
  assert.equal(secret(legacyState, 'openai'), 'sk-legacy-openai')
  assert.equal(secret(legacyState, 'custom'), 'sk-legacy-custom')

  // Saving an inactive provider updates only that profile & vault entry without changing provider/approved/connectionId.
  const withInactiveDeepL = withSettings(legacyState, {
    patch: { profiles: { ...legacyState.settings.profiles, deepl: { context: true } } },
    secret: 'deepl-secret-key',
    targetProfileId: 'deepl',
    activate: false,
  })
  assert.equal(withInactiveDeepL.settings.provider, 'openai')
  assert.equal(withInactiveDeepL.connectionId, 'conn-legacy')
  assert.equal(approved(withInactiveDeepL), true)
  assert.equal(secret(withInactiveDeepL, 'deepl'), 'deepl-secret-key')
  assert.equal(secret(withInactiveDeepL, 'openai'), 'sk-legacy-openai')

  // Removing key from an inactive provider deletes only that profile's vault entry.
  const withoutDeepL = withSettings(withInactiveDeepL, {
    patch: {},
    secret: '',
    targetProfileId: 'deepl',
    activate: false,
  })
  assert.equal(withoutDeepL.settings.provider, 'openai')
  assert.equal(withoutDeepL.connectionId, 'conn-legacy')
  assert.equal(approved(withoutDeepL), true)
  assert.equal(secret(withoutDeepL, 'deepl'), undefined)
  assert.equal(secret(withoutDeepL, 'openai'), 'sk-legacy-openai')

  // Create two named custom OpenAI-compatible profiles with independent URLs and keys.
  const workId = '11111111-1111-4111-8111-111111111111'
  const localId = '22222222-2222-4222-8222-222222222222'
  const withWork = withSettings(withoutDeepL, {
    patch: {
      profiles: {
        ...withoutDeepL.settings.profiles,
        [workId]: {
          engineId: 'custom',
          name: 'Work Proxy',
          url: 'https://proxy.work.example/v1',
          model: 'work-gpt',
        },
      },
    },
    secret: 'sk-work-key',
    targetProfileId: workId,
    activate: false,
  })
  const withBoth = withSettings(withWork, {
    patch: {
      profiles: {
        ...withWork.settings.profiles,
        [localId]: {
          engineId: 'custom',
          name: 'LM Studio',
          url: 'http://localhost:1234/v1',
          model: 'qwen-local',
        },
      },
    },
    secret: 'sk-local-key',
    targetProfileId: localId,
    activate: false,
  })
  assert.equal(withBoth.settings.provider, 'openai')
  assert.equal(withBoth.connectionId, 'conn-legacy')
  assert.equal(secret(withBoth, workId), 'sk-work-key')
  assert.equal(secret(withBoth, localId), 'sk-local-key')
  assert.ok(publicConfig(withBoth).configured.includes(workId))
  assert.ok(publicConfig(withBoth).configured.includes(localId))

  // Changing URL on Work Proxy deletes only Work Proxy's vault key, keeping LM Studio intact.
  const movedWork = withSettings(withBoth, {
    patch: {
      profiles: {
        ...withBoth.settings.profiles,
        [workId]: {
          ...withBoth.settings.profiles[workId],
          url: 'https://proxy2.work.example/v1',
        },
      },
    },
    targetProfileId: workId,
    activate: false,
  })
  assert.equal(secret(movedWork, workId), undefined)
  assert.equal(secret(movedWork, localId), 'sk-local-key')
  assert.equal(movedWork.connectionId, 'conn-legacy')

  // Activating LM Studio switches provider and rotates connectionId.
  const activatedLocal = withSettings(movedWork, {
    patch: {},
    targetProfileId: localId,
    activate: true,
    approve: true,
  })
  assert.equal(activatedLocal.settings.provider, localId)
  assert.notEqual(activatedLocal.connectionId, 'conn-legacy')
  assert.equal(approved(activatedLocal), true)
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
