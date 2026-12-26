import {
  engine,
  isValidProfileId,
  profileEndpoint,
  profileIds,
  resolveEngineId,
  type ProfileId,
} from './catalog'
import { type Bookmark, type Settings, normalizeSettings } from './settings'
import type { Config, Protocol } from './messages'

type KeyEntry = { url: string; key: string }
type Vault = Partial<Record<ProfileId, KeyEntry>>
export interface State {
  settings: Settings
  vault: Vault
  approved?: string
  connectionId?: string
}
export function normalizeVault(raw: unknown): Vault {
  const vault: Vault = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return vault
  for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidProfileId(id) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const { url, key } = entry as Record<string, unknown>
    if (typeof url === 'string' && typeof key === 'string') vault[id] = { url, key }
  }
  return vault
}
export function signature(s: Settings) {
  return JSON.stringify([s.provider, profileEndpoint(s.provider, s.profiles)])
}
export function secret(state: State, id: ProfileId) {
  return boundKey(state.vault, id, profileEndpoint(id, state.settings.profiles))
}
export function boundKey(vault: Vault | undefined, id: ProfileId, url: string) {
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
    configured: profileIds(state.settings.profiles).filter((id) => !!secret(state, id)),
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
  { patch, secret: key, approve, targetProfileId, activate }: Protocol['save'][0],
  revoke = false,
) {
  const merged = {
    ...state.settings,
    ...patch,
    ...(activate === true && targetProfileId && patch.provider === undefined
      ? { provider: targetProfileId }
      : {}),
  }
  const settings = normalizeSettings(merged)
  const activeId = settings.provider
  const targetId = targetProfileId ?? activeId
  const targetEngine = resolveEngineId(targetId, settings.profiles)
  const vault = normalizeVault(state.vault)
  // A credential is valid for exactly one profile and endpoint, including its path.
  for (const profileId of Object.keys(vault)) {
    const base = resolveEngineId(profileId, settings.profiles)
    if (!base || profileEndpoint(profileId, settings.profiles) !== vault[profileId]?.url)
      delete vault[profileId]
  }
  if (key !== undefined) {
    if (!targetEngine) throw new Error('invalid')
    if (typeof key !== 'string' || key.length > 4096 || /[\r\n]/.test(key)) throw new Error('key')
    const url = profileEndpoint(targetId, settings.profiles)
    if (key.trim()) vault[targetId] = { key: key.trim(), url }
    else delete vault[targetId]
  }
  const activeSecretBefore = secret(state, state.settings.provider)
  const activeSecretAfter = boundKey(vault, activeId, profileEndpoint(activeId, settings.profiles))
  const activeChanged =
    revoke ||
    signature(state.settings) !== signature(settings) ||
    JSON.stringify(settings.profiles[activeId]) !== JSON.stringify(state.settings.profiles[activeId]) ||
    activeSecretBefore !== activeSecretAfter ||
    (key !== undefined && targetId === activeId)
  const next = {
    settings,
    vault,
    approved: approve ? signature(settings) : activeChanged ? '' : state.approved,
    connectionId: activeChanged ? uniqueId() : state.connectionId,
  }
  const activeEngine = resolveEngineId(activeId, settings.profiles)
  if (approve && activeEngine && !engine(activeEngine).free && !secret(next, activeId))
    throw new Error('key')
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
