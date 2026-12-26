export interface ChromeFakeOptions {
  extensionId?: string
  uiLanguage?: string
  sessionQuotaBytes?: number
}

type StorageChange = { oldValue?: unknown; newValue?: unknown }
type ChangeListener = (changes: Record<string, StorageChange>, area: string) => void
type MessageListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
) => boolean | void
type TabRemovedListener = (tabId: number) => void
type TabUpdatedListener = (tabId: number, info: { status?: string }) => void
type InstalledListener = () => void
type ContextMenuClickListener = (
  info: { menuItemId: string; srcUrl?: string },
  tab?: { id?: number },
) => void
type CommandListener = (name: string, tab?: { id?: number }) => void

function cloneValue<T>(value: T): T {
  return value === undefined ? value : structuredClone(value)
}

function byteSize(store: Map<string, unknown>): number {
  let total = 0
  for (const [k, v] of store) total += k.length + JSON.stringify(v).length
  return total
}

export function createChromeFake(options: ChromeFakeOptions = {}) {
  const extensionId = options.extensionId ?? 'test-extension-id'
  let uiLanguage = options.uiLanguage ?? 'en-US'
  let sessionQuotaBytes = options.sessionQuotaBytes ?? 10 * 1024 * 1024

  const localStore = new Map<string, unknown>()
  const sessionStore = new Map<string, unknown>()
  const changeListeners = new Set<ChangeListener>()
  const messageListeners = new Set<MessageListener>()
  const tabRemovedListeners = new Set<TabRemovedListener>()
  const tabUpdatedListeners = new Set<TabUpdatedListener>()
  const installedListeners = new Set<InstalledListener>()
  const contextMenuClickListeners = new Set<ContextMenuClickListener>()
  const commandListeners = new Set<CommandListener>()

  const sessionGetCalls: Array<string | string[] | Record<string, unknown> | null | undefined> = []
  const createdTabs: Array<{ url?: string }> = []
  const tabMessages: Array<{ tabId: number; message: unknown }> = []
  const createdMenus: Array<Record<string, unknown>> = []
  const sidePanelOpens: Array<{ windowId?: number; tabId?: number }> = []
  const sidebarEvents: Array<'open' | 'toggle'> = []
  let sidePanelOpenError: Error | null = null
  let currentTab: Partial<chrome.tabs.Tab> | undefined = { id: 1, active: true, windowId: 1 }
  let grantedOrigins = new Set<string>()
  let allowPermissionRequest = true
  let tabsList: Array<Partial<chrome.tabs.Tab>> = []
  let captureResult: string | Error = 'data:image/png;base64,iVBORw0KGgo='
  let removeAllError: Error | null = null
  let localGetError: Error | null = null
  let messagesMap: Record<string, string> = {}
  let runtimeSendHandler: ((message: unknown) => unknown | Promise<unknown>) | null = null
  let tabSendHandler: ((tabId: number, message: unknown) => unknown | Promise<unknown>) | null = null

  function emitChanges(area: string, changes: Record<string, StorageChange>) {
    if (!Object.keys(changes).length) return
    for (const listener of changeListeners) listener(changes, area)
  }

  function makeArea(area: 'local' | 'session', store: Map<string, unknown>) {
    return {
      async get(keys?: string | string[] | Record<string, unknown> | null) {
        if (area === 'session') sessionGetCalls.push(keys)
        if (area === 'local' && localGetError) throw localGetError
        const out: Record<string, unknown> = {}
        if (keys === null || keys === undefined) {
          for (const [k, v] of store) out[k] = cloneValue(v)
          return out
        }
        if (typeof keys === 'string') {
          if (store.has(keys)) out[keys] = cloneValue(store.get(keys))
          return out
        }
        if (Array.isArray(keys)) {
          for (const k of keys) if (store.has(k)) out[k] = cloneValue(store.get(k))
          return out
        }
        for (const [k, fallback] of Object.entries(keys)) {
          out[k] = store.has(k) ? cloneValue(store.get(k)) : cloneValue(fallback)
        }
        return out
      },
      async set(items: Record<string, unknown>) {
        const next = new Map(store)
        for (const [k, v] of Object.entries(items)) {
          if (v === undefined) next.delete(k)
          else next.set(k, cloneValue(v))
        }
        if (area === 'session' && byteSize(next) > sessionQuotaBytes) {
          throw new Error('QUOTA_BYTES quota exceeded')
        }
        const changes: Record<string, StorageChange> = {}
        for (const [k, v] of Object.entries(items)) {
          const oldValue = store.has(k) ? cloneValue(store.get(k)) : undefined
          if (v === undefined) store.delete(k)
          else store.set(k, cloneValue(v))
          changes[k] = { oldValue, newValue: v === undefined ? undefined : cloneValue(v) }
        }
        emitChanges(area, changes)
      },
      async remove(keys: string | string[]) {
        const list = Array.isArray(keys) ? keys : [keys]
        const changes: Record<string, StorageChange> = {}
        for (const k of list) {
          if (!store.has(k)) continue
          const oldValue = cloneValue(store.get(k))
          store.delete(k)
          changes[k] = { oldValue }
        }
        emitChanges(area, changes)
      },
      async clear() {
        const changes: Record<string, StorageChange> = {}
        for (const [k, v] of store) changes[k] = { oldValue: cloneValue(v) }
        store.clear()
        emitChanges(area, changes)
      },
      async setAccessLevel() {},
    }
  }

  const fakeChrome = {
    storage: {
      local: makeArea('local', localStore),
      session: makeArea('session', sessionStore),
      onChanged: {
        addListener(listener: ChangeListener) {
          changeListeners.add(listener)
        },
        removeListener(listener: ChangeListener) {
          changeListeners.delete(listener)
        },
      },
    },
    runtime: {
      id: extensionId,
      getManifest() {
        return { version: '0.6.7', name: 'Open Translate' }
      },
      getURL(path: string) {
        return `chrome-extension://${extensionId}/${path.replace(/^\/+/, '')}`
      },
      onMessage: {
        addListener(listener: MessageListener) {
          messageListeners.add(listener)
        },
        removeListener(listener: MessageListener) {
          messageListeners.delete(listener)
        },
      },
      onInstalled: {
        addListener(listener: InstalledListener) {
          installedListeners.add(listener)
        },
        removeListener(listener: InstalledListener) {
          installedListeners.delete(listener)
        },
      },
      async sendMessage(message: unknown) {
        if (runtimeSendHandler) return await runtimeSendHandler(message)
        return { ok: true, value: undefined }
      },
    },
    tabs: {
      async query(queryInfo: chrome.tabs.QueryInfo = {}) {
        return tabsList.filter((tab) => {
          if (queryInfo.active !== undefined && tab.active !== queryInfo.active) return false
          if (queryInfo.windowId !== undefined && tab.windowId !== queryInfo.windowId) return false
          return true
        })
      },
      async create(props: { url?: string }) {
        createdTabs.push(props)
        const tab = { id: createdTabs.length + 100, url: props.url, active: true, windowId: 1 }
        tabsList.push(tab)
        return tab
      },
      async get(tabId: number) {
        const found = tabsList.find((t) => t.id === tabId)
        if (!found) throw new Error('No tab with id')
        return found
      },
      async getCurrent() {
        return currentTab
      },
      async sendMessage(tabId: number, message: unknown) {
        tabMessages.push({ tabId, message })
        if (tabSendHandler) return await tabSendHandler(tabId, message)
        return { ok: true }
      },
      async captureVisibleTab() {
        if (captureResult instanceof Error) throw captureResult
        return captureResult
      },
      onRemoved: {
        addListener(listener: TabRemovedListener) {
          tabRemovedListeners.add(listener)
        },
      },
      onUpdated: {
        addListener(listener: TabUpdatedListener) {
          tabUpdatedListeners.add(listener)
        },
      },
    },
    permissions: {
      async contains(query: { origins?: string[] }) {
        return (query.origins ?? []).every((origin) => grantedOrigins.has(origin))
      },
      async request(query: { origins?: string[] }) {
        if (!allowPermissionRequest) return false
        for (const origin of query.origins ?? []) grantedOrigins.add(origin)
        return true
      },
    },
    contextMenus: {
      async removeAll() {
        if (removeAllError) throw removeAllError
        createdMenus.length = 0
      },
      create(props: Record<string, unknown>) {
        createdMenus.push(props)
      },
      onClicked: {
        addListener(listener: ContextMenuClickListener) {
          contextMenuClickListeners.add(listener)
        },
      },
    },
    commands: {
      onCommand: {
        addListener(listener: CommandListener) {
          commandListeners.add(listener)
        },
      },
    },
    i18n: {
      getUILanguage() {
        return uiLanguage
      },
      getMessage(key: string) {
        return messagesMap[key] ?? key
      },
    },
    sidePanel: undefined as
      { open: (opts: { windowId?: number; tabId?: number }) => Promise<void> } | undefined,
    sidebarAction: undefined as { open: () => Promise<void>; toggle: () => Promise<void> } | undefined,
  }

  return {
    chrome: fakeChrome,
    localStore,
    sessionStore,
    sessionGetCalls,
    createdTabs,
    tabMessages,
    createdMenus,
    sidePanelOpens,
    sidebarEvents,
    enableSidePanel(enabled = true) {
      fakeChrome.sidePanel = enabled
        ? {
            async open(opts: { windowId?: number; tabId?: number }) {
              if (sidePanelOpenError) throw sidePanelOpenError
              sidePanelOpens.push(opts)
            },
          }
        : undefined
    },
    enableSidebarAction(enabled = true) {
      fakeChrome.sidebarAction = enabled
        ? {
            async open() {
              if (sidePanelOpenError) throw sidePanelOpenError
              sidebarEvents.push('open')
            },
            async toggle() {
              if (sidePanelOpenError) throw sidePanelOpenError
              sidebarEvents.push('toggle')
            },
          }
        : undefined
    },
    setSidePanelOpenError(err: Error | null) {
      sidePanelOpenError = err
    },
    setCurrentTab(tab: Partial<chrome.tabs.Tab> | undefined) {
      currentTab = tab
    },
    setUILanguage(lang: string) {
      uiLanguage = lang
    },
    setSessionQuotaBytes(bytes: number) {
      sessionQuotaBytes = bytes
    },
    setGrantedOrigins(origins: string[]) {
      grantedOrigins = new Set(origins)
    },
    setAllowPermissionRequest(allow: boolean) {
      allowPermissionRequest = allow
    },
    setTabs(tabs: Array<Partial<chrome.tabs.Tab>>) {
      tabsList = tabs.map((t) => ({ ...t }))
    },
    setCaptureResult(result: string | Error) {
      captureResult = result
    },
    setRemoveAllError(err: Error | null) {
      removeAllError = err
    },
    setLocalGetError(err: Error | null) {
      localGetError = err
    },
    setMessages(map: Record<string, string>) {
      messagesMap = { ...map }
    },
    setRuntimeSendHandler(handler: ((message: unknown) => unknown | Promise<unknown>) | null) {
      runtimeSendHandler = handler
    },
    setTabSendHandler(
      handler: ((tabId: number, message: unknown) => unknown | Promise<unknown>) | null,
    ) {
      tabSendHandler = handler
    },
    dispatchMessage<T = unknown>(
      message: unknown,
      sender: Partial<chrome.runtime.MessageSender> = {},
    ): Promise<{ ok: boolean; value?: T; error?: string }> {
      return new Promise((resolve, reject) => {
        const fullSender: chrome.runtime.MessageSender = {
          id: extensionId,
          url: `chrome-extension://${extensionId}/app.html`,
          ...sender,
        }
        let handled = false
        for (const listener of messageListeners) {
          handled = true
          listener(message, fullSender, (response) =>
            resolve(response as { ok: boolean; value?: T; error?: string }),
          )
        }
        if (!handled) reject(new Error('No onMessage listener registered'))
      })
    },
    emitTabRemoved(tabId: number) {
      for (const listener of tabRemovedListeners) listener(tabId)
    },
    emitTabUpdated(tabId: number, info: { status?: string }) {
      for (const listener of tabUpdatedListeners) listener(tabId, info)
    },
    emitInstalled() {
      for (const listener of installedListeners) listener()
    },
    emitContextMenuClicked(info: { menuItemId: string; srcUrl?: string }, tab?: { id?: number }) {
      for (const listener of contextMenuClickListeners) listener(info, tab)
    },
    emitCommand(name: string, tab?: { id?: number; windowId?: number }) {
      for (const listener of commandListeners) listener(name, tab)
    },
    resetData() {
      const oldLocal: Record<string, StorageChange> = {}
      for (const [k, v] of localStore) oldLocal[k] = { oldValue: cloneValue(v) }
      localStore.clear()
      emitChanges('local', oldLocal)
      sessionStore.clear()
      sessionGetCalls.length = 0
      createdTabs.length = 0
      tabMessages.length = 0
      createdMenus.length = 0
      sidePanelOpens.length = 0
      sidebarEvents.length = 0
      sidePanelOpenError = null
      fakeChrome.sidePanel = undefined
      fakeChrome.sidebarAction = undefined
      currentTab = { id: 1, active: true, windowId: 1 }
      grantedOrigins = new Set()
      allowPermissionRequest = true
      tabsList = []
      captureResult = 'data:image/png;base64,iVBORw0KGgo='
      removeAllError = null
      localGetError = null
      messagesMap = {}
      runtimeSendHandler = null
      tabSendHandler = null
      sessionQuotaBytes = options.sessionQuotaBytes ?? 10 * 1024 * 1024
    },
  }
}

export function installChromeFake(options?: ChromeFakeOptions) {
  const prev = (globalThis as Record<string, unknown>).chrome
  const hadChrome = Object.hasOwn(globalThis, 'chrome')
  const env = createChromeFake(options)
  Object.defineProperty(globalThis, 'chrome', {
    value: env.chrome,
    configurable: true,
    writable: true,
  })
  return {
    ...env,
    restore() {
      if (hadChrome) {
        Object.defineProperty(globalThis, 'chrome', {
          value: prev,
          configurable: true,
          writable: true,
        })
      } else {
        delete (globalThis as Record<string, unknown>).chrome
      }
    },
  }
}
