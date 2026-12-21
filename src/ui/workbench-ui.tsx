import { Check, CircleAlert, Undo2, X } from 'lucide-preact'
import type { Row } from '../documents/model'
import { validateMarkers, type UndoSnapshot } from '../documents/workbench'
import { useSession } from './common'

export function UndoBanner({
  snapshot,
  onUndo,
  onDismiss,
}: {
  snapshot: UndoSnapshot | null
  onUndo: () => void
  onDismiss: () => void
}) {
  const { t } = useSession()
  if (!snapshot) return null
  return (
    <div class="undo-banner" role="status">
      <span>{t(`已清空 ${snapshot.count} 段译文。`, `Cleared ${snapshot.count} translations.`)}</span>
      <div class="actions">
        <button type="button" class="link" onClick={onUndo}>
          <Undo2 size={14} />
          {t('撤销', 'Undo')}
        </button>
        <button
          type="button"
          class="icon-button"
          title={t('关闭提示', 'Dismiss')}
          aria-label={t('关闭提示', 'Dismiss')}
          onClick={onDismiss}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  )
}

export function MarkerEditorHints({ row, draft }: { row: Row; draft: string }) {
  const { t } = useSession()
  const check = validateMarkers(row.source, draft)
  const markers = row.markers ?? []
  if (!check.expected.length && !markers.length) return null
  const formatTokens = (ids: string[]) => ids.map((id) => `⟦${id}⟧`).join(' ')
  return (
    <div class="marker-help">
      {markers.length > 0 && (
        <div class="marker-legend" aria-label={t('格式标记说明', 'Formatting marker legend')}>
          {markers.map((literal, idx) => (
            <span class="marker-chip" key={idx}>
              <code>{`⟦${idx}⟧`}</code>
              <span class="marker-literal" title={literal}>
                {literal}
              </span>
            </span>
          ))}
        </div>
      )}
      {!draft.trim() ? (
        <small>
          {t(
            '按原顺序保留所有 ⟦数字⟧ 格式标记。',
            'Keep every ⟦number⟧ formatting marker in its original order.',
          )}
        </small>
      ) : check.valid ? (
        <small class="marker-status ok">
          <Check size={13} />
          {t('格式标记完整。', 'All formatting markers match.')}
        </small>
      ) : (
        <small class="marker-status mismatch" role="status">
          <CircleAlert size={13} />
          {check.missing.length > 0
            ? t('缺少格式标记：', 'Missing markers: ') + formatTokens(check.missing)
            : check.extra.length > 0
              ? t('多出或无效的格式标记：', 'Unexpected markers: ') + formatTokens(check.extra)
              : t('格式标记顺序与原文不一致。', 'Marker order does not match the source.')}
        </small>
      )}
    </div>
  )
}
