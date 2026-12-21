import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const dir = 'third_party/immersive-translate/'
export const siteFiles = [
  dir + 'LICENSE',
  dir + 'sites.json',
  'third_party/brands/NOTICES.txt',
  'third_party/vosk/LICENSE',
]
export const siteNotices = [
  'Site profiles adapted by Open Translate from Immersive Translate 0.0.41 (MPL-2.0).',
  'https://github.com/immersive-translate/old-immersive-translate/blob/6df13da22664bea2f51efe5db64c63aca59c4e79/src/lib/specialRules.js',
  'Changes include domain and path matching, selector normalization and removal of author selectors.',
  await readFile(siteFiles[0], 'utf8'),
  'Modified source (third_party/immersive-translate/sites.json, MPL-2.0)',
  await readFile(siteFiles[1], 'utf8'),
  await readFile(siteFiles[2], 'utf8'),
  'Speech engine adapted from vosk-browser 0.0.8 (Ciaran O’Reilly) and Vosk API (Alpha Cephei), Apache-2.0.',
  'https://github.com/ccoreilly/vosk-browser · https://github.com/alphacep/vosk-api',
  'Open Translate uses a static function wrapper and a dedicated, local-only model loader and worker.',
  'Optional vosk-model-small-en-us-0.15 (Alpha Cephei), Apache-2.0. https://alphacephei.com/vosk/models',
  await readFile(siteFiles[3], 'utf8'),
].join('\n\n')
// Include the readable source verbatim in the single-file userscript footer.
assert.ok(!siteNotices.includes('*/'))
