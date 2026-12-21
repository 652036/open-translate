import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import test from 'node:test'
import { fileUI } from './e2e/file-ui.mjs'

test('reopen styled Word, Excel and PowerPoint exports with external readers', async (t) => {
  const run = (arg) => execFileSync('python3', ['tests/office-roundtrip.py', arg], { stdio: 'inherit' })
  run('generate')
  const { app, choose, start, download, close, calls } = await fileUI(t)
  for (const ext of ['docx', 'pptx', 'xlsx', 'epub']) {
    const file = 'notes.' + ext
    await choose(file, await readFile('test-results/office/' + file))
    const previewBefore = await app.locator('.extracted').innerText()
    assert.ok(
      !previewBefore.includes('⟦'),
      'raw markers leaked in preview for ' + ext + ': ' + previewBefore,
    )
    await start()
    const previewAfter = await app.locator('.extracted').innerText()
    assert.ok(
      !previewAfter.includes('⟦'),
      'raw markers leaked in translation preview for ' + ext + ': ' + previewAfter,
    )
    for (const i of [0, 1]) {
      await app.locator('.doc-nav .tabs button').nth(i).click()
      const out = await download()
      await writeFile('test-results/office/' + out.name, out.buffer)
    }
    await close()
  }
  assert.ok(!calls.some(({ text }) => text.includes('2*B2')))
  assert.ok(!calls.some(({ text }) => text.includes('build()')))
  run('verify')
})
