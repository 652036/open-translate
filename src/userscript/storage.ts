import { budget, delay, startsKey, minute, recentStart, type StartLog } from '../background/rate'
import type { WebProvider } from '../shared/catalog'

export function read<T>(key: string): T | undefined {
  try {
    const stored = GM_getValue(key)
    return typeof stored === 'string' ? JSON.parse(stored) : undefined
  } catch {
    return undefined
  }
}
export function write(key: string, value: unknown) {
  GM_setValue(key, JSON.stringify(value))
}

const acknowledgementTimeout = 3000
// A reply can be delayed after an approved request has already started. Other
// tabs must keep its reservation until even the latest possible start expires.
const pendingLifetime = acknowledgementTimeout + minute
type PageStarts = { key: string; starts: number[]; pending?: number }
const tabStores = new WeakMap<object, Partial<Record<WebProvider, PageStarts>>>()

function tabStoreFor(saveTab: object) {
  let store = tabStores.get(saveTab)
  if (!store) {
    store = {}
    tabStores.set(saveTab, store)
  }
  return store
}

function isPageStarts(value: unknown): value is PageStarts {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as PageStarts).key === 'string' &&
    Array.isArray((value as PageStarts).starts)
  )
}

function extractTabEntries(tabs: Record<string, unknown> = {}): PageStarts[] {
  const entries: PageStarts[] = []
  for (const raw of Object.values(tabs)) {
    if (!raw || typeof raw !== 'object') continue
    if (isPageStarts(raw)) {
      entries.push(raw)
      continue
    }
    for (const value of Object.values(raw as Record<string, unknown>)) {
      if (isPageStarts(value)) entries.push(value)
    }
  }
  return entries
}

// GM values are cached by each userscript instance. For active tabs ask the
// manager for its own snapshot, after publishing our reservation. The durable
// per-document values also cover navigation and recently closed tabs.
export function requestLog(id: WebProvider): StartLog | undefined {
  const prefix = startsKey(id) + '.'
  if (typeof GM_listValues !== 'function' || typeof GM_deleteValue !== 'function') return
  const live = typeof GM_getTabs === 'function' && typeof GM_saveTab === 'function'
  let key = ''
  let starts: number[] = []
  let pending: number | undefined
  let active: PageStarts[] = []

  function publish() {
    const entry: PageStarts = { key, starts: [...starts], pending }
    if (live) {
      try {
        const store = tabStoreFor(GM_saveTab)
        const merged = { ...store, [id]: entry }
        GM_saveTab(merged)
        store[id] = entry
      } catch {
        // Never downgrade to the cached path on a transient manager failure.
        if (pending !== undefined) return false
      }
    }
    if (live && pending !== undefined) return true
    try {
      if (!starts.length && pending === undefined) GM_deleteValue(key)
      else write(key, { starts, pending })
    } catch {
      // The in-memory window remains in force if manager storage is unavailable.
    }
    return true
  }
  function snapshot(signal: AbortSignal) {
    return new Promise<PageStarts[]>((resolve) => {
      function finish(tabs: Record<string, unknown> = {}) {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        resolve(extractTabEntries(tabs))
      }
      const stop = () => finish()
      const timer = setTimeout(stop, acknowledgementTimeout)
      if (signal.aborted) return stop()
      signal.addEventListener('abort', stop, { once: true })
      try {
        GM_getTabs((tabs) => finish(tabs))
      } catch {
        stop()
      }
    })
  }
  function scan() {
    const now = Date.now()
    const expired = (time: number) => time <= now - minute
    const logs = new Map<string, PageStarts>()
    try {
      for (const name of GM_listValues()) {
        if (!name.startsWith(prefix)) continue
        const value = read<PageStarts>(name)
        if (!Array.isArray(value?.starts)) continue
        if (
          name !== key &&
          value.starts.every(expired) &&
          (value.pending === undefined || expired(value.pending))
        )
          GM_deleteValue(name)
        else logs.set(name, value)
      }
    } catch {
      // A manager can revoke access while reloading the script.
    }
    for (const tab of active) {
      if (tab?.key?.startsWith(prefix) && Array.isArray(tab.starts)) logs.set(tab.key, tab)
    }
    if (key) logs.set(key, { key, starts, pending })
    const times: number[] = []
    let reserved = 0
    for (const [name, value] of logs) {
      for (const t of value.starts) if (recentStart(t, now)) times.push(t)
      if (name !== key && value.pending !== undefined && now - value.pending < pendingLifetime)
        reserved++
    }
    return { times, reserved }
  }
  function release() {
    if (pending === undefined) return
    pending = undefined
    publish()
  }
  return {
    read: () => scan().times,
    async reserve(signal, available, limit) {
      const now = Date.now()
      starts = starts.filter((t) => recentStart(t, now))
      // Rotate a fully expired key before another tab can prune it.
      if (!starts.length) key = prefix + crypto.getRandomValues(new Uint32Array(3)).join('.')
      pending = now
      const announced = publish()
      try {
        if (live) {
          const next = announced ? await snapshot(signal) : []
          if (signal.aborted) throw new Error('cancelled')
          // Never proceed on an unacknowledged reservation.
          if (!next.some((page) => page?.key === key && page.pending === now)) {
            release()
            await delay(300 + Math.random() * 200, signal)
            return null
          }
          active = next
        } else {
          // Older managers only offer asynchronous propagation of GM values.
          await delay(available <= 2 ? 135 : 28, signal)
        }
        const { times, reserved } = scan()
        const slots = budget(
          id,
          times.sort((a, b) => b - a),
          Date.now(),
          limit,
        ).available
        if (slots > reserved && Date.now() - now < acknowledgementTimeout) return release
        release()
        // Back off with jitter if two pending reservations contested the last slot.
        if (slots > 0) await delay(30 + Math.random() * 120, signal)
        return null
      } catch (err) {
        release()
        throw err
      }
    },
    write(all) {
      starts.unshift(all[0])
      pending = undefined
      publish()
    },
  }
}
