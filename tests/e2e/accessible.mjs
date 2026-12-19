import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

// Both installations keep their UI in a closed shadow root. Use the browser's
// accessibility tree and trusted mouse clicks, without opening the root.
export async function accessible(page) {
  const session = await page.context().newCDPSession(page)
  async function waitFor(role, label, timeout = 10000) {
    const until = Date.now() + timeout
    let nodes
    do {
      nodes = (await session.send('Accessibility.getFullAXTree')).nodes
      const node = nodes.find((n) => n.role.value === role && label.test(n.name?.value ?? ''))
      if (node) return node
      await delay(100)
    } while (Date.now() < until)
    assert.fail(
      'Missing accessible ' +
        role +
        ' ' +
        label +
        ' on fixture: ' +
        nodes
          .map((n) => n.name?.value)
          .filter(Boolean)
          .join(' / '),
    )
  }
  async function click(role, label) {
    const node = await waitFor(role, label)
    const id = { backendNodeId: node.backendDOMNodeId }
    await session.send('DOM.scrollIntoViewIfNeeded', id)
    const quad = (await session.send('DOM.getBoxModel', id)).model.content
    await page.mouse.click((quad[0] + quad[4]) / 2, (quad[1] + quad[5]) / 2)
  }
  return { waitFor, click }
}
