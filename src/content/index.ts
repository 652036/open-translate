import { mountPage } from './page'
import type { PageMessage } from '../shared/messages'

void mountPage()
  .then((action) => {
    if (!action) return
    chrome.runtime.onMessage.addListener((msg: PageMessage, sender, reply) => {
      if (sender.id !== chrome.runtime.id || !msg.action) return
      action(msg.action, msg.approved).then(reply, () => reply(undefined))
      return true
    })
  })
  .catch(() => {})
