import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import { siteFiles, siteNotices } from './site-notices.mjs'
import {
  collectDirectory,
  collectUserscriptFiles,
  packagedArtifactNames,
  releaseArtifactNames,
  validateExtensionBundle,
  writeChecksums,
} from './release.mjs'

async function readRequiredArtifact(path) {
  try {
    return await readFile(path)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(
        `Missing packaged artifact ${path}; run npm run package before npm run export:source`,
      )
    }
    throw error
  }
}

function assertArchiveMatchesFiles(archiveLabel, unpacked, expected) {
  const actualKeys = Object.keys(unpacked).sort()
  const expectedKeys = Object.keys(expected).sort()
  assert.deepEqual(
    actualKeys,
    expectedKeys,
    `Stale archive ${archiveLabel}: file list differs from current build output; run npm run package`,
  )
  for (const key of expectedKeys) {
    assert.deepEqual(
      unpacked[key],
      expected[key],
      `Stale archive ${archiveLabel}: ${key} differs from current build output; run npm run package`,
    )
  }
}

export async function exportSource({
  root = '.',
  outDir = join(root, 'artifacts'),
  notices = siteNotices,
  extraSiteFiles = siteFiles,
  log = console.log,
} = {}) {
  // Export a single tracked tree. Project history and local configuration stay out of the archive.
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()

  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const { name, version } = pkg
  const prefix = name + '-' + version
  assert.equal(name, 'open-translate')
  assert.match(version, /^\d+\.\d+\.\d+$/)

  let sha
  try {
    sha = git('rev-parse', '--verify', 'HEAD')
  } catch {
    throw new Error('Unable to resolve HEAD commit; ensure you are inside a git repository')
  }
  assert.match(sha, /^[0-9a-f]{40}$/, 'Expected a valid HEAD commit SHA')
  assert.equal(git('status', '--porcelain'), '', 'Commit all intended source changes first')

  const [chromiumZipName, firefoxZipName, scriptName, userscriptZipName] = packagedArtifactNames(
    name,
    version,
  )

  // Verify all packaged artifacts exist and match current build outputs before exporting source.
  const [chromiumArchive, firefoxArchive, packagedScript, userscriptArchive] = await Promise.all([
    readRequiredArtifact(join(outDir, chromiumZipName)),
    readRequiredArtifact(join(outDir, firefoxZipName)),
    readRequiredArtifact(join(outDir, scriptName)),
    readRequiredArtifact(join(outDir, userscriptZipName)),
  ])

  const currentScript = await readFile(join(root, 'userscript/open-translate.user.js'))
  assert.deepEqual(
    packagedScript,
    currentScript,
    `Stale artifact ${scriptName} does not match userscript/open-translate.user.js; run npm run package`,
  )

  const expectedUserscriptFiles = await collectUserscriptFiles({
    root,
    script: currentScript,
    siteFiles: extraSiteFiles,
  })
  assertArchiveMatchesFiles(userscriptZipName, unzipSync(userscriptArchive), expectedUserscriptFiles)

  for (const [browser, archiveName, archiveBytes] of [
    ['chromium', chromiumZipName, chromiumArchive],
    ['firefox', firefoxZipName, firefoxArchive],
  ]) {
    let currentDist
    try {
      currentDist = await collectDirectory(join(root, 'dist', browser))
    } catch (error) {
      if (error?.code === 'ENOENT') {
        throw new Error(
          `Missing build output dist/${browser}; run npm run package before npm run export:source`,
        )
      }
      throw error
    }
    const unpacked = unzipSync(archiveBytes)
    assertArchiveMatchesFiles(archiveName, unpacked, currentDist)
    validateExtensionBundle({ browser, contents: unpacked, version, pkg, siteNotices: notices })
  }

  await mkdir(outDir, { recursive: true })
  const source = prefix + '-source.zip'
  const sourcePath = join(outDir, source)
  git('archive', '--format=zip', '--prefix=' + name + '/', '--output=' + resolve(sourcePath), sha)

  const contents = unzipSync(await readFile(sourcePath))
  const tracked = git('ls-tree', '-r', '-z', '--name-only', sha).split('\0').filter(Boolean)
  const files = Object.keys(contents).filter((n) => !n.endsWith('/'))
  assert.deepEqual(files.sort(), tracked.map((n) => name + '/' + n).sort())
  for (const f of tracked) {
    assert.deepEqual(Buffer.from(contents[name + '/' + f]), await readFile(join(root, f)), f)
  }

  const entries = await writeChecksums({
    dir: outDir,
    name,
    version,
    required: releaseArtifactNames(name, version),
  })
  for (const { filename, size } of entries) {
    log(filename, size + ' bytes')
  }
  log('Verified ' + files.length + ' source files from ' + sha)
  return { sha, files: files.length, entries }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await exportSource()
}
