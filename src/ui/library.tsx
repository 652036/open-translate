import { useState, useEffect, useRef } from 'preact/hooks'
import {
  ArrowRight,
  BookOpen,
  BookPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Pencil,
  Plus,
  Search,
  Shuffle,
  Star,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-preact'
import {
  mergeGlossary,
  parseBookmarkList,
  termKey,
  type Bookmark,
  type BookmarkImportItem,
  type ImportMode,
  type Term,
} from '../shared/settings'
import { langCodes, type Lang, type Source } from '../shared/languages'
import { rpc } from '../shared/messages'
import { scrollPanelToTop } from '../shared/platform'
import {
  Language,
  Modal,
  Tabs,
  TextActions,
  download,
  downloadJSON,
  languageName,
  useSession,
} from './common'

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
function speakText(text: string, lang?: Source) {
  if (!('speechSynthesis' in window) || !text.trim()) return
  const u = new SpeechSynthesisUtterance(text)
  if (lang && lang !== 'auto') u.lang = lang
  speechSynthesis.cancel()
  speechSynthesis.speak(u)
}

function shuffleItems<T>(list: T[]): T[] {
  const copy = list.slice()
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

export function Glossary() {
  const { s, t, save, toast, error } = useSession()
  const empty: Term = { from: '', to: '' }
  const [term, set] = useState<Term>(empty)
  const [edit, editKey] = useState('')
  const [query, filter] = useState('')
  const [langFilter, setLangFilter] = useState<'all' | 'any' | Lang>('all')
  const [limit, more] = useState(40)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const isFiltered = !!query.trim() || langFilter !== 'all'
  const match = s.glossary.filter((g) => {
    if (langFilter === 'any' && g.target) return false
    if (langFilter !== 'all' && langFilter !== 'any' && g.target !== langFilter) return false
    return (g.from + ' ' + g.to).toLowerCase().includes(query.toLowerCase())
  })
  async function submit() {
    try {
      const entry = { ...term, from: term.from.trim(), to: term.to.trim() }
      if (!entry.from || !entry.to) return
      await save({
        glossary: mergeGlossary(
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
      await save({ glossary: mergeGlossary(s.glossary, clean) })
      toast(t('术语已合并', 'Glossary merged'))
    } catch (e) {
      error(e instanceof Error && e.message === 'large' ? 'large' : 'invalid')
    }
  }
  function exportTSV() {
    const cleanCell = (v: string) => v.replace(/[\t\r\n]+/g, ' ').trim()
    const tsv = match
      .map((g) =>
        g.target
          ? `${cleanCell(g.from)}\t${cleanCell(g.to)}\t${g.target}`
          : `${cleanCell(g.from)}\t${cleanCell(g.to)}`,
      )
      .join('\n')
    download(new Blob([tsv], { type: 'text/tab-separated-values;charset=utf-8' }), 'glossary.tsv')
  }
  async function deleteMatching() {
    try {
      const removeKeys = new Set(match.map(termKey))
      const remaining = s.glossary.filter((g) => !removeKeys.has(termKey(g)))
      await save({ glossary: remaining })
      setConfirmDelete(false)
      toast(t(`已删除 ${match.length} 条术语`, `Deleted ${match.length} term(s)`))
    } catch (e) {
      error(e)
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
        <div class="row glossary-head">
          <h2>
            {t('全部术语', 'All terms')} ·{' '}
            {isFiltered ? `${match.length} / ${s.glossary.length}` : s.glossary.length}
          </h2>
          <div class="glossary-tools">
            <select
              class="control"
              aria-label={t('按目标语言筛选', 'Filter by target language')}
              value={langFilter}
              onChange={(e) => setLangFilter(e.currentTarget.value as 'all' | 'any' | Lang)}
            >
              <option value="all">{t('全部语言', 'All targets')}</option>
              <option value="any">{t('通用（所有语言）', 'General (any language)')}</option>
              {langCodes.map((lang) => (
                <option key={lang} value={lang}>
                  {languageName(lang, s.locale)}
                </option>
              ))}
            </select>
            <Query value={query} change={filter} />
          </div>
        </div>
        {!match.length && (
          <div class="empty">
            <BookOpen size={32} />
            <b>
              {isFiltered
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
            <div class="term-item" key={termKey(g)}>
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
            <button
              class="danger-button"
              disabled={!match.length}
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 size={15} />
              {isFiltered ? t('删除匹配项', 'Delete matching') : t('批量删除', 'Delete all')}
            </button>
            <button class="secondary" onClick={() => input.current?.click()}>
              <Upload size={15} />
              {t('导入', 'Import')}
            </button>
            <button class="secondary" disabled={!match.length} onClick={exportTSV}>
              <Download size={15} />
              TSV
            </button>
            <button
              class="secondary"
              disabled={!match.length}
              onClick={() => downloadJSON(match, 'glossary.json')}
            >
              <Download size={15} />
              JSON
            </button>
          </div>
        </div>
      </section>
      {confirmDelete && (
        <Modal
          title={
            isFiltered
              ? t('删除匹配的术语', 'Delete matching terms')
              : t('清空术语库', 'Delete all terms')
          }
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <button type="button" class="secondary" onClick={() => setConfirmDelete(false)}>
                {t('取消', 'Cancel')}
              </button>
              <button type="button" class="danger-button" onClick={() => void deleteMatching()}>
                <Trash2 size={15} />
                {t('确认删除', 'Confirm delete')}
              </button>
            </>
          }
        >
          <p>
            {isFiltered
              ? t(
                  `将删除当前筛选匹配的 ${match.length} 条术语，其余 ${s.glossary.length - match.length} 条会保留。此操作不可撤销。`,
                  `This will delete ${match.length} matching term(s) and keep the other ${s.glossary.length - match.length}. This cannot be undone.`,
                )
              : t(
                  `将删除全部 ${s.glossary.length} 条术语。此操作不可撤销。`,
                  `This will delete all ${s.glossary.length} term(s). This cannot be undone.`,
                )}
          </p>
        </Modal>
      )}
    </>
  )
}
export function Library() {
  const { s, t, save, toast, error } = useSession()
  const [items, setItems] = useState<Bookmark[]>([])
  const [search, query] = useState('')
  const [review, study] = useState(-1)
  const [deck, setDeck] = useState<Bookmark[]>([])
  const [shuffled, setShuffled] = useState(false)
  const [show, reveal] = useState(false)
  const [limit, more] = useState(30)
  const [editingId, setEditingId] = useState('')
  const [editDraft, setEditDraft] = useState<{
    original: string
    translation: string
    source: Source
    target: Lang
  }>({ original: '', translation: '', source: 'auto', target: s.target })
  const [pendingImport, setPendingImport] = useState<BookmarkImportItem[]>()
  const [importMode, setImportMode] = useState<ImportMode>('merge')
  const [importing, setImporting] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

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
  async function loadBookmarksFile(file?: File) {
    if (!file) return
    try {
      if (file.size > 5e6) throw new Error('large')
      const parsed = JSON.parse(await file.text())
      const list = parseBookmarkList(parsed)
      setImportMode('merge')
      setPendingImport(list)
    } catch (e) {
      error(
        e instanceof Error && (e.message === 'large' || e.message === 'length') ? e.message : 'invalid',
      )
    }
  }
  async function confirmBookmarkImport() {
    if (!pendingImport || importing) return
    setImporting(true)
    try {
      const next = await rpc('importBookmarks', { items: pendingImport, mode: importMode })
      setItems(next)
      setPendingImport(undefined)
      toast(t('收藏已导入', 'Saved translations imported'))
    } catch (e) {
      error(e)
    } finally {
      setImporting(false)
    }
  }
  function startEdit(item: Bookmark) {
    setEditingId(item.id)
    setEditDraft({
      original: item.original,
      translation: item.translation,
      source: item.source,
      target: item.target,
    })
  }
  async function saveEdit() {
    if (!editingId) return
    try {
      const next = await rpc('editBookmark', {
        id: editingId,
        original: editDraft.original,
        translation: editDraft.translation,
        source: editDraft.source,
        target: editDraft.target,
      })
      setItems(next)
      setEditingId('')
      toast(t('收藏已更新', 'Saved translation updated'))
    } catch (e) {
      error(e)
    }
  }
  async function promoteToGlossary(item: Bookmark) {
    const from = item.original.trim()
    const to = item.translation.trim()
    if (!from || !to) return
    if (from.length > 100 || to.length > 200) {
      toast(
        t(
          '内容过长，术语原词最多 100 字、译法最多 200 字。',
          'Too long for glossary (max 100 source / 200 translation chars).',
        ),
        true,
      )
      return
    }
    try {
      await save({
        glossary: mergeGlossary(s.glossary, [{ from, to, target: item.target }]),
      })
      toast(t('已添加到术语库', 'Added to glossary'))
    } catch (e) {
      error(e)
    }
  }
  function toggleReview() {
    if (review >= 0) {
      study(-1)
      reveal(false)
      setDeck([])
    } else if (filtered.length) {
      setDeck(shuffled ? shuffleItems(filtered) : filtered.slice())
      study(0)
      reveal(false)
    }
  }
  function toggleShuffle() {
    const nextShuffled = !shuffled
    setShuffled(nextShuffled)
    if (review >= 0 && filtered.length) {
      setDeck(nextShuffled ? shuffleItems(filtered) : filtered.slice())
      study(0)
      reveal(false)
    }
  }
  const card = review >= 0 ? deck[review] : undefined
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
          <input
            hidden
            ref={fileInput}
            type="file"
            accept=".json"
            onChange={(e) => {
              void loadBookmarksFile(e.currentTarget.files?.[0])
              e.currentTarget.value = ''
            }}
          />
          <button class="secondary" onClick={() => fileInput.current?.click()}>
            <Upload size={16} />
            {t('导入', 'Import')}
          </button>
          <button
            class="secondary"
            disabled={!filtered.length}
            onClick={() => downloadJSON(filtered, 'open-translate-saved.json')}
          >
            <Download size={16} />
            JSON
          </button>
          <button class="secondary" disabled={!filtered.length} onClick={exportCSV}>
            <Download size={16} />
            CSV
          </button>
          <button class="primary" disabled={!filtered.length} onClick={toggleReview}>
            <BookOpen size={16} />
            {card ? t('结束复习', 'Finish') : t('卡片复习', 'Review')}
          </button>
        </div>
      </div>
      {card ? (
        <section class="card study">
          <div class="study-bar">
            <small>
              {review + 1} / {deck.length}
            </small>
            <button
              type="button"
              class="secondary study-shuffle"
              aria-pressed={shuffled}
              onClick={toggleShuffle}
            >
              <Shuffle size={15} />
              {t('随机顺序', 'Shuffle')}
            </button>
          </div>
          <div class="study-line">
            <h2 dir="auto">{card.original}</h2>
            {'speechSynthesis' in window && (
              <button
                type="button"
                class="icon-button"
                title={t('朗读原文', 'Read original aloud')}
                onClick={() => speakText(card.original, card.source)}
              >
                <Volume2 size={17} />
              </button>
            )}
          </div>
          {show ? (
            <div class="study-line">
              <p dir="auto">{card.translation}</p>
              {'speechSynthesis' in window && (
                <button
                  type="button"
                  class="icon-button"
                  title={t('朗读译文', 'Read translation aloud')}
                  onClick={() => speakText(card.translation, card.target)}
                >
                  <Volume2 size={17} />
                </button>
              )}
            </div>
          ) : (
            <button class="secondary" onClick={() => reveal(true)}>
              {t('显示译文', 'Reveal translation')}
            </button>
          )}
          <div class="study-nav">
            <button
              type="button"
              class="secondary"
              disabled={review <= 0}
              onClick={() => {
                study(Math.max(0, review - 1))
                reveal(false)
              }}
            >
              <ChevronLeft size={16} />
              {t('上一张', 'Previous')}
            </button>
            <button
              type="button"
              class="link"
              onClick={() => {
                if (review + 1 < deck.length) {
                  study(review + 1)
                  reveal(false)
                } else {
                  study(-1)
                  reveal(false)
                  setDeck([])
                }
              }}
            >
              {review + 1 < deck.length ? t('下一张', 'Next') : t('完成', 'Done')}
              <ChevronRight size={16} />
            </button>
          </div>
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
                <div class="actions">
                  <button
                    class="icon-button"
                    title={t('加入术语库', 'Promote to glossary')}
                    onClick={() => void promoteToGlossary(item)}
                  >
                    <BookPlus size={16} />
                  </button>
                  <button
                    class="icon-button"
                    title={t('编辑收藏', 'Edit')}
                    onClick={() => (editingId === item.id ? setEditingId('') : startEdit(item))}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    class="icon-button"
                    title={t('移除收藏', 'Remove')}
                    onClick={() => rpc('forget', item.id).then(setItems).catch(error)}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
              {editingId === item.id ? (
                <div class="saved-edit">
                  <div class="saved-langs">
                    <Language
                      value={editDraft.source}
                      auto
                      label={t('原文语言', 'Source language')}
                      change={(source) => setEditDraft({ ...editDraft, source })}
                    />
                    <ArrowRight size={15} />
                    <Language
                      value={editDraft.target}
                      label={t('目标语言', 'Target language')}
                      change={(target) => setEditDraft({ ...editDraft, target: target as Lang })}
                    />
                  </div>
                  <label class="field">
                    {t('原文', 'Original')}
                    <textarea
                      class="control"
                      rows={2}
                      value={editDraft.original}
                      onInput={(e) => setEditDraft({ ...editDraft, original: e.currentTarget.value })}
                    />
                  </label>
                  <label class="field">
                    {t('译文', 'Translation')}
                    <textarea
                      class="control"
                      rows={2}
                      value={editDraft.translation}
                      onInput={(e) => setEditDraft({ ...editDraft, translation: e.currentTarget.value })}
                    />
                  </label>
                  <div class="button-group">
                    <button type="button" class="secondary" onClick={() => setEditingId('')}>
                      <X size={15} />
                      {t('取消', 'Cancel')}
                    </button>
                    <button
                      type="button"
                      class="primary"
                      disabled={!editDraft.original.trim() || !editDraft.translation.trim()}
                      onClick={() => void saveEdit()}
                    >
                      <Check size={15} />
                      {t('保存', 'Save')}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <p dir="auto">{item.original}</p>
                  <p dir="auto">{item.translation}</p>
                  <TextActions
                    original={item.original}
                    result={item.translation}
                    source={item.source}
                    target={item.target}
                  />
                </>
              )}
            </article>
          ))}
          {filtered.length > limit && (
            <button class="secondary" onClick={() => more(limit + 30)}>
              {t('显示更多', 'Show more')}
            </button>
          )}
        </>
      )}
      {pendingImport && (
        <Modal
          title={t('导入已收藏译文', 'Import saved translations')}
          onClose={() => !importing && setPendingImport(undefined)}
          footer={
            <>
              <button
                type="button"
                class="secondary"
                disabled={importing}
                onClick={() => setPendingImport(undefined)}
              >
                {t('取消', 'Cancel')}
              </button>
              <button
                type="button"
                class="primary"
                disabled={importing}
                onClick={() => void confirmBookmarkImport()}
              >
                {t('确认导入', 'Import')}
              </button>
            </>
          }
        >
          <p>
            {t(
              `检测到 ${pendingImport.length} 条收藏记录（上限 2,000 条 / 2 MB）。`,
              `Found ${pendingImport.length} saved translation(s) (limit 2,000 items / 2 MB).`,
            )}
          </p>
          <div class="modal-section">
            <h3>{t('导入方式', 'Import mode')}</h3>
            <Tabs
              label={t('导入方式', 'Import mode')}
              value={importMode}
              items={[
                ['merge', t('合并（保留现有收藏）', 'Merge (keep existing)')],
                ['replace', t('替换全部收藏', 'Replace all')],
              ]}
              onSelect={setImportMode}
            />
          </div>
        </Modal>
      )}
    </>
  )
}
