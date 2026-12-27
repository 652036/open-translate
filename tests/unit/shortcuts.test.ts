import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  defaultUserscriptShortcut,
  effectiveUserscriptBinding,
  eventToShortcut,
  formatCompactShortcut,
  formatShortcutParts,
  formatShortcutText,
  matchesShortcut,
  matchUserscriptCommand,
  normalizeShortcut,
} from '../../src/shared/shortcuts'
import { defaults, importPreferences, normalizeSettings } from '../../src/shared/settings'

type ManifestCommand = {
  suggested_key?: { default?: string; mac?: string }
  description: string
}
type ManifestResult = { commands: Record<string, ManifestCommand> }

test('manifest declares macOS suggested_key defaults, mode command, and respects MV3 4-key limit', async () => {
  const { manifest } = (await import('../../scripts/manifest.mjs' as string)) as {
    manifest: (version: string, firefox: boolean) => ManifestResult
  }
  for (const firefox of [false, true]) {
    const m = manifest('0.7.3', firefox)
    const entries = Object.entries(m.commands)
    assert.deepEqual(entries.map(([name]) => name).sort(), [
      'captions',
      'full',
      'input',
      'mode',
      'screenshot',
      'selection',
      'toggle',
    ])
    const withSuggested = entries.filter(([, def]) => Boolean(def.suggested_key))
    assert.equal(withSuggested.length, 4)
    for (const [name, letter] of [
      ['toggle', 'A'],
      ['full', 'W'],
      ['input', 'I'],
      ['selection', 'Q'],
    ] as const) {
      const cmd = m.commands[name]
      assert.equal(cmd.suggested_key?.default, `Alt+${letter}`)
      assert.equal(cmd.suggested_key?.mac, `MacCtrl+Shift+${letter}`)
    }
    for (const name of ['captions', 'screenshot', 'mode'] as const) {
      assert.equal('suggested_key' in m.commands[name], false)
    }
    assert.equal(m.commands.mode.description, '__MSG_toggleMode__')
  }

  for (const locale of ['en', 'zh_CN', 'zh_TW']) {
    const raw = JSON.parse(
      readFileSync(new URL(`../../public/_locales/${locale}/messages.json`, import.meta.url), 'utf8'),
    )
    assert.ok(raw.toggleMode?.message, `toggleMode missing in ${locale}`)
  }
})

test('shortcut normalization, validation, reserved combos, and formatting', () => {
  assert.equal(normalizeShortcut('alt + a'), 'Alt+A')
  assert.equal(normalizeShortcut('Shift+Ctrl+k'), 'Ctrl+Shift+K')
  assert.equal(normalizeShortcut('MacCtrl+Shift+W'), 'Ctrl+Shift+W')
  assert.equal(normalizeShortcut('A'), '')
  assert.equal(normalizeShortcut('Shift+A'), '')
  assert.equal(normalizeShortcut(''), '')

  // Bare modifiers are ignored; unmodified and Shift-only keys are rejected.
  assert.deepEqual(
    eventToShortcut({
      key: 'Control',
      code: 'ControlLeft',
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    }),
    { ignore: true },
  )
  assert.deepEqual(
    eventToShortcut({
      key: 'a',
      code: 'KeyA',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    }),
    { error: 'modifier' },
  )
  assert.deepEqual(
    eventToShortcut({
      key: 'A',
      code: 'KeyA',
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
      metaKey: false,
    }),
    { error: 'modifier' },
  )

  // Browser-reserved combinations are rejected per platform.
  assert.deepEqual(
    eventToShortcut(
      { key: 't', code: 'KeyT', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false },
      false,
    ),
    { error: 'reserved' },
  )
  assert.deepEqual(
    eventToShortcut(
      { key: 'i', code: 'KeyI', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false },
      false,
    ),
    { error: 'reserved' },
  )
  // On macOS, Ctrl+Shift+I is valid (not DevTools), whereas Meta+T is reserved.
  assert.deepEqual(
    eventToShortcut(
      { key: 'i', code: 'KeyI', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false },
      true,
    ),
    { shortcut: 'Ctrl+Shift+I' },
  )
  assert.deepEqual(
    eventToShortcut(
      { key: 't', code: 'KeyT', ctrlKey: false, altKey: false, shiftKey: false, metaKey: true },
      true,
    ),
    { error: 'reserved' },
  )

  // Formatting handles both canonical strings and macOS symbol strings from chrome.commands.getAll().
  assert.deepEqual(formatShortcutParts('Alt+A', false), ['Alt', 'A'])
  assert.equal(formatCompactShortcut('Alt+A', false), 'Alt A')
  assert.equal(formatShortcutText('MacCtrl+Shift+A', true), 'Ctrl+Shift+A')
  assert.equal(formatCompactShortcut('⌃⇧A', true), '⌃⇧A')
  assert.equal(formatCompactShortcut('', false), '')
})

