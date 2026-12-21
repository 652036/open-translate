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
  type PageMessage,
  type PageState,
  type Protocol,
  type Handoff,
  type Page,
  type TabSession,
  aggregatePageState,
} from '../shared/messages'
import { codeOf } from '../shared/errors'
import { engine, endpoint, originPattern } from '../shared/catalog'
import { contextExcerpt } from '../shared/text'
import { langCodes } from '../shared/languages'
import { matchingRule } from '../shared/settings'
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
const tabFrames = new Map<number, Set<number>>()
const tabSessions = new Map<number, TabSession>()
const tabHosts = new Map<number, string>()
const voiceFrames = new Set<string>()
const extension = chrome.runtime.getURL('')
const access = chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
access?.catch(() => {})

function hostOf(url?: string) {
  if (!url) return ''
  try {
    const parsed = new URL(url)
    return /^https?:$/.test(parsed.protocol) ? parsed.hostname : ''
  } catch {
    return ''
  }
}
async function registerFrame(tabId: number, frameId: number, topHost?: string) {
  let set = tabFrames.get(tabId)
  if (!set) {
    const stored = await chrome.storage.session.get('frames:' + tabId).catch(() => undefined)
    const list = stored?.['frames:' + tabId]
    set = new Set<number>(Array.isArray(list) ? list : [0])
    tabFrames.set(tabId, set)
  }
  const size = set.size
  set.add(0)
  set.add(frameId)
  if (set.size !== size) {
    void chrome.storage.session.set({ ['frames:' + tabId]: [...set] }).catch(() => {})
  }
  if (topHost) {
    tabHosts.set(tabId, topHost)
    void chrome.storage.session.set({ ['host:' + tabId]: topHost }).catch(() => {})
  }
}
async function getFrames(tabId: number): Promise<number[]> {
  let set = tabFrames.get(tabId)
  if (!set) {
    const stored = await chrome.storage.session.get('frames:' + tabId).catch(() => undefined)
    const list = stored?.['frames:' + tabId]
    set = new Set<number>(Array.isArray(list) ? list : [0])
    set.add(0)
    tabFrames.set(tabId, set)
  }
  return [...set]
}
function pruneFrames(tabId: number, dead: number[]) {
  if (!dead.length) return
  const set = tabFrames.get(tabId)
  if (!set) return
  let changed = false
  for (const id of dead) {
    if (id !== 0 && set.delete(id)) {
      voiceFrames.delete(`${tabId}:${id}`)
      changed = true
    }
  }
  if (changed) void chrome.storage.session.set({ ['frames:' + tabId]: [...set] }).catch(() => {})
}
async function getTabHost(tabId: number, fallbackUrl?: string): Promise<string> {
  const fromUrl = hostOf(fallbackUrl)
  if (fromUrl) {
    tabHosts.set(tabId, fromUrl)
    return fromUrl
  }
  const cached = tabHosts.get(tabId)
  if (cached) return cached
  const stored = await chrome.storage.session.get('host:' + tabId).catch(() => undefined)
  const raw = stored?.['host:' + tabId]
  const host = typeof raw === 'string' ? raw : ''
  if (host) tabHosts.set(tabId, host)
  return host
}
async function getTabSession(tabId: number): Promise<TabSession | undefined> {
  if (tabSessions.has(tabId)) return tabSessions.get(tabId)
  const stored = await chrome.storage.session.get('session:' + tabId).catch(() => undefined)
  const value = stored?.['session:' + tabId] as TabSession | undefined
  if (value) tabSessions.set(tabId, value)
  return value
}
function setTabSession(tabId: number, session?: TabSession) {
  if (session) {
    tabSessions.set(tabId, session)
    void chrome.storage.session.set({ ['session:' + tabId]: session }).catch(() => {})
  } else {
    tabSessions.delete(tabId)
    void chrome.storage.session.remove('session:' + tabId).catch(() => {})
  }
}
function clearTabMeta(tabId: number) {
  tabFrames.delete(tabId)
  tabSessions.delete(tabId)
  tabHosts.delete(tabId)
  for (const key of voiceFrames) if (key.startsWith(tabId + ':')) voiceFrames.delete(key)
  void chrome.storage.session
    .remove(['frames:' + tabId, 'session:' + tabId, 'host:' + tabId])
    .catch(() => {})
}
async function sendToFrame(
  tabId: number,
  frameId: number,
  msg: PageMessage,
): Promise<PageState | undefined> {
  try {
    return (await chrome.tabs.sendMessage(tabId, msg, { frameId })) as PageState | undefined
  } catch {
    return undefined
  }
}
async function queryAllFrames(tabId: number, msg: PageMessage) {
  const frameIds = await getFrames(tabId)
  const responses = await Promise.all(
    frameIds.map(async (frameId) => ({ frameId, state: await sendToFrame(tabId, frameId, msg) })),
  )
  let top: PageState | undefined
  const subframes: Array<{ frameId: number; state: PageState }> = []
  const dead: number[] = []
  for (const item of responses) {
    if (item.frameId === 0) top = item.state
    else if (item.state) subframes.push({ frameId: item.frameId, state: item.state })
    else dead.push(item.frameId)
  }
  pruneFrames(tabId, dead)
  return { top, subframes }
}
async function broadcastSubframes(tabId: number, msg: PageMessage) {
  const frameIds = (await getFrames(tabId)).filter((id) => id !== 0)
  if (!frameIds.length) return
  const dead: number[] = []
  await Promise.all(
    frameIds.map(async (frameId) => {
      const reply = await sendToFrame(tabId, frameId, msg)
      if (!reply) dead.push(frameId)
    }),
  )
  pruneFrames(tabId, dead)
}
async function dispatchTabAction(
  tabId: number,
  action: Action,
  approvedFlag = false,
  targetFrameId?: number,
): Promise<PageState> {
  if (action === 'screenshot') {
    const top = await sendToFrame(tabId, 0, { action: 'screenshot', approved: approvedFlag })
    if (!top) throw new Error('unavailable')
    return top
  }
  if (action === 'selection' || action === 'input') {
    let target = targetFrameId
    if (target === undefined) {
      const { subframes } = await queryAllFrames(tabId, { action: 'status' })
      target = subframes.find((f) => f.state.focused)?.frameId ?? 0
    }
    if (target !== 0 && !approvedFlag && !approved(await readState())) {
      const top = await sendToFrame(tabId, 0, { action: 'start', consentOnly: true })
      if (!top) throw new Error('unavailable')
      return top
    }
    const result = await sendToFrame(tabId, target, { action, approved: approvedFlag })
    if (result) return result
    if (target !== 0) {
      const fallback = await sendToFrame(tabId, 0, { action, approved: approvedFlag })
      if (fallback) return fallback
    }
    throw new Error('unavailable')
  }
  if (action === 'voice') {
    const { top, subframes } = await queryAllFrames(tabId, { action: 'status' })
    if (!top) throw new Error('unavailable')
    const activeSub = subframes.find((f) => f.state.voice === true)
    if (top.voice === true) {
      await sendToFrame(tabId, 0, { action: 'voice', approved: approvedFlag })
    } else if (activeSub) {
      voiceFrames.delete(`${tabId}:${activeSub.frameId}`)
      await sendToFrame(tabId, activeSub.frameId, { action: 'voice', approved: approvedFlag })
    } else if (top.voice === false) {
      await sendToFrame(tabId, 0, { action: 'voice', approved: approvedFlag })
    } else {
      const mediaSub = subframes.find((f) => f.state.voice === false)
      if (mediaSub) {
        voiceFrames.add(`${tabId}:${mediaSub.frameId}`)
        await sendToFrame(tabId, mediaSub.frameId, { action: 'voice', approved: approvedFlag })
      } else {
        await sendToFrame(tabId, 0, { action: 'voice', approved: approvedFlag })
      }
    }
    const after = await queryAllFrames(tabId, { action: 'status' })
    if (!after.top) throw new Error('unavailable')
    return aggregatePageState(
      after.top,
      after.subframes.map((f) => f.state),
    )
  }
  if (action === 'status' || action === 'settings') {
    const { top, subframes } = await queryAllFrames(tabId, { action, approved: approvedFlag })
    if (!top) throw new Error('unavailable')
    if (action === 'settings' && top.blocked) setTabSession(tabId, undefined)
    return aggregatePageState(
      top,
      subframes.map((f) => f.state),
    )
  }
  let resolved: Action = action
  let enable: boolean | undefined
  if (action === 'toggle' || action === 'captions') {
    const current = await queryAllFrames(tabId, { action: 'status' })
    if (!current.top) throw new Error('unavailable')
    const combined = aggregatePageState(
      current.top,
      current.subframes.map((f) => f.state),
    )
    if (action === 'toggle') resolved = combined.running ? 'stop' : 'start'
    else enable = !combined.captions
  }
  const st = await readState()
  const needsConsent =
    !approvedFlag &&
    !approved(st) &&
    (resolved === 'start' || resolved === 'full' || (resolved === 'captions' && enable !== false))
  if (needsConsent) {
    const top = await sendToFrame(tabId, 0, { action: resolved, approved: false, enable })
    if (!top) throw new Error('unavailable')
    return top
  }
  const prev = await getTabSession(tabId)
  if (resolved === 'start')
    setTabSession(tabId, { running: true, scope: st.settings.scope, captions: prev?.captions })
  else if (resolved === 'full')
    setTabSession(tabId, { running: true, scope: 'full', captions: prev?.captions })
  else if (resolved === 'stop')
    setTabSession(
      tabId,
      prev?.captions ? { running: false, scope: st.settings.scope, captions: true } : undefined,
    )
  else if (resolved === 'captions')
    setTabSession(tabId, {
      running: prev?.running ?? false,
      scope: prev?.scope ?? st.settings.scope,
      captions: enable,
    })
  const { top, subframes } = await queryAllFrames(tabId, {
    action: resolved,
    approved: approvedFlag,
    enable,
    broadcast: true,
  })
  if (!top) throw new Error('unavailable')
  return aggregatePageState(
    top,
    subframes.map((f) => f.state),
  )
}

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
  for (const tab of tabs) if (tab.id !== undefined) dispatchTabAction(tab.id, 'settings').catch(() => {})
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
    const topHost =
      sender.tab?.id !== undefined
        ? await getTabHost(sender.tab.id, sender.tab.url)
        : hostOf(sender.tab?.url)
    const frameHost = hostOf(sender.url)
    if (
      (topHost && matchingRule(s.rules, topHost)?.action === 'never') ||
      (frameHost && matchingRule(s.rules, frameHost)?.action === 'never')
    )
      throw new Error('blocked')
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
      'approve',
      'translate',
      'cancel',
      'open',
      'add',
      'capture',
      'sendImage',
      'speechWorker',
      'syncTab',
      'requestConsent',
    ].includes(type)
  )
    throw new Error('invalid')
  switch (type) {
    case 'page': {
      const req = data as Protocol['page'][0]
      return dispatchTabAction(req.tabId, req.action, req.approved, req.frameId)
    }
    case 'syncTab': {
      if (sender.tab?.id === undefined || sender.frameId !== 0) throw new Error('invalid')
      const req = data as Protocol['syncTab'][0]
      const tabId = sender.tab.id
      const prev = await getTabSession(tabId)
      const st = await readState()
      if (req.action === 'start' || req.action === 'full') {
        setTabSession(tabId, {
          running: true,
          scope: req.action === 'full' ? 'full' : (req.scope ?? st.settings.scope),
          captions: prev?.captions,
        })
      } else if (req.action === 'stop') {
        setTabSession(
          tabId,
          prev?.captions ? { running: false, scope: st.settings.scope, captions: true } : undefined,
        )
      } else if (req.action === 'captions') {
        setTabSession(tabId, {
          running: prev?.running ?? false,
          scope: prev?.scope ?? st.settings.scope,
          captions: req.enable,
        })
      }
      await broadcastSubframes(tabId, {
        action: req.action,
        approved: true,
        enable: req.enable,
        broadcast: true,
      })
      return true
    }
    case 'requestConsent': {
      if (sender.tab?.id === undefined) throw new Error('invalid')
      await sendToFrame(sender.tab.id, 0, { action: 'start', consentOnly: true })
      return true
    }
    case 'speechWorker': {
      // Return one packaged resource to our top-frame script or an explicitly
      // authorised subframe with a user-activated media session.
      const allowedFrame =
        sender.frameId === 0 ||
        (sender.tab?.id !== undefined &&
          sender.frameId !== undefined &&
          voiceFrames.has(`${sender.tab.id}:${sender.frameId}`))
      if (!sender.tab || !allowedFrame || !publicConfig(await readState()).approved)
        throw new Error('invalid')
      const response = await fetch(chrome.runtime.getURL('speech-worker.js'))
      if (!response.ok) throw new Error('unavailable')
      return response.text()
    }
    case 'config': {
      const config = publicConfig(await readState())
      if (!trusted) {
        const s = config.settings
        const tabId = sender.tab?.id
        const frameId = sender.frameId ?? 0
        const topHost =
          tabId !== undefined
            ? await getTabHost(tabId, sender.tab?.url ?? (frameId === 0 ? sender.url : undefined))
            : hostOf(sender.tab?.url ?? sender.url)
        if (tabId !== undefined) await registerFrame(tabId, frameId, topHost)
        const frameHost = hostOf(sender.url) || topHost
        const topRule = topHost ? matchingRule(s.rules, topHost) : undefined
        const frameRule = frameHost ? matchingRule(s.rules, frameHost) : undefined
        const rules = []
        if (frameRule) rules.push(frameRule)
        if (topRule && topRule.domain !== frameRule?.domain) rules.push(topRule)
        s.rules = rules
        config.topHost = topHost || undefined
        config.topBlocked = topRule?.action === 'never' || undefined
        if (tabId !== undefined && frameId !== 0) config.session = await getTabSession(tabId)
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
      else if (sender.tab?.id !== undefined)
        broadcastSubframes(sender.tab.id, { action: 'settings' }).catch(() => {})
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
  clearTabMeta(id)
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
    else if (tab?.id !== undefined) dispatchTabAction(tab.id, 'screenshot', false, 0).catch(() => {})
    return
  }
  if (tab?.id === undefined) return
  const action = info.menuItemId as Action
  if (action === 'selection' || action === 'input')
    dispatchTabAction(tab.id, action, false, info.frameId ?? 0).catch(() => {})
  else if (action === 'screenshot') dispatchTabAction(tab.id, 'screenshot', false, 0).catch(() => {})
  else dispatchTabAction(tab.id, action).catch(() => {})
})
chrome.commands.onCommand.addListener(async (name, tab) => {
  const active = tab?.id ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id
  if (active !== undefined) dispatchTabAction(active, name as Action).catch(() => {})
})
