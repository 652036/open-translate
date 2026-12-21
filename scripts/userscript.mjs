import { build } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { Resvg } from '@resvg/resvg-js'
import { engines } from '../src/shared/catalog.ts'
import { siteNotices } from './site-notices.mjs'
import { speechWorkerGzip, speechWorkerSha256, audioWorklet } from './speech-worker.mjs'

const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const repo = 'https://github.com/652036/open-translate'
const rawBase = 'https://raw.githubusercontent.com/652036/open-translate/refs/heads/main/'
const workerFile = 'userscript/open-translate-speech-worker.js.gz'
const scriptInfo = {
  name: 'Open Translate · Bilingual web translation',
  namespace: repo,
  version,
  metaURL: repo + '/raw/refs/heads/main/userscript/open-translate.meta.js',
  downloadURL: repo + '/raw/refs/heads/main/userscript/open-translate.user.js',
}
const speechAsset = {
  url: rawBase + workerFile,
  size: speechWorkerGzip.byteLength,
  sha256: speechWorkerSha256,
}
const domains = [
  ...new Set(
    Object.values(engines)
      .filter((e) => e.url)
      .map((e) => new URL(e.url).hostname)
      .concat(['127.0.0.1', 'github.com', 'raw.githubusercontent.com']),
  ),
].sort()
const icon = new Resvg(await readFile('public/icons/mark.svg'), { fitTo: { mode: 'width', value: 48 } })
  .render()
  .asPng()
  .toString('base64')
const header = [
  '// ==UserScript==',
  '// @name         ' + scriptInfo.name,
  '// @name:zh-CN   Open Translate · 开译双语翻译',
  '// @name:zh-TW   Open Translate · 開譯雙語翻譯',
  '// @namespace    ' + repo,
  '// @version      ' + version,
  '// @description  Click to translate the page and available video captions, click again to restore. Text goes to the selected service (Google by default).',
  '// @description:zh-CN  点击侧边悬浮球翻译网页与可读取的视频字幕，再点还原。文字发往所选服务，默认 Google，可选微软翻译。',
  '// @author       Open Translate contributors',
  '// @license      MIT AND ISC AND MPL-2.0 AND Apache-2.0 AND CC0-1.0',
  '// @homepageURL  ' + repo,
  '// @supportURL   ' + repo + '/issues',
  '// @icon         data:image/png;base64,' + icon,
  '// @match        http://*/*',
  '// @match        https://*/*',
  '// @run-at       document-idle',
  '// @noframes',
  '// @sandbox      DOM',
  '// @inject-into  content',
  '// @updateURL    ' + scriptInfo.metaURL,
  '// @downloadURL  ' + scriptInfo.downloadURL,
  ...[
    'GM_getValue',
    'GM_setValue',
    'GM_listValues',
    'GM_saveTab',
    'GM_getTabs',
    'GM_deleteValue',
    'GM_addValueChangeListener',
    'GM_registerMenuCommand',
    'GM_xmlhttpRequest',
  ].map((api) => '// @grant        ' + api),
  ...domains.map((d) => '// @connect      ' + d),
  '// ==/UserScript==',
].join('\n')
const notices = []
for (const file of [
  'LICENSE',
  'node_modules/preact/LICENSE',
  'node_modules/lucide-preact/LICENSE',
  'node_modules/fflate/LICENSE',
]) {
  const license = await readFile(file, 'utf8')
  notices.push(file + '\n' + license.replaceAll('*/', '* /'))
}
notices.push(siteNotices)
const result = await build({
  entryPoints: ['src/userscript/index.tsx'],
  write: false,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome120', 'firefox121'],
  loader: { '.css': 'text' },
  minifySyntax: true,
  legalComments: 'eof',
  charset: 'utf8',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  metafile: true,
  define: {
    __OT_SPEECH__: '""',
    __OT_SPEECH_WORKER__: JSON.stringify(speechAsset),
    __OT_AUDIO_WORKLET__: JSON.stringify(audioWorklet),
    __OT_SCRIPT__: 'true',
    __OT_VERSION__: JSON.stringify(version),
    __OT_UPDATE__: JSON.stringify(scriptInfo),
    chrome: 'undefined',
  },
  banner: {
    js:
      header + '\n\n// Built from src/userscript/index.tsx. Run npm run build:userscript to reproduce.',
  },
  footer: { js: '/*\n' + notices.join('\n\n') + '\n*/' },
})
assert.equal(result.outputFiles.length, 1)
const code = result.outputFiles[0].text
assert.ok(code.startsWith(header))
assert.doesNotMatch(code, /@connect\s+\*|@require\s+https?:|\/\/\s*@grant\s+unsafeWindow/)
assert.ok(!Object.keys(result.metafile.inputs).some((p) => /tesseract|pdfjs-dist|pdf-lib/.test(p)))
assert.ok(Buffer.byteLength(code) < 750000, 'Userscript exceeds 750,000-byte size budget')
const dest = 'userscript/open-translate.user.js'
const meta = 'userscript/open-translate.meta.js'
if (process.argv.includes('--check')) {
  assert.equal(await readFile(meta, 'utf8'), header + '\n', 'Rebuild the userscript metadata')
  assert.ok((await readFile(dest, 'utf8')) === code, 'Rebuild userscript with npm run build:userscript')
  assert.equal(
    Buffer.compare(await readFile(workerFile), speechWorkerGzip),
    0,
    'Rebuild userscript speech worker with npm run build:userscript',
  )
} else {
  await mkdir('userscript', { recursive: true })
  await writeFile(dest, code)
  await writeFile(meta, header + '\n')
  await writeFile(workerFile, speechWorkerGzip)
}
console.log(
  dest,
  version,
  Buffer.byteLength(code),
  'bytes;',
  workerFile,
  speechWorkerGzip.byteLength,
  'bytes;',
  domains.length,
  'explicit hosts',
)
