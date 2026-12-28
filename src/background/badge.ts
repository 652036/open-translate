import { codeOf, explain } from '../shared/errors'
import type { TabState } from '../shared/messages'

export type TabBadge = {
  text: string
  color?: string
  title: string
}

const COLORS = {
  busy: '#0284c7',
  active: '#078373',
  blocked: '#64748b',
  error: '#d93025',
} as const

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function parseTabState(raw: unknown): TabState | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  if (typeof obj.running !== 'boolean') return undefined
  if (obj.busy !== undefined && typeof obj.busy !== 'boolean') return undefined
  if (!isNonNegativeInt(obj.done) || !isNonNegativeInt(obj.total) || !isNonNegativeInt(obj.failed))
    return undefined
  if (typeof obj.captions !== 'boolean' || typeof obj.blocked !== 'boolean') return undefined
  if (obj.lastError !== undefined && (typeof obj.lastError !== 'string' || obj.lastError.length > 64))
    return undefined
  return {
    running: obj.running,
    busy: obj.busy === true,
    done: obj.done,
    total: obj.total,
    failed: obj.failed,
    lastError: obj.lastError !== undefined ? codeOf(obj.lastError) : undefined,
    captions: obj.captions,
    blocked: obj.blocked,
  }
}

export function uiLocale(): 'zh' | 'en' {
  const lang = typeof chrome !== 'undefined' ? chrome.i18n?.getUILanguage?.() : undefined
  return lang?.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

function i18n(key: string, fallback: string) {
  const value = typeof chrome !== 'undefined' ? chrome.i18n?.getMessage?.(key) : ''
  return value || fallback
}

export function defaultActionTitle() {
  return i18n('title', 'Open Translate')
}

export function formatTabBadge(state: TabState, locale = uiLocale()): TabBadge {
  const base = defaultActionTitle()
  const hasError =
    (state.failed > 0 && !state.busy) ||
    (!state.running && !!state.lastError && state.lastError !== 'noText')
  if (hasError) {
    const detail = state.lastError ? explain(state.lastError, locale) : ''
    return {
      text: '!',
      color: COLORS.error,
      title: detail ? `${base} — ${detail}` : i18n('badgeError', `${base} — Translation error`),
    }
  }
  if (state.running && state.busy) {
    const busyTitle = i18n('badgeBusy', `${base} — Translating...`)
    return {
      text: '...',
      color: COLORS.busy,
      title: state.total > 0 ? `${busyTitle} (${state.done}/${state.total})` : busyTitle,
    }
  }
  if (state.running) {
    return {
      text: 'ON',
      color: COLORS.active,
      title: i18n('badgeActive', `${base} — Translation active`),
    }
  }
  if (state.captions) {
    return {
      text: 'CC',
      color: COLORS.active,
      title: i18n('badgeCaptions', `${base} — Bilingual captions active`),
    }
  }
  if (state.blocked) {
    return {
      text: 'OFF',
      color: COLORS.blocked,
      title: i18n('badgeBlocked', `${base} — Disabled on this site`),
    }
  }
  return {
    text: '',
    title: base,
  }
}

function writeBadge(tabId: number, badge: TabBadge) {
  const action = typeof chrome !== 'undefined' ? chrome.action : undefined
  if (!action) return
  void action.setBadgeText?.({ tabId, text: badge.text })?.catch?.(() => {})
  if (badge.color && badge.text) {
    void action.setBadgeBackgroundColor?.({ tabId, color: badge.color })?.catch?.(() => {})
  }
  void action.setTitle?.({ tabId, title: badge.title })?.catch?.(() => {})
}

export const badgeKey = (tabId: number) => `ot.badge.v1:${tabId}`

export interface BadgeStore {
  read(tabId: number): unknown | Promise<unknown>
  write(tabId: number, state: TabState): void
  remove(tabId: number): void
}

function storageSession() {
  return typeof chrome !== 'undefined' ? chrome.storage?.session : undefined
}

export function sessionBadgeStore(): BadgeStore {
  return {
    async read(tabId) {
      try {
        const key = badgeKey(tabId)
        const data = await storageSession()?.get(key)
        return data?.[key]
      } catch {
        return undefined
      }
    },
    write(tabId, state) {
      try {
        const key = badgeKey(tabId)
        void storageSession()
          ?.set({ [key]: state })
          ?.catch?.(() => {})
      } catch {
        // Fall back to the in-memory map if session storage is unavailable.
      }
    },
    remove(tabId) {
      try {
        void storageSession()
          ?.remove(badgeKey(tabId))
          ?.catch?.(() => {})
      } catch {
        // Ignore if session storage is unavailable.
      }
    },
  }
}

export class TabBadgeController {
  private states = new Map<number, TabState>()
  private errorTimers = new Map<number, ReturnType<typeof setTimeout>>()
  private epoch = new Map<number, number>()
  private nextSeq = 0

  constructor(
    private errorDurationMs = 5000,
    private store: BadgeStore = sessionBadgeStore(),
  ) {}

  update(tabId: number, state: TabState) {
    this.bump(tabId)
    this.clearErrorTimer(tabId)
    this.states.set(tabId, state)
    this.store.write(tabId, state)
    writeBadge(tabId, formatTabBadge(state))
  }

  showError(tabId: number, error: unknown) {
    const seq = this.bump(tabId)
    this.clearErrorTimer(tabId)
    const base = defaultActionTitle()
    const detail = explain(error, uiLocale())
    writeBadge(tabId, {
      text: '!',
      color: COLORS.error,
      title: `${base} — ${detail}`,
    })
    const timer = setTimeout(() => {
      this.errorTimers.delete(tabId)
      if (this.epoch.get(tabId) !== seq) return
      const previous = this.states.get(tabId)
      if (previous) {
        writeBadge(tabId, formatTabBadge(previous))
        return
      }
      void this.restoreFromStore(tabId, seq, base)
    }, this.errorDurationMs)
    if (typeof timer === 'object' && timer && 'unref' in timer) {
      ;(timer as { unref?: () => void }).unref?.()
    }
    this.errorTimers.set(tabId, timer)
  }

  clear(tabId: number, resetAction: boolean) {
    this.epoch.delete(tabId)
    this.clearErrorTimer(tabId)
    this.states.delete(tabId)
    this.store.remove(tabId)
    if (resetAction) writeBadge(tabId, { text: '', title: defaultActionTitle() })
  }

  hasState(tabId: number) {
    return this.states.has(tabId)
  }

  hasBadge(tabId: number) {
    const state = this.states.get(tabId)
    return state ? formatTabBadge(state).text !== '' : false
  }

  private bump(tabId: number) {
    const seq = ++this.nextSeq
    this.epoch.set(tabId, seq)
    return seq
  }

  private async restoreFromStore(tabId: number, seq: number, base: string) {
    let raw: unknown
    try {
      raw = await this.store.read(tabId)
    } catch {
      raw = undefined
    }
    if (this.epoch.get(tabId) !== seq) return
    const previous = parseTabState(raw)
    if (previous) {
      this.states.set(tabId, previous)
      writeBadge(tabId, formatTabBadge(previous))
    } else {
      writeBadge(tabId, { text: '', title: base })
    }
  }

  private clearErrorTimer(tabId: number) {
    const timer = this.errorTimers.get(tabId)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.errorTimers.delete(tabId)
    }
  }
}
