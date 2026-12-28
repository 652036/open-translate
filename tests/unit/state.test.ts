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

test('normalizeSettings bounds LLM prompt, inference, and pacing profile fields and excludes profiles on import', () => {
  const longGuide = 'Line 1\r\nLine 2\n' + 'x'.repeat(2500)
  const normalized = normalizeSettings(
    {
      profiles: {
        openai: {
          preset: 'technical',
          guide: longGuide,
          temperature: 0,
          topP: 0,
          maxTokens: 2048.4,
          reasoning: 'low',
          timeoutSec: 999,
          concurrency: 0,
          rpm: 15,
        },
        claude: {
          preset: 'general',
          temperature: 5,
          topP: -1,
          maxTokens: 999999,
          reasoning: 'default',
          timeoutSec: 2,
          concurrency: 99,
          rpm: 0,
        },
        qwenMt: {
          preset: 'technical',
          guide: 'ignored on qwenMt',
          temperature: 0.7,
          timeoutSec: 120,
          concurrency: 2,
          rpm: 20,
        },
        google: {
          preset: 'literary',
          guide: 'ignored on google',
          timeoutSec: 120,
          concurrency: 2,
          rpm: 20,
        },
      },
    },
    'en-US',
  )

  assert.equal(normalized.profiles.openai?.preset, 'technical')
  assert.equal(normalized.profiles.openai?.guide?.length, 2000)
  assert.ok(normalized.profiles.openai?.guide?.startsWith('Line 1\nLine 2\n'))
  assert.equal(normalized.profiles.openai?.temperature, 0)
  assert.equal(normalized.profiles.openai?.topP, 0)
  assert.equal(normalized.profiles.openai?.maxTokens, 2048)
  assert.equal(normalized.profiles.openai?.reasoning, 'low')
  assert.equal(normalized.profiles.openai?.timeoutSec, 300)
  assert.equal(normalized.profiles.openai?.concurrency, 1)
  assert.equal(normalized.profiles.openai?.rpm, 15)

  assert.equal(normalized.profiles.claude?.preset, undefined)
  assert.equal(normalized.profiles.claude?.temperature, 2)
  assert.equal(normalized.profiles.claude?.topP, 0)
  assert.equal(normalized.profiles.claude?.maxTokens, 131072)
  assert.equal(normalized.profiles.claude?.reasoning, undefined)
  assert.equal(normalized.profiles.claude?.timeoutSec, 10)
  assert.equal(normalized.profiles.claude?.concurrency, 10)
  assert.equal(normalized.profiles.claude?.rpm, undefined)

  // Non-promptable model engine keeps pacing/timeout only.
  assert.equal(normalized.profiles.qwenMt?.preset, undefined)
  assert.equal(normalized.profiles.qwenMt?.guide, undefined)
  assert.equal(normalized.profiles.qwenMt?.temperature, undefined)
  assert.equal(normalized.profiles.qwenMt?.timeoutSec, 120)
  assert.equal(normalized.profiles.qwenMt?.concurrency, 2)
  assert.equal(normalized.profiles.qwenMt?.rpm, 20)

  // Non-model engine strips all model fields.
  assert.equal(normalized.profiles.google?.preset, undefined)
  assert.equal(normalized.profiles.google?.timeoutSec, undefined)
  assert.equal(normalized.profiles.google?.concurrency, undefined)
  assert.equal(normalized.profiles.google?.rpm, undefined)

  // importPreferences must never accept remote profile prompts, parameters, or pacing policies.
  const imported = importPreferences(
    {
      version: 1,
      preferences: {
        tone: 'academic',
        profiles: {
          openai: { preset: 'colloquial', guide: 'evil', temperature: 2, timeoutSec: 10, rpm: 999 },
        },
      },
    },
    normalized,
  )
  assert.equal(imported.tone, 'academic')
  assert.deepEqual(imported.profiles.openai, normalized.profiles.openai)
})
