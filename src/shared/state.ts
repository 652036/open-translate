import { endpoint, engineIds, engine, type EngineId } from './catalog'
import { type Bookmark, type Settings, normalizeSettings } from './settings'
import type { Config, Protocol } from './messages'

type KeyEntry = { url: string; key: string }
type Vault = Partial<Record<EngineId, KeyEntry>>
export interface State {
  settings: Settings
  vault: Vault
  approved?: string
  approvedAlternates?: string[]
  connectionId?: string
}
export function signatureFor(s: Settings, id: EngineId = s.provider) {
  return JSON.stringify([id, endpoint(id, s.profiles[id])])
}
export function signature(s: Settings) {
  return signatureFor(s, s.provider)
}
export function secret(state: State, id: EngineId) {
  return boundKey(state.vault, id, endpoint(id, state.settings.profiles[id]))
}
export function boundKey(vault: Vault | undefined, id: EngineId, url: string) {
  const entry = vault?.[id]
  return entry && entry.url === url && typeof entry.key === 'string' ? entry.key : undefined
}
export function approvedFor(state: State, id: EngineId = state.settings.provider) {
  if (id === 'native') return true
  const sig = signatureFor(state.settings, id)
  return sig === state.approved || !!state.approvedAlternates?.includes(sig)
}
export function approved(state: State) {
  return approvedFor(state, state.settings.provider)
}
export function publicConfig(state: State): Config {
  return {
    settings: { ...state.settings, connectionId: state.connectionId },
    approved: approved(state),
    configured: engineIds.filter((id) => !!secret(state, id)),
    approvedEngines: engineIds.filter((id) => approvedFor(state, id)),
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
  const validAlternates = revoke
    ? []
    : (state.approvedAlternates ?? []).filter((sig) =>
        engineIds.some(
          (engineId) =>
            sig === signatureFor(settings, engineId) &&
            (engine(engineId).free ||
              !!boundKey(vault, engineId, endpoint(engineId, settings.profiles[engineId]))),
        ),
      )
  const next: State = {
    settings,
    vault,
    approved: approve ? signature(settings) : changed ? '' : state.approved,
    approvedAlternates: validAlternates,
    connectionId: changed ? uniqueId() : state.connectionId,
  }
  if (approve && !engine(id).free && !secret(next, id)) throw new Error('key')
  return next
}

export function withAlternateApproval(state: State, override: EngineId): State {
  if (!engineIds.includes(override)) throw new Error('invalid')
  if (!engine(override).free && !secret(state, override)) throw new Error('key')
  if (override === 'native') return state
  const sig = signatureFor(state.settings, override)
  const existing = state.approvedAlternates ?? []
  if (sig === state.approved || existing.includes(sig)) return state
  return {
    ...state,
    approvedAlternates: [...existing, sig],
  }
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
