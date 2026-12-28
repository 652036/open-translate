import { render, type ComponentChildren, type ComponentType } from 'preact'
import { useState, useEffect, useLayoutEffect } from 'preact/hooks'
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
  CircleAlert,
  LoaderCircle,
  Menu,
  X,
} from 'lucide-preact'
import { Provider, Brand, ErrorBoundary, useSession } from './common'
import type { TextPage } from './text'
import type { Services } from './services'
import type { SettingsPage, Sites, Privacy } from './preferences'
import type { Glossary, Library } from './library'
import type { Documents } from './documents'
import { engine } from '../shared/catalog'
import type { Page } from '../shared/messages'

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

export type AppLoaders = {
  text: () => Promise<typeof TextPage>
  documents: () => Promise<typeof Documents>
  services: () => Promise<typeof Services>
  settings: () => Promise<typeof SettingsPage>
  sites: () => Promise<typeof Sites>
  privacy: () => Promise<typeof Privacy>
  glossary: () => Promise<typeof Glossary>
  library: () => Promise<typeof Library>
}

const defaultLoaders: AppLoaders = {
  text: () => import('./text').then((m) => m.TextPage),
  documents: () => import('./documents').then((m) => m.Documents),
  services: () => import('./services').then((m) => m.Services),
  settings: () => import('./preferences').then((m) => m.SettingsPage),
  sites: () => import('./preferences').then((m) => m.Sites),
  privacy: () => import('./preferences').then((m) => m.Privacy),
  glossary: () => import('./library').then((m) => m.Glossary),
  library: () => import('./library').then((m) => m.Library),
}

type AnyPanel = ComponentType<any>
type AnyLoader = () => Promise<AnyPanel>

const loadedPanelCache = new WeakMap<AnyLoader, AnyPanel>()
const inflightPanelCache = new WeakMap<AnyLoader, Promise<AnyPanel>>()

function loadPanel<C extends AnyPanel>(loader: () => Promise<C>): Promise<C> {
  const cached = loadedPanelCache.get(loader)
  if (cached) return Promise.resolve(cached as C)
  const inflight = inflightPanelCache.get(loader)
  if (inflight) return inflight as Promise<C>
  let raw: Promise<C>
  try {
    raw = loader()
  } catch (err) {
    return Promise.reject(err)
  }
  const promise = raw.then(
    (comp) => {
      loadedPanelCache.set(loader, comp)
      inflightPanelCache.delete(loader)
      return comp
    },
    (err) => {
      inflightPanelCache.delete(loader)
      throw err
    },
  )
  inflightPanelCache.set(loader, promise)
  return promise
}

function LazyPanel<C extends AnyPanel>({
  panel,
  loader,
  renderView,
  resetKey,
}: {
  panel?: C
  loader: () => Promise<C>
  renderView: (View: C) => ComponentChildren
  resetKey?: unknown
}) {
  const { t } = useSession()
  const [state, setState] = useState<{
    loader: AnyLoader
    comp?: C
    error: boolean
  }>(() => ({
    loader,
    comp: loadedPanelCache.get(loader) as C | undefined,
    error: false,
  }))
  const [attempt, setAttempt] = useState(0)

  useLayoutEffect(() => {
    if (panel) return
    const cached = loadedPanelCache.get(loader) as C | undefined
    if (cached) {
      setState({ loader, comp: cached, error: false })
      return
    }
    let active = true
    setState((prev) =>
      prev.loader === loader && !prev.comp && !prev.error ? prev : { loader, error: false },
    )
    loadPanel(loader).then(
      (comp) => {
        if (active) setState({ loader, comp, error: false })
      },
      () => {
        if (active) setState({ loader, error: true })
      },
    )
    return () => {
      active = false
    }
  }, [panel, loader, attempt, resetKey])

  const Resolved =
    panel ??
    (loadedPanelCache.get(loader) as C | undefined) ??
    (state.loader === loader ? state.comp : undefined)

  if (Resolved) return <>{renderView(Resolved)}</>

  if (state.loader === loader && state.error) {
    return (
      <div class="card empty" role="alert">
        <CircleAlert size={28} />
        <b>{t('视图加载失败', 'Failed to load view')}</b>
        <p>
          {t(
            '无法加载当前页面模块，请重试。',
            'Unable to load this view right now. Try again to reload it.',
          )}
        </p>
        <button
          type="button"
          class="primary"
          onClick={() => {
            setState({ loader, error: false })
            setAttempt((n) => n + 1)
          }}
        >
          {t('重试', 'Retry')}
        </button>
      </div>
    )
  }

  return (
    <div class="loading" role="status" aria-live="polite">
      <div class="loading-inner">
        <LoaderCircle class="spin" size={24} />
        <span>{t('正在加载…', 'Loading…')}</span>
      </div>
    </div>
  )
}