test('userscript defaults, macOS defaults, matching, and settings backward compatibility', () => {
  assert.equal(defaultUserscriptShortcut('toggle', false), 'Alt+A')
  assert.equal(defaultUserscriptShortcut('toggle', true), 'Ctrl+Shift+A')
  assert.equal(defaultUserscriptShortcut('panel', true), 'Ctrl+Shift+S')
  assert.equal(defaultUserscriptShortcut('captions', false), '')
  assert.equal(defaultUserscriptShortcut('mode', true), '')

  const legacy = normalizeSettings({
    target: 'ja',
    rules: [{ domain: 'example.com', action: 'manual' }],
  })
  assert.deepEqual(legacy.shortcuts, { enabled: true, bindings: {} })
  assert.equal(legacy.rules[0].disableShortcuts, undefined)

  // Explicit empty binding clears default; invalid strings are dropped during normalization.
  const custom = normalizeSettings({
    shortcuts: {
      enabled: true,
      bindings: {
        toggle: '',
        captions: 'alt+c',
        mode: 'Shift+M', // invalid (no primary modifier) -> dropped
      },
    },
    rules: [{ domain: 'app.example.com', action: 'manual', disableShortcuts: true }],
  })
  assert.equal(custom.shortcuts.bindings.toggle, '')
  assert.equal(custom.shortcuts.bindings.captions, 'Alt+C')
  assert.equal(custom.shortcuts.bindings.mode, undefined)
  assert.equal(custom.rules[0].disableShortcuts, true)

  assert.equal(effectiveUserscriptBinding(custom.shortcuts, 'toggle', false, false), '')
  assert.equal(effectiveUserscriptBinding(custom.shortcuts, 'captions', false, false), 'Alt+C')
  assert.equal(effectiveUserscriptBinding(custom.shortcuts, 'captions', true, false), '')
  assert.equal(
    effectiveUserscriptBinding(
      { enabled: false, bindings: custom.shortcuts.bindings },
      'captions',
      false,
      false,
    ),
    '',
  )

  const altC = { code: 'KeyC', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false }
  assert.equal(matchesShortcut(altC, 'Alt+C'), true)
  assert.equal(matchUserscriptCommand(altC, custom.shortcuts, false, false), 'captions')
  assert.equal(matchUserscriptCommand(altC, custom.shortcuts, true, false), undefined)

  const imported = importPreferences(
    {
      version: 1,
      preferences: { target: 'fr', rules: [{ domain: 'news.example.com', action: 'auto' }] },
    },
    defaults('en-US'),
  )
  assert.deepEqual(imported.shortcuts, { enabled: true, bindings: {} })
  assert.equal(imported.target, 'fr')
})

test('settings imports cannot enable keyboard actions or replace private bindings', () => {
  const current = defaults('en-US')
  current.shortcuts = { enabled: false, bindings: { panel: 'Alt+K' } }
  const imported = importPreferences(
    { version: 1, preferences: { shortcuts: { enabled: true, bindings: { input: 'Ctrl+C' } } } },
    current,
  )
  assert.deepEqual(imported.shortcuts, { enabled: false, bindings: { panel: 'Alt+K' } })
  assert.equal(
    effectiveUserscriptBinding({ enabled: true, bindings: { input: 'Ctrl+W' } }, 'input', false, false),
    '',
  )
})
