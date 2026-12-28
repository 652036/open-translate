import { isUserscript, scrollPanelToTop } from '../shared/platform'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import {
  Plus,
  Download,
  Upload,
  Pencil,
  Trash2,
  ShieldCheck,
  Globe2,
  Keyboard,
  Search,
  Info,
  ExternalLink,
  RotateCcw,
  X,
} from 'lucide-preact'
import {
  defaultLineHeight,
  fontFamilyStack,
  importPreferences,
  matchingRule,
  normalizeDomain,
  portable,
  type Rule,
  type Settings,
} from '../shared/settings'
import {
  effectiveUserscriptBinding,
  eventToShortcut,
  extensionCommands,
  formatShortcutParts,
  readExtensionCommands,
  userscriptCommands,
  type CommandBindings,
  type ExtensionCommand,
  type UserscriptCommand,
} from '../shared/shortcuts'
import { confirmProvider, rpc } from '../shared/messages'
import { codeOf } from '../shared/errors'
import { engine } from '../shared/catalog'
import { languages as languageList, type Lang } from '../shared/languages'
import { Language, Pair, Tabs, Toggle, downloadJSON, useSession, languageName } from './common'

export function Option({
  title,
  hint,
  children,
}: {
  title: string
  hint?: string
  children: ComponentChildren
}) {
  return (
    <div class="row">
      <div>
        <h3>{title}</h3>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  )
}
function styleOptions(t: (zh: string, en: string) => string): [Settings['style'], string][] {
  return [
    ['line', t('侧边线', 'Line')],
    ['tint', t('浅底色', 'Tint')],
    ['plain', t('无样式', 'Plain')],
    ['underline', t('下划线', 'Underline')],
    ['blur', t('模糊', 'Blur')],
  ]
}

function ShortcutKeys({ binding, empty }: { binding?: string; empty: string }) {
  const parts = formatShortcutParts(binding)
  if (!parts.length) return <span class="shortcut-empty">{empty}</span>
  return (
    <span class="shortcut-keys">
      {parts.map((part, i) => (
        <span key={part + '-' + i}>
          {i > 0 ? ' + ' : ''}
          <kbd>{part}</kbd>
        </span>
      ))}
    </span>
  )
}

