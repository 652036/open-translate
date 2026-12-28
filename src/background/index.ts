import {
  approved,
  bookmarks,
  locked,
  publicConfig,
  readState,
  remember,
  saveState,
  secret,
} from './storage'
import {
  type Action,
  type Message,
  type Protocol,
  type Handoff,
  type Page,
  pageMessage,
  serviceSample,
} from '../shared/messages'
import { codeOf } from '../shared/errors'
import { engine, endpoint, originPattern } from '../shared/catalog'
import { contextExcerpt } from '../shared/text'
import { langCodes } from '../shared/languages'
import { matchingRule } from '../shared/settings'
import { readExtensionCommands } from '../shared/shortcuts'
import { TranslatorQueue } from './queue'
import { cooldownKey, startsKey, type CooldownStore, type StartLog } from './rate'
import { TabBadgeController, parseTabState, sessionBadgeStore } from './badge'

// One log per browser session, shared by all tabs and restored after MV3 worker suspension.
function sessionLog(key: string): StartLog {
  return {
    async read() {
      const data = await chrome.storage.session.get(key).catch(() => undefined)
      return data?.[key]
    },
    write(starts) {
      void chrome.storage.session.set({ [key]: starts }).catch(() => {})
    },
  }
}
function sessionCooldowns(key: string): CooldownStore {
  return {
    async read() {
      try {
        const data = await chrome.storage.session?.get(key)
        return data?.[key]
      } catch {
        return undefined
      }
    },
    write(cooldowns) {
      try {
        void chrome.storage.session?.set({ [key]: cooldowns })?.catch(() => {})
      } catch {
        // Fall back to the in-memory cooldown map if session storage is unavailable.
      }
    },
  }
}
const queue = new TranslatorQueue(
  undefined,
  sessionLog(startsKey('google')),
  sessionLog(startsKey('bing')),
  sessionCooldowns(cooldownKey),
)
let generation = 0
const groups = new Map<string, { controller: AbortController; users: number }>()
const badges = new TabBadgeController(5000, sessionBadgeStore())
const reconcileOnComplete = new Set<number>()
const tabNavEpoch = new Map<number, number>()
let nextTabNavSeq = 0
function bumpTabNav(tabId: number) {
  const seq = ++nextTabNavSeq
  tabNavEpoch.set(tabId, seq)
  return seq
}
const extension = chrome.runtime.getURL('')
const access = chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
access?.catch(() => {})

function pageURL(page: Page, token?: string) {
  return (
    chrome.runtime.getURL('app.html') +
    '#' +
    encodeURIComponent(page) +
    (token ? '?import=' + token : '')
  )
}
const handoffIndexKey = 'ot.handoffs.v1'
const handoffBudget = 8 * 1024 * 1024
type HandoffMeta = { key: string; created: number; size: number }
let handoffQueue = Promise.resolve()
function serialHandoff<T>(action: () => Promise<T>): Promise<T> {
  const result = handoffQueue.then(action, action)
  handoffQueue = result.then(
    () => {},
    () => {},
  )
  return result
}
function handoffIndex(raw: unknown): HandoffMeta[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (meta) =>
      meta &&
      typeof meta.key === 'string' &&
      /^file:[a-f0-9-]{36}$/.test(meta.key) &&
      Number.isSafeInteger(meta.created) &&
      Number.isSafeInteger(meta.size) &&
      meta.size >= 0 &&
      meta.size <= handoffBudget,
  )
}

