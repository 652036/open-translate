import { render } from 'preact'
import { useState, useEffect } from 'preact/hooks'
import {
  Languages,
  FileText,
  BookOpen,
  Star,
  SlidersHorizontal,
  Globe2,
  Server,
  ShieldCheck,
  ChevronRight,
  ExternalLink,
  Menu,
  X,
} from 'lucide-preact'
import { Provider, Brand, ErrorBoundary, useSession } from './common'
import { TextPage } from './text'
import { Services } from './services'
import { SettingsPage, Sites, Privacy } from './preferences'
import { Glossary, Library } from './library'
import { Documents } from './documents'
import { engine } from '../shared/catalog'
import { rpc, type Page } from '../shared/messages'
import {
  consumePanelRoute,
  isSidePanelContext,
  normalizePanelRoute,
  panelRouteKey,
  routeHash,
} from '../shared/panel'

export type AppPanels = {
  text?: typeof TextPage
  documents?: typeof Documents
  services?: typeof Services
  settings?: typeof SettingsPage
  sites?: typeof Sites
  privacy?: typeof Privacy
  glossary?: typeof Glossary
  library?: typeof Library
}

export function App({ panels }: { panels?: AppPanels } = {}) {
  const TextView = panels?.text ?? TextPage
  const DocumentsView = panels?.documents ?? Documents
  const ServicesView = panels?.services ?? Services
  const SettingsView = panels?.settings ?? SettingsPage
  const SitesView = panels?.sites ?? Sites
  const PrivacyView = panels?.privacy ?? Privacy
  const GlossaryView = panels?.glossary ?? Glossary
  const LibraryView = panels?.library ?? Library
  const { s, t, error } = useSession()
  const [hash, update] = useState(location.hash)
  const [open, toggle] = useState(false)
  const [inSidePanel, setInSidePanel] = useState(false)
  const [keepDocuments, setKeepDocuments] = useState(false)
  const [name, query] = hash.slice(1).split('?')
  const params = new URLSearchParams(query)
  const navigation = [
    { id: 'text', icon: Languages, title: t('文本翻译', 'Text') },
    { id: 'documents', icon: FileText, title: t('文件翻译', 'Files') },
    { id: 'library', icon: Star, title: t('我的收藏', 'Saved') },
    { id: 'glossary', icon: BookOpen, title: t('术语库', 'Glossary') },
    { id: 'services', icon: Server, title: t('翻译服务', 'Services') },
    { id: 'settings', icon: SlidersHorizontal, title: t('阅读与交互', 'Reading & controls') },
    { id: 'sites', icon: Globe2, title: t('站点规则', 'Site rules') },
    { id: 'privacy', icon: ShieldCheck, title: t('隐私与数据', 'Privacy & data') },
  ] as const
  const current = navigation.find((entry) => entry.id === name) ?? navigation[0]
  const page: Page = current.id
  useEffect(() => {
    const onChange = () => {
      update(location.hash)
      toggle(false)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', onChange)
    // Navigation may happen during the initial async configuration load.
    if (location.hash !== hash) onChange()
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  useEffect(() => {
    let active = true
    const applyRoute = (targetPage: Page, targetQuery?: string) => {
      const next = routeHash(targetPage, targetQuery)
      if (location.hash !== next) location.hash = next
      update(next)
      toggle(false)
      window.scrollTo(0, 0)
    }
    const onStorageChange = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== 'session' || !Object.hasOwn(changes, panelRouteKey)) return
      const route = normalizePanelRoute(changes[panelRouteKey]?.newValue)
      if (!route) return
      applyRoute(route.page, route.query)
      void chrome.storage?.session?.remove(panelRouteKey).catch(() => {})
    }
    void isSidePanelContext().then(async (sidePanel) => {
      if (!active || !sidePanel) return
      setInSidePanel(true)
      chrome.storage?.onChanged?.addListener(onStorageChange)
      const pending = await consumePanelRoute()
      if (active && pending) applyRoute(pending.page, pending.query)
    })
    return () => {
      active = false
      chrome.storage?.onChanged?.removeListener(onStorageChange)
    }
  }, [])
  useEffect(() => {
    document.title = current.title + ' · Open Translate'
  }, [current.title])
  return (
    <div class={'shell' + (open ? ' mobile-open' : '')}>
      <header class="mobile-header">
        <Brand />
        <div class="header-actions">
          {inSidePanel && (
            <button
              type="button"
              class="icon-button"
              title={t('在新标签页打开', 'Open in full tab')}
              aria-label={t('在新标签页打开', 'Open in full tab')}
              onClick={() => void rpc('open', { page, query: query || undefined }).catch(error)}
            >
              <ExternalLink size={18} />
            </button>
          )}
          <button
            type="button"
            class="icon-button"
            title={t('导航', 'Navigation')}
            aria-label={t('导航', 'Navigation')}
            onClick={() => toggle(!open)}
          >
            {open ? <X /> : <Menu />}
          </button>
        </div>
      </header>
      {open && (
        <button class="scrim" aria-label={t('关闭导航', 'Close menu')} onClick={() => toggle(false)} />
      )}
      <aside>
        <Brand />
        <nav>
          <div class="group-label">{t('工作台', 'Workspace')}</div>
          {navigation.map(({ id, icon: Icon, title }) => (
            <div key={id}>
              {id === 'services' && <div class="group-label">{t('偏好设置', 'Preferences')}</div>}
              <a
                href={'#' + id}
                aria-current={page === id ? 'page' : undefined}
                onClick={() => toggle(false)}
              >
                <Icon size={18} />
                {title}
              </a>
            </div>
          ))}
        </nav>
        <div class="side-bottom">
          <a class="service-link" href="#services">
            <span class="status-dot" />
            <div>
              <small>{t('当前服务', 'Current provider')}</small>
              <b>{engine(s.provider).name}</b>
            </div>
            <ChevronRight size={14} />
          </a>
          <div class="version">Open Translate · v{chrome.runtime.getManifest().version}</div>
        </div>
      </aside>
      <main class="workspace" id="workspace">
        <div class="content">
          <div hidden={page !== 'text'}>
            <ErrorBoundary resetKey={page} onReset={() => {}}>
              <TextView />
            </ErrorBoundary>
          </div>
          {(page === 'documents' || keepDocuments) && (
            <div hidden={page !== 'documents'}>
              <ErrorBoundary resetKey={page} onReset={() => setKeepDocuments(false)}>
                <DocumentsView
                  token={params.get('import') ?? undefined}
                  images={params.has('image')}
                  active={page === 'documents'}
                  onSessionChange={setKeepDocuments}
                />
              </ErrorBoundary>
            </div>
          )}
          {page === 'services' && (
            <ErrorBoundary key="services" resetKey={hash} onReset={() => {}}>
              <ServicesView key={hash} requested={params.get('engine') ?? undefined} />
            </ErrorBoundary>
          )}
          {page === 'settings' && (
            <ErrorBoundary key="settings" resetKey={page} onReset={() => {}}>
              <SettingsView />
            </ErrorBoundary>
          )}
          {page === 'sites' && (
            <ErrorBoundary key="sites" resetKey={page} onReset={() => {}}>
              <SitesView />
            </ErrorBoundary>
          )}
          {page === 'privacy' && (
            <ErrorBoundary key="privacy" resetKey={page} onReset={() => {}}>
              <PrivacyView />
            </ErrorBoundary>
          )}
          {page === 'glossary' && (
            <ErrorBoundary key="glossary" resetKey={page} onReset={() => {}}>
              <GlossaryView />
            </ErrorBoundary>
          )}
          {page === 'library' && (
            <ErrorBoundary key="library" resetKey={page} onReset={() => {}}>
              <LibraryView />
            </ErrorBoundary>
          )}
        </div>
      </main>
    </div>
  )
}
if (typeof document !== 'undefined') {
  const root = document.getElementById('root')
  if (root)
    render(
      <ErrorBoundary>
        <Provider>
          <ErrorBoundary>
            <App />
          </ErrorBoundary>
        </Provider>
      </ErrorBoundary>,
      root,
    )
}
