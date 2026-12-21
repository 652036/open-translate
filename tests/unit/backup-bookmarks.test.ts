import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createBackup,
  defaults,
  importPreferences,
  inspectBackup,
  mergeGlossary,
  mergeRules,
  normalizeSettings,
  parseBookmarkList,
  type Bookmark,
} from '../../src/shared/settings'
import { withEditedBookmark, withImportedBookmarks } from '../../src/shared/state'

test('v2 backup round-trip restores all 7 automation/rate-limit fields, auto rules, captionSelector and bookmarks when opted in', () => {
  const source = normalizeSettings({
    ...defaults('en'),
    provider: 'openai',
    profiles: { openai: { model: 'gpt-4o-mini', guide: 'secret prompt' } },
    hover: true,
    hoverKey: 'Shift',
    tripleSpace: true,
    subtitles: true,
    pageCaptions: false,
    captionPreload: false,
    minuteLimits: { google: 42, bing: 19 },
    rules: [
      { domain: 'news.example', action: 'auto', captionSelector: '.cue-text', style: 'tint' },
      { domain: '*.docs.example', action: 'never' },
    ],
    glossary: [
      { from: 'Open Translate', to: '开译', target: 'zh-CN' },
      { from: 'API', to: 'API' },
    ],
  })
  const saved: Bookmark[] = [
    {
      id: 'bm-1',
      original: 'Hello world',
      translation: '你好世界',
      source: 'en',
      target: 'zh-CN',
      created: 1700000000000,
    },
  ]

  const backup = createBackup(source, saved)
  assert.equal(backup.version, 2)
  assert.equal('provider' in backup.preferences, false)
  assert.equal('profiles' in backup.preferences, false)
  assert.equal('connectionId' in backup.preferences, false)
  assert.equal(backup.bookmarks?.length, 1)

  const fresh = normalizeSettings({
    ...defaults('zh'),
    provider: 'custom',
    profiles: { custom: { url: 'https://local.example/v1' } },
  })
  const preview = inspectBackup(backup, fresh)
  assert.equal(preview.version, 2)
  assert.equal(preview.hasBookmarks, true)
  assert.deepEqual(preview.counts, { rules: 2, glossary: 2, bookmarks: 1 })
  assert.equal(preview.autoRules, 1)
  assert.equal(preview.captionSelectorRules, 1)
  assert.equal(preview.automationDiffs.length, 7)

  const restored = importPreferences(backup, fresh, {
    mode: 'replace',
    restoreAutomation: true,
    restoreAutoRules: true,
  })
  assert.equal(restored.provider, 'custom')
  assert.equal(restored.profiles.custom?.url, 'https://local.example/v1')
  assert.equal(restored.hover, true)
  assert.equal(restored.hoverKey, 'Shift')
  assert.equal(restored.tripleSpace, true)
  assert.equal(restored.subtitles, true)
  assert.equal(restored.pageCaptions, false)
  assert.equal(restored.captionPreload, false)
  assert.deepEqual(restored.minuteLimits, { google: 42, bing: 19 })
  assert.equal(restored.rules[0].action, 'auto')
  assert.equal(restored.rules[0].captionSelector, '.cue-text')
  assert.equal(restored.glossary.length, 2)

  const importedBookmarks = withImportedBookmarks([], preview.bookmarks, 'replace')
  assert.equal(importedBookmarks.length, 1)
  assert.equal(importedBookmarks[0].original, 'Hello world')
  assert.equal(importedBookmarks[0].translation, '你好世界')
})

test('merge mode keeps non-conflicting local rules and glossary while opt-ins off preserve local triggers and downgrade incoming auto rules', () => {
  const current = normalizeSettings({
    ...defaults('zh'),
    hover: false,
    hoverKey: 'Alt',
    tripleSpace: false,
    subtitles: false,
    pageCaptions: true,
    captionPreload: true,
    minuteLimits: { google: 10 },
    rules: [
      { domain: 'local.example', action: 'auto', captionSelector: '.local-cue' },
      { domain: 'shared.example', action: 'manual' },
    ],
    glossary: [
      { from: 'LocalTerm', to: '本地词', target: 'zh-CN' },
      { from: 'Shared', to: '旧译', target: 'zh-CN' },
    ],
  })

  const v1Backup = {
    version: 1,
    preferences: {
      hover: true,
      hoverKey: 'Control',
      tripleSpace: true,
      subtitles: true,
      pageCaptions: false,
      captionPreload: false,
      minuteLimits: { google: 99, bing: 50 },
      rules: [
        { domain: 'https://SHARED.example/path', action: 'auto', captionSelector: '.remote-cue' },
        { domain: 'incoming.example', action: 'auto', captionSelector: '.in-cue' },
      ],
      glossary: [
        { from: 'shared', to: '新译', target: 'zh-CN' },
        { from: 'Incoming', to: '导入词', target: 'ja' },
      ],
    },
  }

  const preview = inspectBackup(v1Backup, current)
  assert.equal(preview.version, 1)
  assert.equal(preview.hasBookmarks, false)
  assert.equal(preview.automationDiffs.length, 7)

  const merged = importPreferences(v1Backup, current, {
    mode: 'merge',
    restoreAutomation: false,
    restoreAutoRules: false,
  })
  // All 7 automation/rate-limit fields preserved from current
  assert.equal(merged.hover, false)
  assert.equal(merged.hoverKey, 'Alt')
  assert.equal(merged.tripleSpace, false)
  assert.equal(merged.subtitles, false)
  assert.equal(merged.pageCaptions, true)
  assert.equal(merged.captionPreload, true)
  assert.deepEqual(merged.minuteLimits, { google: 10 })

  // Non-conflicting local auto rule is untouched; incoming auto rules downgraded & captionSelector stripped
  assert.equal(merged.rules.length, 3)
  const localRule = merged.rules.find((r) => r.domain === 'local.example')
  const sharedRule = merged.rules.find((r) => r.domain === 'shared.example')
  const incomingRule = merged.rules.find((r) => r.domain === 'incoming.example')
  assert.equal(localRule?.action, 'auto')
  assert.equal(localRule?.captionSelector, '.local-cue')
  assert.equal(sharedRule?.action, 'manual')
  assert.equal(sharedRule?.captionSelector, undefined)
  assert.equal(incomingRule?.action, 'manual')
  assert.equal(incomingRule?.captionSelector, undefined)

  // Glossary merged and deduplicated by (from.toLowerCase(), target)
  assert.equal(merged.glossary.length, 3)
  assert.equal(merged.glossary.find((g) => g.from === 'LocalTerm')?.to, '本地词')
  assert.equal(merged.glossary.find((g) => g.from.toLowerCase() === 'shared')?.to, '新译')
  assert.equal(merged.glossary.find((g) => g.from === 'Incoming')?.to, '导入词')
})

