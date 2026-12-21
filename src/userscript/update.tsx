import { Download, RefreshCw } from 'lucide-preact'
import { useSession } from '../ui/common'
import { createScriptUpdater } from './updates.js'

export const updates = createScriptUpdater({ ...__OT_UPDATE__, key: 'ot.scriptUpdate.v1' })

export function UpdateAction() {
  const { t } = useSession()
  const { available } = updates.state()
  if (!available) return null
  return (
    <button
      class="link ot-install"
      onClick={(event) => {
        if (event.isTrusted) window.open(updates.downloadURL, '_blank', 'noopener,noreferrer')
      }}
    >
      <Download size={16} />
      {t('安装更新', 'Install update')} · {available}
    </button>
  )
}

export function UpdateStatus() {
  const { t } = useSession()
  const { version, status, available } = updates.state()
  const messages = {
    idle: '',
    checking: t('正在检查…', 'Checking…'),
    checked: available ? '' : t('已是最新版本', 'Up to date'),
    offline: t('当前离线', 'Offline'),
    error: t(
      '检查失败，请确认油猴能连接 GitHub。',
      'Update check failed. Make sure the script manager can reach GitHub.',
    ),
  }
  return (
    <div class="ot-update">
      <button
        disabled={status === 'checking'}
        onClick={(event) => {
          if (event.isTrusted) void updates.check()
        }}
      >
        <RefreshCw size={17} />
        <span>{t('检查脚本更新', 'Check for script updates')}</span>
        <kbd>{version}</kbd>
      </button>
      <div class="ot-note" role="status">
        {t('每 12 小时自动检查', 'Auto-check every 12 hours')}
        {messages[status] && ' · ' + messages[status]}
      </div>
      <UpdateAction />
    </div>
  )
}