export function SettingsPage({ userscript = isUserscript }: { userscript?: boolean } = {}) {
  const { s, t, error, save, toast } = useSession()
  const [commands, setCommands] = useState<CommandBindings>({})
  const [recording, setRecording] = useState<UserscriptCommand | null>(null)
  const [previewSurface, setPreviewSurface] = useState<'light' | 'dark'>('light')
  const set = (patch: Partial<Settings>) => save(patch).catch(error)
  const setNumber = <
    K extends
      'scale' | 'captionScale' | 'textOpacity' | 'lineHeight' | 'paragraphSpacing' | 'tintOpacity',
  >(
    key: K,
    raw: string,
  ) => {
    const value = Number(raw)
    if (Number.isFinite(value) && value !== s[key]) void set({ [key]: value } as Partial<Settings>)
  }
  useEffect(() => {
    if (userscript) return
    let active = true
    const refresh = () => {
      void readExtensionCommands().then((next) => {
        if (active) setCommands(next)
      })
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [userscript])
  useEffect(() => {
    if (!userscript || !recording) return
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()
      if (e.key === 'Escape') {
        setRecording(null)
        return
      }
      const res = eventToShortcut(e)
      if (res.ignore) return
      if (res.error === 'modifier') {
        toast(
          t('请使用包含 Ctrl、Alt 或 Meta 的组合键。', 'Include Ctrl, Alt, or Meta in the shortcut.'),
          true,
        )
        return
      }
      if (res.error === 'reserved') {
        toast(
          t('该组合键为浏览器保留快捷键，请换一个。', 'That combination is reserved by the browser.'),
          true,
        )
        return
      }
      if (res.error || !res.shortcut) {
        toast(
          t(
            '不支持此按键，请尝试字母、数字或功能键。',
            'Unsupported key. Try a letter, number, or function key.',
          ),
          true,
        )
        return
      }
      const conflict = userscriptCommands.find(
        (cmd) =>
          cmd !== recording &&
          effectiveUserscriptBinding({ enabled: true, bindings: s.shortcuts.bindings }, cmd, false) ===
            res.shortcut,
      )
      if (conflict) {
        toast(
          t(
            '该快捷键已分配给其他操作，请先清除或更换。',
            'This shortcut is already assigned to another action.',
          ),
          true,
        )
        return
      }
      const nextBindings = { ...s.shortcuts.bindings, [recording]: res.shortcut }
      setRecording(null)
      void save({ shortcuts: { ...s.shortcuts, bindings: nextBindings } })
        .then(() => toast(t('快捷键已更新', 'Shortcut updated')))
        .catch(error)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [userscript, recording, s.shortcuts])
  async function openBrowserShortcuts() {
    const browserApi = (
      globalThis as typeof globalThis & {
        browser?: { commands?: { openShortcutSettings?: () => Promise<void> } }
      }
    ).browser
    if (typeof browserApi?.commands?.openShortcutSettings === 'function') {
      try {
        await browserApi.commands.openShortcutSettings()
        return
      } catch {
        // Fall through to fallback message.
      }
    }
    const isFirefox = typeof navigator !== 'undefined' && /firefox/i.test(navigator.userAgent)
    if (!isFirefox && typeof chrome !== 'undefined' && chrome.tabs?.create) {
      try {
        await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })
        return
      } catch {
        // Fall through to fallback message.
      }
    }
    toast(
      t(
        '请在浏览器的扩展管理页面中打开快捷键设置。',
        'Open your browser’s extension shortcut settings manually.',
      ),
      true,
    )
  }
  const commandLabels: Record<ExtensionCommand | UserscriptCommand, string> = {
    toggle: t('翻译 / 显示原文', 'Translate / Restore'),
    full: t('翻译整个页面', 'Translate full page'),
    selection: t('翻译选中内容', 'Translate selection'),
    input: t('翻译输入框', 'Translate input'),
    captions: t('开关双语字幕', 'Toggle bilingual captions'),
    screenshot: t('截图翻译', 'Translate screenshot'),
    mode: t('切换双语对照 / 仅译文', 'Toggle bilingual / translation-only'),
    panel: t('打开 / 收起翻译面板', 'Open / Close translation panel'),
  }
  const currentHost =
    userscript && typeof location !== 'undefined' ? normalizeDomain(location.hostname) : ''
  const currentRule = currentHost ? matchingRule(s.rules, currentHost) : undefined
  const siteShortcutsOff = currentRule?.disableShortcuts === true
  function toggleSiteShortcuts(disableShortcuts: boolean) {
    if (!currentHost) return
    const existing = s.rules.find((r) => r.domain === currentHost)
    const nextRule: Rule = {
      action: existing?.action ?? currentRule?.action ?? 'manual',
      ...existing,
      domain: currentHost,
      disableShortcuts: disableShortcuts ? true : undefined,
    }
    void set({ rules: [nextRule, ...s.rules.filter((r) => r.domain !== currentHost)] })
  }
  const switches = [
    [
      'floating',
      t('网页悬浮按钮', 'Floating button'),
      isUserscript
        ? t(
            '在网页侧边显示翻译开关，拖动可调整位置。',
            'Drag the translation button to either edge of a page.',
          )
        : t('在网页右侧显示翻译开关。', 'Show a translation switch at the right edge.'),
    ],
    [
      'selection',
      t('划词翻译', 'Selection shortcut'),
      t(
        '选中文字后显示翻译按钮，点击后才会发送文字。',
        'Show a button after selection. Only translate when clicked.',
      ),
    ],
    [
      'hover',
      t('悬停翻译', 'Hover translation'),
      t(
        '按住快捷键，悬停翻译一个段落。在仅译文模式下，悬停已译段落可查看原文。',
        'Hold a key and hover to translate a paragraph. In translation-only mode hover again to see the original.',
      ),
    ],
    [
      'tripleSpace',
      t('连按三次空格翻译', 'Triple-space translation'),
      t(
        '普通输入框中连续按三次空格，预览译文后可手动替换。',
        'In a regular text field, press space three times to preview a translation.',
      ),
    ],
    [
      'pageCaptions',
      t('翻译网页时一起翻译视频字幕', 'Include video captions with page translation'),
      t(
        '手动翻译网页时，一起翻译可见播放器的字幕。还原网页时停止。不会读取音频。',
        'Translate visible player captions when you manually translate a page. Restoring stops linked captions. No audio is read.',
      ),
    ],
    [
      'captionPreload',
      t('预翻译视频字幕', 'Translate video captions ahead'),
      t(
        '播放时可提前将当前字幕轨接下来 10 秒内的最多 3 条字幕交给所选服务。可能产生额外用量，尤其是跳过部分视频时。',
        'While playing, send up to 3 upcoming cues within 10 seconds on the active track to the selected service. Skipping ahead may incur extra usage.',
      ),
    ],
    [
      'subtitles',
      t('自动翻译字幕', 'Automatic captions'),
      t(
        '打开新页面时就翻译可见的视频或会议字幕。会议字幕只翻译当前内容。',
        'Translate video or meeting captions on new pages. Meeting captions use the current text only.',
      ),
    ],
    [
      'enhance',
      t('增强翻译', 'Translation enhancements'),
      t(
        '保留 @账号、#话题和版本号。英译中时用内置公开词库和上下文识别品牌与型号，原位翻译 X 个人主页上的常见按钮。',
        'Keep handles, hashtags and versions. For English to Chinese, identify brands and models using offline public data and context, and translate common X profile controls in place.',
      ),
    ],
    [
      'skipTarget',
      t('跳过目标语言', 'Skip target language'),
      t(
        '自动检测时，跳过已是目标语言的网页段落。',
        'When detecting, skip paragraphs already in the target language.',
      ),
    ],
  ] as const
  const styles = styleOptions(t)
  return (
    <>
      <div class="page-heading">
        <div>
          <h1>{t('阅读与交互', 'Reading & controls')}</h1>
          <p>{t('更改即时保存在本机。', 'Changes are saved on this device.')}</p>
        </div>
      </div>
      <section class="card stack options">
        <h2>{t('语言与外观', 'Language & appearance')}</h2>
        <Option title={t('界面语言', 'Interface language')}>
          <Tabs
            label={t('界面语言', 'Language')}
            value={s.locale}
            items={[
              ['zh', '中文'],
              ['en', 'English'],
            ]}
            onSelect={(locale) => set({ locale })}
          />
        </Option>
        <Option title={t('主题', 'Theme')}>
          <Tabs
            value={s.theme}
            label={t('主题', 'Theme')}
            onSelect={(theme) => set({ theme })}
            items={[
              ['system', t('跟随系统', 'System')],
              ['light', t('浅色', 'Light')],
              ['dark', t('深色', 'Dark')],
            ]}
          />
        </Option>
        <Option title={t('翻译方向', 'Languages')}>
          <Pair
            source={s.source}
            target={s.target}
            onChange={(source, target) => set({ source, target })}
          />
        </Option>
        <Option title={t('输入框译为', 'Writing language')}>
          <Language
            value={s.writing}
            change={(value) => set({ writing: value as Lang })}
            label={t('输入框译为', 'Writing language')}
          />
        </Option>
        <Option title={t('翻译范围', 'Page scope')}>
          <Tabs
            value={s.scope}
            label={t('翻译范围', 'Scope')}
            items={[
              ['article', t('智能正文', 'Article')],
              ['full', t('整个页面', 'Full page')],
            ]}
            onSelect={(scope) => set({ scope })}
          />
        </Option>
        <Option title={t('网页显示', 'Page display')}>
          <Tabs
            value={s.mode}
            label={t('网页显示', 'Display')}
            items={[
              ['dual', t('双语对照', 'Bilingual')],
              ['only', t('仅译文', 'Translation only')],
            ]}
            onSelect={(mode) => set({ mode })}
          />
        </Option>
      </section>
      <section class="card stack options">
        <div class="sample-head">
          <h2>{t('译文样式', 'Translation style')}</h2>
          <Tabs
            label={t('预览网页背景', 'Preview page background')}
            value={previewSurface}
            items={[
              ['light', t('亮色网页', 'Light page')],
              ['dark', t('暗色网页', 'Dark page')],
            ]}
            onSelect={setPreviewSurface}
          />
        </div>
        <div
          class="reading-sample"
          data-surface={previewSurface}
          data-mode={s.mode}
          style={{
            '--sample': s.accent,
            '--ot-color': s.textColor,
            '--ot-opacity': String(s.textOpacity / 100),
            '--ot-font': fontFamilyStack(s.fontFamily),
            '--ot-line-height':
              s.mode === 'only' && s.lineHeight === defaultLineHeight ? 'inherit' : String(s.lineHeight),
            '--ot-space': s.paragraphSpacing + 'em',
            '--ot-tint': s.tintOpacity + '%',
          }}
        >
          {s.mode === 'dual' && (
            <p class="sample-source">Every language opens a different window on the world.</p>
          )}
          <p
            tabIndex={s.style === 'blur' && s.mode !== 'only' ? 0 : undefined}
            class={'sample ' + (s.mode === 'only' ? 'only plain' : s.style)}
            style={{ fontSize: s.scale + '%' }}
          >
            每种语言都为我们打开了一扇观察世界的新窗。
          </p>
        </div>
        <div class="chips">
          {styles.map(([id, label]) => (
            <button key={id} aria-pressed={s.style === id} onClick={() => set({ style: id })}>
              {label}
            </button>
          ))}
        </div>
        <Option title={t('强调色', 'Accent')}>
          <div class="swatches">
            {['#078373', '#4062bc', '#8c54b8', '#d57921', '#c7496a'].map((color) => (
              <button
                key={color}
                aria-label={color}
                aria-pressed={color === s.accent}
                style={{ background: color }}
                onClick={() => set({ accent: color })}
              />
            ))}
            <input
              type="color"
              aria-label={t('自定义强调色', 'Custom accent color')}
              title={t('自定义颜色', 'Custom color')}
              value={s.accent}
              onChange={(e) => set({ accent: e.currentTarget.value })}
            />
          </div>
        </Option>
        <Option title={t('译文颜色', 'Text color')}>
          <div class="swatches">
            <button
              type="button"
              class="swatch-inherit"
              aria-pressed={s.textColor === 'inherit'}
              onClick={() => set({ textColor: 'inherit' })}
            >
              {t('跟随网页', 'Inherit')}
            </button>
            {['#334155', '#0f766e', '#1d4ed8', '#cbd5e1', '#fbbf24'].map((color) => (
              <button
                key={color}
                type="button"
                aria-label={t('译文颜色 ', 'Text color ') + color}
                aria-pressed={color.toLowerCase() === s.textColor.toLowerCase()}
                style={{ background: color }}
                onClick={() => set({ textColor: color })}
              />
            ))}
            <input
              type="color"
              aria-label={t('自定义译文颜色', 'Custom text color')}
              title={t('自定义译文颜色', 'Custom text color')}
              value={
                s.textColor === 'inherit'
                  ? previewSurface === 'dark'
                    ? '#cbd5e1'
                    : '#334155'
                  : s.textColor
              }
              onInput={(e) => set({ textColor: e.currentTarget.value })}
              onChange={(e) => set({ textColor: e.currentTarget.value })}
            />
          </div>
        </Option>
        <Option title={t('译文透明度', 'Text opacity')}>
          <div class="slider">
            <input
              type="range"
              aria-label={t('译文透明度', 'Text opacity')}
              min={50}
              max={100}
              step={5}
              value={s.textOpacity}
              onInput={(e) => setNumber('textOpacity', e.currentTarget.value)}
              onChange={(e) => setNumber('textOpacity', e.currentTarget.value)}
            />
            <span>{s.textOpacity}%</span>
          </div>
        </Option>
        <Option title={t('译文字体', 'Font family')}>
          <Tabs
            label={t('译文字体', 'Font family')}
            value={s.fontFamily}
            items={[
              ['inherit', t('跟随网页', 'Inherit')],
              ['sans', t('无衬线', 'Sans')],
              ['serif', t('衬线', 'Serif')],
              ['mono', t('等宽', 'Mono')],
            ]}
            onSelect={(fontFamily) => set({ fontFamily })}
          />
        </Option>
        <Option title={t('行高', 'Line height')}>
          <div class="slider">
            <input
              type="range"
              aria-label={t('行高', 'Line height')}
              min={1.2}
              max={2.2}
              step={0.05}
              value={s.lineHeight}
              onInput={(e) => setNumber('lineHeight', e.currentTarget.value)}
              onChange={(e) => setNumber('lineHeight', e.currentTarget.value)}
            />
            <span>{s.lineHeight.toFixed(2)}</span>
          </div>
        </Option>
        <Option title={t('段落间距', 'Paragraph spacing')}>
          <div class="slider">
            <input
              type="range"
              aria-label={t('段落间距', 'Paragraph spacing')}
              min={0}
              max={1.2}
              step={0.05}
              value={s.paragraphSpacing}
              onInput={(e) => setNumber('paragraphSpacing', e.currentTarget.value)}
              onChange={(e) => setNumber('paragraphSpacing', e.currentTarget.value)}
            />
            <span>{s.paragraphSpacing.toFixed(2)}em</span>
          </div>
        </Option>
        <Option title={t('浅底色强度', 'Tint strength')}>
          <div class="slider">
            <input
              type="range"
              aria-label={t('浅底色强度', 'Tint strength')}
              min={5}
              max={30}
              step={1}
              value={s.tintOpacity}
              onInput={(e) => setNumber('tintOpacity', e.currentTarget.value)}
              onChange={(e) => setNumber('tintOpacity', e.currentTarget.value)}
            />
            <span>{s.tintOpacity}%</span>
          </div>
        </Option>
        <Option title={t('网页译文大小', 'Page text size')}>
          <div class="slider">
            <input
              type="range"
              aria-label={t('网页译文大小', 'Page text size')}
              min={70}
              max={160}
              step={5}
              value={s.scale}
              onInput={(e) => setNumber('scale', e.currentTarget.value)}
              onChange={(e) => setNumber('scale', e.currentTarget.value)}
            />
            <span>{s.scale}%</span>
          </div>
        </Option>
        <Option title={t('字幕大小', 'Caption size')}>
          <div class="slider">
            <input
              type="range"
              aria-label={t('字幕大小', 'Caption size')}
              min={70}
              max={180}
              step={5}
              value={s.captionScale}
              onInput={(e) => setNumber('captionScale', e.currentTarget.value)}
              onChange={(e) => setNumber('captionScale', e.currentTarget.value)}
            />
            <span>{s.captionScale}%</span>
          </div>
        </Option>
        <div class="caption-sample" aria-label={t('字幕大小预览', 'Caption size preview')}>
          <span
            class="caption-sample-line"
            style={{ fontSize: `${Math.round(14 * s.captionScale) / 100}px` }}
          >
            {t(
              '每种语言都为我们打开了一扇观察世界的新窗。',
              'Every language opens a different window on the world.',
            )}
          </span>
        </div>
      </section>
      <section class="card stack options">
        <h2>{t('快捷操作', 'Quick actions')}</h2>
        {switches.map(([key, title, hint]) => (
          <Option key={key} title={title} hint={hint}>
            <Toggle label={title} checked={s[key]} onChange={(value) => set({ [key]: value })} />
          </Option>
        ))}
        {s.hover && (
          <Option title={t('悬停快捷键', 'Hover key')}>
            <Tabs
              value={s.hoverKey}
              label={t('悬停快捷键', 'Hover key')}
              items={[
                ['Alt', 'Alt'],
                ['Shift', 'Shift'],
                ['Control', 'Ctrl'],
              ]}
              onSelect={(hoverKey) => set({ hoverKey })}
            />
          </Option>
        )}
      </section>
      <section class="card stack shortcuts">
        <h2>
          <Keyboard size={20} />
          {t('快捷键', 'Shortcuts')}
        </h2>
        {userscript ? (
          <>
            <Option
              title={t('启用快捷键', 'Enable shortcuts')}
              hint={t(
                '关闭后将停止监听网页键盘快捷键，Esc 仍可关闭面板。',
                'Disable all userscript keyboard shortcuts. Esc still closes panels.',
              )}
            >
              <Toggle
                label={t('启用快捷键', 'Enable shortcuts')}
                checked={s.shortcuts.enabled}
                onChange={(enabled) => {
                  setRecording(null)
                  void set({ shortcuts: { ...s.shortcuts, enabled } })
                }}
              />
            </Option>
            {currentHost ? (
              <Option
                key="site-shortcuts"
                title={t('在当前网站禁用快捷键', 'Disable shortcuts on this site')}
                hint={currentHost}
              >
                <Toggle
                  label={t('在当前网站禁用快捷键', 'Disable shortcuts on this site')}
                  checked={siteShortcutsOff}
                  onChange={toggleSiteShortcuts}
                />
              </Option>
            ) : null}
            {userscriptCommands.map((cmd) => {
              const binding = effectiveUserscriptBinding(
                { enabled: true, bindings: s.shortcuts.bindings },
                cmd,
                false,
              )
              const active = recording === cmd
              return (
                <Option key={cmd} title={commandLabels[cmd]}>
                  <div class="shortcut-control">
                    {active ? (
                      <span class="shortcut-recording" role="status">
                        {t('请按下组合键…', 'Press shortcut…')}
                      </span>
                    ) : (
                      <ShortcutKeys binding={binding} empty={t('未设置', 'Not set')} />
                    )}
                    <button
                      type="button"
                      class={active ? 'primary' : 'secondary'}
                      onClick={() => setRecording(active ? null : cmd)}
                    >
                      {active ? t('取消', 'Cancel') : t('修改', 'Rebind')}
                    </button>
                    {binding ? (
                      <button
                        type="button"
                        class="icon-button"
                        title={t('清除快捷键', 'Clear shortcut')}
                        aria-label={t('清除快捷键', 'Clear shortcut')}
                        onClick={() => {
                          if (active) setRecording(null)
                          void set({
                            shortcuts: {
                              ...s.shortcuts,
                              bindings: { ...s.shortcuts.bindings, [cmd]: '' },
                            },
                          })
                        }}
                      >
                        <X size={15} />
                      </button>
                    ) : null}
                  </div>
                </Option>
              )
            })}
            <div class="foot-row">
              <small>
                {t(
                  '需包含 Ctrl、Alt 或 Meta 修饰键，自动跳过浏览器保留组合键。',
                  'Use Ctrl, Alt, or Meta with a key. Browser-reserved combinations are rejected.',
                )}
              </small>
              <button
                type="button"
                class="secondary"
                onClick={() => {
                  setRecording(null)
                  void save({ shortcuts: { enabled: true, bindings: {} } })
                    .then(() => toast(t('已恢复默认快捷键', 'Shortcuts reset to defaults')))
                    .catch(error)
                }}
              >
                <RotateCcw size={15} />
                {t('恢复默认', 'Reset defaults')}
              </button>
            </div>
          </>
        ) : (
          <>
            {extensionCommands.map((cmd) => (
              <Option key={cmd} title={commandLabels[cmd]}>
                <ShortcutKeys binding={commands[cmd]} empty={t('未设置', 'Not set')} />
              </Option>
            ))}
            <div class="foot-row">
              <small>
                {t(
                  '快捷键由浏览器管理。若按钮无法打开，请在 Chromium 访问 chrome://extensions/shortcuts，或在 Firefox 附加组件管理中打开「管理扩展快捷键」。',
                  'Managed by your browser. If the button does not open, visit chrome://extensions/shortcuts in Chromium or Manage Extension Shortcuts in Firefox Add-ons.',
                )}
              </small>
              <button type="button" class="secondary" onClick={() => void openBrowserShortcuts()}>
                <ExternalLink size={15} />
                {t('修改浏览器快捷键', 'Manage browser shortcuts')}
              </button>
            </div>
          </>
        )}
      </section>
    </>
  )
}
const blank: Rule = { domain: '', action: 'manual', include: '', exclude: '' }
export function Sites({ userscript = isUserscript }: { userscript?: boolean } = {}) {
  const { s, save, toast, t, error, config } = useSession()
  const [form, set] = useState<Rule>(blank)
  const [edit, setEdit] = useState('')
  const [search, filter] = useState('')
  const actions: [Rule['action'], string][] = [
    ['manual', t('手动', 'Manual')],
    ['auto', t('自动翻译', 'Automatic')],
    ['never', t('禁用', 'Disabled')],
  ]
  async function submit() {
    const domain = normalizeDomain(form.domain)
    if (!domain) {
      toast(t('请填写网站域名，例如 example.org', 'Enter a domain such as example.org'), true)
      return
    }
    try {
      for (const selector of [form.include, form.exclude, form.captionSelector])
        if (selector) document.querySelector(selector)
    } catch {
      toast(t('CSS 选择器无效', 'Invalid CSS selector'), true)
      return
    }
    if (s.rules.length >= 500 && !edit && !s.rules.some((r) => r.domain === domain)) {
      error('large')
      return
    }
    try {
      if (!config.approved && form.action === 'auto') await confirmProvider(s)
      await save({
        rules: [{ ...form, domain }, ...s.rules.filter((r) => r.domain !== domain && r.domain !== edit)],
      })
      toast(t('站点规则已保存', 'Rule saved'))
      set(blank)
      setEdit('')
    } catch (e) {
      error(e)
    }
  }
  return (
    <>
      <div class="page-heading">
        <div>
          <h1>{t('站点规则', 'Site rules')}</h1>
          <p>
            {t(
              '精确域名优先于通配符。通配符仅匹配子域名。',
              'Exact matches take precedence. Wildcards cover subdomains only.',
            )}
          </p>
        </div>
      </div>
      <section class="card stack">
        <h2>{edit ? t('编辑规则', 'Edit rule') : t('新增规则', 'New rule')}</h2>
        <div class="form-grid">
          <label class="field">
            {t('域名', 'Domain')}
            <input
              value={form.domain}
              onInput={(e) => set({ ...form, domain: e.currentTarget.value })}
              placeholder="example.org / *.example.org"
            />
          </label>
          <label class="field">
            {t('目标语言', 'Target language')}
            <select
              class="control"
              value={form.target ?? ''}
              onChange={(e) => set({ ...form, target: (e.currentTarget.value as Lang) || undefined })}
            >
              <option value="">{t('跟随全局设置', 'Use global settings')}</option>
              {Object.keys(languageList).map((code) => (
                <option key={code} value={code}>
                  {languageName(code as Lang, s.locale)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <Tabs
          value={form.action}
          label={t('站点行为', 'Rule action')}
          items={actions}
          onSelect={(action) => set({ ...form, action })}
        />
        <div class="form-grid">
          <label class="field">
            {t('只翻译这些区域（可选）', 'Include selector (optional)')}
            <input
              placeholder="article, .content"
              value={form.include || ''}
              onInput={(e) => set({ ...form, include: e.currentTarget.value })}
            />
          </label>
          <label class="field">
            {t('忽略这些区域（可选）', 'Exclude selector (optional)')}
            <input
              placeholder=".sidebar, .private"
              value={form.exclude || ''}
              onInput={(e) => set({ ...form, exclude: e.currentTarget.value })}
            />
          </label>
        </div>
        <div class="form-grid">
          <label class="field">
            {t('本站译文样式', 'Site translation style')}
            <select
              class="control"
              value={form.style ?? ''}
              onChange={(e) =>
                set({ ...form, style: (e.currentTarget.value as Rule['style']) || undefined })
              }
            >
              <option value="">{t('跟随全局设置', 'Use global settings')}</option>
              {styleOptions(t).map(([style, label]) => (
                <option key={style} value={style}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label class="field">
            {t('字幕区域（可选）', 'Caption selector (optional)')}
            <input
              value={form.captionSelector ?? ''}
              placeholder=".player .active-cue"
              maxLength={256}
              onInput={(e) => set({ ...form, captionSelector: e.currentTarget.value })}
            />
          </label>
        </div>
        {form.captionSelector ? (
          <small key="caption-hint">
            {t(
              '双语字幕开启时，此选择器匹配的可见文字会交给翻译服务。请只选中当前字幕。',
              'While captions are on, matching visible text goes to the provider. Limit this to the active cue.',
            )}
          </small>
        ) : null}
        {userscript ? (
          <Option
            key="rule-shortcuts"
            title={t('在此网站禁用快捷键', 'Disable shortcuts on this site')}
            hint={t(
              '避免油猴快捷键与该网站自身按键冲突。',
              'Prevent userscript shortcuts from conflicting with this site.',
            )}
          >
            <Toggle
              label={t('在此网站禁用快捷键', 'Disable shortcuts on this site')}
              checked={form.disableShortcuts === true}
              onChange={(disableShortcuts) =>
                set({ ...form, disableShortcuts: disableShortcuts ? true : undefined })
              }
            />
          </Option>
        ) : null}
        <div class="foot-row">
          <small>
            {form.action === 'auto'
              ? t(
                  `网页文字将自动交给 ${engine(s.provider).name} 处理。`,
                  `Page text will be processed automatically by ${engine(s.provider).name}.`,
                )
              : t('使用 CSS 选择器，多个区域用逗号分隔。', 'Separate CSS selectors with commas.')}
          </small>
          <div class="button-group">
            {edit && (
              <button
                class="secondary"
                onClick={() => {
                  setEdit('')
                  set(blank)
                }}
              >
                {t('取消', 'Cancel')}
              </button>
            )}
            <button class="primary" onClick={submit}>
              <Plus size={16} />
              {t('保存规则', 'Save rule')}
            </button>
          </div>
        </div>
      </section>
      <section class="card stack">
        <div class="row">
          <h2>
            {t('我的规则', 'My rules')} · {s.rules.length}
          </h2>
          <div class="search">
            <Search size={16} />
            <input
              aria-label={t('搜索', 'Search')}
              value={search}
              onInput={(e) => filter(e.currentTarget.value)}
              placeholder={t('搜索域名', 'Search domains')}
            />
          </div>
        </div>
        {!s.rules.length && (
          <div class="empty">
            <Globe2 size={30} />
            <p>{t('这里会列出你设置过的站点。', 'Your site preferences will appear here.')}</p>
          </div>
        )}
        {s.rules
          .filter((r) => r.domain.includes(search.toLowerCase()))
          .map((r) => (
            <div class="row" key={r.domain}>
              <div>
                <b>{r.domain}</b>
                <small>
                  {actions.find(([k]) => k === r.action)?.[1]}
                  {r.target ? ' · ' + languageName(r.target, s.locale) : ''}
                  {r.style ? ' · ' + styleOptions(t).find(([v]) => v === r.style)?.[1] : ''}
                  {r.captionSelector ? ' · ' + t('字幕', 'Captions') : ''}
                  {r.disableShortcuts ? ' · ' + t('禁用快捷键', 'Shortcuts off') : ''}
                </small>
              </div>
              <div class="actions">
                <button
                  class="icon-button"
                  title={t('编辑', 'Edit')}
                  onClick={() => {
                    setEdit(r.domain)
                    set(r)
                    scrollPanelToTop()
                  }}
                >
                  <Pencil size={16} />
                </button>
                <button
                  class="icon-button"
                  title={t('删除', 'Delete')}
                  onClick={() =>
                    save({ rules: s.rules.filter((rule) => rule.domain !== r.domain) }).catch(error)
                  }
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))}
      </section>
    </>
  )
}

export function Privacy() {
  const { s, config, reload, t, save, error, toast } = useSession()
  const file = useRef<HTMLInputElement>(null)
  async function importFile(input: File | undefined) {
    if (!input) return
    if (input.size > 3e6) return error('large')
    try {
      const next = importPreferences(JSON.parse(await input.text()), s)
      if (
        !confirm(
          t(
            '导入会替换偏好、术语和站点规则，自动翻译规则将改为手动。继续？',
            'Replace preferences, glossary and site rules? Automatic site rules will become manual.',
          ),
        )
      )
        return
      await save(next)
      toast(t('配置已导入', 'Preferences imported'))
    } catch (e) {
      error(codeOf(e) === 'large' ? 'large' : 'invalid')
    }
  }
  return (
    <>
      <div class="page-heading">
        <div>
          <h1>{t('隐私与数据', 'Privacy & data')}</h1>
          <p>
            {t(
              '本地存储，无需注册，未接入分析与广告服务。',
              'No account, analytics or advertising services.',
            )}
          </p>
        </div>
      </div>
      <section class="card stack">
        <h2>
          <ShieldCheck size={20} />
          {t('数据去向', 'Data flow')}
        </h2>
        <p>
          {isUserscript
            ? t(
                '待译文字会发送给所选服务。网页、输入框、字幕和文件可能包含隐私，请仅在可信页面处理非敏感内容。',
                'Text is sent to your selected service. Only process non-sensitive content on trusted pages.',
              )
            : t(
                '网页、划词、输入框、字幕与文件翻译会把待译文字交给所选的翻译服务。文档解析和图片识别在本机完成。远程服务可能记录请求，请勿提交敏感信息。',
                'Page, selection, writing, caption and file translations send the requested text to your provider. Document parsing and OCR run on device. Remote services may log requests. Avoid sensitive text.',
              )}
        </p>
        <p>
          {isUserscript
            ? t(
                '文件在当前网页的脚本沙箱内解析。系统朗读可能联网。',
                'Files are parsed in the userscript sandbox. Speech may use a network connection.',
              )
            : t(
                '系统朗读使用浏览器的语音合成，部分声音需要联网。使用图片或在线 PDF 菜单时，扩展可能需要访问原文件的域名。',
                'Speech uses your browser’s voices. Some require a network connection. The image or PDF tools may request access to the original file’s host.',
              )}
        </p>
        <p>
          {t(
            '声音翻译每次都需确认。英语识别在本机完成，不调用麦克风。首次在本站使用会从 ccoreilly.github.io 下载约 41 MB 的模型。识别出的文字由所选服务翻译。',
            'Audio translation needs confirmation each time. English recognition runs on device without a microphone. First use on a site downloads a 41 MB model from ccoreilly.github.io. Your selected service translates the recognised text.',
          )}
        </p>
        {s.provider !== 'native' && (
          <Option
            title={t('翻译服务授权', 'Provider authorization')}
            hint={
              config.approved
                ? t(
                    '撤回后停止当前任务，清空内存缓存，自动翻译将暂停至下次授权。',
                    'Revoking stops current jobs, clears the memory cache and pauses automatic translation until you allow it again.',
                  )
                : t(
                    '尚未授权，下次翻译时需要确认。',
                    'Not authorized. Confirm on your next translation.',
                  )
            }
          >
            <button
              class="secondary"
              disabled={!config.approved}
              onClick={async () => {
                try {
                  await rpc('revoke')
                  await reload()
                  toast(t('已撤回授权', 'Authorization revoked'))
                } catch (e) {
                  error(e)
                }
              }}
            >
              {t('撤回授权', 'Revoke access')}
            </button>
          </Option>
        )}
        <div class="callout">
          <Info size={19} />
          <p>
            {isUserscript
              ? t(
                  '密钥和收藏保存在油猴脚本存储中，未额外加密。',
                  'Keys and saved items are stored by the userscript manager without additional encryption.',
                )
              : t(
                  '密钥和收藏保存在本机浏览器中，未加密。共享电脑请使用独立浏览器配置。卸载扩展会移除本地数据。',
                  'API keys and saved items are local and unencrypted. Use a separate browser profile on shared devices. Uninstalling removes local data.',
                )}
          </p>
        </div>
      </section>
      <section class="card stack">
        <h2>{t('缓存与备份', 'Cache & backup')}</h2>
        <Option
          title={t('内存缓存', 'In-memory cache')}
          hint={
            isUserscript
              ? t(
                  '每个页面最多缓存 400 条，刷新网页后释放。',
                  'Up to 400 entries per page. Refreshing the page clears them.',
                )
              : t(
                  '最多保留 400 条翻译结果，后台进程结束后释放。',
                  'Up to 400 recent translations, discarded when the background process exits.',
                )
          }
        >
          <Toggle
            label={t('内存缓存', 'Cache')}
            checked={s.cache}
            onChange={(cache) => save({ cache }).catch(error)}
          />
        </Option>
        <Option
          title={t('清除翻译缓存', 'Clear translations')}
          hint={t('不会影响术语、设置和收藏。', 'Keeps glossary, settings and saved items.')}
        >
          <button
            class="secondary"
            onClick={() =>
              rpc('clear')
                .then(() => toast(t('缓存已清除', 'Cache cleared')))
                .catch(error)
            }
          >
            <Trash2 size={15} />
            {t('清除缓存', 'Clear cache')}
          </button>
        </Option>
        <Option
          title={t('导入与导出', 'Import & export')}
          hint={t(
            '包含偏好、站点和术语。排除服务地址、密钥与收藏。',
            'Includes preferences, rules and terms. Excludes providers, keys and saved items.',
          )}
        >
          <input
            hidden
            ref={file}
            type="file"
            accept=".json"
            onChange={(e) => {
              void importFile(e.currentTarget.files?.[0])
              e.currentTarget.value = ''
            }}
          />
          <div class="button-group">
            <button class="secondary" onClick={() => file.current?.click()}>
              <Upload size={15} />
              {t('导入', 'Import')}
            </button>
            <button
              class="secondary"
              onClick={() =>
                downloadJSON({ version: 1, preferences: portable(s) }, 'open-translate-preferences.json')
              }
            >
              <Download size={15} />
              {t('导出', 'Export')}
            </button>
          </div>
        </Option>
      </section>
    </>
  )
}
