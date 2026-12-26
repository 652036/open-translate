import { TranslatorQueue } from '../background/queue'
import {
  approved,
  approvedFor,
  boundKey,
  publicConfig,
  withAlternateApproval,
  withSettings,
  withBookmark,
  secret,
  type State,
} from '../shared/state'
import { engine, engineIds, type EngineId } from '../shared/catalog'
import { matchingRule, normalizeSettings, type Bookmark } from '../shared/settings'
import type { Batch, Config, Message, Page, Protocol } from '../shared/messages'
import { serviceSample } from '../shared/messages'
import { contextExcerpt } from '../shared/text'
import { requestViaManager } from './transport'
import { read, write, requestLog, cooldownStore, createTabState } from './storage'

export { read, write } from './storage'

const preferencesKey = 'ot.preferences.v1'
const libraryKey = 'ot.bookmarks.v1'
export const dockKey = 'ot.dock.v1'
function storedState(): State {
  const raw = read<State>(preferencesKey)
  return {
    settings: normalizeSettings(raw?.settings, navigator.language),
    vault: raw?.vault && typeof raw.vault === 'object' ? raw.vault : {},
    approved: typeof raw?.approved === 'string' ? raw.approved : '',
    approvedAlternates: Array.isArray(raw?.approvedAlternates)
      ? raw.approvedAlternates.filter((s): s is string => typeof s === 'string')
      : [],
    connectionId: typeof raw?.connectionId === 'string' ? raw.connectionId : undefined,
  }
}
function library() {
  const items = read<Bookmark[]>(libraryKey)
  return Array.isArray(items) ? items : []
}
type Group = { controller: AbortController; users: number }

/** One instance per top-level document. All privileged operations stay in
 * the script sandbox. Nothing is exposed on window or a DOM message channel. */
export class ManagerRuntime {
  private tab = createTabState()
  private queue = new TranslatorQueue(
    requestViaManager,
    requestLog('google', this.tab),
    requestLog('bing', this.tab),
    cooldownStore(),
  )
  private groups = new Map<string, Group>()
  private state = storedState()
  private snapshot = publicConfig(this.state)
  onChange?: (config: Config, remote: boolean) => void
  open?: (page: Page) => void
  constructor() {
    if (typeof GM_addValueChangeListener === 'function')
      GM_addValueChangeListener(preferencesKey, (_, __, ___, remote) => {
        if (remote) this.refresh()
      })
    window.addEventListener('pageshow', () => this.refresh())
    window.addEventListener('focus', () => this.refresh())
    window.addEventListener('pagehide', () => this.stop())
  }
  get config() {
    return this.snapshot
  }
  keyFor(id: EngineId, url: string) {
    return boundKey(this.state.vault, id, url)
  }
  private stop() {
    for (const group of this.groups.values()) group.controller.abort()
    this.groups.clear()
    this.queue.clear()
  }
  private refresh() {
    const next = storedState()
    if (JSON.stringify(next) !== JSON.stringify(this.state)) this.apply(next, true)
  }
  private apply(next: State, remote: boolean) {
    const old = this.state
    const before = old.settings
    const after = next.settings
    this.queue.setLimits(after.minuteLimits)
    const blocked = matchingRule(after.rules, location.hostname)?.action === 'never'
    if (blocked || !approved(next) || next.connectionId !== old.connectionId) this.stop()
    else if (
      before.cache !== after.cache ||
      before.enhance !== after.enhance ||
      before.tone !== after.tone ||
      JSON.stringify(before.glossary) !== JSON.stringify(after.glossary)
    )
      this.queue.clear()
    this.state = next
    this.snapshot = publicConfig(next)
    this.onChange?.(this.snapshot, remote)
    return this.snapshot
  }
  save(change: Protocol['save'][0], revoke = false) {
    const next = withSettings(storedState(), change, revoke)
    write(preferencesKey, next)
    return this.apply(next, false)
  }
  private async remote(data: Batch) {
    const { provider, connectionId, text, source, target, hint, group } = data
    const state = this.state
    const s = state.settings
    if (state.connectionId !== connectionId || s.provider !== provider) throw new Error('changed')
    const targetProvider = data.override ?? provider
    if (data.override !== undefined) {
      if (!engineIds.includes(data.override) || data.override === 'native') throw new Error('invalid')
      if (!engine(targetProvider).free && !secret(state, targetProvider)) throw new Error('key')
    }
    if (!approvedFor(state, targetProvider)) throw new Error('consent')
    if (matchingRule(s.rules, location.hostname)?.action === 'never') throw new Error('blocked')
    if (!text.trim() || text.length > 30000) throw new Error('length')
    if (data.serviceTest && text !== serviceSample) throw new Error('invalid')
    const profile = s.profiles[targetProvider]
    const prior = contextExcerpt(
      (profile?.pageContext && data.webPrevious) || (profile?.context && data.previous),
      s.glossary,
      target,
    )
    const record = this.groups.get(group) ?? { controller: new AbortController(), users: 0 }
    record.users++
    this.groups.set(group, record)
    try {
      return await this.queue.translateWithSource(
        {
          provider: targetProvider,
          profile,
          key: secret(state, targetProvider),
          source,
          target,
          text,
          previous: prior,
          realtime: data.realtime === true,
          webLabel: data.webLabel,
          webBio: data.webBio === true,
          senses: data.senses,
          frame: profile?.selectionContext ? data.frame : undefined,
          tone: s.tone,
        },
        hint,
        s,
        record.controller.signal,
        data.serviceTest === true,
      )
    } finally {
      if (--record.users === 0 && this.groups.get(group) === record) this.groups.delete(group)
    }
  }
  async send({ type, data }: Message): Promise<unknown> {
    switch (type) {
      case 'config':
        return this.config
      case 'save':
        return this.save(data as Protocol['save'][0])
      case 'approve': {
        const request = data as Protocol['approve'][0]
        this.refresh()
        if (
          request.provider !== this.state.settings.provider ||
          request.connectionId !== this.state.connectionId
        )
          throw new Error('changed')
        if (request.override && request.override !== this.state.settings.provider) {
          const next = withAlternateApproval(storedState(), request.override)
          write(preferencesKey, next)
          this.apply(next, false)
          return true
        }
        this.save({ patch: {}, approve: true })
        return true
      }
      case 'revoke':
        return this.save({ patch: {} }, true)
      case 'translate':
        return this.remote(data as Batch)
      case 'cancel': {
        const key = data as string
        const record = this.groups.get(key)
        if (record) {
          this.groups.delete(key)
          record.controller.abort()
        }
        return true
      }
      case 'open':
        this.open?.((data as Protocol['open'][0]).page)
        return true
      case 'items':
        return library()
      case 'add':
        write(libraryKey, withBookmark(library(), data as Protocol['add'][0]))
        return true
      case 'forget': {
        const items = library().filter((item) => item.id !== data)
        write(libraryKey, items)
        return items
      }
      case 'clear':
        this.queue.clear()
        return true
      default:
        throw new Error('unavailable')
    }
  }
}
