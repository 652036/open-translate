import { useState } from 'preact/hooks'
import {
  ArrowDownToLine,
  BookOpen,
  Captions,
  AudioLines,
  Check,
  ChevronRight,
  Copy,
  Crosshair,
  Download,
  FileText,
  Globe2,
  Languages,
  ListFilter,
  Pause,
  Play,
  Printer,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Star,
  TextCursorInput,
  Trash2,
  X,
  EyeOff,
  ChevronsLeftRight,
  MousePointer2,
  ScanText,
  SlidersHorizontal,
  RefreshCw,
  WandSparkles,
} from 'lucide-preact'
import { engine } from '../shared/catalog'
import { matchingRule, type Rule } from '../shared/settings'
import type { Page, PageState, Action } from '../shared/messages'
import { Pair, Tabs, ProviderSelect, Toggle, useSession } from '../ui/common'
import { explain } from '../shared/errors'
import type { DockOptions, DockPatch } from './dock'
import { UpdateAction, UpdateStatus } from './update'

export type Screen = Page | 'quick' | 'hide' | 'more' | 'ball' | 'allow'
type Open = (screen: Screen, query?: string) => void

export function Quick({
  page,
  run,
  open,
}: {
  page: PageState
  run: (action: Action) => void
  open: Open
}) {
  const { config, s, t, save, error } = useSession()
  const [exportOpen, setExportOpen] = useState(false)
  const rule = matchingRule(s.rules, page.host)
  const target = rule?.target ?? s.target
  const auto = rule?.action === 'auto'
  const disabled = rule?.action === 'never'
  const autoLabel = t('总是翻译此网站', 'Always translate this site')
  const captionLabel = t('双语字幕', 'Bilingual captions')
  const enhanceLabel = t('增强翻译', 'Translation enhancements')
  async function changeRule(change: Partial<Rule>) {
    if (!page.host) return
    const next: Rule = { action: 'manual', ...rule, domain: page.host, ...change }
    await save({ rules: [next, ...s.rules.filter((r) => r.domain !== page.host)] })
  }
  async function enableAuto(enabled: boolean) {
    if (enabled && !config.approved) {
      const name = engine(s.provider).name
      if (
        !window.confirm(
          t('后续访问本网站时，自动将待译文字发送至 ', 'Automatically send text from this site to ') +
            name +
            '?',
        )
      )
        return
      await save({}, { approve: true })
    }
    await changeRule({ action: enabled ? 'auto' : 'manual' })
  }
  const ActionIcon = page.running ? RotateCcw : Languages
  const actions = [
    [ScanText, t('文本', 'Text'), 'text'],
    [FileText, t('文件', 'Files'), 'documents'],
    [Star, t('收藏', 'Saved'), 'library'],
    [Settings2, t('更多', 'More'), 'more'],
  ] as const
  return (
    <div class="ot-quick">
      <div class="page-box">
        <div class="page-host">
          <Globe2 size={14} />
          <span>{page.host}</span>
          {page.running && (
            <span class="count">
              {page.done} / {page.total}
            </span>
          )}
          {!page.running && (
            <button
              type="button"
              class="tiny"
              onClick={() => save({ scope: s.scope === 'article' ? 'full' : 'article' }).catch(error)}
            >
              {s.scope === 'article' ? t('智能正文', 'Smart') : t('整个页面', 'Full page')}
            </button>
          )}
        </div>
        <Pair
          source={s.source}
          target={target}
          detected={page.detected}
          onChange={(source, target) => {
            if (rule?.target) {
              const next = { ...rule, domain: page.host, target }
              save({ source, rules: [next, ...s.rules.filter((r) => r.domain !== page.host)] }).catch(
                error,
              )
            } else save({ source, target }).catch(error)
          }}
        />
        <div class="mode-row">
          <Tabs
            value={s.mode}
            label={t('显示模式', 'Display mode')}
            items={[
              ['dual', t('双语对照', 'Bilingual')],
              ['only', t('仅译文', 'Translation only')],
            ]}
            onSelect={(mode) => save({ mode }).catch(error)}
          />
        </div>
        {disabled ? (
          <button
            type="button"
            class="primary big"
            onClick={() => changeRule({ action: 'manual' }).catch(error)}
          >
            {t('在此网站恢复翻译', 'Enable on this site')}
          </button>
        ) : (
          <>
            <button type="button" class="primary big" onClick={() => run('toggle')}>
              <ActionIcon size={18} />
              {page.running ? t('显示原文', 'Show original') : t('翻译此页', 'Translate page')}
              <kbd>Alt A</kbd>
            </button>
            <div class="page-actions">
              {page.running && (
                <button
                  type="button"
                  onClick={() => run(page.scrollPaused ? 'resume' : 'pause')}
                  title={
                    page.scrollPaused
                      ? t('恢复滚动翻译', 'Resume scroll translation')
                      : t('暂停滚动翻译', 'Pause scroll translation')
                  }
                >
                  {page.scrollPaused ? <Play size={14} /> : <Pause size={14} />}
                  {page.scrollPaused ? t('继续', 'Resume') : t('暂停', 'Pause')}
                </button>
              )}
              <button
                type="button"
                onClick={() => run('region')}
                title={t('点选网页区域翻译', 'Pick a page region to translate')}
              >
                <Crosshair size={14} />
                {t('选区', 'Region')}
              </button>
              <button
                type="button"
                onClick={() => run('print')}
                title={t('翻译全部段落并打印', 'Translate all and print')}
              >
                <Printer size={14} />
                {t('打印', 'Print')}
              </button>
              <button
                type="button"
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
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false)
                    run('exportHtml')
                  }}
                >
                  <Download size={13} />
                  HTML
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false)
                    run('exportMarkdown')
                  }}
                >
                  <Download size={13} />
                  Markdown
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false)
                    run('copyBilingual')
                  }}
                >
                  <Copy size={13} />
                  {t('复制双语', 'Copy')}
                </button>
              </div>
            )}
          </>
        )}
        {!config.approved && !disabled && (
          <p class="ot-note">
            {s.pageCaptions
              ? t('点击翻译会发送正文和视频字幕至 ', 'Translating sends text and video captions to ')
              : t('点击翻译即同意发送待译文字至 ', 'Translating sends text to ')}
            {engine(s.provider).name}
          </p>
        )}
        {page.failed > 0 && (
          <div class="ot-warning">
            {explain(page.lastError, s.locale)}{' '}
            <button class="link" onClick={() => run('retry')}>
              <RefreshCw size={13} />
              {t('重试', 'Retry')}
            </button>
          </div>
        )}
      </div>
      <div class="prefs">
        <div class="pref">
          <Languages size={16} />
          <span>{t('翻译服务', 'Service')}</span>
          <ProviderSelect
            value={s.provider}
            change={(provider) => {
              const def = engine(provider)
              if (
                (!def.free && !config.configured.includes(provider)) ||
                (def.custom && !s.profiles[provider])
              )
                return open('services', 'engine=' + provider)
              save({ provider }).catch(error)
            }}
          />
          <button
            type="button"
            class="icon-button configure-service"
            title={t('配置翻译服务', 'Manage services')}
            aria-label={t('配置翻译服务', 'Manage services')}
            onClick={() => open('services')}
          >
            <SlidersHorizontal size={15} />
            <span>{t('设置', 'Set up')}</span>
          </button>
        </div>
        <div class="pref">
          <WandSparkles size={16} />
          <span>{enhanceLabel}</span>
          <Toggle
            checked={s.enhance}
            label={enhanceLabel}
            onChange={(enhance) => save({ enhance }).catch(error)}
          />
        </div>
        <div class="pref">
          <Globe2 size={16} />
          <span>{autoLabel}</span>
          <Toggle
            label={autoLabel}
            checked={auto}
            disabled={!page.host || disabled}
            onChange={(v) => enableAuto(v).catch(error)}
          />
        </div>
        <div class="pref">
          <Captions size={16} />
          <span>{captionLabel}</span>
          <Toggle
            label={captionLabel}
            disabled={disabled}
            checked={page.captions}
            onChange={() => run('captions')}
          />
        </div>
        {page.voice !== undefined && (
          <div class="pref">
            <AudioLines size={16} />
            <span>{t('声音翻译 · 英语', 'Audio translation · EN')}</span>
            <Toggle
              label={t('声音翻译', 'Audio translation')}
              disabled={disabled}
              checked={page.voice}
              onChange={() => run('voice')}
            />
          </div>
        )}
      </div>
      <nav>
        {actions.map(([Icon, text, key]) => (
          <button key={key} onClick={() => open(key)}>
            <Icon size={19} />
            {text}
          </button>
        ))}
      </nav>
      <UpdateAction />
    </div>
  )
}

