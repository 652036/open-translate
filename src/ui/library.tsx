import { useState, useEffect, useRef } from 'preact/hooks'
import {
  ArrowRight,
  BookOpen,
  ChevronRight,
  Download,
  FolderPlus,
  Pencil,
  Plus,
  Search,
  Star,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-preact'
import {
  findTermConflicts,
  mergeTerms,
  termKey,
  validateTerm,
  type Bookmark,
  type GlossarySet,
  type Term,
} from '../shared/settings'
import { langCodes, type Lang } from '../shared/languages'
import { rpc } from '../shared/messages'
import { scrollPanelToTop } from '../shared/platform'
import { TextActions, Toggle, download, downloadJSON, languageName, useSession } from './common'

function Query({ value, change }: { value: string; change: (s: string) => void }) {
  const { t } = useSession()
  return (
    <div class="search">
      <Search size={16} />
      <input
        value={value}
        placeholder={t('搜索原文或译文', 'Search both languages')}
        aria-label={t('搜索', 'Search')}
        onInput={(e) => change(e.currentTarget.value)}
      />
    </div>
  )
}
function newSetId() {
  return (
    crypto.randomUUID?.() ??
    'set-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  )
}
export function Glossary() {
  const { s, t, save, toast, error } = useSession()
  const empty: Term = { from: '', to: '' }
  const [term, set] = useState<Term>(empty)
  const [edit, editKey] = useState('')
  const [query, filter] = useState('')
  const [activeSet, setActiveSet] = useState<'all' | 'default' | string>('all')
  const [setName, setSetName] = useState('')
  const [limit, more] = useState(40)
  const input = useRef<HTMLInputElement>(null)
  const sets = s.glossarySets ?? []
  const setById = new Map(sets.map((item) => [item.id, item]))
  const conflicts = findTermConflicts(term, s.glossary, sets, edit)
  const match = s.glossary.filter((g) => {
    if (activeSet === 'default' && g.setId) return false
    if (activeSet !== 'all' && activeSet !== 'default' && g.setId !== activeSet) return false
    const setLabel = g.setId ? (setById.get(g.setId)?.name ?? '') : ''
    return (g.from + ' ' + g.to + ' ' + setLabel).toLowerCase().includes(query.toLowerCase())
  })
  const canSubmit = !!term.from.trim() && (!!term.doNotTranslate || !!term.to.trim())
  async function submit() {
    try {
      const from = term.from.trim()
      const doNotTranslate = term.doNotTranslate === true ? true : undefined
      const to = doNotTranslate ? '' : term.to.trim()
      if (!from || (!doNotTranslate && !to)) return
      const entry: Term = { from, to }
      if (term.target) entry.target = term.target
      if (term.caseSensitive) entry.caseSensitive = true
      if (doNotTranslate) entry.doNotTranslate = true
      if (term.enabled === false) entry.enabled = false
      if (term.setId && setById.has(term.setId)) entry.setId = term.setId
      await save({
        glossary: mergeTerms(
          s.glossary.filter((g) => termKey(g) !== edit),
          [entry],
        ),
      })
      editKey('')
      set(empty)
      toast(t('术语已保存，重新翻译后生效。', 'Term saved. Translate again to apply it.'))
    } catch (e) {
      error(e)
    }
  }
  async function addSet() {
    const name = setName.trim().slice(0, 60)
    if (!name) return
    if (sets.some((item) => item.name.toLowerCase() === name.toLowerCase())) {
      toast(t('已存在同名术语集', 'A set with this name already exists'), true)
      return
    }
    if (sets.length >= 100) {
      error('large')
      return
    }
    try {
      const next: GlossarySet = { id: newSetId(), name, enabled: true }
      await save({ glossarySets: [...sets, next] })
      setSetName('')
      toast(t('术语集已创建', 'Glossary set created'))
    } catch (e) {
      error(e)
    }
  }
  async function toggleSet(id: string, enabled: boolean) {
    try {
      await save({
        glossarySets: sets.map((item) => (item.id === id ? { ...item, enabled } : item)),
      })
    } catch (e) {
      error(e)
    }
  }
  async function removeSet(id: string) {
    try {
      const nextSets = sets.filter((item) => item.id !== id)
      const nextGlossary = s.glossary.map((g) => {
        if (g.setId !== id) return g
        const { setId: _removed, ...rest } = g
        return rest
      })
      await save({ glossarySets: nextSets, glossary: nextGlossary })
      if (activeSet === id) setActiveSet('all')
      if (term.setId === id) set({ ...term, setId: undefined })
    } catch (e) {
      error(e)
    }
  }
  async function toggleTerm(targetTerm: Term, enabled: boolean) {
    try {
      const nextGlossary = s.glossary.map((g) => {
        if (g !== targetTerm) return g
        if (enabled) {
          const { enabled: _ignored, ...rest } = g
          return rest
        }
        return { ...g, enabled: false }
      })
      await save({ glossary: nextGlossary })
    } catch (e) {
      error(e)
    }
  }
  async function load(file?: File) {
    if (!file) return
    try {
      if (file.size > 2e6) throw new Error('large')
      const text = await file.text()
      let rawTerms: unknown[]
      let importedSets: GlossarySet[] = []
      if (file.name.endsWith('.json')) {
        const parsed = JSON.parse(text) as unknown
        if (Array.isArray(parsed)) {
          rawTerms = parsed
        } else if (
          parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as { glossary?: unknown }).glossary)
        ) {
          rawTerms = (parsed as { glossary: unknown[] }).glossary
          const rawSets = (parsed as { glossarySets?: unknown }).glossarySets
          if (Array.isArray(rawSets)) {
            for (const item of rawSets.slice(0, 100)) {
              if (!item || typeof item !== 'object') continue
              const id =
                typeof (item as { id?: unknown }).id === 'string'
                  ? (item as { id: string }).id.trim().slice(0, 64)
                  : ''
              const name =
                typeof (item as { name?: unknown }).name === 'string'
                  ? (item as { name: string }).name.trim().slice(0, 60)
                  : ''
              if (id && name && !importedSets.some((x) => x.id === id))
                importedSets.push({
                  id,
                  name,
                  enabled: (item as { enabled?: unknown }).enabled !== false,
                })
            }
          }
        } else {
          throw new Error('invalid')
        }
      } else {
        rawTerms = text
          .split(/\r?\n/)
          .filter((row) => row.trim())
          .map((row) => {
            const [from, to, target] = row.split('\t')
            return { from, to, target: (target as Lang) || undefined }
          })
      }
      if (!rawTerms.length) throw new Error('invalid')
      const mergedSets = [...sets]
      for (const item of importedSets) {
        if (!mergedSets.some((existing) => existing.id === item.id) && mergedSets.length < 100) {
          mergedSets.push(item)
        }
      }
      const validSetIds = new Set(mergedSets.map((item) => item.id))
      const clean = rawTerms.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('invalid')
        const rec = item as Record<string, unknown>
        const rawSetId = typeof rec.setId === 'string' ? rec.setId.trim() : ''
        return validateTerm(
          {
            ...rec,
            setId: rawSetId && validSetIds.has(rawSetId) ? rawSetId : undefined,
          },
          mergedSets,
        )
      })
      const patch: { glossary: Term[]; glossarySets?: GlossarySet[] } = {
        glossary: mergeTerms(s.glossary, clean),
      }
      if (mergedSets.length !== sets.length) patch.glossarySets = mergedSets
      await save(patch)
      toast(t('术语已合并', 'Glossary merged'))
    } catch (e) {
      error(e instanceof Error && e.message === 'large' ? 'large' : 'invalid')
    }
  }
  return (
    <>
      <div class="page-heading">
        <div>
          <h1>{t('术语库', 'Glossary')}</h1>
          <p>
            {t(
              '为名称、缩写或行业术语指定译法或保持原文，可按领域分组开关。',
              'Set translations or keep terms unchanged, with case-sensitive rules and toggleable domain sets.',
            )}
          </p>
        </div>
      </div>
      <section class="card stack">
        <h2>{edit ? t('修改术语', 'Edit term') : t('添加术语', 'New term')}</h2>
        <form
          class="term-form"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <label class="field">
            {t('原词', 'Source term')}
            <input
              value={term.from}
              placeholder="Open Translate"
              required
              maxLength={100}
              onInput={(e) => {
                const value = e.currentTarget.value
                set((prev) => ({ ...prev, from: value }))
              }}
            />
          </label>
          <label class="field">
            {t('指定译法', 'Preferred translation')}
            <input
              value={term.doNotTranslate ? '' : term.to}
              placeholder={
                term.doNotTranslate ? t('保持原文不变', 'Kept unchanged') : t('开译', 'Open Translate')
              }
              required={!term.doNotTranslate}
              disabled={!!term.doNotTranslate}
              maxLength={200}
              onInput={(e) => {
                const value = e.currentTarget.value
                set((prev) => ({ ...prev, to: value }))
              }}
            />
          </label>
          <label class="field">
            {t('应用于', 'Apply to')}
            <select
              class="control"
              value={term.target ?? ''}
              onChange={(e) => {
                const value = (e.currentTarget.value as Lang) || undefined
                set((prev) => ({ ...prev, target: value }))
              }}
            >
              <option value="">{t('所有语言', 'All languages')}</option>
              {langCodes.map((lang) => (
                <option key={lang} value={lang}>
                  {languageName(lang, s.locale)}
                </option>
              ))}
            </select>
          </label>
          <label class="field">
            {t('术语集', 'Set')}
            <select
              class="control"
              value={term.setId ?? ''}
              onChange={(e) => {
                const value = e.currentTarget.value || undefined
                set((prev) => ({ ...prev, setId: value }))
              }}
            >
              <option value="">{t('默认集', 'Default set')}</option>
              {sets.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <div class="button-group">
            {edit && (
              <button
                type="button"
                class="icon-button"
                onClick={() => {
                  editKey('')
                  set(empty)
                }}
                title={t('取消', 'Cancel')}
              >
                <X size={16} />
              </button>
            )}
            <button class="primary" disabled={!canSubmit} type="submit">
              <Plus size={16} />
              {edit ? t('保存', 'Save') : t('添加', 'Add')}
            </button>
          </div>
        </form>
        <div class="term-options">
          <div class="term-toggle">
            <Toggle
              label={t('保持原文', 'Keep unchanged')}
              checked={!!term.doNotTranslate}
              onChange={(checked) =>
                set((prev) => ({
                  ...prev,
                  doNotTranslate: checked ? true : undefined,
                  to: checked ? '' : prev.to,
                }))
              }
            />
            <span>{t('保持原文', 'Keep unchanged')}</span>
          </div>
          <div class="term-toggle">
            <Toggle
              label={t('区分大小写', 'Case-sensitive')}
              checked={!!term.caseSensitive}
              onChange={(checked) =>
                set((prev) => ({ ...prev, caseSensitive: checked ? true : undefined }))
              }
            />
            <span>{t('区分大小写', 'Case-sensitive')}</span>
          </div>
        </div>
        {conflicts.length > 0 && (
          <div class="term-warning" role="status">
            <TriangleAlert size={16} />
            <div>
              {conflicts[0].kind === 'duplicate'
                ? t(
                    `与已有启用规则“${conflicts[0].other.from}”冲突，保存后将覆盖或产生重复。`,
                    `Conflicts with active rule "${conflicts[0].other.from}" and will overwrite or duplicate it.`,
                  )
                : conflicts[0].kind === 'shadowed'
                  ? t(
                      `已有更高优先级的启用规则“${conflicts[0].other.from}”，将优先于当前规则生效。`,
                      `An active higher-priority rule "${conflicts[0].other.from}" will take precedence over this rule.`,
                    )
                  : t(
                      `当前规则优先级更高，将覆盖已有启用规则“${conflicts[0].other.from}”的匹配。`,
                      `This rule has higher priority and will shadow the active rule "${conflicts[0].other.from}".`,
                    )}
            </div>
          </div>
        )}
      </section>
      <section class="card stack">
        <div class="row">
          <h2>{t('领域术语集', 'Domain sets')}</h2>
          <form
            class="set-create"
            onSubmit={(e) => {
              e.preventDefault()
              void addSet()
            }}
          >
            <input
              value={setName}
              maxLength={60}
              placeholder={t('新建术语集（如 Rust、医学）', 'New set (e.g. Rust, Medicine)')}
              aria-label={t('新建术语集名称', 'New glossary set name')}
              onInput={(e) => setSetName(e.currentTarget.value)}
            />
            <button class="secondary" type="submit" disabled={!setName.trim()}>
              <FolderPlus size={15} />
              {t('新建集', 'Add set')}
            </button>
          </form>
        </div>
        <div class="term-sets">
          <button
            type="button"
            class={'term-chip' + (activeSet === 'all' ? ' active' : '')}
            onClick={() => setActiveSet('all')}
          >
            {t('全部', 'All')} · {s.glossary.length}
          </button>
          <button
            type="button"
            class={'term-chip' + (activeSet === 'default' ? ' active' : '')}
            onClick={() => setActiveSet('default')}
          >
            {t('默认集', 'Default')} · {s.glossary.filter((g) => !g.setId).length}
          </button>
          {sets.map((item) => {
            const count = s.glossary.filter((g) => g.setId === item.id).length
            return (
              <div
                key={item.id}
                class={
                  'term-set-pill' +
                  (activeSet === item.id ? ' active' : '') +
                  (!item.enabled ? ' off' : '')
                }
              >
                <button
                  type="button"
                  class="term-set-select"
                  onClick={() => setActiveSet(activeSet === item.id ? 'all' : item.id)}
                >
                  {item.name} · {count}
                </button>
                <Toggle
                  label={t(`启用术语集 ${item.name}`, `Enable set ${item.name}`)}
                  checked={item.enabled}
                  onChange={(checked) => void toggleSet(item.id, checked)}
                />
                <button
                  type="button"
                  class="icon-button"
                  title={t('删除术语集', 'Delete set')}
                  aria-label={t(`删除术语集 ${item.name}`, `Delete set ${item.name}`)}
                  onClick={() => void removeSet(item.id)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            )
          })}
        </div>
      </section>
      <section class="card stack">
        <div class="row">
          <h2>
            {t('全部术语', 'All terms')} · {match.length}
          </h2>
          <Query value={query} change={filter} />
        </div>
        {!match.length && (
          <div class="empty">
            <BookOpen size={32} />
            <b>
              {query || activeSet !== 'all'
                ? t('未找到匹配术语', 'No matching terms')
                : t('从第一个常用词开始', 'Start with a frequently used term')}
            </b>
            <p>
              {t(
                '开启“保持原文”可直接保护缩写或专有名词，无需重复填写译法。',
                'Turn on Keep unchanged to protect acronyms or names without typing them twice.',
              )}
            </p>
          </div>
        )}
        {match
          .slice()
          .reverse()
          .slice(0, limit)
          .map((g) => {
            const itemSet = g.setId ? setById.get(g.setId) : undefined
            const off = g.enabled === false || (itemSet && !itemSet.enabled)
            return (
              <div class={'term-item' + (off ? ' disabled' : '')} key={termKey(g)}>
                <span>{g.from}</span>
                <ArrowRight size={15} />
                <b class={g.doNotTranslate ? 'term-keep' : undefined}>
                  {g.doNotTranslate ? t('保持原文', 'Keep unchanged') : g.to}
                </b>
                <small class="term-meta">
                  <span>
                    {g.target ? languageName(g.target, s.locale) : t('所有语言', 'All languages')}
                  </span>
                  {g.caseSensitive && <span class="term-tag">Aa</span>}
                  {itemSet && (
                    <span class={'term-tag' + (!itemSet.enabled ? ' off' : '')}>{itemSet.name}</span>
                  )}
                </small>
                <div class="actions">
                  <Toggle
                    label={t(`启用术语 ${g.from}`, `Enable term ${g.from}`)}
                    checked={g.enabled !== false}
                    onChange={(checked) => void toggleTerm(g, checked)}
                  />
                  <button
                    class="icon-button"
                    title={t('编辑', 'Edit')}
                    onClick={() => {
                      set(g)
                      editKey(termKey(g))
                      scrollPanelToTop()
                    }}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    class="icon-button"
                    title={t('移除', 'Remove')}
                    onClick={() =>
                      save({ glossary: s.glossary.filter((other) => other !== g) }).catch(error)
                    }
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            )
          })}
        {match.length > limit && (
          <button class="link" onClick={() => more(limit + 40)}>
            {t('显示更多', 'Show more')}
          </button>
        )}
        <input
          ref={input}
          hidden
          type="file"
          accept=".json,.tsv,.txt"
          onChange={(e) => {
            void load(e.currentTarget.files?.[0])
            e.currentTarget.value = ''
          }}
        />
        <div class="foot-row">
          <small>
            {t(
              '导入 JSON 或无表头 TSV（原词、译法、可选语言代码），同名词条会更新。',
              'Import JSON or headerless TSV (term, translation, optional language code). Matching entries are updated.',
            )}
          </small>
          <div class="button-group">
            <button class="secondary" onClick={() => input.current?.click()}>
              <Upload size={15} />
              {t('导入', 'Import')}
            </button>
            <button
              class="secondary"
              disabled={!s.glossary.length}
              onClick={() => downloadJSON(s.glossary, 'glossary.json')}
            >
              <Download size={15} />
              {t('导出', 'Export')}
            </button>
          </div>
        </div>
      </section>
    </>
  )
}
export function Library() {
  const { s, t, error } = useSession()
  const [items, setItems] = useState<Bookmark[]>([])
  const [search, query] = useState('')
  const [review, study] = useState(-1)
  const [show, reveal] = useState(false)
  const [limit, more] = useState(30)
  useEffect(() => {
    const refresh = () => rpc('items').then(setItems).catch(error)
    void refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  const filtered = items.filter((i) =>
    (i.original + ' ' + i.translation).toLowerCase().includes(search.toLowerCase()),
  )
  function exportCSV() {
    const cell = (value: string) =>
      '"' + (/^\s*[=+\-@]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"'
    const csv = filtered
      .map((i) =>
        [i.original, i.translation, i.source, i.target, new Date(i.created).toISOString()]
          .map(cell)
          .join(','),
      )
      .join('\r\n')
    download(
      new Blob(['\ufeffOriginal,Translation,From,To,Date\r\n' + csv], {
        type: 'text/csv;charset=utf-8',
      }),
      'open-translate-saved.csv',
    )
  }
  const card = filtered[review]
  return (
    <>
      <div class="page-heading">
        <div>
          <h1>{t('我的收藏', 'Saved translations')}</h1>
          <p>
            {t(
              '只有你主动收藏的词句会保存在这里。',
              'Only translations you explicitly save appear here.',
            )}
          </p>
        </div>
        <div class="button-group">
          <button class="secondary" disabled={!filtered.length} onClick={exportCSV}>
            <Download size={16} />
            CSV
          </button>
          <button
            class="primary"
            disabled={!filtered.length}
            onClick={() => {
              study(card ? -1 : 0)
              reveal(false)
            }}
          >
            <BookOpen size={16} />
            {card ? t('结束复习', 'Finish') : t('卡片复习', 'Review')}
          </button>
        </div>
      </div>
      {card ? (
        <section class="card study">
          <small>
            {review + 1} / {filtered.length}
          </small>
          <h2 dir="auto">{card.original}</h2>
          {show ? (
            <p dir="auto">{card.translation}</p>
          ) : (
            <button class="secondary" onClick={() => reveal(true)}>
              {t('显示译文', 'Reveal translation')}
            </button>
          )}
          <button
            class="link"
            onClick={() => {
              study(review + 1 < filtered.length ? review + 1 : -1)
              reveal(false)
            }}
          >
            {review + 1 < filtered.length ? t('下一张', 'Next') : t('完成', 'Done')}
            <ChevronRight size={16} />
          </button>
        </section>
      ) : (
        <>
          <div class="row library-search">
            <b>
              {t('全部收藏', 'Saved')} · {filtered.length}
            </b>
            <Query value={search} change={query} />
          </div>
          {!filtered.length && (
            <div class="card empty">
              <Star size={32} />
              <b>
                {search
                  ? t('没有匹配的收藏', 'No matches')
                  : t('把有用的译文留在这里', 'Save a useful translation')}
              </b>
              <p>
                {t(
                  '在网页划词浮窗或文本翻译结果中点击星标。',
                  'Use Save in a selection popup or star a translation in the workspace.',
                )}
              </p>
            </div>
          )}
          {filtered.slice(0, limit).map((item) => (
            <article key={item.id} class="card saved">
              <div class="row">
                <small>
                  {languageName(item.source, s.locale)} → {languageName(item.target, s.locale)} ·{' '}
                  {new Date(item.created).toLocaleDateString()}
                </small>
                <button
                  class="icon-button"
                  title={t('移除收藏', 'Remove')}
                  onClick={() => rpc('forget', item.id).then(setItems).catch(error)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
              <p dir="auto">{item.original}</p>
              <p dir="auto">{item.translation}</p>
              <TextActions
                original={item.original}
                result={item.translation}
                source={item.source}
                target={item.target}
              />
            </article>
          ))}
          {filtered.length > limit && (
            <button class="secondary" onClick={() => more(limit + 30)}>
              {t('显示更多', 'Show more')}
            </button>
          )}
        </>
      )}
    </>
  )
}
