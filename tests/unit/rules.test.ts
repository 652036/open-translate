import test from 'node:test'
import assert from 'node:assert/strict'
import {
  defaults,
  importPreferences,
  matchingRule,
  normalizePath,
  normalizeSettings,
  portable,
  ruleKey,
} from '../../src/shared/settings'
import {
  effectiveForPage,
  isProviderApproved,
  isProviderConfigured,
  mutateSiteRule,
} from '../../src/shared/rules'
import {
  approved,
  normalizeApproved,
  publicConfig,
  signature,
  withSettings,
  type State,
} from '../../src/shared/state'

test('normalizePath enforces leading slash, strips query/hash/trailing slash and rejects invalid input', () => {
  assert.equal(normalizePath(''), undefined)
  assert.equal(normalizePath('   '), undefined)
  assert.equal(normalizePath('/'), undefined)
  assert.equal(normalizePath('///'), undefined)
  assert.equal(normalizePath('docs/intro/'), '/docs/intro')
  assert.equal(normalizePath('/docs//guides/?tab=1#top'), '/docs/guides')
  assert.equal(normalizePath('/docs\n/evil'), undefined)
})

test('matchingRule ranks exact+path > exact > wildcard+path > wildcard with segment boundaries', () => {
  const rules = normalizeSettings({
    rules: [
      { domain: '*.example.org', action: 'manual', mode: 'dual' },
      { domain: '*.docs.example.org', action: 'never' },
      { domain: '*.example.org', path: '/guides', action: 'auto', provider: 'bing' },
      { domain: '*.docs.example.org', path: '/guides', action: 'auto', provider: 'mymemory' },
      { domain: 'en.docs.example.org', action: 'manual', scope: 'full' },
      { domain: 'en.docs.example.org', path: '/guides', action: 'auto', mode: 'only' },
      { domain: 'en.docs.example.org', path: '/guides/api', action: 'never' },
    ],
  }).rules

  assert.equal(rules.length, 7)

  // Tier 1: exact host with longest matching path prefix
  assert.equal(matchingRule(rules, 'en.docs.example.org', '/guides/api/v1')?.action, 'never')
  assert.equal(matchingRule(rules, 'en.docs.example.org', '/guides/api')?.action, 'never')
  assert.equal(matchingRule(rules, 'en.docs.example.org', '/guides/intro')?.mode, 'only')

  // Segment boundary: /guides2 must NOT match /guides
  assert.equal(matchingRule(rules, 'en.docs.example.org', '/guides2')?.scope, 'full')
  assert.equal(matchingRule(rules, 'en.docs.example.org', '/guides2')?.path, undefined)

  // Tier 2: exact host without path beats wildcard with path
  assert.equal(matchingRule(rules, 'en.docs.example.org', '/blog')?.scope, 'full')

  // Tier 3: longest wildcard host with longest matching path prefix
  assert.equal(matchingRule(rules, 'fr.docs.example.org', '/guides/start')?.provider, 'mymemory')
  assert.equal(matchingRule(rules, 'blog.example.org', '/guides/start')?.provider, 'bing')

  // Tier 4: longest wildcard host without path
  assert.equal(matchingRule(rules, 'fr.docs.example.org', '/other')?.action, 'never')
  assert.equal(matchingRule(rules, 'blog.example.org', '/other')?.mode, 'dual')
})

test('normalizeSettings validates new Rule fields and deduplicates by domain+path', () => {
  const s = normalizeSettings({
    rules: [
      {
        domain: 'example.org',
        path: '/docs/',
        action: 'auto',
        provider: 'bing',
        mode: 'only',
        scope: 'full',
      },
      {
        domain: 'example.org',
        path: '/docs',
        action: 'never',
      },
      {
        domain: 'example.org',
        path: '/blog',
        action: 'manual',
        provider: 'not-an-engine',
        mode: 'invalid',
        scope: 'invalid',
      },
    ],
  })
  assert.equal(s.rules.length, 2)
  assert.equal(ruleKey(s.rules[0]), 'example.org/docs')
  assert.equal(s.rules[0].provider, 'bing')
  assert.equal(s.rules[0].mode, 'only')
  assert.equal(s.rules[0].scope, 'full')
  assert.equal(ruleKey(s.rules[1]), 'example.org/blog')
  assert.equal(s.rules[1].provider, undefined)
  assert.equal(s.rules[1].mode, undefined)
  assert.equal(s.rules[1].scope, undefined)
})

test('mutateSiteRule forks wildcard rules into exact-host rules without mutating sibling subdomains', () => {
  const initial = normalizeSettings({
    rules: [{ domain: '*.example.org', action: 'auto', target: 'ja', mode: 'dual' }],
  }).rules

  const forked = mutateSiteRule(initial, 'blog.example.org', '/post/1', {
    target: 'fr',
    mode: 'only',
  })

  // Original wildcard rule is untouched for sibling subdomains
  const wildcard = forked.rules.find((r) => r.domain === '*.example.org')
  assert.ok(wildcard)
  assert.equal(wildcard.target, 'ja')
  assert.equal(wildcard.mode, 'dual')
  assert.equal(wildcard.action, 'auto')

  // New exact-host rule clones wildcard settings and applies patch
  const exact = matchingRule(forked.rules, 'blog.example.org', '/post/1')
  assert.equal(exact?.domain, 'blog.example.org')
  assert.equal(exact?.action, 'auto')
  assert.equal(exact?.target, 'fr')
  assert.equal(exact?.mode, 'only')

  // Sibling subdomain still resolves to the untouched wildcard rule
  const sibling = matchingRule(forked.rules, 'docs.example.org', '/')
  assert.equal(sibling?.domain, '*.example.org')
  assert.equal(sibling?.target, 'ja')
  assert.equal(sibling?.mode, 'dual')

  // Subsequent edit on exact host updates in place without duplicating
  const updated = mutateSiteRule(forked.rules, 'blog.example.org', '/post/1', { action: 'never' })
  assert.equal(updated.rules.length, 2)
  assert.equal(matchingRule(updated.rules, 'blog.example.org', '/post/1')?.action, 'never')
})

