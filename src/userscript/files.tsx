import { useEffect, useRef, useState } from 'preact/hooks'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Languages,
  Pencil,
  RefreshCw,
  RotateCcw,
  Square,
  Upload,
  X,
} from 'lucide-preact'
import { bookDocument, type ArchiveKind } from '../documents/books'
import { decode, plainDocument } from '../documents/plain'
import {
  asText,
  displayRow,
  htmlExport,
  MAX_BYTES,
  type DocumentModel,
  type Mode,
  toBlob,
} from '../documents/model'
import { useDocumentWorkbench } from '../documents/workbench'
import { engine } from '../shared/catalog'
import { Pair, Tabs, download, useSession } from '../ui/common'
import { MarkerEditorHints, UndoBanner } from '../ui/workbench-ui'

const archives = ['epub', 'xlsx', 'pptx', 'docx']
const types = [...archives, 'txt', 'md', 'markdown', 'srt', 'vtt', 'ass', 'ssa', 'lrc']

export function Files() {
  const { config, s, save, reload, toast, error, t } = useSession()
  const [doc, setDoc] = useState<DocumentModel>()
  const [name, setName] = useState('')
  const [mode, display] = useState<Mode>('dual')
  const [exportAs, selectExport] = useState<'original' | 'txt' | 'html'>('original')
  const [jump, setJump] = useState('')
  const [highlighted, setHighlighted] = useState<number>()
  const picker = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const wb = useDocumentWorkbench({
    model: doc,
    s,
    approved: config.approved,
    pageSize: 8,
    reload,
    onSavePair: (source, target) => void save({ source, target }).catch(error),
    onComplete: () => toast(t('翻译完成，可以导出了。', 'Translation complete. Ready to export.')),
    onError: error,
  })
  const { rows, visible, pages, page, go, values, errors, done, busy } = wb
  const ext = name.includes('.') ? name.split('.').at(-1)!.toLowerCase() : 'txt'

  useEffect(() => {
    if (highlighted === undefined) return
    const target = listRef.current?.querySelector(`[data-row-index="${highlighted}"]`)
    if (target && 'scrollIntoView' in target) target.scrollIntoView({ block: 'nearest' })
  }, [highlighted, page])

  async function load(file?: File) {
    if (!file) return
    if (doc && done > 0 && !wb.confirmClose()) return
    try {
      const nextExt = file.name.split('.').at(-1)!.toLowerCase()
      if (!types.includes(nextExt) || !file.size) throw new Error('invalid')
      if (file.size > MAX_BYTES) throw new Error('large')
      const bytes = new Uint8Array(await file.arrayBuffer())
      const model = archives.includes(nextExt)
        ? bookDocument(bytes, nextExt as ArchiveKind)
        : plainDocument(decode(bytes), nextExt)
      setDoc(model)
      setName(file.name)
      selectExport('original')
      setJump('')
      setHighlighted(undefined)
    } catch (err) {
      error(err)
    }
  }

  function close() {
    if (!wb.confirmClose()) return
    setDoc(undefined)
    setName('')
    setJump('')
    setHighlighted(undefined)
  }

  function handleJump(e: Event) {
    e.preventDefault()
    const num = Number(jump)
    if (!Number.isFinite(num) || num < 1) return
    const index = wb.jumpToSegment(num)
    if (index !== undefined) setHighlighted(index)
  }

  function exportFile() {
    if (!doc || busy) return
    if (!wb.validateExport()) return
    try {
      const result =
        exportAs === 'html'
          ? htmlExport(name, rows, values, mode, s.target)
          : exportAs === 'txt'
            ? asText(rows, values, mode)
            : doc.serialize(values, mode, s.target)
      download(
        toBlob(result),
        name.replace(/\.[^.]+$/, '') +
          '.' +
          (mode === 'dual' ? 'bilingual' : s.target) +
          '.' +
          result.extension,
      )
    } catch (err) {
      error(err)
    }
  }

  return (
    <div class="ot-files">
      <div class="page-heading">
        <div>
          <h1>{t('文件翻译', 'Files')}</h1>
          <p>
            {t(
              '本机解析，点击翻译后发送文字。关闭面板前请先导出。',
              'Parsed locally. Translate to send text. Export before closing.',
            )}
          </p>
        </div>
      </div>
      <section class="card stack">
        <input
          hidden
          type="file"
          ref={picker}
          accept={types.map((e) => '.' + e).join(',')}
          onChange={(e) => {
            void load(e.currentTarget.files?.[0])
            e.currentTarget.value = ''
          }}
        />
        <button class="secondary" disabled={busy} onClick={() => picker.current?.click()}>
          <Upload size={16} />
          {t('选择文件', 'Choose file')}
        </button>
        <small>DOCX · PPTX · XLSX · EPUB · TXT · MD · SRT · VTT · ASS · SSA · LRC</small>
        <Pair
          disabled={busy}
          source={s.source}
          target={s.target}
          onChange={(source, target) => wb.changePair(source, target)}
        />
        {doc && (
          <>
            <div class="row ot-file-head">
              <strong title={name}>{name}</strong>
              <button
                type="button"
                class="icon-button"
                title={t('关闭文件', 'Close file')}
                aria-label={t('关闭文件', 'Close file')}
                disabled={busy}
                onClick={close}
              >
                <X size={16} />
              </button>
            </div>
            <div class="button-group">
              {wb.translating ? (
                <button type="button" class="secondary" onClick={wb.stop}>
                  <Square size={14} />
                  {t('停止', 'Stop')}
                </button>
              ) : (
                <>
                  {done < rows.length && (
                    <button type="button" class="primary" disabled={busy} onClick={() => wb.start()}>
                      <Languages size={16} />
                      {done ? t('继续翻译', 'Resume') : t('翻译', 'Translate')}
                    </button>
                  )}
                  {wb.failedCount > 0 && (
                    <button
                      type="button"
                      class="secondary"
                      disabled={busy}
                      onClick={() => wb.retryFailed()}
                    >
                      <RefreshCw size={14} />
                      {t('重试失败项', 'Retry failed')} ({wb.failedCount})
                    </button>
                  )}
                  {done > 0 && (
                    <button
                      type="button"
                      class="secondary"
                      disabled={busy}
                      onClick={() => wb.clearAll()}
                    >
                      <RotateCcw size={14} />
                      {t('清空译文', 'Clear translations')}
                    </button>
                  )}
                </>
              )}
            </div>
            <UndoBanner snapshot={wb.undoSnapshot} onUndo={wb.undo} onDismiss={wb.dismissUndo} />
            <div class="ot-progress">
              <div class="row">
                <small>{engine(s.provider).name}</small>
                <small>
                  {done} / {rows.length} {t('段', 'segments')}
                </small>
              </div>
              <progress max={rows.length} value={done} />
            </div>
            {wb.failure && (
              <div role="alert" class="warning">
                {wb.failure}
              </div>
            )}
            <Tabs
              label={t('导出模式', 'Export mode')}
              value={mode}
              items={[
                ['dual', t('双语对照', 'Bilingual')],
                ['only', t('仅译文', 'Translation only')],
              ]}
              onSelect={display}
            />
            <div class="row ot-pager">
              <div class="actions">
                <button
                  type="button"
                  class="icon-button"
                  title={t('上一页', 'Previous')}
                  aria-label={t('上一页', 'Previous')}
                  disabled={page === 1 || wb.editing !== undefined}
                  onClick={() => go(page - 1)}
                >
                  <ChevronLeft size={16} />
                </button>
                <span class="ot-page-label">
                  {page} / {pages}
                </span>
                <button
                  type="button"
                  class="icon-button"
                  title={t('下一页', 'Next')}
                  aria-label={t('下一页', 'Next')}
                  disabled={page === pages || wb.editing !== undefined}
                  onClick={() => go(page + 1)}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
              <form class="ot-jump" onSubmit={handleJump}>
                <input
                  type="number"
                  min={1}
                  max={rows.length}
                  inputMode="numeric"
                  class="control"
                  aria-label={t('跳转到段落', 'Jump to segment')}
                  placeholder={`1-${rows.length}`}
                  value={jump}
                  disabled={wb.editing !== undefined}
                  onInput={(e) => setJump(e.currentTarget.value)}
                />
                <button
                  type="submit"
                  class="secondary"
                  disabled={wb.editing !== undefined || !jump.trim()}
                >
                  {t('跳转', 'Go')}
                </button>
              </form>
            </div>
            <div class="ot-segments" ref={listRef}>
              {visible.map(({ r, i }) => (
                <div
                  key={i}
                  data-row-index={i}
                  class={'ot-segment' + (highlighted === i ? ' highlighted' : '')}
                >
                  <div class="row ot-segment-head">
                    <small class="ot-segment-meta">
                      #{i + 1}
                      {r.label && (
                        <span class="ot-timecode" dir="ltr">
                          {r.label}
                        </span>
                      )}
                      {errors[i] && <span class="ot-error-badge">{t('失败', 'Error')}</span>}
                    </small>
                    <div class="actions">
                      {wb.editing !== i && (
                        <>
                          <button
                            type="button"
                            class="icon-button"
                            title={
                              errors[i] && !values[i]
                                ? t('重试此段', 'Retry segment')
                                : t('重译此段', 'Re-translate segment')
                            }
                            aria-label={
                              errors[i] && !values[i]
                                ? t('重试此段', 'Retry segment')
                                : t('重译此段', 'Re-translate segment')
                            }
                            disabled={busy}
                            onClick={() => wb.retranslateRow(i)}
                          >
                            <RefreshCw size={14} />
                          </button>
                          <button
                            type="button"
                            class="icon-button"
                            title={t('清空此段译文', 'Clear segment')}
                            aria-label={t('清空此段译文', 'Clear segment')}
                            disabled={busy || (!values[i] && !errors[i])}
                            onClick={() => wb.clearRow(i)}
                          >
                            <RotateCcw size={14} />
                          </button>
                          <button
                            type="button"
                            class="icon-button"
                            title={t('校对译文', 'Edit translation')}
                            aria-label={t('校对译文', 'Edit translation')}
                            disabled={busy}
                            onClick={() => wb.beginEdit(i)}
                          >
                            <Pencil size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {(mode === 'dual' || !values[i] || wb.editing === i) && (
                    <p dir="auto">{displayRow(r, r.source)}</p>
                  )}
                  {wb.editing === i ? (
                    <div class="ot-edit">
                      <textarea
                        autoFocus
                        dir="auto"
                        class="control"
                        rows={Math.min(6, Math.max(2, Math.ceil(wb.draft.length / 36)))}
                        maxLength={50000}
                        aria-label={t('校对译文', 'Edit translation')}
                        value={wb.draft}
                        onInput={(e) => wb.setDraft(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') wb.cancelEdit()
                          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault()
                            wb.saveEdit(i)
                          }
                        }}
                      />
                      <MarkerEditorHints row={r} draft={wb.draft} />
                      <div class="button-group">
                        <button type="button" class="secondary" onClick={wb.cancelEdit}>
                          {t('取消', 'Cancel')}
                        </button>
                        <button
                          type="button"
                          class="primary"
                          disabled={!wb.draft.trim()}
                          onClick={() => wb.saveEdit(i)}
                        >
                          <Check size={14} />
                          {t('保存校对', 'Apply edit')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {values[i] && (
                        <p dir="auto" lang={s.target} class="translated">
                          {displayRow(r, values[i])}
                        </p>
                      )}
                      {errors[i] && <small class="warning">{errors[i]}</small>}
                    </>
                  )}
                </div>
              ))}
            </div>
            <div class="row ot-export">
              <select
                class="control"
                aria-label={t('导出格式', 'Export format')}
                value={exportAs}
                disabled={busy}
                onChange={(e) => selectExport(e.currentTarget.value as 'original' | 'txt' | 'html')}
              >
                <option value="original">{ext.toUpperCase()}</option>
                {ext !== 'txt' && <option value="txt">TXT</option>}
                <option value="html">HTML</option>
              </select>
              <button type="button" class="primary" disabled={!done || busy} onClick={exportFile}>
                <Download size={16} />
                {t('导出', 'Export')}
              </button>
            </div>
          </>
        )}
        {!doc && (
          <p class="ot-note">
            {t(
              'PDF 和图片 OCR 请使用浏览器扩展版。',
              'Use the browser extension for PDF and image OCR.',
            )}
          </p>
        )}
      </section>
    </div>
  )
}
