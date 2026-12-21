import {
  ArrowDownToLine,
  BookOpen,
  Captions,
  AudioLines,
  Check,
  ChevronRight,
  FileText,
  Globe2,
  Languages,
  ListFilter,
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
import { useState } from 'preact/hooks'
import { engine } from '../shared/catalog'
import { type Rule } from '../shared/settings'
import {
  effectiveForPage,
  isProviderApproved,
  isProviderConfigured,
  mutateSiteRule,
} from '../shared/rules'
import { confirmProvider, type Page, type PageState, type Action } from '../shared/messages'
import { Pair, Tabs, ProviderSelect, Toggle, useSession } from '../ui/common'
import { explain } from '../shared/errors'
import type { DockOptions } from './dock'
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
  const [overrideScope, setOverrideScope] = useState<'global' | 'site'>()
  const pathname = page.path ?? location.pathname
  const { settings: active, rule, blocked: disabled } = effectiveForPage(s, page.host, pathname)
  const hasSiteOverrides = !!(rule?.mode || rule?.scope || rule?.provider || rule?.target)
  const applyTo = overrideScope ?? (page.host && hasSiteOverrides ? 'site' : 'global')
  const activeApproved = isProviderApproved(config, active.provider)
  const shownScope = applyTo === 'site' ? active.scope : s.scope
  const shownMode = applyTo === 'site' ? active.mode : s.mode
  const shownProvider = applyTo === 'site' ? active.provider : s.provider
  const shownTarget = applyTo === 'site' || rule?.target ? active.target : s.target
  const captionLabel = t('双语字幕', 'Bilingual captions')
  const enhanceLabel = t('增强翻译', 'Translation enhancements')
  function openSiteRules() {
    const params = new URLSearchParams()
    if (page.host) params.set('domain', page.host)
    if (pathname && pathname !== '/') params.set('path', pathname)
    open('sites', params.toString())
  }
  async function changeRule(change: Partial<Rule>) {
    if (!page.host) return
    const { rules } = mutateSiteRule(s.rules, page.host, pathname, change)
    await save({ rules })
  }
  async function setSiteAction(nextAction: Rule['action']) {
    if (!page.host) return
    if (nextAction === 'auto') {
      if (!isProviderConfigured(config, active.provider)) {
        open('services', 'engine=' + active.provider)
        return
      }
      if (!activeApproved) {
        const name = engine(active.provider).name
        if (
          !window.confirm(
            t('后续访问本网站时，自动将待译文字发送至 ', 'Automatically send text from this site to ') +
              name +
              '?',
          )
        )
          return
        await confirmProvider({ provider: active.provider, connectionId: s.connectionId })
      }
    }
    await changeRule({ action: nextAction })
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
          <span title={page.host + (rule?.path ?? '')}>{page.host + (rule?.path ?? '')}</span>
          {page.running && (
            <span class="count">
              {page.done} / {page.total}
            </span>
          )}
          {!page.running && (
            <button
              type="button"
              class="tiny"
              onClick={() => {
                const nextScope = shownScope === 'article' ? 'full' : 'article'
                if (applyTo === 'site' && page.host) changeRule({ scope: nextScope }).catch(error)
                else save({ scope: nextScope }).catch(error)
              }}
            >
              {shownScope === 'article' ? t('智能正文', 'Smart') : t('整个页面', 'Full page')}
            </button>
          )}
        </div>
        {page.host && (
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
              onClick={openSiteRules}
            >
              <ListFilter size={12} />
              {t('规则', 'Rules')}
            </button>
          </div>
        )}
        <Pair
          source={s.source}
          target={shownTarget}
          detected={page.detected}
          onChange={(source, target) => {
            if (page.host && (applyTo === 'site' || rule?.target)) {
              const { rules } = mutateSiteRule(s.rules, page.host, pathname, { target })
              save({ source, rules }).catch(error)
            } else save({ source, target }).catch(error)
          }}
        />
        <div class="mode-row">
          <Tabs
            value={shownMode}
            label={t('显示模式', 'Display mode')}
            items={[
              ['dual', t('双语对照', 'Bilingual')],
              ['only', t('仅译文', 'Translation only')],
            ]}
            onSelect={(mode) => {
              if (applyTo === 'site' && page.host) changeRule({ mode }).catch(error)
              else save({ mode }).catch(error)
            }}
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
          <button type="button" class="primary big" onClick={() => run('toggle')}>
            <ActionIcon size={18} />
            {page.running ? t('显示原文', 'Show original') : t('翻译此页', 'Translate page')}
            <kbd>Alt A</kbd>
          </button>
        )}
        {!activeApproved && !disabled && (
          <p class="ot-note">
            {s.pageCaptions
              ? t('点击翻译会发送正文和视频字幕至 ', 'Translating sends text and video captions to ')
              : t('点击翻译即同意发送待译文字至 ', 'Translating sends text to ')}
            {engine(active.provider).name}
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
          <span>
            {t('翻译服务', 'Service')}
            {applyTo === 'site' && rule?.provider ? ` · ${t('本站', 'Site')}` : ''}
          </span>
          <ProviderSelect
            value={shownProvider}
            change={(provider) => {
              if (!isProviderConfigured(config, provider)) return open('services', 'engine=' + provider)
              if (applyTo === 'site' && page.host) changeRule({ provider }).catch(error)
              else save({ provider }).catch(error)
            }}
          />
          <button
            type="button"
            class="icon-button"
            title={t('配置翻译服务', 'Manage services')}
            onClick={() => open('services')}
          >
            <SlidersHorizontal size={15} />
          </button>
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
              if (!page.host) return
              setSiteAction(value).catch(error)
            }}
          />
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
  options,
  update,
  hideHere,
  close,
}: {
  options: DockOptions
  update: (patch: Partial<DockOptions>) => void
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
          update({ hidden: [...new Set([...options.hidden, site])].slice(-500) })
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
