import { endpoint, engineIds, engine, type EngineId } from './catalog'
import {
  type Bookmark,
  type ImportMode,
  type Settings,
  normalizeBookmarkInput,
  normalizeSettings,
} from './settings'
import { langCodes, type Lang, type Source } from './languages'
import type { Config, Protocol } from './messages'

type KeyEntry = { url: string; key: string }
type Vault = Partial<Record<EngineId, KeyEntry>>
export interface State {
  settings: Settings
  vault: Vault
  approved?: string
  connectionId?: string
}
export function signature(s: Settings) {
  return JSON.stringify([s.provider, endpoint(s.provider, s.profiles[s.provider])])
}
export function secret(state: State, id: EngineId) {
  const entry = state.vault[id]
  return entry && entry.url === endpoint(id, state.settings.profiles[id]) ? entry.key : undefined
}
export function approved(state: State) {
  return state.settings.provider === 'native' || signature(state.settings) === state.approved
}
export function publicConfig(state: State): Config {
  return {
    settings: { ...state.settings, connectionId: state.connectionId },
    approved: approved(state),
    configured: engineIds.filter((id) => !!secret(state, id)),
  }
}

function uniqueId() {
  // HTTP sites may have getRandomValues but lack randomUUID.
  return (
    crypto.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(
      '',
    )
  )
}
export function withSettings(
  state: State,
  { patch, secret: key, approve }: Protocol['save'][0],
  revoke = false,
) {
  const settings = normalizeSettings({ ...state.settings, ...patch })
  const id = settings.provider
  const url = endpoint(id, settings.profiles[id])
  const vault = { ...state.vault }
  // A credential is valid for exactly one endpoint, including its path.
  for (const engineId of engineIds) {
    if (endpoint(engineId, settings.profiles[engineId]) !== vault[engineId]?.url) delete vault[engineId]
  }
  if (key !== undefined) {
    if (typeof key !== 'string' || key.length > 4096 || /[\r\n]/.test(key)) throw new Error('key')
    if (key.trim()) vault[id] = { key: key.trim(), url }
    else delete vault[id]
  }
  const changed =
    revoke ||
    key !== undefined ||
    signature(state.settings) !== signature(settings) ||
    JSON.stringify(settings.profiles[id]) !== JSON.stringify(state.settings.profiles[id])
  const next = {
    settings,
    vault,
    approved: approve ? signature(settings) : changed ? '' : state.approved,
    connectionId: changed ? uniqueId() : state.connectionId,
  }
  if (approve && !engine(id).free && !secret(next, id)) throw new Error('key')
  return next
}

function bookmarkKey(item: Pick<Bookmark, 'original' | 'target'>) {
  return item.original + '\0' + item.target
}
function checkBookmarkLimits(items: Bookmark[]) {
  if (items.length > 2000 || JSON.stringify(items).length > 2000000) throw new Error('large')
  return items
}
export function withBookmark(bookmarks: Bookmark[], data: Protocol['add'][0]) {
  const { original, translation, source, target } = data
  if (!original?.trim() || !translation?.trim()) throw new Error('empty')
  if (original.length > 5000 || translation.length > 10000) throw new Error('length')
  const prior = bookmarks.filter((i) => i.original !== original || i.target !== target)
  const items = [
    { original, translation, source, target, id: uniqueId(), created: Date.now() },
    ...prior,
  ]
  return checkBookmarkLimits(items)
}
export function withImportedBookmarks(
  existing: Bookmark[],
  incoming: unknown[],
  mode: ImportMode,
): Bookmark[] {
  if (!Array.isArray(incoming) || (mode !== 'merge' && mode !== 'replace')) throw new Error('invalid')
  const merged = new Map<string, Bookmark>()
  const usedIds = new Set<string>()
  if (mode === 'merge') {
    for (const item of existing) {
      merged.set(bookmarkKey(item), item)
      usedIds.add(item.id)
    }
  }
  const now = Date.now()
  for (const raw of incoming) {
    const item = normalizeBookmarkInput(raw)
    const key = bookmarkKey(item)
    const prev = merged.get(key)
    let id = prev?.id
    if (!id) {
      id = item.id && !usedIds.has(item.id) ? item.id : uniqueId()
      usedIds.add(id)
    }
    merged.set(key, {
      id,
      original: item.original,
      translation: item.translation,
      source: item.source,
      target: item.target,
      created: item.created ?? prev?.created ?? now,
    })
  }
  const items = [...merged.values()]
  if (mode === 'merge') items.sort((a, b) => b.created - a.created)
  return checkBookmarkLimits(items)
}
export function withEditedBookmark(
  bookmarks: Bookmark[],
  data: Protocol['editBookmark'][0],
): Bookmark[] {
  const { id, original, translation, source, target } = data
  const index = bookmarks.findIndex((b) => b.id === id)
  if (index === -1) throw new Error('invalid')
  if (
    typeof original !== 'string' ||
    typeof translation !== 'string' ||
    !original.trim() ||
    !translation.trim()
  )
    throw new Error('empty')
  if (original.length > 5000 || translation.length > 10000) throw new Error('length')
  const current = bookmarks[index]
  const nextSource: Source = source ?? current.source
  const nextTarget: Lang = target ?? current.target
  if (nextSource !== 'auto' && !langCodes.includes(nextSource)) throw new Error('invalid')
  if (!langCodes.includes(nextTarget)) throw new Error('invalid')
  const updated: Bookmark = {
    ...current,
    original,
    translation,
    source: nextSource,
    target: nextTarget,
  }
  const items = bookmarks
    .map((b) => (b.id === id ? updated : b))
    .filter((b) => b.id === id || b.original !== original || b.target !== nextTarget)
  return checkBookmarkLimits(items)
}
