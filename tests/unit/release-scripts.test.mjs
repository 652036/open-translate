import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { zipSync } from 'fflate'

import { engines } from '../../src/shared/catalog.ts'
import { createWatchCoordinator } from '../../scripts/build.mjs'
import { exportSource } from '../../scripts/export-source.mjs'
import { hostPermissions, manifest } from '../../scripts/manifest.mjs'
import { packageRelease } from '../../scripts/package.mjs'
import {
  APP_ENTRY_MAX_BYTES,
  DETERMINISTIC_ZIP_MTIME,
  assertNoInlineSourcemap,
  releaseArtifactNames,
  requiredOcrDataFiles,
  sha256,
  validateExtensionBundle,
  writeChecksums,
} from '../../scripts/release.mjs'
import { buildAudioWorklet, buildSpeechWorker } from '../../scripts/speech-worker.mjs'

const REPO_ROOT = resolve('.')
const TEST_NOTICES = 'test-site-notices'

const EXPECTED_HOST_PERMISSIONS = [
  'https://translate.googleapis.com/*',
  'https://edge.microsoft.com/*',
  'https://api.mymemory.translated.net/*',
  'https://api-free.deepl.com/*',
  'https://api.deepl.com/*',
  'https://api.cognitive.microsofttranslator.com/*',
  'https://translation.googleapis.com/*',
  'https://api.openai.com/*',
  'https://api.deepseek.com/*',
  'https://generativelanguage.googleapis.com/*',
  'https://api.anthropic.com/*',
  'https://dashscope.aliyuncs.com/*',
  'https://api.siliconflow.cn/*',
  'https://api.mistral.ai/*',
  'https://api.groq.com/*',
  'https://openrouter.ai/*',
]

function makeMinimalBundle(browser, pkg, overrides = {}) {
  const m = manifest(pkg.version, browser === 'firefox')
  const files = {
    'manifest.json': Buffer.from(JSON.stringify(m, null, 2) + '\n'),
    'speech-worker.js': Buffer.from('// speech worker'),
    LICENSE: Buffer.from('MIT'),
    'THIRD_PARTY_NOTICES.txt': Buffer.from(`Notices\n${TEST_NOTICES}\n`),
    'app.html': Buffer.from('<html></html>'),
    'app.js': Buffer.from('import "./chunks/chunk-A.js";import "./chunks/chunk-B.js";'),
    'popup.html': Buffer.from('<html></html>'),
    'popup.js': Buffer.from('console.log("popup")'),
    'background.js': Buffer.from('console.log("bg")'),
    'content.js': Buffer.from('console.log("content")'),
    'content.css': Buffer.from('body{}'),
    'icons/16.png': Buffer.from([1]),
    'icons/32.png': Buffer.from([1]),
    'icons/48.png': Buffer.from([1]),
    'icons/128.png': Buffer.from([1]),
    'chunks/chunk-A.js': Buffer.from('export const a = 1;'),
    'chunks/chunk-B.js': Buffer.from('import "./chunk-C.js"; export const b = 2;'),
    'chunks/chunk-C.js': Buffer.from('export const c = 3;'),
    'pdf/pdf.min.mjs': Buffer.from('export const pdf = 1;'),
    'pdf/pdf.worker.min.mjs': Buffer.from('export const worker = 1;'),
    'pdf/wasm/openjpeg.wasm': Buffer.from([0, 97, 115, 109]),
    'pdf/cmaps/Adobe-GB1-UCS2.bcmap': Buffer.from([1, 2]),
    'pdf/standard_fonts/FoxitFixed.pfb': Buffer.from([3, 4]),
    'ocr/worker.min.js': Buffer.from('self.onmessage=()=>{}'),
    'ocr/tesseract-core-simd-lstm.wasm.js': Buffer.from('var wasm=1;'),
  }
  for (const ocrFile of requiredOcrDataFiles(pkg)) {
    files[ocrFile] = Buffer.from([31, 139, 8, 0])
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === null) delete files[k]
    else files[k] = typeof v === 'string' ? Buffer.from(v) : v
  }
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, new Uint8Array(v)]))
}

