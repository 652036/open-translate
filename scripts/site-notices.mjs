import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const dir = 'third_party/immersive-translate/'
export const siteFiles = [dir + 'LICENSE', dir + 'sites.json']
export const siteNotices = [
  'Site profiles adapted by Open Translate from Immersive Translate 0.0.41 (MPL-2.0).',
  'https://github.com/immersive-translate/old-immersive-translate/blob/6df13da22664bea2f51efe5db64c63aca59c4e79/src/lib/specialRules.js',
  'Changes include domain and path matching, selector normalization and removal of author selectors.',
  await readFile(siteFiles[0], 'utf8'),
  'Modified source (third_party/immersive-translate/sites.json, MPL-2.0)',
  await readFile(siteFiles[1], 'utf8'),
].join('\n\n')
// Include the readable source verbatim in the single-file userscript footer.
assert.ok(!siteNotices.includes('*/'))
