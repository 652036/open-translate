import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import {
  Settings,
  Languages,
  FileText,
  ScanLine,
  Star,
  PanelTop,
  Globe2,
  ChevronRight,
  RotateCcw,
  Subtitles,
  AudioLines,
  Server,
  BookOpen,
  ArrowUpRight,
  LoaderCircle,
  RefreshCw,
  WandSparkles,
  SlidersHorizontal,
} from 'lucide-preact'
import { Brand, Provider, Pair, Tabs, Toggle, ProviderSelect, useSession } from './common'
import {
  confirmProvider,
  pageMessage,
  rpc,
  type Page,
  type PageState,
  type Action,
} from '../shared/messages'
import { type Rule } from '../shared/settings'
import {
  effectiveForPage,
  isProviderApproved,
  isProviderConfigured,
  mutateSiteRule,
} from '../shared/rules'
import { endpoint, engine, originPattern, type EngineId } from '../shared/catalog'
import { explain } from '../shared/errors'

function Popup() {
  const { s, config, save, error, t, reload } = useSession()
  const [tab, setTab] = useState<chrome.tabs.Tab>()
  const [state, setState] = useState<PageState>()
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [storeError, setError] = useState('')
  const [overrideScope, setOverrideScope] = useState<'global' | 'site'>()
  const page = tab?.url && /^(https?|file):/.test(tab.url) ? new URL(tab.url) : undefined
  const domain = page?.hostname ?? state?.host ?? ''
  const pathname = page?.pathname ?? state?.path ?? '/'
  const pdf = page?.pathname.toLowerCase().endsWith('.pdf')
  const { settings: active, rule, blocked } = effectiveForPage(s, domain, pathname)
  const hasSiteOverrides = !!(rule?.mode || rule?.scope || rule?.provider || rule?.target)
  const applyTo = overrideScope ?? (domain && hasSiteOverrides ? 'site' : 'global')
  const activeApproved = isProviderApproved(config, active.provider)
  const running = !!state?.running
  const service = engine(active.provider)
  const open = (page: Page, query?: string) =>
    rpc('open', { page, query })
      .then(() => window.close())
      .catch(error)
  const openSiteRules = () => {
    const params = new URLSearchParams()
    if (domain) params.set('domain', domain)
    if (pathname && pathname !== '/') params.set('path', pathname)
    return open('sites', params.toString() || undefined)
  }
  useEffect(() => {
    let closed = false
    let interval = 0
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then(async ([current]) => {
        if (!current?.id) {
          setLoaded(true)
          return
        }
        setTab(current)
        const refresh = async () => {
          try {
            const result = await pageMessage(current.id!, 'status')
            if (!closed) setState(result)
          } catch {
            if (!closed) setState(undefined)
          }
          if (!closed) setLoaded(true)
        }
        await refresh()
        if (!closed) interval = window.setInterval(refresh, 950)
      })
      .catch(() => setLoaded(true))
    return () => {
      closed = true
      clearInterval(interval)
    }
  }, [])
  async function ensureAuthorized(provider: EngineId) {
    if (!isProviderConfigured(config, provider)) {
      await open('services', 'engine=' + provider)
      return false
    }
    const def = engine(provider)
    if (def.custom || def.optional) {
      const origin = originPattern(endpoint(provider, s.profiles[provider]))
      if (!(await chrome.permissions.contains({ origins: [origin] }))) {
        const granted = await chrome.permissions.request({ origins: [origin] }).catch(() => false)
        if (!granted) {
          await open('services', 'engine=' + provider)
          return false
        }
      }
    }
    if (!isProviderApproved(config, provider)) {
      await confirmProvider({ provider, connectionId: s.connectionId })
      await reload()
    }
    return true
  }
  async function updateSiteRule(patch: Partial<Rule>) {
    if (!domain) return
    const { rules } = mutateSiteRule(s.rules, domain, pathname, patch)
    await save({ rules })
    if (tab?.id) setState(await pageMessage(tab.id, 'settings').catch(() => state))
  }
  async function run(action: Action) {
    if (!tab?.id) return
    setBusy(true)
    setError('')
    try {
      if (pdf && action === 'toggle') {
        if (page?.protocol === 'file:') await open('documents')
        else await rpc('pdf', tab.id)
        window.close()
        return
      }
      if (action !== 'screenshot' && !(running && action === 'toggle') && !activeApproved) {
        if (!(await ensureAuthorized(active.provider))) return
      }
      const result = await pageMessage(tab.id, action, true)
      setState(result)
      if (action === 'voice' && !state?.voice) window.close()
      if (action === 'screenshot') window.close()
    } catch (e) {
      setError(explain(e, s.locale))
    } finally {
      setBusy(false)
    }
  }
  async function setSiteAction(nextAction: Rule['action']) {
    if (!domain) return
    setBusy(true)
    try {
      if (nextAction === 'auto' && !(await ensureAuthorized(active.provider))) return
      await updateSiteRule({ action: nextAction })
    } catch (e) {
      error(e)
    } finally {
      setBusy(false)
    }
  }
  const unavailable = !state && !pdf
  const shownScope = applyTo === 'site' ? active.scope : s.scope
  const shownMode = applyTo === 'site' ? active.mode : s.mode
  const shownProvider = applyTo === 'site' ? active.provider : s.provider
  const shownTarget = applyTo === 'site' || rule?.target ? active.target : s.target
  const label = pdf
    ? t('打开 PDF 翻译', 'Open PDF translator')
    : running
      ? t('显示原文', 'Show original')
      : active.scope === 'article'
        ? t('翻译此页', 'Translate page')
        : t('翻译整页', 'Translate entire page')
  const message =
    storeError || (state?.lastError && state.failed ? explain(state.lastError, s.locale) : '')
  const methods = [
    { icon: Languages, label: t('文本', 'Text'), go: () => open('text') },
    { icon: FileText, label: t('文件', 'Files'), go: () => open('documents') },
    {
      icon: ScanLine,
      label: t('截图', 'Capture'),
      go: () => run('screenshot'),
      disabled: !state || blocked,
    },
    { icon: Star, label: t('收藏', 'Saved'), go: () => open('library') },
  ]
  return (
    <main class="popup">
      <header>
        <Brand />
        <button class="icon-button" title={t('打开设置', 'Settings')} onClick={() => open('settings')}>
          <Settings size={19} />
        </button>
      </header>
      <div class="page-box">
        <div class="page-host">
          <Globe2 size={14} />
          <span title={domain + (rule?.path ?? '')}>
            {domain ? domain + (rule?.path ?? '') : t('当前页面', 'Current tab')}
          </span>
          {running ? (
            <span class="count">
              {state?.done} / {state?.total} {t('段', '')}
            </span>
          ) : (
            <button
              class="tiny"
              onClick={() => {
                const nextScope = shownScope === 'article' ? 'full' : 'article'
                if (applyTo === 'site' && domain) updateSiteRule({ scope: nextScope }).catch(error)
                else save({ scope: nextScope }).catch(error)
              }}
            >
              {shownScope === 'article' ? <BookOpen size={13} /> : <PanelTop size={13} />}
              {shownScope === 'article' ? t('智能正文', 'Article') : t('整个页面', 'Full page')}
            </button>
          )}
        </div>
        {domain && (
          <div class="scope-bar">
            <Tabs
              label={t('设置范围', 'Apply changes to')}
              value={applyTo}
              onSelect={(v) => setOverrideScope(v)}
              items={[
                ['global', t('全局默认', 'Global')],
                ['site', t('仅此站点', 'This site')],
              ]}
            />
            <button
              type="button"
              class="tiny"
              title={t('编辑站点规则', 'Edit site rules')}
              onClick={() => openSiteRules()}
            >
              <SlidersHorizontal size={12} />
              {t('规则', 'Rules')}
            </button>
          </div>
        )}
        <Pair
          source={s.source}
          target={shownTarget}
          detected={state?.detected}
          onChange={(source, target) => {
            if (domain && (applyTo === 'site' || rule?.target)) {
              const { rules } = mutateSiteRule(s.rules, domain, pathname, { target })
              save({ source, rules }).catch(error)
            } else save({ source, target }).catch(error)
          }}
        />
        <div class="mode-row">
          <Tabs
            label={t('显示模式', 'Display')}
            value={shownMode}
            onSelect={(mode) => {
              if (applyTo === 'site' && domain) updateSiteRule({ mode }).catch(error)
              else save({ mode }).catch(error)
            }}
            items={[
              ['dual', t('双语对照', 'Bilingual')],
              ['only', t('仅译文', 'Translation')],
            ]}
          />
        </div>
        <button
          class="primary big"
          disabled={!loaded || busy || (unavailable && !pdf)}
          onClick={() => (blocked ? setSiteAction('manual') : run('toggle'))}
        >
          {busy || !loaded ? (
            <LoaderCircle class="spin" size={18} />
          ) : running ? (
            <RotateCcw size={17} />
          ) : (
            <Languages size={19} />
          )}
          {blocked ? t('恢复此站翻译', 'Enable on this site') : label}
          {!blocked && !pdf && <kbd>Alt A</kbd>}
        </button>
        {loaded && unavailable ? (
          <div class="fine">{explain('unavailable', s.locale)}</div>
        ) : (
          !activeApproved &&
          !pdf &&
          !blocked && (
            <div class="fine">
              {s.pageCaptions
                ? t(
                    `翻译时，正文和视频字幕将发送到 ${service.name}。`,
                    `Text and video captions will go to ${service.name}.`,
                  )
                : t(
                    `翻译时，文字将发送到 ${service.name}。`,
                    `Translating sends text to ${service.name}.`,
                  )}
            </div>
          )
        )}
        {message && (
          <div class="warning">
            {message}{' '}
            <button onClick={() => run('retry')}>
              <RefreshCw size={13} />
              {t('重试', 'Retry')}
            </button>
          </div>
        )}
      </div>
      <div class="prefs">
        <div class="pref">
          <Server size={16} />
          <span>
            {t('翻译服务', 'Service')}
            {applyTo === 'site' && rule?.provider ? ` · ${t('本站', 'Site')}` : ''}
          </span>
          <ProviderSelect
            value={shownProvider}
            change={async (id) => {
              if (!isProviderConfigured(config, id)) {
                await open('services', 'engine=' + id)
              } else if (applyTo === 'site' && domain) {
                await updateSiteRule({ provider: id }).catch(error)
              } else {
                save({ provider: id }).catch(error)
              }
            }}
          />
        </div>
        <div class="pref">
          <Globe2 size={16} />
          <span>{t('此站规则', 'This site')}</span>
          <Tabs
            label={t('此站规则', 'This site')}
            value={rule?.action ?? 'manual'}
            items={[
              ['manual', t('手动', 'Manual')],
              ['auto', t('自动', 'Auto')],
              ['never', t('禁用', 'Never')],
            ]}
            onSelect={(value) => {
              if (!domain || busy) return
              void setSiteAction(value)
            }}
          />
        </div>
        <div class="pref">
          <WandSparkles size={16} />
          <span>{t('增强翻译', 'Translation enhancements')}</span>
          <Toggle
            label={t('增强翻译', 'Translation enhancements')}
            checked={s.enhance}
            onChange={(enhance) => save({ enhance }).catch(error)}
          />
        </div>
        <div class="pref">
          <Subtitles size={17} />
          <span>{t('当前页双语字幕', 'Bilingual captions')}</span>
          <Toggle
            label={t('当前页双语字幕', 'Bilingual captions')}
            checked={!!state?.captions}
            disabled={!state || blocked || busy}
            onChange={() => run('captions')}
          />
        </div>
        {state?.voice !== undefined && (
          <div class="pref">
            <AudioLines size={17} />
            <span>{t('声音翻译 · 英语', 'Audio translation · EN')}</span>
            <Toggle
              label={t('声音翻译', 'Audio translation')}
              checked={state.voice}
              disabled={blocked || busy}
              onChange={() => run('voice')}
            />
          </div>
        )}
      </div>
      <nav>
        {methods.map(({ icon: Icon, label, go, disabled }) => (
          <button disabled={disabled} onClick={go} key={label}>
            <Icon size={19} />
            {label}
          </button>
        ))}
      </nav>
      <button class="open-app" onClick={() => open('text')}>
        <ArrowUpRight size={15} />
        {t('打开翻译工作台', 'Open workspace')}
        <ChevronRight size={14} />
      </button>
    </main>
  )
}
render(
  <Provider>
    <Popup />
  </Provider>,
  document.getElementById('root')!,
)