// A handoff is one-use. Also remove it if opening the destination tab failed.
function takeHandoff(key: string) {
  return serialHandoff(async () => {
    const session = chrome.storage.session
    const stored = await session.get([key, handoffIndexKey])
    const value = stored[key] as { item: Handoff; created: number } | undefined
    const now = Date.now()
    const remove = new Set([key])
    const keep = handoffIndex(stored[handoffIndexKey]).filter((meta) => {
      if (now - meta.created >= 300_000 || meta.created > now) remove.add(meta.key)
      return !remove.has(meta.key)
    })
    if (!keep.length) remove.add(handoffIndexKey)
    await session.remove([...remove])
    if (keep.length) await session.set({ [handoffIndexKey]: keep })
    if (value && value.created <= now && now - value.created < 300_000) return value.item
    return undefined
  })
}
async function handoff(item: Handoff) {
  const token = crypto.randomUUID()
  const key = 'file:' + token
  await serialHandoff(async () => {
    const session = chrome.storage.session
    const now = Date.now()
    const entry = { created: now, item }
    const size = JSON.stringify(entry).length
    if (size > handoffBudget) throw new Error('large')
    const existing = handoffIndex((await session.get(handoffIndexKey))[handoffIndexKey])
    const remove: string[] = []
    const kept: HandoffMeta[] = []
    // One-time transfers disappear when read or at session end. Prune abandoned jobs.
    for (const meta of existing) {
      if (now - meta.created >= 300_000 || meta.created > now) remove.push(meta.key)
      else kept.push(meta)
    }
    let total = kept.reduce((sum, meta) => sum + meta.size, 0)
    // Evict oldest transfers before exceeding the 10 MB MV3 session storage quota.
    while (kept.length && total + size > handoffBudget) {
      const oldest = kept.shift()!
      total -= oldest.size
      remove.push(oldest.key)
    }
    if (remove.length) await session.remove(remove)
    kept.push({ key, created: now, size })
    await session.set({ [key]: entry, [handoffIndexKey]: kept })
  })
  try {
    await chrome.tabs.create({ url: pageURL('documents', token) })
  } catch (error) {
    await takeHandoff(key)
    throw error
  }
  return true
}
async function notifyTabs() {
  const tabs = await chrome.tabs.query({})
  for (const tab of tabs) if (tab.id !== undefined) pageMessage(tab.id, 'settings').catch(() => {})
}
function isHttpPdfUrl(url?: string): url is string {
  if (!url || !/^https?:\/\//i.test(url)) return false
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.pdf')
  } catch {
    return false
  }
}
async function setDisplayMode(requested: 'dual' | 'only' | 'toggle') {
  await locked(async () => {
    const old = await readState()
    const mode = requested === 'toggle' ? (old.settings.mode === 'dual' ? 'only' : 'dual') : requested
    const next = await saveState(old, { patch: { mode } })
    queue.setLimits(next.settings.minuteLimits)
    return publicConfig(next)
  })
  await notifyTabs()
}
async function remote(data: Protocol['translate'][0], sender: chrome.runtime.MessageSender) {
  const { text, provider, source, target, hint, group } = data
  if (data.serviceTest && (!sender.url?.startsWith(extension) || text !== serviceSample))
    throw new Error('invalid')
  const start = generation
  if (typeof text !== 'string' || text.length > 30000 || !text.trim()) throw new Error('length')
  if ((source !== 'auto' && !langCodes.includes(source)) || !langCodes.includes(target))
    throw new Error('invalid')
  const name = `${sender.tab?.id}::${group}`
  const record = groups.get(name) ?? { controller: new AbortController(), users: 0 }
  groups.set(name, record)
  record.users++
  try {
    const state = await readState()
    if (start !== generation) throw new Error('changed')
    if (record.controller.signal.aborted) throw new Error('cancelled')
    const s = state.settings
    if (provider !== s.provider || data.connectionId !== state.connectionId) throw new Error('changed')
    if (!approved(state)) throw new Error('consent')
    if (sender.url && !sender.url.startsWith(extension)) {
      const rule = matchingRule(s.rules, new URL(sender.url).hostname)
      if (rule?.action === 'never') throw new Error('blocked')
    }
    const profile = s.profiles[provider]
    if (engine(provider).custom || engine(provider).optional) {
      const allowed = await chrome.permissions.contains({
        origins: [originPattern(endpoint(provider, profile))],
      })
      if (start !== generation) throw new Error('changed')
      if (record.controller.signal.aborted) throw new Error('cancelled')
      if (!allowed) throw new Error('permission')
    }
    // Scope consent at the transport boundary. Enabling the workspace option
    // never authorises a content script to attach neighbouring text.
    const prior = sender.url?.startsWith(extension)
      ? profile?.context && data.previous
      : sender.url && profile?.pageContext && data.webPrevious
    const previous = contextExcerpt(prior, s.glossary, target)
    return await queue.translateWithSource(
      {
        provider,
        profile,
        key: secret(state, provider),
        source,
        target,
        text,
        previous,
        tone: s.tone,
        realtime: data.realtime === true,
        webLabel: data.webLabel,
        webBio: data.webBio === true,
        senses: data.senses,
        frame:
          sender.url && !sender.url.startsWith(extension) && profile?.selectionContext
            ? data.frame
            : undefined,
      },
      hint,
      s,
      record.controller.signal,
      data.serviceTest === true,
    )
  } finally {
    if (--record.users === 0 && groups.get(name) === record) groups.delete(name)
  }
}
async function handle(message: Message, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (sender.id !== chrome.runtime.id) throw new Error('invalid')
  const trusted = sender.url?.startsWith(extension)
  const { type, data } = message
  if (
    !trusted &&
    ![
      'config',
      'commands',
      'approve',
      'translate',
      'cancel',
      'open',
      'add',
      'capture',
      'sendImage',
      'speechWorker',
      'tabState',
    ].includes(type)
  )
    throw new Error('invalid')
  switch (type) {
    case 'speechWorker': {
      // Return one packaged resource to our top-frame script. No caller URL
      // or external script source is accepted and no public resource is exposed.
      if (!sender.tab || sender.frameId !== 0 || !publicConfig(await readState()).approved)
        throw new Error('invalid')
      const response = await fetch(chrome.runtime.getURL('speech-worker.js'))
      if (!response.ok) throw new Error('unavailable')
      return response.text()
    }
    case 'config': {
      const config = publicConfig(await readState())
      if (!trusted) {
        const s = config.settings
        const r = sender.url ? matchingRule(s.rules, new URL(sender.url).hostname) : undefined
        s.rules = r ? [r] : []
        if (s.provider !== 'native') s.glossary = []
        const profile = s.profiles[s.provider]
        s.profiles =
          profile?.pageContext || profile?.selectionContext
            ? {
                [s.provider]: {
                  pageContext: profile.pageContext,
                  selectionContext: profile.selectionContext,
                },
              }
            : {}
        config.configured = []
      }
      return config
    }
    case 'commands':
      return readExtensionCommands()
    case 'translate':
      return remote(data as Protocol['translate'][0], sender)
    case 'cancel': {
      const key = `${sender.tab?.id}::${data}`
      const record = groups.get(key)
      if (record) {
        groups.delete(key)
        record.controller.abort()
      }
      return true
    }
    case 'revoke':
    case 'save':
    case 'rule':
    case 'approve': {
      const config = await locked(async () => {
        const old = await readState()
        let change: Protocol['save'][0]
        if (type === 'revoke') {
          change = { patch: {} }
        } else if (type === 'rule') {
          const rule = data as Protocol['rule'][0]
          change = {
            patch: { rules: [rule, ...old.settings.rules.filter((r) => r.domain !== rule.domain)] },
          }
        } else if (type === 'approve') {
          const approval = data as Protocol['approve'][0]
          if (old.settings.provider !== approval.provider || old.connectionId !== approval.connectionId)
            throw new Error('changed')
          change = { patch: {}, approve: true }
        } else change = data as Protocol['save'][0]
        const next = await saveState(old, change, type === 'revoke')
        queue.setLimits(next.settings.minuteLimits)
        if (next.connectionId !== old.connectionId) {
          generation++
          const active = Array.from(groups.values())
          groups.clear()
          for (const group of active) group.controller.abort()
          queue.clear()
        } else if (
          type === 'save' &&
          (change.secret !== undefined ||
            ['provider', 'profiles', 'glossary', 'tone', 'cache', 'enhance'].some((k) =>
              Object.hasOwn(change.patch, k),
            ))
        )
          queue.clear()
        return publicConfig(next)
      })
      if (type !== 'approve') notifyTabs().catch(() => {})
      return type === 'approve' ? true : config
    }
    case 'open':
      await chrome.tabs.create({ url: pageURL((data as Protocol['open'][0]).page) })
      return true
    case 'add':
      return locked(() => remember(data as Protocol['add'][0]))
    case 'items':
      return bookmarks()
    case 'forget':
      return locked(async () => {
        const items = (await bookmarks()).filter((b) => b.id !== data)
        await chrome.storage.local.set({ bookmarks: items })
        return items
      })
    case 'clear':
      queue.clear()
      return true
    case 'consume':
      return takeHandoff('file:' + data)
    case 'capture': {
      if (!sender.tab?.active || sender.tab.id === undefined) throw new Error('unavailable')
      const [current] = await chrome.tabs.query({ active: true, windowId: sender.tab.windowId })
      if (current?.id !== sender.tab.id) throw new Error('unavailable')
      try {
        const png = await chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' })
        const [after] = await chrome.tabs.query({ active: true, windowId: sender.tab.windowId })
        if (after?.id !== sender.tab.id) throw new Error('capture')
        return png
      } catch {
        throw new Error('capture')
      }
    }
    case 'sendImage':
      if (
        typeof data !== 'string' ||
        !data.startsWith('data:image/png;base64,') ||
        data.length > 7500000
      )
        throw new Error('large')
      return handoff({ kind: 'image', name: 'screenshot.png', data })
    case 'pdf': {
      const tab = await chrome.tabs.get(data as number)
      if (!tab.url || !/^https?:\/\//i.test(tab.url)) throw new Error('unavailable')
      return handoff({ name: 'document.pdf', kind: 'pdf', url: tab.url })
    }
    case 'tabState': {
      if (sender.frameId !== 0 || typeof sender.tab?.id !== 'number') throw new Error('invalid')
      const parsed = parseTabState(data)
      if (!parsed) throw new Error('invalid')
      reconcileOnComplete.delete(sender.tab.id)
      bumpTabNav(sender.tab.id)
      badges.update(sender.tab.id, parsed)
      return true
    }
    default:
      throw new Error('invalid')
  }
}
chrome.runtime.onMessage.addListener((msg: Message, sender, sendResponse) => {
  handle(msg, sender).then(
    (value) => sendResponse({ ok: true, value }),
    (e) => sendResponse({ ok: false, error: codeOf(e) }),
  )
  return true
})
function cancelTab(id: number) {
  const prefix = id + '::'
  for (const [name, group] of Array.from(groups.entries())) {
    if (name.startsWith(prefix)) {
      groups.delete(name)
      group.controller.abort()
    }
  }
}
chrome.tabs.onRemoved.addListener((id) => {
  reconcileOnComplete.delete(id)
  tabNavEpoch.delete(id)
  cancelTab(id)
  badges.clear(id, false)
})
chrome.tabs.onUpdated.addListener((id, info) => {
  if (info.status === 'loading') {
    cancelTab(id)
    bumpTabNav(id)
    if (badges.hasBadge(id)) reconcileOnComplete.add(id)
    badges.clear(id, true)
  } else if (info.status === 'complete' && reconcileOnComplete.delete(id)) {
    const seq = tabNavEpoch.get(id)
    void pageMessage(id, 'status')
      .then((state) => {
        if (tabNavEpoch.get(id) !== seq) return
        const parsed = parseTabState(state)
        if (parsed) badges.update(id, parsed)
      })
      .catch(() => {})
  }
})
const pdfTargetPatterns = [
  'http://*/*.pdf',
  'https://*/*.pdf',
  'http://*/*.pdf?*',
  'https://*/*.pdf?*',
  'http://*/*.PDF',
  'https://*/*.PDF',
  'http://*/*.PDF?*',
  'https://*/*.PDF?*',
]
type ContextType = `${chrome.contextMenus.ContextType}`
type MenuSpec = readonly [
  id: string,
  label: string,
  contexts: readonly [ContextType, ...ContextType[]],
  targetUrlPatterns?: readonly string[],
]
const menus: readonly MenuSpec[] = [
  ['toggle', 'translatePage', ['page']],
  ['full', 'translateFull', ['page']],
  ['captions', 'toggleCaptions', ['page', 'video']],
  ['dual', 'modeDual', ['page']],
  ['only', 'modeOnly', ['page']],
  ['selection', 'translateSelection', ['selection']],
  ['input', 'translateInput', ['editable']],
  ['image', 'translateImage', ['image']],
  ['screenshot', 'translateScreenshot', ['page', 'image']],
  ['pdf', 'translatePdf', ['link'], pdfTargetPatterns],
]
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus
    .removeAll()
    .then(() => {
      for (const [id, label, contexts, targetUrlPatterns] of menus)
        chrome.contextMenus.create({
          id,
          title: chrome.i18n.getMessage(label),
          contexts: [...contexts],
          documentUrlPatterns: ['http://*/*', 'https://*/*', 'file:///*'],
          ...(targetUrlPatterns ? { targetUrlPatterns: [...targetUrlPatterns] } : {}),
        })
    })
    .catch(() => {})
})
function failTab(tabId: number | undefined, error: unknown) {
  if (tabId !== undefined) {
    bumpTabNav(tabId)
    badges.showError(tabId, error)
  }
}
chrome.contextMenus.onClicked.addListener((info, tab) => {
  const tabId = tab?.id
  const id = String(info.menuItemId)
  if (id === 'dual' || id === 'only') {
    setDisplayMode(id).catch((err) => failTab(tabId, err))
    return
  }
  if (id === 'pdf') {
    if (isHttpPdfUrl(info.linkUrl))
      handoff({ name: 'document.pdf', kind: 'pdf', url: info.linkUrl }).catch((err) =>
        failTab(tabId, err),
      )
    else failTab(tabId, new Error('unavailable'))
    return
  }
  if (id === 'toggle') {
    const pageUrl = tab?.url ?? info.pageUrl
    if (isHttpPdfUrl(pageUrl)) {
      handoff({ name: 'document.pdf', kind: 'pdf', url: pageUrl }).catch((err) => failTab(tabId, err))
      return
    }
  }
  if (id === 'image' && info.srcUrl) {
    if (/^https?:\/\//i.test(info.srcUrl))
      handoff({ kind: 'image', url: info.srcUrl, name: 'image.png' }).catch((err) => failTab(tabId, err))
    else if (tabId !== undefined) pageMessage(tabId, 'screenshot').catch((err) => failTab(tabId, err))
    return
  }
  if (tabId !== undefined) pageMessage(tabId, id as Action).catch((err) => failTab(tabId, err))
})
chrome.commands.onCommand.addListener(async (name, tab) => {
  const active =
    tab?.id !== undefined ? tab : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
  if (active?.id === undefined) return
  if (name === 'mode') {
    try {
      await setDisplayMode('toggle')
      await pageMessage(active.id, 'mode')
    } catch (err) {
      failTab(active.id, err)
    }
    return
  }
  if (name === 'toggle' && isHttpPdfUrl(active.url)) {
    handoff({ name: 'document.pdf', kind: 'pdf', url: active.url }).catch((err) =>
      failTab(active.id, err),
    )
    return
  }
  pageMessage(active.id, name as Action).catch((err) => failTab(active.id, err))
})
