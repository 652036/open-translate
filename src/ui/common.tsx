import { Component, createContext, type ComponentChildren } from 'preact'
import { useCallback, useContext, useEffect, useRef, useState } from 'preact/hooks'
import {
  ArrowLeftRight,
  ChevronDown,
  Check,
  CircleAlert,
  LoaderCircle,
  Volume2,
  Copy,
  Star,
  Settings2,
} from 'lucide-preact'
import { type Config, type Page, rpc, type Protocol } from '../shared/messages'
import type { Settings } from '../shared/settings'
import {
  customProfileIds,
  engine,
  engineIds,
  profileName,
  resolveEngineId,
  type ProfileId,
} from '../shared/catalog'
import { langCodes, languageName, type Lang, type Source } from '../shared/languages'
export { languageName } from '../shared/languages'
import { explain } from '../shared/errors'
import { isUserscript, scriptBridge } from '../shared/platform'

type SessionValue = {
  config: Config
  s: Settings
  t: (zh: string, en: string) => string
  save: (patch: Partial<Settings>, options?: Omit<Protocol['save'][0], 'patch'>) => Promise<Config>
  reload: () => Promise<Config>
  toast: (message: string, error?: boolean) => void
  error: (e: unknown) => void
}
export const Session = createContext<SessionValue | null>(null)
export function useSession() {
  return useContext(Session)!
}
export function Provider({ children }: { children: ComponentChildren }) {
  const [config, set] = useState<Config>()
  const [failed, setFailed] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error: boolean }>()
  const timer = useRef(0)
  const toast = useCallback((message: string, error = false) => {
    setNotice({ text: message, error })
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setNotice(undefined), error ? 5000 : 2400)
  }, [])
  const reload = useCallback(async () => {
    const c = await rpc('config')
    set(c)
    return c
  }, [])
  useEffect(() => {
    reload().catch(() => setFailed(true))
    const sync = (changes: Record<string, unknown>, area: string) => {
      if (
        area === 'local' &&
        ['preferences', 'approved', 'connectionId'].some((key) => Object.hasOwn(changes, key))
      )
        reload().catch(() => {})
    }
    const onFocus = () => {
      void reload().catch(() => {})
    }
    chrome.storage.onChanged.addListener(sync)
    window.addEventListener('focus', onFocus)
    return () => {
      chrome.storage.onChanged.removeListener(sync)
      window.removeEventListener('focus', onFocus)
      clearTimeout(timer.current)
    }
  }, [])
  const s = config?.settings
  useEffect(() => {
    if (s) {
      document.documentElement.lang = s.locale === 'zh' ? 'zh-CN' : 'en'
      document.documentElement.dataset.theme = s.theme
    }
  }, [s])
  if (failed)
    return (
      <div role="alert">
        Open Translate ·{' '}
        {chrome.i18n.getUILanguage().startsWith('zh')
          ? '扩展连接失败，请重新打开。'
          : 'Unable to connect. Reopen the extension.'}
      </div>
    )
  if (!s || !config)
    return (
      <div class="loading">
        <LoaderCircle class="spin" size={24} />
      </div>
    )
  const t = (zh: string, en: string) => (s.locale === 'zh' ? zh : en)
  const error = (e: unknown) => toast(explain(e, s.locale), true)
  async function save(patch: Partial<Settings>, options?: Omit<Protocol['save'][0], 'patch'>) {
    const c = await rpc('save', { patch, ...options })
    set(c)
    return c
  }
  return (
    <Session.Provider value={{ s, config, reload, t, save, toast, error }}>
      {children}
      {notice && (
        <div class={'notice' + (notice.error ? ' danger' : '')} role="status">
          {notice.error ? <CircleAlert size={17} /> : <Check size={17} />}
          {notice.text}
        </div>
      )}
    </Session.Provider>
  )
}
function fallbackLocale(): 'zh' | 'en' {
  const lang =
    (typeof document !== 'undefined' && document.documentElement?.lang) ||
    (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage?.()) ||
    ''
  return lang.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export class ErrorBoundary extends Component<
  { children?: ComponentChildren; onReset?: () => void; resetKey?: unknown },
  { failed: boolean; resetKey?: unknown }
> {
  static contextType = Session
  declare context: SessionValue | null
  state: { failed: boolean; resetKey?: unknown } = {
    failed: false,
    resetKey: this.props.resetKey,
  }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  static getDerivedStateFromProps(
    props: { resetKey?: unknown },
    state: { failed: boolean; resetKey?: unknown },
  ) {
    if (props.resetKey !== state.resetKey) {
      return { failed: false, resetKey: props.resetKey }
    }
    return null
  }
  componentDidCatch() {}
  private recover = () => {
    this.setState({ failed: false, resetKey: this.props.resetKey })
    if (this.props.onReset) this.props.onReset()
    else if (typeof location !== 'undefined') location.reload()
  }
  render() {
    if (!this.state.failed) return this.props.children
    const locale = this.context?.s.locale ?? fallbackLocale()
    const t = (zh: string, en: string) => (locale === 'zh' ? zh : en)
    return (
      <div class="card empty" role="alert">
        <CircleAlert size={28} />
        <b>{t('页面加载出现异常', 'Something went wrong')}</b>
        <p>
          {t(
            '当前视图遇到意外错误，你可以重新加载以恢复。',
            'This view encountered an unexpected error. Reload to recover.',
          )}
        </p>
        <button type="button" class="primary" onClick={this.recover}>
          {t('重新加载', 'Reload')}
        </button>
      </div>
    )
  }
}

export function Brand() {
  return (
    <div class="brand">
      <img src="icons/mark.svg" alt="" width="32" height="32" />
      Open Translate
    </div>
  )
}
export function Toggle({
  label,
  checked,
  onChange,
  disabled = false,
}: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
}) {
  return (
    <button
      role="switch"
      type="button"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      class="switch"
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  )
}
export function Tabs<T extends string>({
  value,
  items,
  onSelect,
  label,
}: {
  value: T
  items: [T, string][]
  onSelect: (item: T) => void
  label: string
}) {
  return (
    <div class="tabs" role="group" aria-label={label}>
      {items.map(([id, name]) => (
        <button type="button" key={id} aria-pressed={value === id} onClick={() => onSelect(id)}>
          {name}
        </button>
      ))}
    </div>
  )
}
export function Language({
  value,
  change,
  auto = false,
  label,
  disabled = false,
}: {
  value: Source
  change: (v: Source) => void
  auto?: boolean
  label: string
  disabled?: boolean
}) {
  const { s } = useSession()
  return (
    <div class="select-wrap">
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => change(event.currentTarget.value as Source)}
      >
        {auto && <option value="auto">{languageName('auto', s.locale)}</option>}
        {langCodes.map((code) => (
          <option key={code} value={code}>
            {languageName(code, s.locale)}
          </option>
        ))}
      </select>
      <ChevronDown size={15} />
    </div>
  )
}
export function Pair({
  source,
  target,
  onChange,
  detected,
  disabled = false,
}: {
  source: Source
  target: Lang
  onChange: (source: Source, target: Lang) => void
  detected?: Lang
  disabled?: boolean
}) {
  const { s, t } = useSession()
  function swap() {
    const to = source === 'auto' ? detected : source
    onChange(target, to && to !== target ? to : target === 'en' ? 'zh-CN' : 'en')
  }
  return (
    <div class="pair">
      <Language
        value={source}
        auto
        change={(v) => onChange(v, target)}
        label={t('原文语言', 'Source language')}
        disabled={disabled}
      />
      <button
        type="button"
        class="icon-button swap"
        disabled={disabled}
        aria-label={t('交换语言', 'Swap languages')}
        title={
          t('交换语言', 'Swap languages') + (detected ? ' · ' + languageName(detected, s.locale) : '')
        }
        onClick={swap}
      >
        <ArrowLeftRight size={16} />
      </button>
      <Language
        value={target}
        change={(v) => onChange(source, v as Lang)}
        label={t('目标语言', 'Target language')}
        disabled={disabled}
      />
    </div>
  )
}
export function ProviderSelect({
  value,
  change,
  disabled = false,
}: {
  value: ProfileId
  change: (v: ProfileId) => void
  disabled?: boolean
}) {
  const { s, config, t } = useSession()
  const configuredSet = new Set(config.configured)
  const optionLabel = (id: ProfileId, markConfigured = false) => {
    const base =
      id === 'bing'
        ? t('微软翻译 · 免密钥', 'Microsoft Translator · web')
        : profileName(id, s.profiles) + (id === 'native' ? t(' · 本地', ' · local') : '')
    return markConfigured ? `${base} · ${t('已配置', 'Configured')}` : base
  }
  const configuredBuiltIns = engineIds.filter((id) => configuredSet.has(id))
  const customNamed = customProfileIds(s.profiles)
  const freeServices = engineIds.filter((id) => engine(id).free && !configuredSet.has(id))
  const translationApis = engineIds.filter(
    (id) => !engine(id).free && (!engine(id).model || id === 'qwenMt') && !configuredSet.has(id),
  )
  const aiServices = engineIds.filter(
    (id) => !engine(id).free && engine(id).model && id !== 'qwenMt' && !configuredSet.has(id),
  )
  const groups: Array<{ label: string; ids: ProfileId[]; markConfigured?: boolean }> = [
    { label: t('已配置', 'Configured'), ids: configuredBuiltIns, markConfigured: true },
    { label: t('自定义配置', 'Custom profiles'), ids: customNamed },
    { label: t('免密钥与本地服务', 'No key & local services'), ids: freeServices },
    { label: t('专业翻译', 'Translation APIs'), ids: translationApis },
    { label: t('AI 翻译', 'AI translation'), ids: aiServices },
  ]
  return (
    <div class="select-wrap">
      <select
        aria-label={t('翻译服务', 'Translation service')}
        disabled={disabled}
        value={value}
        onChange={(event) => {
          const next = event.currentTarget.value as ProfileId
          // Snap back if a dirty-form guard declines the switch.
          event.currentTarget.value = value
          change(next)
        }}
      >
        {groups.map(
          (group) =>
            group.ids.length > 0 && (
              <optgroup key={group.label} label={group.label}>
                {group.ids.map((id) => (
                  <option key={id} value={id}>
                    {optionLabel(id, group.markConfigured || configuredSet.has(id))}
                  </option>
                ))}
              </optgroup>
            ),
        )}
      </select>
      <ChevronDown size={15} />
    </div>
  )
}
export function changePage(page: Page, query = '') {
  if (isUserscript) return scriptBridge().navigate(page, query)
  location.hash = page + (query ? '?' + query : '')
}
export function ServicePicker({ disabled = false }: { disabled?: boolean }) {
  const { s, config, save, t, error } = useSession()
  return (
    <div class="service-picker">
      <ProviderSelect
        value={s.provider}
        disabled={disabled}
        change={(id) => {
          const base = resolveEngineId(id, s.profiles)
          if (!base) return
          if (
            (!engine(base).free && !config.configured.includes(id)) ||
            (engine(base).custom && !s.profiles[id])
          ) {
            changePage('services', 'engine=' + encodeURIComponent(id))
          } else save({ provider: id }).catch(error)
        }}
      />
      <button
        type="button"
        disabled={disabled}
        class="icon-button"
        title={t('配置翻译服务', 'Manage services')}
        onClick={() => changePage('services')}
      >
        <Settings2 size={17} />
      </button>
    </div>
  )
}
export function Processing({ provider }: { provider: ProfileId }) {
  const { s, t } = useSession()
  const name = profileName(provider, s.profiles)
  return (
    <span>
      {provider === 'native'
        ? t('由浏览器在本机翻译', 'Processed on device by your browser')
        : t(`点击翻译后，所选文字会发送至 ${name}。`, `Translation sends text to ${name}.`)}
    </span>
  )
}
export function TextActions({
  original,
  result,
  source,
  target,
}: {
  original: string
  result: string
  source: Source
  target: Lang
}) {
  const { t, toast, error } = useSession()
  const [saved, setSaved] = useState(false)
  useEffect(() => setSaved(false), [original, result, target])
  async function copy() {
    try {
      await navigator.clipboard.writeText(result)
      toast(t('译文已复制', 'Translation copied'))
    } catch {
      toast(t('请选中译文手动复制', 'Select the translation to copy manually.'), true)
    }
  }
  async function remember() {
    try {
      await rpc('add', { original, translation: result, source, target })
      setSaved(true)
      toast(t('已添加到收藏', 'Saved to library'))
    } catch (e) {
      error(e)
    }
  }
  return (
    <div class="actions">
      {'speechSynthesis' in window && (
        <button
          class="icon-button"
          title={t('朗读译文', 'Read translation aloud')}
          onClick={() => {
            const u = new SpeechSynthesisUtterance(result)
            u.lang = target
            speechSynthesis.cancel()
            speechSynthesis.speak(u)
          }}
        >
          <Volume2 size={17} />
        </button>
      )}
      <button
        class="icon-button"
        title={t('收藏译文', 'Save translation')}
        disabled={saved}
        onClick={remember}
      >
        <Star size={17} fill={saved ? 'currentColor' : 'none'} />
      </button>
      <button class="icon-button" title={t('复制译文', 'Copy translation')} onClick={copy}>
        <Copy size={17} />
      </button>
    </div>
  )
}
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name.replace(/[\\/:*?"<>|]/g, '_')
  if (!isUserscript) document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
export function downloadJSON(value: unknown, name: string) {
  download(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }), name)
}
