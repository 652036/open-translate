export const extensionCommands = [
  'toggle',
  'full',
  'selection',
  'input',
  'captions',
  'screenshot',
  'mode',
] as const
export type ExtensionCommand = (typeof extensionCommands)[number]

export const userscriptCommands = [
  'toggle',
  'full',
  'selection',
  'input',
  'captions',
  'mode',
  'panel',
] as const
export type UserscriptCommand = (typeof userscriptCommands)[number]

export type CommandBindings = Partial<Record<ExtensionCommand, string>>

export type ShortcutSettings = {
  enabled: boolean
  bindings: Partial<Record<UserscriptCommand, string>>
}

const modifierOrder = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const
type Modifier = (typeof modifierOrder)[number]

const specialKeyToCode: Record<string, string> = {
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Comma: 'Comma',
  Period: 'Period',
  Slash: 'Slash',
  Backslash: 'Backslash',
  Minus: 'Minus',
  Equal: 'Equal',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  Backquote: 'Backquote',
}

const specialKeyLabels: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
}

const bareModifierKeys = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'AltGraph',
  'CapsLock',
  'NumLock',
  'ScrollLock',
])

const reservedNonMac = new Set([
  'Ctrl+A',
  'Ctrl+C',
  'Ctrl+F',
  'Ctrl+H',
  'Ctrl+J',
  'Ctrl+L',
  'Ctrl+N',
  'Ctrl+P',
  'Ctrl+R',
  'Ctrl+S',
  'Ctrl+T',
  'Ctrl+U',
  'Ctrl+V',
  'Ctrl+W',
  'Ctrl+X',
  'Ctrl+Y',
  'Ctrl+Z',
  'Ctrl+Tab',
  'Ctrl+F4',
  'Ctrl+F5',
  'Ctrl+Shift+C',
  'Ctrl+Shift+I',
  'Ctrl+Shift+J',
  'Ctrl+Shift+N',
  'Ctrl+Shift+R',
  'Ctrl+Shift+T',
  'Ctrl+Shift+Tab',
  'Alt+D',
  'Alt+F4',
  'Alt+Tab',
  'Alt+Home',
  'Alt+ArrowLeft',
  'Alt+ArrowRight',
])

const reservedMac = new Set([
  'Meta+A',
  'Meta+C',
  'Meta+F',
  'Meta+H',
  'Meta+L',
  'Meta+M',
  'Meta+N',
  'Meta+P',
  'Meta+Q',
  'Meta+R',
  'Meta+S',
  'Meta+T',
  'Meta+V',
  'Meta+W',
  'Meta+X',
  'Meta+Z',
  'Meta+Tab',
  'Meta+Shift+N',
  'Meta+Shift+R',
  'Meta+Shift+T',
  'Alt+Meta+C',
  'Alt+Meta+I',
  'Alt+Meta+J',
  'Ctrl+Tab',
  'Alt+Tab',
  'Alt+F4',
])

export function isMacPlatform(
  platform = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
      navigator.platform ||
      navigator.userAgent ||
      ''
    : '',
): boolean {
  return /mac/i.test(platform)
}

export function defaultUserscriptShortcut(cmd: UserscriptCommand, mac = isMacPlatform()): string {
  const letters: Partial<Record<UserscriptCommand, string>> = {
    toggle: 'A',
    full: 'W',
    selection: 'Q',
    input: 'I',
    panel: 'S',
  }
  const letter = letters[cmd]
  if (!letter) return ''
  return mac ? `Ctrl+Shift+${letter}` : `Alt+${letter}`
}

function keyFromToken(token: string): string {
  const trimmed = token.trim()
  if (!trimmed) return ''
  if (/^[a-z]$/i.test(trimmed)) return trimmed.toUpperCase()
  if (/^[0-9]$/.test(trimmed)) return trimmed
  if (/^F([1-9]|1[0-2])$/i.test(trimmed)) return trimmed.toUpperCase()
  const match = Object.keys(specialKeyToCode).find((k) => k.toLowerCase() === trimmed.toLowerCase())
  return match ?? ''
}

function keyFromCode(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^F([1-9]|1[0-2])$/.test(code)) return code
  return specialKeyToCode[code] ? code : ''
}

function codeFromKey(key: string): string {
  if (/^[A-Z]$/.test(key)) return 'Key' + key
  if (/^[0-9]$/.test(key)) return 'Digit' + key
  if (/^F([1-9]|1[0-2])$/.test(key)) return key
  return specialKeyToCode[key] ?? ''
}

function modifierFromToken(token: string): Modifier | '' {
  switch (token.trim().toLowerCase()) {
    case 'ctrl':
    case 'control':
    case 'macctrl':
      return 'Ctrl'
    case 'alt':
    case 'option':
      return 'Alt'
    case 'shift':
      return 'Shift'
    case 'meta':
    case 'cmd':
    case 'command':
      return 'Meta'
    default:
      return ''
  }
}

export function isReservedShortcut(binding: string, mac = isMacPlatform()): boolean {
  if (!binding) return false
  if (mac) return reservedMac.has(binding)
  if (binding.startsWith('Meta+') || binding.includes('+Meta+')) return true
  return reservedNonMac.has(binding)
}