export function App({
  panels,
  loaders,
}: {
  panels?: AppPanels
  loaders?: Partial<AppLoaders>
} = {}) {
  const { s, t } = useSession()
  const [hash, update] = useState(location.hash)
  const [open, toggle] = useState(false)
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
  const [visitedText, setVisitedText] = useState(page === 'text')
  useEffect(() => {
    if (page === 'text' && !visitedText) setVisitedText(true)
  }, [page, visitedText])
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
    document.title = current.title + ' · Open Translate'
  }, [current.title])
  return (
    <div class={'shell' + (open ? ' mobile-open' : '')}>
      <header class="mobile-header">
        <Brand />
        <button class="icon-button" title={t('导航', 'Navigation')} onClick={() => toggle(!open)}>
          {open ? <X /> : <Menu />}
        </button>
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
          {(page === 'text' || visitedText) && (
            <div hidden={page !== 'text'}>
              <ErrorBoundary resetKey={page} onReset={() => {}}>
                <LazyPanel
                  panel={panels?.text}
                  loader={loaders?.text ?? defaultLoaders.text}
                  renderView={(View) => <View />}
                  resetKey={page}
                />
              </ErrorBoundary>
            </div>
          )}
          {(page === 'documents' || keepDocuments) && (
            <div hidden={page !== 'documents'}>
              <ErrorBoundary resetKey={page} onReset={() => setKeepDocuments(false)}>
                <LazyPanel
                  panel={panels?.documents}
                  loader={loaders?.documents ?? defaultLoaders.documents}
                  renderView={(View) => (
                    <View
                      token={params.get('import') ?? undefined}
                      images={params.has('image')}
                      active={page === 'documents'}
                      onSessionChange={setKeepDocuments}
                    />
                  )}
                  resetKey={page}
                />
              </ErrorBoundary>
            </div>
          )}
          {page === 'services' && (
            <ErrorBoundary key="services" resetKey={hash} onReset={() => {}}>
              <LazyPanel
                key={hash}
                panel={panels?.services}
                loader={loaders?.services ?? defaultLoaders.services}
                renderView={(View) => <View requested={params.get('engine') ?? undefined} />}
              />
            </ErrorBoundary>
          )}
          {page === 'settings' && (
            <ErrorBoundary key="settings" resetKey={page} onReset={() => {}}>
              <LazyPanel
                panel={panels?.settings}
                loader={loaders?.settings ?? defaultLoaders.settings}
                renderView={(View) => <View />}
              />
            </ErrorBoundary>
          )}
          {page === 'sites' && (
            <ErrorBoundary key="sites" resetKey={page} onReset={() => {}}>
              <LazyPanel
                panel={panels?.sites}
                loader={loaders?.sites ?? defaultLoaders.sites}
                renderView={(View) => <View />}
              />
            </ErrorBoundary>
          )}
          {page === 'privacy' && (
            <ErrorBoundary key="privacy" resetKey={page} onReset={() => {}}>
              <LazyPanel
                panel={panels?.privacy}
                loader={loaders?.privacy ?? defaultLoaders.privacy}
                renderView={(View) => <View />}
              />
            </ErrorBoundary>
          )}
          {page === 'glossary' && (
            <ErrorBoundary key="glossary" resetKey={page} onReset={() => {}}>
              <LazyPanel
                panel={panels?.glossary}
                loader={loaders?.glossary ?? defaultLoaders.glossary}
                renderView={(View) => <View />}
              />
            </ErrorBoundary>
          )}
          {page === 'library' && (
            <ErrorBoundary key="library" resetKey={page} onReset={() => {}}>
              <LazyPanel
                panel={panels?.library}
                loader={loaders?.library ?? defaultLoaders.library}
                renderView={(View) => <View />}
              />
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