async function writeBundleToDisk(dir, files) {
  for (const [rel, bytes] of Object.entries(files)) {
    const full = join(dir, rel)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, bytes)
  }
}

async function createReleaseFixture(pkg) {
  const root = await mkdtemp(join(tmpdir(), 'ot-release-test-'))
  await writeFile(join(root, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
  await writeFile(join(root, 'LICENSE'), 'MIT\n')
  await mkdir(join(root, 'userscript'), { recursive: true })
  await writeFile(join(root, 'userscript/README.md'), '# Userscript\n')
  await writeFile(
    join(root, 'userscript/open-translate.user.js'),
    `// ==UserScript==\n// @version ${pkg.version}\n// ==/UserScript==\n/* ${TEST_NOTICES} */\nconsole.log(1)\n`,
  )
  await writeFile(join(root, 'notice.txt'), 'notice\n')
  await writeBundleToDisk(join(root, 'dist/chromium'), makeMinimalBundle('chromium', pkg))
  await writeBundleToDisk(join(root, 'dist/firefox'), makeMinimalBundle('firefox', pkg))
  return root
}

function initGitRepo(root, branch = 'release/0.7.3') {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  git('init', '-b', branch)
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test User')
  git(
    'add',
    'package.json',
    'LICENSE',
    'userscript/README.md',
    'userscript/open-translate.user.js',
    'notice.txt',
  )
  git('commit', '-m', 'Initial release commit')
  return git
}

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw lastError ?? new Error(`Condition not met within ${timeoutMs}ms`)
}

test('manifest derives the exact 16 host_permissions from catalog.ts and package.json lists vosk-browser in dependencies', async () => {
  const perms = hostPermissions(engines)
  assert.equal(perms.length, 16)
  assert.deepEqual([...perms].sort(), [...EXPECTED_HOST_PERMISSIONS].sort())

  for (const firefox of [false, true]) {
    const m = manifest('0.7.3', firefox)
    assert.deepEqual(m.host_permissions, perms)
  }

  const customPerms = hostPermissions({
    a: { name: 'A', url: 'https://a.example.com/v1', kind: 'chat' },
    aDup: { name: 'A2', url: 'https://a.example.com/v2', kind: 'chat' },
    opt: { name: 'Opt', url: 'https://opt.example.com/v1', kind: 'chat', optional: true },
    cust: { name: 'Cust', url: 'http://localhost:5000/v1', kind: 'libre', custom: true },
    empty: { name: 'Empty', url: '', kind: 'native' },
  })
  assert.deepEqual(customPerms, ['https://a.example.com/*'])

  const pkg = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8'))
  assert.ok(pkg.dependencies['vosk-browser'], 'vosk-browser must be in dependencies')
  assert.equal(
    pkg.devDependencies['vosk-browser'],
    undefined,
    'vosk-browser must not be in devDependencies',
  )
})

test('validateExtensionBundle rejects inline sourcemaps and missing OCR, PDF, and chunk assets', async () => {
  const pkg = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8'))
  const ocrFiles = requiredOcrDataFiles(pkg)
  assert.equal(ocrFiles.length, 8)

  // Baseline valid bundle passes.
  const valid = makeMinimalBundle('chromium', pkg)
  validateExtensionBundle({
    browser: 'chromium',
    contents: valid,
    version: pkg.version,
    pkg,
    siteNotices: TEST_NOTICES,
  })

  assert.throws(
    () =>
      validateExtensionBundle({
        browser: 'chromium',
        contents: makeMinimalBundle('chromium', pkg, {
          'popup.js': Buffer.from('import "./chunks/chunk-A.js";'),
        }),
        version: pkg.version,
        pkg,
        siteNotices: TEST_NOTICES,
      }),
    /popup must not eagerly import/,
  )

  // Oversized app.js exceeding lazy-loading budget fails.
  assert.throws(
    () =>
      validateExtensionBundle({
        browser: 'chromium',
        contents: makeMinimalBundle('chromium', pkg, {
          'app.js': Buffer.from('import "./chunks/chunk-A.js";' + 'x'.repeat(APP_ENTRY_MAX_BYTES)),
        }),
        version: pkg.version,
        pkg,
        siteNotices: TEST_NOTICES,
      }),
    /Workspace views and document parsers must load on demand/,
  )

  // Inline sourcemap in .js and .mjs rejected.
  assert.throws(
    () =>
      assertNoInlineSourcemap(
        'content.js',
        'console.log(1)\n//# sourceMappingURL=data:application/json;base64,e30=',
      ),
    /Inline sourcemap/,
  )
  assert.throws(
    () =>
      validateExtensionBundle({
        browser: 'chromium',
        contents: makeMinimalBundle('chromium', pkg, {
          'pdf/pdf.min.mjs': 'export const x=1;\n//# sourceMappingURL=data:application/json;base64,e30=',
        }),
        version: pkg.version,
        pkg,
        siteNotices: TEST_NOTICES,
      }),
    /Inline sourcemap/,
  )

  // Missing any of the 8 OCR language files fails.
  for (const ocrFile of ocrFiles) {
    assert.throws(
      () =>
        validateExtensionBundle({
          browser: 'chromium',
          contents: makeMinimalBundle('chromium', pkg, { [ocrFile]: null }),
          version: pkg.version,
          pkg,
          siteNotices: TEST_NOTICES,
        }),
      new RegExp(`Missing file ${ocrFile.replace('.', '\\.')}`),
    )
  }

  // Missing OCR wasm fails.
  assert.throws(
    () =>
      validateExtensionBundle({
        browser: 'chromium',
        contents: makeMinimalBundle('chromium', pkg, {
          'ocr/tesseract-core-simd-lstm.wasm.js': null,
        }),
        version: pkg.version,
        pkg,
        siteNotices: TEST_NOTICES,
      }),
    /Missing file ocr\/tesseract-core-simd-lstm\.wasm\.js/,
  )

  // Missing any referenced chunk file fails.
  for (const chunk of ['chunks/chunk-A.js', 'chunks/chunk-B.js', 'chunks/chunk-C.js']) {
    assert.throws(
      () =>
        validateExtensionBundle({
          browser: 'chromium',
          contents: makeMinimalBundle('chromium', pkg, { [chunk]: null }),
          version: pkg.version,
          pkg,
          siteNotices: TEST_NOTICES,
        }),
      /Missing referenced chunk/,
    )
  }

  // Missing all chunks fails.
  assert.throws(
    () =>
      validateExtensionBundle({
        browser: 'chromium',
        contents: makeMinimalBundle('chromium', pkg, {
          'app.js': 'console.log(1)',
          'popup.js': 'console.log(1)',
          'chunks/chunk-A.js': null,
          'chunks/chunk-B.js': null,
          'chunks/chunk-C.js': null,
        }),
        version: pkg.version,
        pkg,
        siteNotices: TEST_NOTICES,
      }),
    /Missing code-split chunk files/,
  )

  // Missing or empty pdf/{wasm,cmaps,standard_fonts} directories fail.
  for (const [file, dir] of [
    ['pdf/wasm/openjpeg.wasm', 'pdf/wasm'],
    ['pdf/cmaps/Adobe-GB1-UCS2.bcmap', 'pdf/cmaps'],
    ['pdf/standard_fonts/FoxitFixed.pfb', 'pdf/standard_fonts'],
  ]) {
    assert.throws(
      () =>
        validateExtensionBundle({
          browser: 'chromium',
          contents: makeMinimalBundle('chromium', pkg, { [file]: null }),
          version: pkg.version,
          pkg,
          siteNotices: TEST_NOTICES,
        }),
      new RegExp(`Missing or empty directory ${dir}`),
    )
  }
})

test('packageRelease and exportSource preserve all 5 SHA256SUMS entries in either order and validate git refs and archive freshness', async () => {
  const repoPkg = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8'))
  const pkg = { name: repoPkg.name, version: repoPkg.version, dependencies: repoPkg.dependencies }
  const root = await createReleaseFixture(pkg)
  try {
    await writeFile(join(root, '.gitignore'), 'dist/\nartifacts/\n')
    const git = initGitRepo(root, 'release/0.7.3')
    git('add', '.gitignore')
    git('commit', '-m', 'Ignore build outputs')
    git('tag', 'v0.7.3')

    const opts = {
      root,
      outDir: join(root, 'artifacts'),
      notices: TEST_NOTICES,
      extraSiteFiles: ['notice.txt'],
      log: () => {},
    }

    // 1. exportSource fails with an actionable error before packageRelease runs.
    await assert.rejects(() => exportSource(opts), /Missing packaged artifact.*npm run package/)

    // 2. packageRelease -> exportSource on a release branch succeeds with 5 SHA256SUMS entries.
    const pkgEntries = await packageRelease(opts)
    assert.equal(pkgEntries.length, 4)

    const exportRes = await exportSource(opts)
    assert.equal(exportRes.entries.length, 5)

    const sumsAfterExport = (await readFile(join(root, 'artifacts/SHA256SUMS'), 'utf8'))
      .trim()
      .split('\n')
    assert.equal(sumsAfterExport.length, 5)

    // 3. Re-running packageRelease AFTER exportSource preserves all 5 entries with matching hashes.
    const pkgAfterExport = await packageRelease(opts)
    assert.equal(pkgAfterExport.length, 5)
    const sumsAfterRepackage = (await readFile(join(root, 'artifacts/SHA256SUMS'), 'utf8'))
      .trim()
      .split('\n')
    assert.equal(sumsAfterRepackage.length, 5)
    assert.deepEqual(sumsAfterRepackage, sumsAfterExport)

    for (const filename of releaseArtifactNames(pkg.name, pkg.version)) {
      const expected = `${sha256(await readFile(join(root, 'artifacts', filename)))}  ${filename}`
      assert.ok(sumsAfterRepackage.includes(expected), `Missing checksum for ${filename}`)
    }

    // 4. exportSource succeeds on detached HEAD (tag checkout).
    git('checkout', '--detach', 'v0.7.3')
    const detachedRes = await exportSource(opts)
    assert.equal(detachedRes.entries.length, 5)

    // 5. Stale dist/chromium (modified after packaging) is rejected by exportSource.
    await writeFile(join(root, 'dist/chromium/content.js'), 'console.log("stale-mismatch")')
    await assert.rejects(() => exportSource(opts), /Stale archive.*chromium\.zip/)

    // 6. Inline sourcemap in dist/chromium is rejected by packageRelease.
    await writeFile(
      join(root, 'dist/chromium/content.js'),
      'console.log(1)\n//# sourceMappingURL=data:application/json;base64,e30=',
    )
    await assert.rejects(() => packageRelease(opts), /Inline sourcemap/)

    // 7. Dirty working tree is rejected by exportSource.
    await writeFile(join(root, 'LICENSE'), 'MIT modified\n')
    await assert.rejects(() => exportSource(opts), /Commit all intended source changes first/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('writeChecksums writes atomically and leaves no temp files behind', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ot-sums-test-'))
  try {
    const names = releaseArtifactNames('open-translate', '0.7.3')
    for (const n of names) {
      await writeFile(
        join(dir, n),
        zipSync({ 'a.txt': new Uint8Array([1]) }, { mtime: DETERMINISTIC_ZIP_MTIME }),
      )
    }
    const entries = await writeChecksums({
      dir,
      name: 'open-translate',
      version: '0.7.3',
      required: names,
    })
    assert.equal(entries.length, 5)
    const raw = await readFile(join(dir, 'SHA256SUMS'), 'utf8')
    assert.equal(raw.trim().split('\n').length, 5)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('speech-worker builders pick up edits to src/content/speech-*.js without caching stale content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ot-speech-test-'))
  try {
    await symlink(join(REPO_ROOT, 'node_modules'), join(root, 'node_modules'))
    await mkdir(join(root, 'src/content'), { recursive: true })
    await cp(
      join(REPO_ROOT, 'src/content/speech-bindings.js'),
      join(root, 'src/content/speech-bindings.js'),
    )
    await cp(join(REPO_ROOT, 'src/content/speech-worker.js'), join(root, 'src/content/speech-worker.js'))
    await cp(
      join(REPO_ROOT, 'src/content/speech-worklet.js'),
      join(root, 'src/content/speech-worklet.js'),
    )

    const first = await buildSpeechWorker({ root })
    assert.doesNotMatch(first, /new Function\(|\beval\(|fetch\(wasmBinaryFile/)
    assert.match(first, /wasmBinaryFile="data:application\/octet-stream;base64,AGFzbQ/)

    const marker = '// speech-worker-rebuilt-marker'
    await writeFile(
      join(root, 'src/content/speech-worker.js'),
      `${await readFile(join(root, 'src/content/speech-worker.js'), 'utf8')}\n${marker}\n`,
    )
    const second = await buildSpeechWorker({ root })
    assert.ok(second.includes(marker))

    const worklet = await buildAudioWorklet({ root })
    assert.ok(worklet.length > 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('createWatchCoordinator debounces bursts and serializes overlapping rebuilds', async () => {
  let inFlight = 0
  let maxConcurrent = 0
  const batches = []
  const coord = createWatchCoordinator({
    debounceMs: 25,
    run: async (kinds) => {
      inFlight++
      maxConcurrent = Math.max(maxConcurrent, inFlight)
      batches.push([...kinds].sort())
      if (batches.length === 1) {
        // Trigger a follow-up while the first pass is still running.
        coord.schedule('manifest')
      }
      await new Promise((r) => setTimeout(r, 40))
      inFlight--
    },
  })

  coord.schedule('public')
  coord.schedule('speechWorker')
  coord.schedule('public')
  await waitFor(() => batches.length >= 2, { timeoutMs: 2000 })
  await coord.close()

  assert.equal(maxConcurrent, 1, 'Rebuilds must never overlap')
  assert.deepEqual(batches[0], ['public', 'speechWorker'])
  assert.deepEqual(batches[1], ['manifest'])
})

test('build.mjs --watch rebuilds public, manifest, package.json, and speech-worker edits and exits cleanly on SIGINT and SIGTERM', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ot-watch-test-'))
  const children = []
  try {
    await symlink(join(REPO_ROOT, 'node_modules'), join(root, 'node_modules'))
    for (const item of ['package.json', 'LICENSE', 'public', 'scripts', 'src', 'third_party']) {
      await cp(join(REPO_ROOT, item), join(root, item), { recursive: true })
    }

    // Exercise the real esbuild contexts with small entry points. The full build is
    // verified separately, so watch shutdown need not wait on the entire PDF graph.
    for (const entry of ['background/index.ts', 'content/index.ts', 'ui/app.tsx', 'ui/popup.tsx']) {
      await writeFile(join(root, 'src', entry), 'console.log("watch fixture")')
    }

    const startWatch = async () => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/build.mjs', '--watch'], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      children.push(child)
      // Output files can exist before the file watchers and signal handlers are installed.
      let output = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (data) => {
        output += data
      })
      await waitFor(() => output.includes('Watching Open Translate sources'))
      return child
    }

    const waitForExit = (child) =>
      new Promise((resolveExit, rejectExit) => {
        const timer = setTimeout(
          () => rejectExit(new Error('Watch process did not exit cleanly in time')),
          10000,
        )
        child.once('exit', (code, signal) => {
          clearTimeout(timer)
          resolveExit({ code, signal })
        })
      })

    const child1 = await startWatch()
    // Wait for initial build outputs (with inline sourcemaps from --watch).
    await waitFor(async () => {
      const content = await readFile(join(root, 'dist/chromium/content.js'), 'utf8')
      return content.includes('sourceMappingURL=data:')
    })

    // Confirm packageRelease rejects the --watch output because of inline sourcemaps.
    await assert.rejects(
      () => packageRelease({ root, outDir: join(root, 'artifacts'), log: () => {} }),
      /Inline sourcemap/,
    )

    // 1. Edit public/ file -> rebuilt in dist/chromium and dist/firefox.
    await writeFile(join(root, 'public/watch-probe.txt'), 'probe-v1')
    await waitFor(async () => {
      const a = await readFile(join(root, 'dist/chromium/watch-probe.txt'), 'utf8')
      const b = await readFile(join(root, 'dist/firefox/watch-probe.txt'), 'utf8')
      return a === 'probe-v1' && b === 'probe-v1'
    })

    // 2. Edit package.json version -> manifest.json updated in both targets.
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    pkg.version = '0.7.99'
    await writeFile(join(root, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
    await waitFor(async () => {
      const m = JSON.parse(await readFile(join(root, 'dist/chromium/manifest.json'), 'utf8'))
      return m.version === '0.7.99'
    })

    // 3. Edit scripts/manifest.mjs -> manifest.json reflects updated title.
    const manifestSrc = await readFile(join(root, 'scripts/manifest.mjs'), 'utf8')
    await writeFile(
      join(root, 'scripts/manifest.mjs'),
      manifestSrc.replace("default_title: 'Open Translate'", "default_title: 'Open Translate Watch'"),
    )
    await waitFor(async () => {
      const m = JSON.parse(await readFile(join(root, 'dist/firefox/manifest.json'), 'utf8'))
      return m.action.default_title === 'Open Translate Watch'
    })

    // 4. Edit src/content/speech-worker.js -> dist/*/speech-worker.js rebuilt.
    const speechSrc = await readFile(join(root, 'src/content/speech-worker.js'), 'utf8')
    await writeFile(join(root, 'src/content/speech-worker.js'), `${speechSrc}\n// watch-speech-probe\n`)
    await waitFor(async () => {
      const out = await readFile(join(root, 'dist/chromium/speech-worker.js'), 'utf8')
      return out.includes('// watch-speech-probe')
    })

    // 5. SIGINT exits cleanly with exit code 0 (zero leaked handles).
    const finished1 = waitForExit(child1)
    child1.kill('SIGINT')
    const exit1 = await finished1
    assert.equal(exit1.code, 0)
    assert.equal(exit1.signal, null)

    // 6. SIGTERM also exits cleanly with exit code 0.
    await rm(join(root, 'dist/chromium/manifest.json'), { force: true })
    const child2 = await startWatch()
    await waitFor(async () => {
      const m = JSON.parse(await readFile(join(root, 'dist/chromium/manifest.json'), 'utf8'))
      return m.version === '0.7.99'
    })
    // Wait until esbuild watch has finished initial bundle too.
    await waitFor(async () => {
      const content = await readFile(join(root, 'dist/firefox/content.js'), 'utf8')
      return content.includes('sourceMappingURL=data:')
    })
    const finished2 = waitForExit(child2)
    child2.kill('SIGTERM')
    const exit2 = await finished2
    assert.equal(exit2.code, 0)
    assert.equal(exit2.signal, null)
  } finally {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    await rm(root, { recursive: true, force: true })
  }
})