export function normalizeShortcut(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const parts = trimmed
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length < 2) return ''
  const mods = new Set<Modifier>()
  let key = ''
  for (let i = 0; i < parts.length; i++) {
    const mod = modifierFromToken(parts[i])
    if (mod && i < parts.length - 1) {
      mods.add(mod)
      continue
    }
    if (i === parts.length - 1) {
      key = keyFromToken(parts[i])
      continue
    }
    return ''
  }
  if (!key) return ''
  if (!mods.has('Ctrl') && !mods.has('Alt') && !mods.has('Meta')) return ''
  const ordered = modifierOrder.filter((m) => mods.has(m))
  return [...ordered, key].join('+')
}

export function parseShortcut(binding: string): {
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  code: string
} | null {
  const normalized = normalizeShortcut(binding)
  if (!normalized) return null
  const parts = normalized.split('+')
  const key = parts[parts.length - 1]
  const code = codeFromKey(key)
  if (!code) return null
  const mods = new Set(parts.slice(0, -1))
  return {
    ctrl: mods.has('Ctrl'),
    alt: mods.has('Alt'),
    shift: mods.has('Shift'),
    meta: mods.has('Meta'),
    code,
  }
}

export function eventToShortcut(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'> & {
    getModifierState?: (key: string) => boolean
  },
  mac = isMacPlatform(),
): { shortcut?: string; ignore?: boolean; error?: 'modifier' | 'reserved' | 'unsupported' } {
  if (bareModifierKeys.has(e.key)) return { ignore: true }
  if (e.getModifierState?.('AltGraph')) return { error: 'unsupported' }
  const key = keyFromCode(e.code) || keyFromToken(e.key)
  if (!key) return { error: 'unsupported' }
  if (!e.ctrlKey && !e.altKey && !e.metaKey) return { error: 'modifier' }
  const parts: string[] = []
  if (e.ctrlKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  if (e.metaKey) parts.push('Meta')
  parts.push(key)
  const shortcut = parts.join('+')
  if (isReservedShortcut(shortcut, mac)) return { error: 'reserved' }
  return { shortcut }
}

export function matchesShortcut(
  e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'> & {
    getModifierState?: (key: string) => boolean
  },
  binding: string,
): boolean {
  if (!binding || e.getModifierState?.('AltGraph')) return false
  const parsed = parseShortcut(binding)
  if (!parsed) return false
  return (
    e.code === parsed.code &&
    e.ctrlKey === parsed.ctrl &&
    e.altKey === parsed.alt &&
    e.shiftKey === parsed.shift &&
    e.metaKey === parsed.meta
  )
}

export function effectiveUserscriptBinding(
  shortcuts: ShortcutSettings | undefined,
  cmd: UserscriptCommand,
  siteDisabled = false,
  mac = isMacPlatform(),
): string {
  if (siteDisabled || shortcuts?.enabled === false) return ''
  const custom = shortcuts?.bindings?.[cmd]
  if (custom === '') return ''
  if (typeof custom === 'string') {
    const binding = normalizeShortcut(custom)
    return isReservedShortcut(binding, mac) ? '' : binding
  }
  return defaultUserscriptShortcut(cmd, mac)
}

export function matchUserscriptCommand(
  e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'> & {
    getModifierState?: (key: string) => boolean
  },
  shortcuts: ShortcutSettings | undefined,
  siteDisabled = false,
  mac = isMacPlatform(),
): UserscriptCommand | undefined {
  if (siteDisabled || shortcuts?.enabled === false) return undefined
  for (const cmd of userscriptCommands) {
    const binding = effectiveUserscriptBinding(shortcuts, cmd, false, mac)
    if (binding && matchesShortcut(e, binding)) return cmd
  }
  return undefined
}

export function formatShortcutParts(binding: string | undefined, mac = isMacPlatform()): string[] {
  const trimmed = binding?.trim()
  if (!trimmed) return []
  if (trimmed.includes('+')) {
    return trimmed
      .split('+')
      .map((part) => {
        const clean = part.trim()
        if (clean === 'MacCtrl') return 'Ctrl'
        if (clean === 'Meta') return mac ? '⌘' : 'Meta'
        return specialKeyLabels[clean] ?? clean
      })
      .filter(Boolean)
  }
  return [trimmed]
}

export function formatCompactShortcut(binding: string | undefined, mac = isMacPlatform()): string {
  const parts = formatShortcutParts(binding, mac)
  return parts.length ? parts.join(' ') : ''
}

export function formatShortcutText(binding: string | undefined, mac = isMacPlatform()): string {
  const parts = formatShortcutParts(binding, mac)
  return parts.length ? parts.join('+') : ''
}

export async function readExtensionCommands(): Promise<CommandBindings> {
  if (typeof chrome === 'undefined' || !chrome.commands?.getAll) return {}
  try {
    const list = await chrome.commands.getAll()
    const out: CommandBindings = {}
    for (const item of list) {
      if (item.name && extensionCommands.includes(item.name as ExtensionCommand)) {
        const binding = item.shortcut?.trim() || ''
        if (binding) out[item.name as ExtensionCommand] = binding
      }
    }
    return out
  } catch {
    return {}
  }
}
