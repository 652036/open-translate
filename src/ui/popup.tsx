import { render, type ComponentChildren } from 'preact'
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
  Crosshair,
  Pause,
  Play,
  Printer,
  Download,
  Copy,
} from 'lucide-preact'
import { Brand, ErrorBoundary, Provider, Pair, Tabs, Toggle, ProviderSelect, useSession } from './common'
import {
  confirmProvider,
  pageMessage,
  rpc,
  type Page,
  type PageState,
  type Action,
} from '../shared/messages'
import { matchingRule } from '../shared/settings'
import { engine } from '../shared/catalog'
import { explain } from '../shared/errors'

export function parseTabUrl(url?: string) {
  if (!url || !/^(https?|file):/.test(url)) return undefined
  try {
    return new URL(url)
  } catch {
    return undefined
  }
}

export function Popup() {
  const { s, config, save, error, t, reload } = useSession()
  const [tab, setTab] = useState<chrome.tabs.Tab>()
  const [state, setState] = useState<PageState>()
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [storeError, setError] = useState('')
  const [exportOpen, setExportOpen] = useState(false)
  const page = parseTabUrl(tab?.url)
  const domain = page?.hostname ?? state?.host ?? ''
  const pdf = page?.pathname.toLowerCase().endsWith('.pdf')
  const rule = matchingRule(s.rules, domain)
  const blocked = rule?.action === 'never'
  const running = !!state?.running
  const service = engine(s.provider)
  const open = (page: Page) =>
    rpc('open', { page })
      .then(() => window.close())
      .catch(error)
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
      const noConsent =
        action === 'screenshot' ||
        action === 'pause' ||
        action === 'resume' ||
        action === 'stop' ||
        (running && action === 'toggle')
      if (!noConsent && !config.approved) {
        if (!service.free && !config.configured.includes(s.provider)) {
          await open('services')
          return
        }
        await confirmProvider(s)
        await reload()
      }
      const result = await pageMessage(tab.id, action, true)
      setState(result)
      if (action === 'voice' && !state?.voice) window.close()
      if (action === 'screenshot' || action === 'region' || action === 'print') window.close()
      if (action === 'exportHtml' || action === 'exportMarkdown' || action === 'copyBilingual')
        setExportOpen(false)
    } catch (e) {
      setError(explain(e, s.locale))
    } finally {
      setBusy(false)
    }
  }
  async function site(value: boolean) {
    if (!domain) return
    setBusy(true)
    try {
      if (value && !config.approved) await confirmProvider(s)
      await rpc('rule', { ...rule, domain, action: value ? 'auto' : 'manual' })
      await reload()
      if (tab?.id) setState(await pageMessage(tab.id, 'settings'))
    } catch (e) {
      error(e)
    } finally {
      setBusy(false)
    }
  }
  const unavailable = !state && !pdf
  const label = pdf
    ? t('打开 PDF 翻译', 'Open PDF translator')
    : running
      ? t('显示原文', 'Show original')
      : s.scope === 'article'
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
          <span>{domain || t('当前页面', 'Current tab')}</span>
          {running ? (
            <span class="count">
              {state?.done} / {state?.total} {t('段', '')}
            </span>
          ) : (
            <button
              class="tiny"
              onClick={() => save({ scope: s.scope === 'article' ? 'full' : 'article' }).catch(error)}
            >
              {s.scope === 'article' ? <BookOpen size={13} /> : <PanelTop size={13} />}
              {s.scope === 'article' ? t('智能正文', 'Article') : t('整个页面', 'Full page')}
            </button>
          )}
        </div>
        <Pair
          source={s.source}
          target={rule?.target ?? s.target}
          detected={state?.detected}
          onChange={(source, target) => {
            if (rule?.target)
              save({
                source,
                rules: s.rules.map((r) => (r.domain === rule.domain ? { ...r, target } : r)),
              }).catch(error)
            else save({ source, target }).catch(error)
          }}
        />
        <div class="mode-row">
          <Tabs
            label={t('显示模式', 'Display')}
            value={s.mode}
            onSelect={(mode) => save({ mode }).catch(error)}
            items={[
              ['dual', t('双语对照', 'Bilingual')],
              ['only', t('仅译文', 'Translation')],
            ]}
          />
        </div>
        <button
          class="primary big"
          disabled={!loaded || busy || (unavailable && !pdf)}
          onClick={() => (blocked ? site(false) : run('toggle'))}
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
        {!blocked && !pdf && state && (
          <>
            <div class="page-actions">
              {running && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run(state.scrollPaused ? 'resume' : 'pause')}
                  title={
                    state.scrollPaused
                      ? t('恢复滚动翻译', 'Resume scroll translation')
                      : t('暂停滚动翻译', 'Pause scroll translation')
                  }
                >
                  {state.scrollPaused ? <Play size={14} /> : <Pause size={14} />}
                  {state.scrollPaused ? t('继续', 'Resume') : t('暂停', 'Pause')}
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => run('region')}
                title={t('点选网页区域翻译', 'Pick a page region to translate')}
              >
                <Crosshair size={14} />
                {t('选区', 'Region')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => run('print')}
                title={t('翻译全部段落并打印', 'Translate all and print')}
              >
                <Printer size={14} />
                {t('打印', 'Print')}
              </button>
              <button
                type="button"
                disabled={busy}
                aria-expanded={exportOpen}
                onClick={() => setExportOpen((v) => !v)}
                title={t('导出或复制双语内容', 'Export or copy bilingual content')}
              >
                <Download size={14} />
                {t('导出', 'Export')}
              </button>
            </div>
            {exportOpen && (
              <div class="page-export">
                <button type="button" disabled={busy} onClick={() => run('exportHtml')}>
                  <Download size={13} />
                  HTML
                </button>
                <button type="button" disabled={busy} onClick={() => run('exportMarkdown')}>
                  <Download size={13} />
                  Markdown
                </button>
                <button type="button" disabled={busy} onClick={() => run('copyBilingual')}>
                  <Copy size={13} />
                  {t('复制双语', 'Copy')}
                </button>
              </div>
            )}
          </>
        )}
        {loaded && unavailable ? (
          <div class="fine">{explain('unavailable', s.locale)}</div>
        ) : (
          !config.approved &&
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
          <span>{t('翻译服务', 'Service')}</span>
          <ProviderSelect
            value={s.provider}
            change={async (id) => {
              if (
                (!engine(id).free && !config.configured.includes(id)) ||
                (engine(id).custom && !s.profiles[id])
              ) {
                await chrome.tabs.create({
                  url: chrome.runtime.getURL('app.html#services?engine=' + id),
                })
                window.close()
              } else save({ provider: id }).catch(error)
            }}
          />
        </div>
        <div class="pref">
          <Globe2 size={16} />
          <span>{t('总是翻译此网站', 'Always translate this site')}</span>
          <Toggle
            label={t('总是翻译此网站', 'Always translate this site')}
            checked={rule?.action === 'auto'}
            disabled={!domain || unavailable || busy || blocked}
            onChange={site}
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
export function PopupRoot({ children = <Popup /> }: { children?: ComponentChildren }) {
  return (
    <ErrorBoundary>
      <Provider>
        <ErrorBoundary>{children}</ErrorBoundary>
      </Provider>
    </ErrorBoundary>
  )
}
if (typeof document !== 'undefined') {
  const root = document.getElementById('root')
  if (root) render(<PopupRoot />, root)
}
