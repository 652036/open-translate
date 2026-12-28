import { endpoint, engineIds, engine, type EngineId } from './catalog'
import { type Bookmark, type Settings, normalizeSettings } from './settings'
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

const MAX_BOOKMARK_URL = 512
const MAX_BOOKMARK_TITLE = 160
const MAX_BOOKMARK_CONTEXT = 320
const MAX_BOOKMARK_TAGS = 12
const MAX_BOOKMARK_TAG_LEN = 32

function sanitizeBookmarkUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    url.username = ''
    url.password = ''
    if (url.href.length <= MAX_BOOKMARK_URL) return url.href
    url.hash = ''
    if (url.href.length <= MAX_BOOKMARK_URL) return url.href
    url.search = ''
    if (url.href.length <= MAX_BOOKMARK_URL) return url.href
    return url.href.slice(0, MAX_BOOKMARK_URL)
  } catch {
    return undefined
  }
}

function sanitizeTextField(raw: unknown, max: number): string | undefined {
  if (typeof raw !== 'string') return undefined
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, max)
  return cleaned || undefined
}

function sanitizeTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const tag = item.replace(/\s+/g, ' ').trim().slice(0, MAX_BOOKMARK_TAG_LEN)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(tag)
    if (result.length >= MAX_BOOKMARK_TAGS) break
  }
  return result.length ? result : undefined
}

function finiteNonNeg(value: unknown, max?: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return max !== undefined ? Math.min(value, max) : value
}

export function withBookmark(bookmarks: Bookmark[], data: Protocol['add'][0]) {
  const { original, translation, source, target } = data
  if (!original?.trim() || !translation?.trim()) throw new Error('empty')
  if (original.length > 5000 || translation.length > 10000) throw new Error('length')
  const existing = bookmarks.find((i) => i.original === original && i.target === target)
  const prior = bookmarks.filter((i) => i.original !== original || i.target !== target)
  const url = sanitizeBookmarkUrl(data.url) ?? existing?.url
  const pageTitle = sanitizeTextField(data.pageTitle, MAX_BOOKMARK_TITLE) ?? existing?.pageTitle
  const context = sanitizeTextField(data.context, MAX_BOOKMARK_CONTEXT) ?? existing?.context
  const tags = data.tags !== undefined ? sanitizeTags(data.tags) : existing?.tags
  const entry: Bookmark = {
    original,
    translation,
    source,
    target,
    id: existing?.id ?? uniqueId(),
    created: Date.now(),
    ...(url ? { url } : {}),
    ...(pageTitle ? { pageTitle } : {}),
    ...(context ? { context } : {}),
    ...(tags ? { tags } : {}),
    ...(existing?.reps !== undefined ? { reps: existing.reps } : {}),
    ...(existing?.interval !== undefined ? { interval: existing.interval } : {}),
    ...(existing?.ease !== undefined ? { ease: existing.ease } : {}),
    ...(existing?.due !== undefined ? { due: existing.due } : {}),
    ...(existing?.lapses !== undefined ? { lapses: existing.lapses } : {}),
  }
  const items = [entry, ...prior]
  if (items.length > 2000 || JSON.stringify(items).length > 2000000) throw new Error('large')
  return items
}

export function withBookmarkUpdate(
  bookmarks: Bookmark[],
  patch: Protocol['updateBookmark'][0],
): Bookmark[] {
  if (!patch || typeof patch.id !== 'string' || !patch.id) throw new Error('invalid')
  const index = bookmarks.findIndex((i) => i.id === patch.id)
  if (index < 0) return bookmarks
  const current = bookmarks[index]
  const next: Bookmark = { ...current }
  if (patch.tags !== undefined) {
    const cleaned = sanitizeTags(patch.tags)
    if (cleaned) next.tags = cleaned
    else delete next.tags
  }
  const reps = finiteNonNeg(patch.reps, 100000)
  if (reps !== undefined) next.reps = Math.floor(reps)
  const interval = finiteNonNeg(patch.interval, 36500)
  if (interval !== undefined) next.interval = interval
  if (typeof patch.ease === 'number' && Number.isFinite(patch.ease) && patch.ease >= 1.3) {
    next.ease = Math.round(Math.min(patch.ease, 10) * 100) / 100
  }
  const due = finiteNonNeg(patch.due)
  if (due !== undefined) next.due = Math.round(due)
  const lapses = finiteNonNeg(patch.lapses, 100000)
  if (lapses !== undefined) next.lapses = Math.floor(lapses)

  const items = bookmarks.slice()
  items[index] = next
  if (JSON.stringify(items).length > 2000000) throw new Error('large')
  return items
}
