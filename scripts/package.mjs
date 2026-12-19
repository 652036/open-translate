import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { zipSync, unzipSync, strFromU8 } from 'fflate'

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
  assert.equal(manifest.version, version)
  assert.equal(manifest.manifest_version, 3)
  assert.equal(!!manifest.browser_specific_settings, browser === 'firefox')
  for (const path of [
    'LICENSE',
    'THIRD_PARTY_NOTICES.txt',
    'app.html',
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
await writeFile(join(out, 'SHA256SUMS'), checksums.join('\n') + '\n')
