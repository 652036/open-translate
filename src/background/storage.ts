import { endpoint, engineIds, engine, type EngineId } from '../shared/catalog'
import { type Bookmark, type Settings, normalizeSettings } from '../shared/settings'
import type { Config, Protocol } from '../shared/messages'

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
let snapshot: Promise<State> | undefined
// Loading settings once per segment would repeatedly deserialize a potentially large glossary.
chrome.storage.onChanged.addListener((changes, area) => {
  if (
    area === 'local' &&
    ['preferences', 'vault', 'approved', 'connectionId'].some((k) => Object.hasOwn(changes, k))
  )
    snapshot = undefined
})
export function readState(): Promise<State> {
  if (!snapshot) {
    const pending = loadState()
    snapshot = pending
    pending.catch(() => {
      if (snapshot === pending) snapshot = undefined
    })
  }
  return snapshot
}
async function loadState(): Promise<State> {
  const { preferences, vault, approved, connectionId } = await chrome.storage.local.get([
    'preferences',
    'vault',
    'approved',
    'connectionId',
  ])
  return {
    settings: normalizeSettings(preferences, chrome.i18n.getUILanguage()),
    vault: (vault as Vault) || {},
    approved: approved as string | undefined,
    connectionId: typeof connectionId === 'string' ? connectionId : undefined,
  }
}
export async function saveState(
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
    connectionId: changed ? crypto.randomUUID() : state.connectionId,
  }
  if (approve && !engine(id).free && !secret(next, id)) throw new Error('key')
  await chrome.storage.local.set({
    preferences: settings,
    vault,
    approved: next.approved || '',
    connectionId: next.connectionId ?? null,
  })
  snapshot = Promise.resolve(next)
  return next
}
let previous = Promise.resolve()
export function locked<T>(action: () => Promise<T>): Promise<T> {
  const result = previous.then(action, action)
  previous = result.then(
    () => {},
    () => {},
  )
  return result
}

export async function bookmarks(): Promise<Bookmark[]> {
  const { bookmarks } = await chrome.storage.local.get('bookmarks')
  return Array.isArray(bookmarks) ? bookmarks : []
}
export async function remember(data: Protocol['add'][0]) {
  const { original, translation, source, target } = data
  if (!original?.trim() || !translation?.trim()) throw new Error('empty')
  if (original.length > 5000 || translation.length > 10000) throw new Error('length')
  const prior = (await bookmarks()).filter((i) => i.original !== original || i.target !== target)
  const items = [
    { original, translation, source, target, id: crypto.randomUUID(), created: Date.now() },
    ...prior,
  ]
  if (items.length > 2000 || JSON.stringify(items).length > 2000000) throw new Error('large')
  await chrome.storage.local.set({ bookmarks: items })
  return true
}
