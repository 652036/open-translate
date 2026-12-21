import { isUserscript, scrollPanelToTop } from '../shared/platform'
import { useRef, useState } from 'preact/hooks'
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
} from 'lucide-preact'
import {
  createBackup,
  importPreferences,
  inspectBackup,
  normalizeDomain,
  type AutomationDiff,
  type BackupPreview,
  type ImportMode,
  type Rule,
  type Settings,
} from '../shared/settings'
import { confirmProvider, rpc } from '../shared/messages'
import { engine } from '../shared/catalog'
import { languages as languageList, type Lang } from '../shared/languages'
import { Language, Modal, Pair, Tabs, Toggle, downloadJSON, useSession, languageName } from './common'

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

export function SettingsPage() {
  const { s, t, error, save } = useSession()
  const set = (patch: Partial<Settings>) => save(patch).catch(error)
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
        <h2>{t('译文样式', 'Translation style')}</h2>
        <div class="reading-sample" style={{ '--sample': s.accent }}>
          <p>Every language opens a different window on the world.</p>
          <p tabIndex={0} class={'sample ' + s.style} style={{ fontSize: s.scale + '%' }}>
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
              title={t('自定义颜色', 'Custom color')}
              value={s.accent}
              onChange={(e) => set({ accent: e.currentTarget.value })}
            />
          </div>
        </Option>
        {(['scale', 'captionScale'] as const).map((key) => {
          const label =
            key === 'scale' ? t('网页译文大小', 'Page text size') : t('字幕大小', 'Caption size')
          return (
            <Option key={key} title={label}>
              <div class="slider">
                <input
                  type="range"
                  aria-label={label}
                  min={70}
                  max={key === 'scale' ? 160 : 180}
                  step={5}
                  value={s[key]}
                  onChange={(e) => set({ [key]: Number(e.currentTarget.value) })}
                />
                <span>{s[key]}%</span>
              </div>
            </Option>
          )
        })}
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
          {t('默认快捷键', 'Default shortcuts')}
        </h2>
        {['A', 'W', 'Q', 'I'].map((letter, i) => (
          <Option
            key={letter}
            title={
              [
                t('翻译 / 显示原文', 'Translate / Restore'),
                t('翻译整个页面', 'Translate full page'),
                t('翻译选中内容', 'Translate selection'),
                t('翻译输入框', 'Translate input'),
              ][i]
            }
          >
            <div>
              <kbd>Alt</kbd> + <kbd>{letter}</kbd>
            </div>
          </Option>
        ))}
        <small>
          {isUserscript
            ? t(
                '油猴版可用 Alt+S 打开翻译面板，快捷键可能与网站冲突。',
                'Alt+S opens the panel. Sites may override these shortcuts.',
              )
            : t(
                '在浏览器的扩展快捷键管理页面可修改组合键。',
                'Edit these bindings in your browser’s extension shortcut settings.',
              )}
        </small>
      </section>
    </>
  )
}
const blank: Rule = { domain: '', action: 'manual', include: '', exclude: '' }
export function Sites() {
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
        {form.captionSelector && (
          <small>
            {t(
              '双语字幕开启时，此选择器匹配的可见文字会交给翻译服务。请只选中当前字幕。',
              'While captions are on, matching visible text goes to the provider. Limit this to the active cue.',
            )}
          </small>
        )}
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

function formatAutomationValue(
  diff: AutomationDiff,
  t: (zh: string, en: string) => string,
  value: AutomationDiff['current'],
) {
  if (diff.field === 'hoverKey') return value === 'Control' ? 'Ctrl' : String(value)
  if (diff.field === 'minuteLimits') {
    const limits = value as Settings['minuteLimits']
    const parts: string[] = []
    if (limits.google) parts.push(`Google: ${limits.google}/min`)
    if (limits.bing) parts.push(`Bing: ${limits.bing}/min`)
    return parts.length ? parts.join(', ') : t('无限制', 'None')
  }
  return value ? t('开启', 'On') : t('关闭', 'Off')
}

function automationFieldLabel(field: AutomationDiff['field'], t: (zh: string, en: string) => string) {
  switch (field) {
    case 'hover':
      return t('悬停翻译', 'Hover translation')
    case 'hoverKey':
      return t('悬停快捷键', 'Hover key')
    case 'tripleSpace':
      return t('连按三次空格翻译', 'Triple-space translation')
    case 'subtitles':
      return t('自动翻译字幕', 'Automatic captions')
    case 'pageCaptions':
      return t('翻译网页时一起翻译视频字幕', 'Include video captions with page translation')
    case 'captionPreload':
      return t('预翻译视频字幕', 'Translate video captions ahead')
    case 'minuteLimits':
      return t('每分钟请求上限', 'Per-minute request limits')
  }
}

export function Privacy() {
  const { s, config, reload, t, save, error, toast } = useSession()
  const file = useRef<HTMLInputElement>(null)
  const [includeBookmarks, setIncludeBookmarks] = useState(false)
  const [pending, setPending] = useState<{ raw: unknown; preview: BackupPreview }>()
  const [mode, setMode] = useState<ImportMode>('merge')
  const [restoreAutomation, setRestoreAutomation] = useState(false)
  const [restoreAutoRules, setRestoreAutoRules] = useState(false)
  const [importing, setImporting] = useState(false)

  async function exportFile() {
    try {
      const items = includeBookmarks ? await rpc('items') : undefined
      downloadJSON(
        createBackup(s, items),
        includeBookmarks ? 'open-translate-backup.json' : 'open-translate-preferences.json',
      )
    } catch (e) {
      error(e)
    }
  }

  async function importFile(input: File | undefined) {
    if (!input) return
    try {
      if (input.size > 5e6) throw new Error('large')
      const raw = JSON.parse(await input.text())
      const preview = inspectBackup(raw, s)
      setMode('merge')
      setRestoreAutomation(false)
      setRestoreAutoRules(false)
      setPending({ raw, preview })
    } catch (e) {
      error(
        e instanceof Error && (e.message === 'large' || e.message === 'length') ? e.message : 'invalid',
      )
    }
  }

  async function confirmImport() {
    if (!pending || importing) return
    setImporting(true)
    try {
      const next = importPreferences(pending.raw, s, {
        mode,
        restoreAutomation,
        restoreAutoRules,
      })
      if (pending.preview.hasBookmarks) {
        await rpc('importBookmarks', { items: pending.preview.bookmarks, mode })
      }
      await save(next)
      setPending(undefined)
      toast(
        pending.preview.hasBookmarks
          ? t('配置与收藏已导入', 'Backup and saved items imported')
          : t('配置已导入', 'Preferences imported'),
      )
    } catch (e) {
      error(e)
    } finally {
      setImporting(false)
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
          title={t('导出时包含已收藏译文', 'Include saved translations in backup')}
          hint={t(
            '开启后会在版本 2 备份文件中打包最多 2,000 条收藏。',
            'Bundles up to 2,000 saved translations into the version 2 backup file.',
          )}
        >
          <Toggle
            label={t('导出时包含已收藏译文', 'Include saved translations in backup')}
            checked={includeBookmarks}
            onChange={setIncludeBookmarks}
          />
        </Option>
        <Option
          title={t('导入与导出', 'Import & export')}
          hint={t(
            '支持版本 2 完整备份与版本 1 偏好文件。始终排除翻译服务、自定义地址与 API 密钥。',
            'Supports version 2 bundles and version 1 preferences files. Always excludes providers, endpoints and API keys.',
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
            <button class="secondary" onClick={() => void exportFile()}>
              <Download size={15} />
              {t('导出', 'Export')}
            </button>
          </div>
        </Option>
      </section>
      {pending && (
        <Modal
          title={t('确认导入备份', 'Review backup import')}
          onClose={() => !importing && setPending(undefined)}
          footer={
            <>
              <button
                type="button"
                class="secondary"
                disabled={importing}
                onClick={() => setPending(undefined)}
              >
                {t('取消', 'Cancel')}
              </button>
              <button
                type="button"
                class="primary"
                disabled={importing}
                onClick={() => void confirmImport()}
              >
                {t('确认导入', 'Import backup')}
              </button>
            </>
          }
        >
          <small>
            {t(
              `备份格式：版本 ${pending.preview.version}。翻译服务、自定义地址和 API 密钥不会被导入。`,
              `Backup format: version ${pending.preview.version}. Providers, custom endpoints and API keys are never imported.`,
            )}
          </small>
          <div class="stat-grid">
            <div class="stat-box">
              <b>{pending.preview.counts.rules}</b>
              <small>{t('站点规则', 'Site rules')}</small>
            </div>
            <div class="stat-box">
              <b>{pending.preview.counts.glossary}</b>
              <small>{t('术语词条', 'Glossary terms')}</small>
            </div>
            <div class="stat-box">
              <b>
                {pending.preview.hasBookmarks ? pending.preview.counts.bookmarks : t('未包含', 'None')}
              </b>
              <small>{t('已收藏译文', 'Saved items')}</small>
            </div>
          </div>
          <div class="modal-section">
            <h3>{t('导入方式', 'Import mode')}</h3>
            <Tabs
              label={t('导入方式', 'Import mode')}
              value={mode}
              items={[
                ['merge', t('合并（保留现有项）', 'Merge (keep existing)')],
                ['replace', t('替换全部', 'Replace all')],
              ]}
              onSelect={setMode}
            />
            <small>
              {mode === 'merge'
                ? t(
                    '保留不冲突的本机站点规则、术语和收藏，同名或同域名项将更新为导入内容。',
                    'Keeps non-conflicting local rules, glossary terms and saved items; matching entries are updated.',
                  )
                : t(
                    '用备份中的内容替换现有站点规则、术语，以及（若备份包含）已收藏译文。',
                    'Replaces existing site rules, glossary terms, and saved items (if included in the backup).',
                  )}
            </small>
          </div>
          <div class="modal-section">
            <label class="check-row">
              <input
                type="checkbox"
                checked={restoreAutomation}
                onChange={(e) => setRestoreAutomation(e.currentTarget.checked)}
              />
              <div>
                <b>
                  {t('恢复触发、字幕与频率限制设置', 'Restore trigger, caption & rate-limit settings')}
                </b>
                <small>
                  {pending.preview.automationDiffs.length
                    ? t(
                        `发现 ${pending.preview.automationDiffs.length} 项与当前设置不同；不勾选将保留本机值。`,
                        `${pending.preview.automationDiffs.length} setting(s) differ from local values; leave unchecked to keep local settings.`,
                      )
                    : t(
                        '备份中的相关设置与当前本机一致。',
                        'These settings match your current local values.',
                      )}
                </small>
              </div>
            </label>
            {pending.preview.automationDiffs.length > 0 && (
              <ul class="diff-list">
                {pending.preview.automationDiffs.map((diff) => (
                  <li key={diff.field}>
                    <span>{automationFieldLabel(diff.field, t)}</span>
                    <small>
                      {formatAutomationValue(diff, t, diff.current)} →{' '}
                      {formatAutomationValue(diff, t, diff.incoming)}
                    </small>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div class="modal-section">
            <label class="check-row">
              <input
                type="checkbox"
                checked={restoreAutoRules}
                onChange={(e) => setRestoreAutoRules(e.currentTarget.checked)}
              />
              <div>
                <b>
                  {t('保留自动翻译规则与字幕选择器', 'Restore automatic site rules & caption selectors')}
                </b>
                <small>
                  {t(
                    `备份包含 ${pending.preview.autoRules} 条自动翻译规则和 ${pending.preview.captionSelectorRules} 条字幕选择器。不勾选将自动降级为手动并移除字幕选择器。`,
                    `Backup contains ${pending.preview.autoRules} automatic rule(s) and ${pending.preview.captionSelectorRules} caption selector(s). Leaving unchecked downgrades auto rules to manual and clears caption selectors.`,
                  )}
                </small>
              </div>
            </label>
          </div>
        </Modal>
      )}
    </>
  )
}
