import { endpoint, engineIds, engine, type EngineId } from './catalog'
import {
  type Bookmark,
  type GlossarySet,
  type Settings,
  type Term,
  mergeTerms,
  normalizeSettings,
  validateTerm,
} from './settings'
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
  return boundKey(state.vault, id, endpoint(id, state.settings.profiles[id]))
}
export function boundKey(vault: Vault | undefined, id: EngineId, url: string) {
  const entry = vault?.[id]
  return entry && entry.url === url && typeof entry.key === 'string' ? entry.key : undefined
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

export function withBookmark(bookmarks: Bookmark[], data: Protocol['add'][0]) {
  const { original, translation, source, target } = data
  if (!original?.trim() || !translation?.trim()) throw new Error('empty')
  if (original.length > 5000 || translation.length > 10000) throw new Error('length')
  const prior = bookmarks.filter((i) => i.original !== original || i.target !== target)
  const items = [
    { original, translation, source, target, id: uniqueId(), created: Date.now() },
    ...prior,
  ]
  if (items.length > 2000 || JSON.stringify(items).length > 2000000) throw new Error('large')
  return items
}

export function withTerm(glossary: readonly Term[], glossarySets: readonly GlossarySet[], raw: unknown) {
  const term = validateTerm(raw, glossarySets)
  return mergeTerms(glossary, [term])
}
