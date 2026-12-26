import type { Page } from './messages'
import { isUserscript } from './platform'

export const panelRouteKey = 'ot.panel.route.v1'
export const workspacePages: readonly Page[] = [
  'text',
  'documents',
  'library',
  'glossary',
  'settings',
  'services',
  'sites',
  'privacy',
]

export type PanelRoute = {
  page: Page
  query?: string
  id: string
  ts: number
}

type SidePanelApi = {
  open?: (options: { windowId?: number; tabId?: number }) => Promise<void>
}
type SidebarActionApi = {
  open?: () => Promise<void>
  toggle?: () => Promise<void>
}
type PanelHost = {
  sidePanel?: SidePanelApi
  sidebarAction?: SidebarActionApi
}

function panelApis(): { sidePanel?: SidePanelApi; sidebarAction?: SidebarActionApi } {
  if (isUserscript) return {}
  const ext = typeof chrome !== 'undefined' ? (chrome as unknown as PanelHost) : undefined
  const browser = (globalThis as unknown as { browser?: PanelHost }).browser
  return {
    sidePanel: ext?.sidePanel,
    sidebarAction: ext?.sidebarAction ?? browser?.sidebarAction,
  }
}

export function isValidPage(value: unknown): value is Page {
  return typeof value === 'string' && (workspacePages as readonly string[]).includes(value)
}

export function normalizePanelRoute(raw: unknown): PanelRoute | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  if (!isValidPage(r.page)) return undefined
  if (typeof r.ts !== 'number' || !Number.isFinite(r.ts) || Date.now() - r.ts > 30_000) return undefined
  const query = typeof r.query === 'string' && r.query ? r.query.replace(/^\?/, '') : undefined
  const id = typeof r.id === 'string' ? r.id : String(r.ts)
  return { page: r.page, query, id, ts: r.ts }
}

export function routeHash(page: Page, query?: string): string {
  const clean = query ? query.replace(/^\?/, '') : ''
  return '#' + page + (clean ? '?' + clean : '')
}

export function supportsNativePanel(): boolean {
  const { sidePanel, sidebarAction } = panelApis()
  return typeof sidePanel?.open === 'function' || typeof sidebarAction?.open === 'function'
}

/**
 * Opens the native side panel synchronously within the caller's user gesture turn.
 * Must be called before any `await` in click or command handlers.
 */
export function openNativePanel(target: { windowId?: number; tabId?: number } = {}): Promise<boolean> {
  const { sidePanel, sidebarAction } = panelApis()
  if (typeof sidePanel?.open === 'function') {
    const opts =
      target.windowId !== undefined
        ? { windowId: target.windowId }
        : target.tabId !== undefined
          ? { tabId: target.tabId }
          : undefined
    if (!opts) return Promise.resolve(false)
    try {
      return Promise.resolve(sidePanel.open(opts)).then(
        () => true,
        () => false,
      )
    } catch {
      return Promise.resolve(false)
    }
  }
  if (typeof sidebarAction?.open === 'function') {
    try {
      return Promise.resolve(sidebarAction.open()).then(
        () => true,
        () => false,
      )
    } catch {
      return Promise.resolve(false)
    }
  }
  return Promise.resolve(false)
}

/**
 * Toggles the native sidebar on Firefox or opens the side panel on Chromium.
 * Must be called synchronously within the command handler before any `await`.
 */
export function toggleNativePanel(target: { windowId?: number; tabId?: number } = {}): Promise<boolean> {
  const { sidebarAction } = panelApis()
  if (typeof sidebarAction?.toggle === 'function') {
    try {
      return Promise.resolve(sidebarAction.toggle()).then(
        () => true,
        () => false,
      )
    } catch {
      return Promise.resolve(false)
    }
  }
  return openNativePanel(target)
}

export function publishPanelRoute(page: Page, query = ''): Promise<void> {
  if (isUserscript || typeof chrome === 'undefined' || !chrome.storage?.session?.set) {
    return Promise.resolve()
  }
  const route: PanelRoute = {
    page,
    query: query ? query.replace(/^\?/, '') : undefined,
    id:
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2),
    ts: Date.now(),
  }
  return chrome.storage.session.set({ [panelRouteKey]: route }).catch(() => {})
}

export async function consumePanelRoute(): Promise<PanelRoute | undefined> {
  if (isUserscript || typeof chrome === 'undefined' || !chrome.storage?.session?.get) return undefined
  try {
    const stored = await chrome.storage.session.get(panelRouteKey)
    const route = normalizePanelRoute(stored?.[panelRouteKey])
    if (stored && Object.hasOwn(stored, panelRouteKey)) {
      await chrome.storage.session.remove(panelRouteKey).catch(() => {})
    }
    return route
  } catch {
    return undefined
  }
}

export async function isSidePanelContext(): Promise<boolean> {
  if (isUserscript || typeof chrome === 'undefined' || typeof chrome.tabs?.getCurrent !== 'function') {
    return false
  }
  try {
    const current = await chrome.tabs.getCurrent()
    return current === undefined
  } catch {
    return false
  }
}