test('effectiveForPage merges provider, mode, scope, target and style over global settings', () => {
  const s = normalizeSettings({
    ...defaults('en'),
    provider: 'google',
    mode: 'dual',
    scope: 'article',
    target: 'en',
    style: 'line',
    rules: [
      {
        domain: 'docs.example.org',
        path: '/guides',
        action: 'auto',
        provider: 'bing',
        mode: 'only',
        scope: 'full',
        target: 'zh-CN',
        style: 'tint',
      },
    ],
  })
  const onGuides = effectiveForPage(s, 'docs.example.org', '/guides/start')
  assert.equal(onGuides.settings.provider, 'bing')
  assert.equal(onGuides.settings.mode, 'only')
  assert.equal(onGuides.settings.scope, 'full')
  assert.equal(onGuides.settings.target, 'zh-CN')
  assert.equal(onGuides.settings.style, 'tint')
  assert.equal(onGuides.blocked, false)

  const onApi = effectiveForPage(s, 'docs.example.org', '/api')
  assert.equal(onApi.settings.provider, 'google')
  assert.equal(onApi.settings.mode, 'dual')
  assert.equal(onApi.settings.scope, 'article')
  assert.equal(onApi.settings.target, 'en')
  assert.equal(onApi.settings.style, 'line')
})

test('importPreferences and portable strip rule.provider and convert auto to manual', () => {
  const current = normalizeSettings({
    ...defaults(),
    provider: 'google',
    rules: [
      {
        domain: 'docs.example.org',
        path: '/guides',
        action: 'auto',
        provider: 'openai',
        mode: 'only',
        scope: 'full',
      },
    ],
  })
  const exported = portable(current)
  assert.equal((exported.rules[0] as { provider?: string }).provider, undefined)

  const imported = importPreferences(
    {
      version: 1,
      preferences: {
        rules: [
          {
            domain: 'docs.example.org',
            path: '/guides',
            action: 'auto',
            provider: 'custom',
            mode: 'only',
            scope: 'full',
          },
        ],
      },
    },
    current,
  )
  assert.equal(imported.rules.length, 1)
  assert.equal(imported.rules[0].action, 'manual')
  assert.equal(imported.rules[0].provider, undefined)
  assert.equal(imported.rules[0].path, '/guides')
  assert.equal(imported.rules[0].mode, 'only')
  assert.equal(imported.rules[0].scope, 'full')
})

test('multi-provider State.approved tracks independent signatures, migrates legacy strings, and revokes cleanly', () => {
  const base: State = {
    settings: defaults(),
    vault: {},
    approved: normalizeApproved(signature(defaults(), 'google')),
  }
  assert.equal(approved(base, 'google'), true)
  assert.equal(approved(base, 'bing'), false)
  assert.equal(approved(base, 'native'), true)

  // Approve a second provider (bing) without losing google approval
  const withBing = withSettings(base, { patch: {}, approve: true, approveProvider: 'bing' })
  assert.equal(approved(withBing, 'google'), true)
  assert.equal(approved(withBing, 'bing'), true)
  const cfg = publicConfig(withBing)
  assert.equal(isProviderApproved(cfg, 'google'), true)
  assert.equal(isProviderApproved(cfg, 'bing'), true)
  assert.equal(isProviderApproved(cfg, 'openai'), false)
  assert.equal(isProviderConfigured(cfg, 'bing'), true)
  assert.equal(isProviderConfigured(cfg, 'openai'), false)

  // Cannot approve a paid provider without a key
  assert.throws(
    () => withSettings(withBing, { patch: {}, approve: true, approveProvider: 'openai' }),
    /key/,
  )

  // Configure and approve openai while keeping google and bing
  const withOpenAI = withSettings(withBing, {
    patch: { provider: 'openai' },
    secret: 'test-key',
    approve: true,
  })
  assert.equal(approved(withOpenAI, 'google'), true)
  assert.equal(approved(withOpenAI, 'bing'), true)
  assert.equal(approved(withOpenAI, 'openai'), true)
  assert.notEqual(withOpenAI.connectionId, withBing.connectionId)

  // Removing openai's key invalidates openai approval only
  const removedKey = withSettings(withOpenAI, { patch: { provider: 'openai' }, secret: '' })
  assert.equal(approved(removedKey, 'openai'), false)
  assert.equal(approved(removedKey, 'google'), true)
  assert.equal(approved(removedKey, 'bing'), true)

  // Revoke clears all approvals and rotates connectionId
  const revoked = withSettings(withOpenAI, { patch: {} }, true)
  assert.equal(approved(revoked, 'google'), false)
  assert.equal(approved(revoked, 'bing'), false)
  assert.equal(approved(revoked, 'openai'), false)
  assert.deepEqual(revoked.approved, [])
  assert.notEqual(revoked.connectionId, withOpenAI.connectionId)
})
