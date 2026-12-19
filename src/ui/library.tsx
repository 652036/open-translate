import { useState, useEffect, useRef } from 'preact/hooks'
import {
  ArrowRight,
  BookOpen,
  ChevronRight,
  Download,
  Pencil,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-preact'
import type { Bookmark, Term } from '../shared/settings'
import { langCodes, type Lang } from '../shared/languages'
import { rpc } from '../shared/messages'
import { scrollPanelToTop } from '../shared/platform'
import { TextActions, download, downloadJSON, languageName, useSession } from './common'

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
function fields<T extends Term>(term: T) {
  return term.from.toLowerCase() + '→' + (term.target ?? '*')
}
function merge(terms: Term[], added: Term[]) {
  const merged = new Map<string, Term>()
  for (const term of [...terms, ...added]) merged.set(fields(term), term)
  if (merged.size > 2000) throw new Error('large')
  return [...merged.values()]
}
export function Glossary() {
  const { s, t, save, toast, error } = useSession()
  const empty: Term = { from: '', to: '' }
  const [term, set] = useState<Term>(empty)
  const [edit, editKey] = useState('')
  const [query, filter] = useState('')
  const [limit, more] = useState(40)
  const input = useRef<HTMLInputElement>(null)
  const match = s.glossary.filter((g) =>
    (g.from + ' ' + g.to).toLowerCase().includes(query.toLowerCase()),
  )
  async function submit() {
    try {
      const entry = { ...term, from: term.from.trim(), to: term.to.trim() }
      if (!entry.from || !entry.to) return
      await save({
        glossary: merge(
          s.glossary.filter((g) => fields(g) !== edit),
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
  async function load(file?: File) {
    if (!file) return
    try {
      if (file.size > 2e6) throw new Error('large')
      const text = await file.text()
      const data: Term[] = file.name.endsWith('.json')
        ? JSON.parse(text)
        : text
            .split(/\r?\n/)
            .filter((row) => row.trim())
            .map((row) => {
              const [from, to, target] = row.split('\t')
              return { from, to, target: (target as Lang) || undefined }
            })
      if (
        !Array.isArray(data) ||
        !data.length ||
        data.some(
          (item) =>
            !item ||
            typeof item.from !== 'string' ||
            typeof item.to !== 'string' ||
            !item.from.trim() ||
            !item.to.trim() ||
            item.from.length > 100 ||
            item.to.length > 200 ||
            (item.target && !langCodes.includes(item.target)),
        )
      )
        throw new Error('invalid')
      const clean = data.map(({ from, to, target }) => ({ from: from.trim(), to: to.trim(), target }))
      await save({ glossary: merge(s.glossary, clean) })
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
              '为名称、缩写或行业术语指定译法。相同词条优先使用目标语言匹配项。',
              'Set translations for names and terminology. Language-specific entries take precedence.',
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
              onInput={(e) => set({ ...term, from: e.currentTarget.value })}
            />
          </label>
          <label class="field">
            {t('指定译法', 'Preferred translation')}
            <input
              value={term.to}
              placeholder={t('开译', 'Open Translate')}
              required
              maxLength={200}
              onInput={(e) => set({ ...term, to: e.currentTarget.value })}
            />
          </label>
          <label class="field">
            {t('应用于', 'Apply to')}
            <select
              class="control"
              value={term.target ?? ''}
              onChange={(e) => set({ ...term, target: (e.currentTarget.value as Lang) || undefined })}
            >
              <option value="">{t('所有语言', 'All languages')}</option>
              {langCodes.map((lang) => (
                <option key={lang} value={lang}>
                  {languageName(lang, s.locale)}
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
            <button class="primary" disabled={!term.from.trim() || !term.to.trim()} type="submit">
              <Plus size={16} />
              {edit ? t('保存', 'Save') : t('添加', 'Add')}
            </button>
          </div>
        </form>
      </section>
      <section class="card stack">
        <div class="row">
          <h2>
            {t('全部术语', 'All terms')} · {s.glossary.length}
          </h2>
          <Query value={query} change={filter} />
        </div>
        {!match.length && (
          <div class="empty">
            <BookOpen size={32} />
            <b>
              {query
                ? t('未找到匹配术语', 'No matching terms')
                : t('从第一个常用词开始', 'Start with a frequently used term')}
            </b>
            <p>
              {t(
                '将原词和译法填成相同内容，即可保留原文。',
                'Use the same text on both sides to keep it unchanged.',
              )}
            </p>
          </div>
        )}
        {match
          .slice()
          .reverse()
          .slice(0, limit)
          .map((g) => (
            <div class="term-item" key={fields(g)}>
              <span>{g.from}</span>
              <ArrowRight size={15} />
              <b>{g.to}</b>
              <small>
                {g.target ? languageName(g.target, s.locale) : t('所有语言', 'All languages')}
              </small>
              <div class="actions">
                <button
                  class="icon-button"
                  title={t('编辑', 'Edit')}
                  onClick={() => {
                    set(g)
                    editKey(fields(g))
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
          ))}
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
