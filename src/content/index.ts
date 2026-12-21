import { isDormantFrame, mountPage } from './page'
import type { PageMessage } from '../shared/messages'

function boot() {
  void mountPage()
    .then((action) => {
      if (!action) return
      chrome.runtime.onMessage.addListener((msg: PageMessage, sender, reply) => {
        if (sender.id !== chrome.runtime.id || !msg?.action) return
        action(msg.action, {
          refresh: msg.approved,
          enable: msg.enable,
          broadcast: msg.broadcast,
          consentOnly: msg.consentOnly,
        }).then(reply, () => reply(undefined))
        return true
      })
    })
    .catch(() => {})
}

if (isDormantFrame()) {
  const wake = () => {
    if (isDormantFrame()) return
    window.removeEventListener('resize', wake)
    boot()
  }
  window.addEventListener('resize', wake, { passive: true })
} else {
  boot()
}
