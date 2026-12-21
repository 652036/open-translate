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
} from '../shared/messages'
import { codeOf } from '../shared/errors'
import { engine, endpoint, originPattern } from '../shared/catalog'
import { contextExcerpt } from '../shared/text'
import { langCodes } from '../shared/languages'
import { matchingRule, normalizeHost } from '../shared/settings'
import { TranslatorQueue } from './queue'
import { startsKey, type StartLog } from './rate'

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
const queue = new TranslatorQueue(
  undefined,
  sessionLog(startsKey('google')),
  sessionLog(startsKey('bing')),
)
let generation = 0
const groups = new Map<string, { controller: AbortController; users: number }>()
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
async function handoff(item: Handoff) {
  const token = crypto.randomUUID()
  const key = 'file:' + token
  const session = chrome.storage.session
  const contents = await session.get(null)
  // One-time transfers disappear when read or at session end. Prune abandoned jobs.
  const expired = Object.entries(contents)
    .filter(
      ([name, value]) =>
        name.startsWith('file:') && Date.now() - (value as { created: number }).created > 300000,
    )
    .map(([name]) => name)
  if (expired.length) await session.remove(expired)
  await session.set({ [key]: { created: Date.now(), item } })
  await chrome.tabs.create({ url: pageURL('documents', token) })
  return true
}
async function notifyTabs() {
  const tabs = await chrome.tabs.query({})
  for (const tab of tabs) if (tab.id !== undefined) pageMessage(tab.id, 'settings').catch(() => {})
}
function senderHost(url?: string) {
  if (!url) return ''
  try {
    return normalizeHost(new URL(url).hostname)
  } catch {
    return ''
  }
}
function filterConfig(config: Protocol['config'][1], trusted: boolean | undefined, url?: string) {
  if (!trusted) {
    const s = config.settings
    const host = senderHost(url)
    const r = host ? matchingRule(s.rules, host) : undefined
    s.rules = r ? [r] : []
    s.dock = {
      ...s.dock,
      hidden: host && s.dock.hidden.includes(host) ? [host] : [],
    }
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
async function remote(data: Protocol['translate'][0], sender: chrome.runtime.MessageSender) {
  const { text, provider, source, target, hint, group } = data
  const start = generation
  if (typeof text !== 'string' || text.length > 30000 || !text.trim()) throw new Error('length')
  if ((source !== 'auto' && !langCodes.includes(source)) || !langCodes.includes(target))
    throw new Error('invalid')
  const state = await readState()
  const s = state.settings
  if (provider !== s.provider || data.connectionId !== state.connectionId) throw new Error('changed')
  if (!approved(state)) throw new Error('consent')
  if (sender.url && !sender.url.startsWith(extension)) {
    const rule = matchingRule(s.rules, new URL(sender.url).hostname)
    if (rule?.action === 'never') throw new Error('blocked')
  }
  const profile = s.profiles[provider]
  if (
    (engine(provider).custom || engine(provider).optional) &&
    !(await chrome.permissions.contains({ origins: [originPattern(endpoint(provider, profile))] }))
  )
    throw new Error('permission')
  if (start !== generation) throw new Error('changed')
  // Scope consent at the transport boundary. Enabling the workspace option
  // never authorises a content script to attach neighbouring text.
  const prior = sender.url?.startsWith(extension)
    ? profile?.context && data.previous
    : sender.url && profile?.pageContext && data.webPrevious
  const previous = contextExcerpt(prior, s.glossary, target)
  const name = `${sender.tab?.id}::${group}`
  const record = groups.get(name) ?? { controller: new AbortController(), users: 0 }
  groups.set(name, record)
  record.users++
  try {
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
    )
  } finally {
    if (--record.users === 0) groups.delete(name)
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
      'dock',
      'approve',
      'translate',
      'cancel',
      'open',
      'add',
      'capture',
      'sendImage',
      'speechWorker',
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
      return filterConfig(publicConfig(await readState()), trusted, sender.url)
    }
    case 'dock': {
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid')
      const patch = data as Protocol['dock'][0]
      const host = senderHost(sender.url)
      const config = await locked(async () => {
        const old = await readState()
        const dock = { ...old.settings.dock }
        let floating = old.settings.floating
        if (patch.side === 'left' || patch.side === 'right') dock.side = patch.side
        if (typeof patch.y === 'number' && Number.isFinite(patch.y))
          dock.y = Math.max(0, Math.min(1, patch.y))
        if (patch.hideHost === true && host)
          dock.hidden = [...old.settings.dock.hidden.filter((h) => h !== host), host].slice(-500)
        if (patch.hideEverywhere === true) floating = false
        const next = await saveState(old, { patch: { dock, floating } })
        return filterConfig(publicConfig(next), trusted, sender.url)
      })
      notifyTabs().catch(() => {})
      return config
    }
    case 'translate':
      return remote(data as Protocol['translate'][0], sender)
    case 'cancel': {
      groups.get(`${sender.tab?.id}::${data}`)?.controller.abort()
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
          for (const group of groups.values()) group.controller.abort()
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
    case 'consume': {
      const key = 'file:' + data
      const value = (await chrome.storage.session.get(key))[key] as
        { item: Handoff; created: number } | undefined
      await chrome.storage.session.remove(key)
      if (value && Date.now() - value.created < 300000) return value.item
      return undefined
    }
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
  for (const [name, group] of groups) if (name.startsWith(id + '::')) group.controller.abort()
}
chrome.tabs.onRemoved.addListener(cancelTab)
chrome.tabs.onUpdated.addListener((id, info) => {
  if (info.status === 'loading') cancelTab(id)
})
const menus = [
  ['toggle', 'translatePage', ['page']],
  ['selection', 'translateSelection', ['selection']],
  ['input', 'translateInput', ['editable']],
  ['image', 'translateImage', ['image']],
  ['screenshot', 'translateScreenshot', ['page', 'image']],
] as const
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll().then(() => {
    for (const [id, label, contexts] of menus)
      chrome.contextMenus.create({
        id,
        title: chrome.i18n.getMessage(label),
        contexts: [...contexts],
        documentUrlPatterns: ['http://*/*', 'https://*/*', 'file:///*'],
      })
  })
})
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'image' && info.srcUrl) {
    if (/^https?:\/\//i.test(info.srcUrl))
      handoff({ kind: 'image', url: info.srcUrl, name: 'image.png' }).catch(() => {})
    else if (tab?.id) pageMessage(tab.id, 'screenshot').catch(() => {})
    return
  }
  if (tab?.id) pageMessage(tab.id, info.menuItemId as Action).catch(() => {})
})
chrome.commands.onCommand.addListener(async (name, tab) => {
  const active = tab?.id ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id
  if (active !== undefined) pageMessage(active, name as Action).catch(() => {})
})
