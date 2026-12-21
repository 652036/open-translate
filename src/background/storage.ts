import { type Bookmark, normalizeSettings } from '../shared/settings'
import type { Protocol } from '../shared/messages'
import {
  withSettings,
  withBookmark,
  withImportedBookmarks,
  withEditedBookmark,
  type State,
} from '../shared/state'
export { publicConfig, secret, approved } from '../shared/state'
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
    vault: (vault as State['vault']) || {},
    approved: approved as string | undefined,
    connectionId: typeof connectionId === 'string' ? connectionId : undefined,
  }
}
export async function saveState(state: State, change: Protocol['save'][0], revoke = false) {
  const next = withSettings(state, change, revoke)
  const { settings, vault } = next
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
  const items = withBookmark(await bookmarks(), data)
  await chrome.storage.local.set({ bookmarks: items })
  return true
}
export async function importBookmarks(data: Protocol['importBookmarks'][0]) {
  const items = withImportedBookmarks(await bookmarks(), data.items, data.mode)
  await chrome.storage.local.set({ bookmarks: items })
  return items
}
export async function editBookmark(data: Protocol['editBookmark'][0]) {
  const items = withEditedBookmark(await bookmarks(), data)
  await chrome.storage.local.set({ bookmarks: items })
  return items
}
