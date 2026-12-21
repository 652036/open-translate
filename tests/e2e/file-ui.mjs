import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { setup } from './harness.mjs'

export async function fileUI(t) {
  const harness = await setup(t)
  const { app, goto } = harness
  await goto('documents')
  const choose = async (name, buffer) => {
    await app
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name,
        buffer,
        mimeType: name.endsWith('.png') ? 'image/png' : 'application/octet-stream',
      })
    const target = app.locator('.doc-work,.warning[role=alert]').first()
    await target.waitFor({ timeout: 26000 })
    assert.equal(
      await app.locator('[role=alert]').count(),
      0,
      'loading ' + name + ': ' + (await target.innerText()),
    )
  }
  const download = async () => {
    const [out] = await Promise.all([
      app.waitForEvent('download'),
      app.locator('.doc-export .primary').click(),
    ])
    return { buffer: await readFile(await out.path()), name: out.suggestedFilename() }
  }
  const start = async () => {
    await app.locator('.doc-run .primary').click()
    await app.locator('.doc-row .translated').first().waitFor()
    await app.waitForFunction(() => !document.querySelector('.doc-export .primary')?.disabled)
  }
  const close = async () => {
    const accept = (dialog) => dialog.accept()
    app.on('dialog', accept)
    try {
      await app.getByTitle('关闭文件').click()
    } finally {
      app.off('dialog', accept)
    }
  }
  return { ...harness, choose, start, download, close }
}