export function More({ open, run }: { open: Open; run: (action: Action) => void }) {
  const { t } = useSession()
  const links = [
    [
      ArrowDownToLine,
      t('翻译整个页面 / 显示原文', 'Translate entire page / Restore'),
      () => run('full'),
      'Alt W',
    ],
    [Crosshair, t('点选区域翻译', 'Pick region to translate'), () => run('region')],
    [Printer, t('翻译全部并打印', 'Translate all & print'), () => run('print')],
    [Download, t('导出双语 HTML', 'Export bilingual HTML'), () => run('exportHtml')],
    [Download, t('导出双语 Markdown', 'Export bilingual Markdown'), () => run('exportMarkdown')],
    [Copy, t('复制双语 Markdown', 'Copy bilingual Markdown'), () => run('copyBilingual')],
    [Languages, t('翻译选中文字', 'Translate selection'), () => run('selection'), 'Alt Q'],
    [TextCursorInput, t('输入翻译', 'Translate input'), () => run('input'), 'Alt I'],
    [SlidersHorizontal, t('翻译服务', 'Translation services'), () => open('services')],
    [BookOpen, t('术语库', 'Glossary'), () => open('glossary')],
    [Settings2, t('阅读与交互', 'Reading & controls'), () => open('settings')],
    [MousePointer2, t('悬浮球设置', 'Floating button'), () => open('ball')],
    [ListFilter, t('站点规则', 'Site rules'), () => open('sites')],
    [ShieldCheck, t('隐私与数据', 'Privacy & data'), () => open('privacy')],
    [EyeOff, t('隐藏悬浮球', 'Hide floating button'), () => open('hide')],
  ] as const
  return (
    <div class="ot-list">
      {links.map(([Icon, name, select, key]) => (
        <button key={name} onClick={select}>
          <Icon size={17} />
          <span>{name}</span>
          {key ? <kbd>{key}</kbd> : <ChevronRight size={15} />}
        </button>
      ))}
      <UpdateStatus />
    </div>
  )
}

