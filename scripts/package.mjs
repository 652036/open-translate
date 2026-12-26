import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync, unzipSync } from 'fflate'
import { siteFiles, siteNotices } from './site-notices.mjs'
import {
  DETERMINISTIC_ZIP_MTIME,
  assertNoInlineSourcemap,
  collectDirectory,
  collectUserscriptFiles,
  packagedArtifactNames,
  validateExtensionBundle,
  writeChecksums,
} from './release.mjs'

export async function packageRelease({
  root = '.',
  outDir = join(root, 'artifacts'),
  notices = siteNotices,
  extraSiteFiles = siteFiles,
  log = console.log,
} = {}) {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const { name, version } = pkg
  await mkdir(outDir, { recursive: true })

  for (const browser of ['chromium', 'firefox']) {
    const files = await collectDirectory(join(root, 'dist', browser))
    const filename = `${name}-${version}-${browser}.zip`
    const target = join(outDir, filename)
    // A fixed local date avoids per-file build timestamps and timezone differences.
    const bytes = zipSync(files, { level: 6, mtime: DETERMINISTIC_ZIP_MTIME })
    await writeFile(target, bytes)
    const archive = await readFile(target)
    const contents = unzipSync(archive)
    assert.deepEqual(Object.keys(contents), Object.keys(files))
    for (const path of Object.keys(files)) assert.deepEqual(contents[path], files[path], path)
    validateExtensionBundle({ browser, contents, version, pkg, siteNotices: notices })
    log(`${target}  ${Object.keys(files).length} files  ${(archive.length / 1048576).toFixed(2)} MiB`)
  }

  const scriptName = name + '-' + version + '.user.js'
  const script = await readFile(join(root, 'userscript/open-translate.user.js'))
  const scriptText = script.toString('utf8')
  assertNoInlineSourcemap(scriptName, scriptText)
  assert.ok(scriptText.startsWith('// ==UserScript==\n'))
  assert.equal(scriptText.match(/@version\s+(\S+)/)?.[1], version)
  assert.ok(scriptText.includes(notices))
  await writeFile(join(outDir, scriptName), script)
  assert.deepEqual(await readFile(join(outDir, scriptName)), script)
  log(join(outDir, scriptName), script.length, 'bytes')

  // Keep a ZIP fallback for clients that block direct JS downloads.
  const archiveName = name + '-' + version + '-userscript.zip'
  const files = await collectUserscriptFiles({ root, script, siteFiles: extraSiteFiles })
  const zip = zipSync(files, { level: 6, mtime: DETERMINISTIC_ZIP_MTIME })
  await writeFile(join(outDir, archiveName), zip)
  const unpackedScript = unzipSync(await readFile(join(outDir, archiveName)))
  assert.deepEqual(Object.keys(unpackedScript), Object.keys(files))
  for (const path of Object.keys(files)) assert.deepEqual(unpackedScript[path], files[path], path)
  log(join(outDir, archiveName), zip.length, 'bytes')

  return writeChecksums({
    dir: outDir,
    name,
    version,
    required: packagedArtifactNames(name, version),
  })
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await packageRelease()
}