test('bookmark bulk import and edit deduplicate, validate, and enforce 2,000-item and 2 MB caps', () => {
  const existing: Bookmark[] = [
    {
      id: 'id-1',
      original: 'Alpha',
      translation: '阿尔法',
      source: 'en',
      target: 'zh-CN',
      created: 1000,
    },
    {
      id: 'id-2',
      original: 'Beta',
      translation: '贝塔',
      source: 'en',
      target: 'zh-CN',
      created: 2000,
    },
  ]

  // Merge updates conflict (Alpha, zh-CN), keeps Beta, adds Gamma
  const merged = withImportedBookmarks(
    existing,
    [
      { original: 'Alpha', translation: '甲', source: 'en', target: 'zh-CN', created: 3000 },
      { original: 'Gamma', translation: '伽马', source: 'en', target: 'zh-CN', created: 4000 },
    ],
    'merge',
  )
  assert.equal(merged.length, 3)
  assert.equal(merged[0].original, 'Gamma')
  assert.equal(merged.find((b) => b.original === 'Alpha')?.translation, '甲')
  assert.equal(merged.find((b) => b.original === 'Beta')?.translation, '贝塔')

  // Replace overwrites all existing bookmarks
  const replaced = withImportedBookmarks(
    existing,
    [{ original: 'Only', translation: '仅此', source: 'en', target: 'zh-CN', created: 5000 }],
    'replace',
  )
  assert.equal(replaced.length, 1)
  assert.equal(replaced[0].original, 'Only')

  // Edit updates in place and deduplicates collision
  const edited = withEditedBookmark(merged, {
    id: 'id-2',
    original: 'Beta Edited',
    translation: '贝塔修订',
    source: 'en',
    target: 'ja',
  })
  const updatedBeta = edited.find((b) => b.id === 'id-2')
  assert.equal(updatedBeta?.original, 'Beta Edited')
  assert.equal(updatedBeta?.translation, '贝塔修订')
  assert.equal(updatedBeta?.target, 'ja')
  assert.throws(
    () => withEditedBookmark(edited, { id: 'missing', original: 'a', translation: 'b' }),
    /invalid/,
  )
  assert.throws(
    () => withEditedBookmark(edited, { id: 'id-2', original: '   ', translation: 'b' }),
    /empty/,
  )

  // parseBookmarkList accepts both raw array and v2 object wrapper
  assert.equal(parseBookmarkList(existing).length, 2)
  assert.equal(parseBookmarkList({ version: 2, bookmarks: existing }).length, 2)
  assert.throws(() => parseBookmarkList({ version: 2 }), /invalid/)

  // 2,000-item cap enforced in merge mode
  const twoThousand = Array.from({ length: 2000 }, (_, i) => ({
    id: `k-${i}`,
    original: `orig-${i}`,
    translation: `tr-${i}`,
    source: 'en' as const,
    target: 'zh-CN' as const,
    created: i + 1,
  }))
  assert.throws(
    () =>
      withImportedBookmarks(
        twoThousand,
        [{ original: 'overflow', translation: '溢出', source: 'en', target: 'zh-CN' }],
        'merge',
      ),
    /large/,
  )

  // 2 MB serialized cap enforced
  const hugeItems = Array.from({ length: 250 }, (_, i) => ({
    original: `o-${i}-` + 'x'.repeat(4000),
    translation: `t-${i}-` + 'y'.repeat(5000),
    source: 'en' as const,
    target: 'zh-CN' as const,
  }))
  assert.throws(() => withImportedBookmarks([], hugeItems, 'replace'), /large/)
})

test('mergeGlossary and mergeRules enforce 2,000 and 500 caps respectively', () => {
  const terms = Array.from({ length: 2000 }, (_, i) => ({ from: `t${i}`, to: `v${i}` }))
  assert.throws(() => mergeGlossary(terms, [{ from: 'extra', to: 'val' }]), /large/)
  const rules = Array.from({ length: 500 }, (_, i) => ({
    domain: `site${i}.example`,
    action: 'manual' as const,
  }))
  assert.throws(() => mergeRules(rules, [{ domain: 'extra.example', action: 'manual' }]), /large/)
})