export function Hide({
  update,
  hideHere,
  close,
}: {
  update: (patch: DockPatch) => void
  hideHere: () => void
  close: () => void
}) {
  const { save, t, error } = useSession()
  const site = location.hostname
  return (
    <div class="ot-list">
      <button onClick={hideHere}>
        <X size={16} />
        <span>{t('仅本页隐藏', 'Hide until refresh')}</span>
      </button>
      <button
        onClick={() => {
          update((current) => ({ hidden: [...new Set([...current.hidden, site])].slice(-500) }))
          close()
        }}
      >
        <Globe2 size={16} />
        <span>{t('在此网站隐藏', 'Hide on this site')}</span>
      </button>
      <button onClick={() => save({ floating: false }).then(close, error)}>
        <EyeOff size={16} />
        <span>{t('在所有网站隐藏', 'Hide everywhere')}</span>
      </button>
      <p class="ot-note">
        {t(
          '可通过油猴菜单「显示悬浮球」恢复。Alt+A 仍可翻译。',
          'Restore from the userscript menu. Alt+A still translates.',
        )}
      </p>
    </div>
  )
}

export function BallPreferences({
  options,
  update,
}: {
  options: DockOptions
  update: (p: Partial<DockOptions>) => void
}) {
  const { t, s, save, error } = useSession()
  const show = t('显示悬浮球', 'Show floating button')
  const compact = t('小号悬浮球', 'Compact button')
  return (
    <div class="ot-pref">
      <div class="pref">
        <span>{show}</span>
        <Toggle
          checked={s.floating}
          label={show}
          onChange={(floating) => save({ floating }).catch(error)}
        />
      </div>
      <div class="pref">
        <span>{compact}</span>
        <Toggle checked={options.small} label={compact} onChange={(small) => update({ small })} />
      </div>
      <div class="pref">
        <ChevronsLeftRight size={16} />
        <span>{t('停靠位置', 'Dock side')}</span>
        <Tabs
          label={t('停靠位置', 'Dock side')}
          value={options.side}
          items={[
            ['left', t('左', 'Left')],
            ['right', t('右', 'Right')],
          ]}
          onSelect={(side) => update({ side })}
        />
      </div>
      <div class="pref">
        <span>{t('单击操作', 'Click')}</span>
        <Tabs
          label={t('单击操作', 'Click')}
          value={options.click}
          items={[
            ['translate', t('翻译', 'Translate')],
            ['panel', t('面板', 'Panel')],
          ]}
          onSelect={(click) => update({ click })}
        />
      </div>
      <label class="pref">
        <span>
          {t('不透明度', 'Opacity')} {options.opacity}%
        </span>
        <input
          type="range"
          min="30"
          max="100"
          step="5"
          value={options.opacity}
          onInput={(e) => update({ opacity: e.currentTarget.valueAsNumber })}
        />
      </label>
      <div class="pref">
        <span>
          {t('隐藏网站', 'Hidden sites')} · {options.hidden.length}
        </span>
        <button class="link" disabled={!options.hidden.length} onClick={() => update({ hidden: [] })}>
          <Trash2 size={14} />
          {t('清空', 'Clear')}
        </button>
      </div>
      <button
        class="secondary"
        onClick={() =>
          update({
            side: 'right',
            y: 0.43,
            viewport: undefined,
            opacity: 70,
            small: false,
            click: 'translate',
          })
        }
      >
        <Check size={16} />
        {t('恢复默认外观', 'Restore defaults')}
      </button>
      <p class="ot-note">
        {t(
          '拖动调整位置。电脑悬停后点设置，手机长按打开面板。',
          'Drag to reposition. Hover for controls, or press and hold on touch screens.',
        )}
      </p>
    </div>
  )
}
