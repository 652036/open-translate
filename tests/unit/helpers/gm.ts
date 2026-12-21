type ValueListener = (key: string, oldValue: unknown, newValue: unknown, remote: boolean) => void

export interface GMRequestOptions {
  url: string
  method: string
  headers?: Record<string, string>
  data?: string
  responseType: 'text'
  anonymous: boolean
  fetch?: boolean
  redirect: 'error' | 'follow'
  timeout: number
  onload: (response: {
    status: number
    responseText: string
    responseHeaders?: string
    finalUrl?: string
  }) => void
  onerror: () => void
  ontimeout: () => void
  onabort: () => void
}

export interface GMFakeOptions {
  liveTabs?: boolean
  withListValues?: boolean
  hostname?: string
  language?: string
}

export function installGMFake(options: GMFakeOptions = {}) {
  const liveTabs = options.liveTabs ?? true
  const withListValues = options.withListValues ?? true
  const values = new Map<string, string>()
  const tabs = new Map<string, unknown>()
  const listeners = new Map<string, Set<ValueListener>>()
  const windowListeners = new Map<string, Set<() => void>>()
  const requests: GMRequestOptions[] = []
  let currentTabId = 'tab-1'
  let saveTabError: Error | null = null
  let getTabsMode: 'normal' | 'throw' | 'drop' | 'empty' = 'normal'
  let requestHandler: (req: GMRequestOptions) => { abort?: () => void } | void = () => ({})

  const gmKeys = [
    'GM_getValue',
    'GM_setValue',
    'GM_deleteValue',
    'GM_listValues',
    'GM_getTabs',
    'GM_saveTab',
    'GM_addValueChangeListener',
    'GM_xmlhttpRequest',
    'window',
    'location',
    'navigator',
  ] as const

  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const key of gmKeys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  }

  function defineGlobal(key: string, value: unknown) {
    if (value === undefined) {
      delete (globalThis as Record<string, unknown>)[key]
      return
    }
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    })
  }

  defineGlobal('GM_getValue', (name: string, fallback?: string) =>
    values.has(name) ? values.get(name) : fallback,
  )
  defineGlobal('GM_setValue', (name: string, value: string) => {
    const oldValue = values.get(name)
    values.set(name, value)
    for (const cb of listeners.get(name) ?? []) cb(name, oldValue, value, false)
  })
  defineGlobal(
    'GM_deleteValue',
    withListValues
      ? (name: string) => {
          values.delete(name)
        }
      : undefined,
  )
  defineGlobal('GM_listValues', withListValues ? () => Array.from(values.keys()) : undefined)
  defineGlobal(
    'GM_saveTab',
    liveTabs
      ? (tab: object) => {
          if (saveTabError) throw saveTabError
          tabs.set(currentTabId, structuredClone(tab))
        }
      : undefined,
  )
  defineGlobal(
    'GM_getTabs',
    liveTabs
      ? (callback: (all: Record<string, unknown>) => void) => {
          if (getTabsMode === 'throw') throw new Error('getTabs failed')
          if (getTabsMode === 'drop') return
          if (getTabsMode === 'empty') {
            callback({})
            return
          }
          const snapshot: Record<string, unknown> = {}
          for (const [id, data] of tabs) snapshot[id] = structuredClone(data)
          callback(snapshot)
        }
      : undefined,
  )
  let listenerId = 0
  defineGlobal('GM_addValueChangeListener', (name: string, listener: ValueListener) => {
    let set = listeners.get(name)
    if (!set) {
      set = new Set()
      listeners.set(name, set)
    }
    set.add(listener)
    return ++listenerId
  })
  defineGlobal('GM_xmlhttpRequest', (req: GMRequestOptions) => {
    requests.push(req)
    return requestHandler(req) ?? {}
  })

  const loc = {
    hostname: options.hostname ?? 'example.com',
    pathname: '/',
    origin: `https://${options.hostname ?? 'example.com'}`,
    href: `https://${options.hostname ?? 'example.com'}/`,
  }
  const win = {
    addEventListener(type: string, cb: () => void) {
      let set = windowListeners.get(type)
      if (!set) {
        set = new Set()
        windowListeners.set(type, set)
      }
      set.add(cb)
    },
    removeEventListener(type: string, cb: () => void) {
      windowListeners.get(type)?.delete(cb)
    },
    location: loc,
  }
  defineGlobal('window', win)
  defineGlobal('location', loc)
  defineGlobal('navigator', { language: options.language ?? 'en-US' })

  return {
    values,
    tabs,
    requests,
    location: loc,
    setCurrentTab(id: string) {
      currentTabId = id
    },
    setSaveTabError(err: Error | null) {
      saveTabError = err
    },
    setGetTabsMode(mode: 'normal' | 'throw' | 'drop' | 'empty') {
      getTabsMode = mode
    },
    setRequestHandler(handler: (req: GMRequestOptions) => { abort?: () => void } | void) {
      requestHandler = handler
    },
    triggerRemoteValue(name: string, value: string) {
      const oldValue = values.get(name)
      values.set(name, value)
      for (const cb of listeners.get(name) ?? []) cb(name, oldValue, value, true)
    },
    emitWindowEvent(type: string) {
      for (const cb of windowListeners.get(type) ?? []) cb()
    },
    restore() {
      for (const [key, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, key, desc)
        else delete (globalThis as Record<string, unknown>)[key]
      }
    },
  }
}
