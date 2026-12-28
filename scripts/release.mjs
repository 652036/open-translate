import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { strFromU8 } from 'fflate'

export const DETERMINISTIC_ZIP_MTIME = new Date(2020, 0, 1)
export const APP_ENTRY_MAX_BYTES = 120000

export function packagedArtifactNames(name, version) {
  const prefix = `${name}-${version}`
  return [
    `${prefix}-chromium.zip`,
    `${prefix}-firefox.zip`,
    `${prefix}.user.js`,
    `${prefix}-userscript.zip`,
  ]
}

export function releaseArtifactNames(name, version) {
  const prefix = `${name}-${version}`
  return [...packagedArtifactNames(name, version), `${prefix}-source.zip`]
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function requiredOcrDataFiles(pkg) {
  const files = Object.keys(pkg.dependencies ?? {})
    .filter((dep) => dep.startsWith('@tesseract.js-data/'))
    .sort()
    .map((dep) => `ocr/${dep.split('/')[1]}.traineddata.gz`)
  assert.ok(files.length > 0, 'Expected at least one @tesseract.js-data/* dependency in package.json')
  return files
}

export function assertNoInlineSourcemap(filePath, bytes) {
  if (!/\.(?:m?js)$/.test(filePath)) return
  const text = typeof bytes === 'string' ? bytes : strFromU8(bytes)
  assert.ok(
    !/sourceMappingURL\s*=\s*data:/i.test(text),
    `Inline sourcemap found in ${filePath}; run npm run build without --watch before packaging`,
  )
}

export async function collectDirectory(dir, files = Object.create(null), prefix = '') {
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
    if (entry.isDirectory()) await collectDirectory(disk, files, path + '/')
    else if (entry.isFile()) {
      const bytes = new Uint8Array(await readFile(disk))
      assertNoInlineSourcemap(path, bytes)
      files[path] = bytes
    } else throw new Error('Unexpected entry ' + disk)
  }
  return files
}

function collectReferencedChunks(contents) {
  const referenced = new Set()
  const entryPattern = /(?:from\s*|import\s*\(?\s*)["']\.\/(chunks\/[^"']+\.js)["']/g
  for (const entry of ['app.js', 'popup.js']) {
    const bytes = contents[entry]
    if (!bytes) continue
    const text = strFromU8(bytes)
    for (const match of text.matchAll(entryPattern)) referenced.add(match[1])
  }
  const chunkPattern = /(?:from\s*|import\s*\(?\s*)["']\.\/([^"'/]+\.js)["']/g
  for (const [path, bytes] of Object.entries(contents)) {
    if (!path.startsWith('chunks/') || !path.endsWith('.js')) continue
    const text = strFromU8(bytes)
    for (const match of text.matchAll(chunkPattern)) referenced.add(`chunks/${match[1]}`)
  }
  return [...referenced].sort()
}

export function validateExtensionBundle({ browser, contents, version, pkg, siteNotices }) {
  const paths = Object.keys(contents)
  assert.ok(!paths.some((path) => path.endsWith('.zip')), 'Unexpected nested zip in bundle')
  for (const [path, bytes] of Object.entries(contents)) {
    assertNoInlineSourcemap(path, bytes)
  }
  assert.ok(contents['manifest.json']?.length, 'Missing file manifest.json')
  const manifest = JSON.parse(strFromU8(contents['manifest.json']))
  assert.ok(contents['THIRD_PARTY_NOTICES.txt']?.length, 'Missing file THIRD_PARTY_NOTICES.txt')
  assert.ok(strFromU8(contents['THIRD_PARTY_NOTICES.txt']).includes(siteNotices))
  assert.equal(manifest.version, version)
  assert.equal(manifest.manifest_version, 3)
  assert.equal(!!manifest.browser_specific_settings, browser === 'firefox')
  assert.ok(contents['content.js']?.length, 'Missing file content.js')
  assert.ok(contents['content.js'].length < 650000, 'The optional speech engine must load on demand')
  assert.ok(contents['app.js']?.length, 'Missing file app.js')
  assert.ok(
    contents['app.js'].length < APP_ENTRY_MAX_BYTES,
    'Workspace views and document parsers must load on demand',
  )

  const requiredFiles = [
    'speech-worker.js',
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
    'ocr/tesseract-core-simd-lstm.wasm.js',
    ...requiredOcrDataFiles(pkg),
  ]
  for (const path of requiredFiles) {
    assert.ok(contents[path]?.length, 'Missing file ' + path)
  }

  assert.ok(
    !strFromU8(contents['popup.js']).includes('./chunks/'),
    'The popup must not eagerly import shared workspace chunks',
  )

  const chunkFiles = paths.filter(
    (path) => path.startsWith('chunks/') && path.endsWith('.js') && contents[path]?.length > 0,
  )
  assert.ok(chunkFiles.length > 0, 'Missing code-split chunk files under chunks/')
  for (const chunk of collectReferencedChunks(contents)) {
    assert.ok(contents[chunk]?.length, 'Missing referenced chunk ' + chunk)
  }

  for (const dir of ['pdf/wasm/', 'pdf/cmaps/', 'pdf/standard_fonts/']) {
    const entries = paths.filter((path) => path.startsWith(dir) && contents[path]?.length > 0)
    assert.ok(entries.length > 0, 'Missing or empty directory ' + dir.slice(0, -1))
  }

  return manifest
}

export async function collectUserscriptFiles({ root = '.', script, siteFiles }) {
  const files = Object.create(null)
  files['open-translate.user.js'] = new Uint8Array(script)
  files['README.md'] = new Uint8Array(await readFile(join(root, 'userscript/README.md')))
  files.LICENSE = new Uint8Array(await readFile(join(root, 'LICENSE')))
  for (const path of siteFiles) {
    files[path] = new Uint8Array(await readFile(join(root, path)))
  }
  return files
}

export async function writeChecksums({ dir = 'artifacts', name, version, required = [] }) {
  await mkdir(dir, { recursive: true })
  const requiredSet = new Set(required)
  const entries = []
  for (const filename of releaseArtifactNames(name, version)) {
    const filePath = join(dir, filename)
    let bytes
    try {
      bytes = await readFile(filePath)
    } catch (error) {
      if (error?.code === 'ENOENT' && !requiredSet.has(filename)) continue
      if (error?.code === 'ENOENT') {
        throw new Error(`Missing release artifact ${filePath}; run npm run package first`)
      }
      throw error
    }
    entries.push({ filename, hash: sha256(bytes), size: bytes.length })
  }
  const content = entries.map(({ hash, filename }) => `${hash}  ${filename}`).join('\n') + '\n'
  const tmpPath = join(
    dir,
    `.SHA256SUMS.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  )
  try {
    await writeFile(tmpPath, content, 'utf8')
    await rename(tmpPath, join(dir, 'SHA256SUMS'))
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
  return entries
}
