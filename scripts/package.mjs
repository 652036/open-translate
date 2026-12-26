import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { zipSync, unzipSync, strFromU8 } from 'fflate'
import { siteFiles, siteNotices } from './site-notices.mjs'

const { name, version } = JSON.parse(await readFile('package.json', 'utf8'))
const out = 'artifacts'
await mkdir(out, { recursive: true })
const checksums = []
async function collect(dir, files, prefix = '') {
  const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )
  for (const entry of entries) {
    const disk = join(dir, entry.name)
    const path = prefix + entry.name
    assert(
      !entry.name.startsWith('.') && !entry.isSymbolicLink() && !path.endsWith('.map'),
      'Unexpected file ' + disk,
    )
    if (entry.isDirectory()) await collect(disk, files, path + '/')
    else if (entry.isFile()) files[path] = new Uint8Array(await readFile(disk))
    else throw new Error('Unexpected entry ' + disk)
  }
}
for (const browser of ['chromium', 'firefox']) {
  const files = Object.create(null)
  await collect(join('dist', browser), files)
  const filename = `${name}-${version}-${browser}.zip`
  const target = join(out, filename)
  // A fixed local date avoids per-file build timestamps and timezone differences.
  const bytes = zipSync(files, { level: 6, mtime: new Date(2020, 0, 1) })
  await writeFile(target, bytes)
  const archive = await readFile(target)
  const contents = unzipSync(archive)
  assert.deepEqual(Object.keys(contents), Object.keys(files))
  for (const path of Object.keys(files)) assert.deepEqual(contents[path], files[path], path)
  const manifest = JSON.parse(strFromU8(contents['manifest.json']))
  assert.ok(strFromU8(contents['THIRD_PARTY_NOTICES.txt']).includes(siteNotices))
  assert.ok(!Object.keys(contents).some((path) => path.endsWith('.zip')))
  assert.equal(manifest.version, version)
  assert.equal(manifest.manifest_version, 3)
  assert.equal(!!manifest.browser_specific_settings, browser === 'firefox')
  assert.equal(manifest.action.default_popup, 'popup.html')
  assert.equal(manifest.options_ui?.open_in_tab, true)
  assert.ok(manifest.commands?.sidePanel, 'Missing sidePanel command')
  if (browser === 'chromium') {
    assert.equal(manifest.side_panel?.default_path, 'app.html#text')
    assert.ok(manifest.permissions.includes('sidePanel'), 'Missing sidePanel permission')
    assert.equal(manifest.sidebar_action, undefined)
  } else {
    assert.equal(manifest.sidebar_action?.default_panel, 'app.html#text')
    assert.ok(manifest.sidebar_action?.default_title)
    assert.ok(manifest.sidebar_action?.default_icon)
    assert.equal(manifest.side_panel, undefined)
    assert.ok(!manifest.permissions.includes('sidePanel'), 'Firefox must not declare sidePanel')
  }
  const panelFile = (
    browser === 'chromium' ? manifest.side_panel.default_path : manifest.sidebar_action.default_panel
  ).split('#')[0]
  assert.ok(contents['content.js'].length < 650000, 'The optional speech engine must load on demand')
  for (const path of [
    'speech-worker.js',
    'LICENSE',
    'THIRD_PARTY_NOTICES.txt',
    'app.html',
    panelFile,
    'app.js',
    'popup.js',
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...(manifest.background.scripts ?? [manifest.background.service_worker]),
    ...manifest.content_scripts.flatMap((s) => [...s.js, ...s.css]),
    'pdf/pdf.min.mjs',
    'pdf/pdf.worker.min.mjs',
    'ocr/worker.min.js',
    'ocr/eng.traineddata.gz',
    'ocr/chi_sim.traineddata.gz',
  ])
    assert.ok(contents[path]?.length, 'Missing file ' + path)
  const hash = createHash('sha256').update(archive).digest('hex')
  checksums.push(hash + '  ' + filename)
  console.log(
    `${target}  ${Object.keys(files).length} files  ${(archive.length / 1048576).toFixed(2)} MiB`,
  )
}
const scriptName = name + '-' + version + '.user.js'
const script = await readFile('userscript/open-translate.user.js')
assert.ok(script.toString().startsWith('// ==UserScript==\n'))
assert.equal(script.toString().match(/@version\s+(\S+)/)?.[1], version)
assert.ok(script.toString().includes(siteNotices))
await writeFile(join(out, scriptName), script)
assert.deepEqual(await readFile(join(out, scriptName)), script)
checksums.push(createHash('sha256').update(script).digest('hex') + '  ' + scriptName)
console.log(join(out, scriptName), script.length, 'bytes')
// Keep a ZIP fallback for clients that block direct JS downloads.
const archiveName = name + '-' + version + '-userscript.zip'
const files = {
  'open-translate.user.js': new Uint8Array(script),
  'README.md': new Uint8Array(await readFile('userscript/README.md')),
  LICENSE: new Uint8Array(await readFile('LICENSE')),
}
for (const path of siteFiles) files[path] = new Uint8Array(await readFile(path))
const zip = zipSync(files, { level: 6, mtime: new Date(2020, 0, 1) })
await writeFile(join(out, archiveName), zip)
const unpackedScript = unzipSync(await readFile(join(out, archiveName)))
assert.deepEqual(Object.keys(unpackedScript), Object.keys(files))
for (const path of Object.keys(files)) assert.deepEqual(unpackedScript[path], files[path], path)
checksums.push(createHash('sha256').update(zip).digest('hex') + '  ' + archiveName)
console.log(join(out, archiveName), zip.length, 'bytes')
await writeFile(join(out, 'SHA256SUMS'), checksums.join('\n') + '\n')
