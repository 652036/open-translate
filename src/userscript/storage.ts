import {
  budget,
  cooldownKey,
  delay,
  minute,
  recentStart,
  startsKey,
  validCooldown,
  type CooldownStore,
  type StartLog,
} from '../background/rate'
import { engines, type EngineId, type WebProvider } from '../shared/catalog'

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

export function cooldownStore(): CooldownStore | undefined {
  if (typeof GM_getValue !== 'function' || typeof GM_setValue !== 'function') return
  return {
    read: () => read<Partial<Record<EngineId, number>>>(cooldownKey),
    write(cooldowns) {
      try {
        const now = Date.now()
        const merged: Partial<Record<EngineId, number>> = {}
        const prior = read<Record<string, unknown>>(cooldownKey)
        if (prior && typeof prior === 'object' && !Array.isArray(prior)) {
          for (const [id, until] of Object.entries(prior)) {
            if (Object.hasOwn(engines, id) && validCooldown(until, now)) merged[id as EngineId] = until
          }
        }
        for (const [id, until] of Object.entries(cooldowns)) {
          if (Object.hasOwn(engines, id) && validCooldown(until, now)) {
            const provider = id as EngineId
            merged[provider] = Math.max(until, merged[provider] ?? 0)
          }
        }
        write(cooldownKey, merged)
      } catch {
        // The in-memory cooldown map remains in force if manager storage is unavailable.
      }
    },
    subscribe(onUpdate) {
      if (typeof GM_addValueChangeListener !== 'function') return
      try {
        GM_addValueChangeListener(cooldownKey, (_, __, next, remote) => {
          if (!remote) return
          if (typeof next === 'string') {
            try {
              onUpdate(JSON.parse(next))
            } catch {
              // Ignore malformed remote cooldown payloads.
            }
          } else {
            onUpdate(read<Partial<Record<EngineId, number>>>(cooldownKey))
          }
        })
      } catch {
        // Fall back to read-on-demand if manager does not support value change listeners.
      }
    },
  }
}

const acknowledgementTimeout = 3000
// A reply can be delayed after an approved request has already started. Other
// tabs must keep its reservation until even the latest possible start expires.
const pendingLifetime = acknowledgementTimeout + minute
type PageStarts = { key: string; starts: number[]; pending?: number }
type TabEntries = Partial<Record<WebProvider, PageStarts>>

export interface TabState {
  save(id: WebProvider, entry: PageStarts): void
}

// Coordinate GM_saveTab across providers in one tab so Google and Bing never
// overwrite each other's timestamps or live reservations.
export function createTabState(): TabState {
  const state: TabEntries = {}
  return {
    save(id, entry) {
      const snapshot: PageStarts = {
        key: entry.key,
        starts: [...entry.starts],
        pending: entry.pending,
      }
      const next: TabEntries = { ...state, [id]: snapshot }
      GM_saveTab(next)
      state[id] = snapshot
    },
  }
}

const sharedTabState = createTabState()

function isPageStarts(value: unknown, prefix: string): value is PageStarts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Partial<PageStarts>
  return (
    typeof entry.key === 'string' &&
    entry.key.startsWith(prefix) &&
    Array.isArray(entry.starts) &&
    (entry.pending === undefined || Number.isSafeInteger(entry.pending))
  )
}

// GM values are cached by each userscript instance. For active tabs ask the
// manager for its own snapshot, after publishing our reservation. The durable
// per-document values also cover navigation and recently closed tabs.
export function requestLog(id: WebProvider, tab: TabState = sharedTabState): StartLog | undefined {
  const prefix = startsKey(id) + '.'
  if (typeof GM_listValues !== 'function' || typeof GM_deleteValue !== 'function') return
  const live = typeof GM_getTabs === 'function' && typeof GM_saveTab === 'function'
  let key = ''
  let starts: number[] = []
  let pending: number | undefined
  let active: PageStarts[] = []

  function publish() {
    const entry = { key, starts, pending }
    if (live) {
      try {
        tab.save(id, entry)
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
        const pages: PageStarts[] = []
        if (tabs && typeof tabs === 'object') {
          for (const item of Object.values(tabs)) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) continue
            const entry = (item as Record<string, unknown>)[id]
            if (isPageStarts(entry, prefix)) pages.push(entry)
          }
        }
        resolve(pages)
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
