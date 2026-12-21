import { endpoint, engineIds, engine, type EngineId } from './catalog'
import { type Bookmark, type Settings, normalizeSettings } from './settings'
import type { Config, Protocol } from './messages'

type KeyEntry = { url: string; key: string }
type Vault = Partial<Record<EngineId, KeyEntry>>
export interface State {
  settings: Settings
  vault: Vault
  approved?: string[]
  connectionId?: string
}
export function normalizeApproved(raw: unknown): string[] {
  if (Array.isArray(raw))
    return [...new Set(raw.filter((v): v is string => typeof v === 'string' && v.length > 0))]
  if (typeof raw === 'string' && raw) return [raw]
  return []
}
export function signature(s: Settings, provider: EngineId = s.provider) {
  return JSON.stringify([provider, endpoint(provider, s.profiles[provider])])
}
export function secret(state: State, id: EngineId) {
  const entry = state.vault[id]
  return entry && entry.url === endpoint(id, state.settings.profiles[id]) ? entry.key : undefined
}
export function approved(state: State, provider: EngineId = state.settings.provider) {
  return (
    provider === 'native' ||
    normalizeApproved(state.approved).includes(signature(state.settings, provider))
  )
}
export function publicConfig(state: State): Config {
  return {
    settings: { ...state.settings, connectionId: state.connectionId },
    approved: approved(state),
    approvedProviders: engineIds.filter((id) => approved(state, id)),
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
  { patch, secret: key, approve, approveProvider }: Protocol['save'][0],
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
  const previousApproved = normalizeApproved(state.approved)
  const retained = revoke
    ? []
    : previousApproved.filter((entry) => {
        for (const engineId of engineIds) {
          if (signature(state.settings, engineId) !== entry) continue
          if (engineId === id && key !== undefined) return false
          if (signature(settings, engineId) !== entry) return false
          if (
            JSON.stringify(settings.profiles[engineId]) !==
            JSON.stringify(state.settings.profiles[engineId])
          )
            return false
          if (!engine(engineId).free && !vault[engineId]) return false
          return true
        }
        return false
      })
  const invalidated = previousApproved.length !== retained.length
  const changed =
    revoke ||
    key !== undefined ||
    invalidated ||
    signature(state.settings) !== signature(settings) ||
    JSON.stringify(settings.profiles[id]) !== JSON.stringify(state.settings.profiles[id])
  const targetId = approveProvider ?? id
  const nextApproved = approve ? [...new Set([...retained, signature(settings, targetId)])] : retained
  const next: State = {
    settings,
    vault,
    approved: nextApproved,
    connectionId: changed ? uniqueId() : state.connectionId,
  }
  if (approve && !engine(targetId).free && !secret(next, targetId)) throw new Error('key')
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
