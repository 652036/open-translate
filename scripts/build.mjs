import { build, context } from 'esbuild'
import { Resvg } from '@resvg/resvg-js'
import { cp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { watch } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { manifest as initialManifest } from './manifest.mjs'
import { siteNotices } from './site-notices.mjs'
import { buildSpeechWorker, buildAudioWorklet } from './speech-worker.mjs'

const TARGETS = ['chromium', 'firefox']

async function writePublicAssets(out, root = '.') {
  await cp(join(root, 'public'), out, { recursive: true })
  const svg = await readFile(join(root, 'public/icons/mark.svg'))
  for (const width of [16, 32, 48, 128]) {
    const png = new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng()
    await writeFile(join(out, `icons/${width}.png`), png)
  }
  await cp(join(root, 'LICENSE'), join(out, 'LICENSE'))
}

async function writeSpeechWorker(out, speechWorker) {
  // Only a confirmed audio session asks the extension for this file.
  await writeFile(join(out, 'speech-worker.js'), speechWorker)
}

async function writeVendors(out, pkg, root = '.') {
  const ocr = join(out, 'ocr')
  await mkdir(ocr, { recursive: true })
  for (const lang of Object.keys(pkg.dependencies).filter((name) =>
    name.startsWith('@tesseract.js-data/'),
  )) {
    const file = lang.split('/')[1] + '.traineddata.gz'
    await cp(join(root, 'node_modules', lang, '4.0.0_best_int', file), join(ocr, file))
  }
  await cp(join(root, 'node_modules/tesseract.js/dist/worker.min.js'), join(ocr, 'worker.min.js'))
  await cp(
    join(root, 'node_modules/tesseract.js/dist/worker.min.js.LICENSE.txt'),
    join(ocr, 'worker.min.js.LICENSE.txt'),
  )
  await cp(
    join(root, 'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js'),
    join(ocr, 'tesseract-core-simd-lstm.wasm.js'),
  )
  for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    await cp(join(root, 'node_modules/pdfjs-dist/legacy/build', name), join(out, 'pdf', name))
  }
  for (const name of ['cmaps', 'standard_fonts', 'wasm']) {
    await cp(join(root, 'node_modules/pdfjs-dist', name), join(out, 'pdf', name), {
      recursive: true,
      filter: (src) => !src.includes('quickjs-eval'),
    })
  }
  const notices = [
    'Open Translate · bundled third-party notices',
    'OCR language data: tesseract-ocr/tessdata (Apache License 2.0), distributed as @tesseract.js-data/* (MIT).',
  ]
  for (const name of [
    'preact',
    'lucide-preact',
    'fflate',
    'pdfjs-dist',
    'pdf-lib',
    '@pdf-lib/standard-fonts',
    '@pdf-lib/upng',
    'pako',
    'tslib',
    'tesseract.js',
    'tesseract.js-core',
    'idb-keyval',
    'wasm-feature-detect',
    'regenerator-runtime',
    'bmp-js',
    'is-url',
    'zlibjs',
  ]) {
    const dir = join(root, 'node_modules', name)
    const info = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    notices.push(`${name} ${info.version} · ${info.license}`)
    const license = (await readdir(dir)).find((f) => /^licen[sc]e(\.(md|txt))?$/i.test(f))
    if (license) notices.push(await readFile(join(dir, license), 'utf8'))
  }
  notices.push(siteNotices)
  await writeFile(join(out, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n\n'))
}

async function loadManifestBuilder(root, reload) {
  if (!reload && resolve(root) === resolve('.')) return initialManifest
  const url = pathToFileURL(resolve(root, 'scripts/manifest.mjs')).href
  const mod = await import(`${url}?t=${Date.now()}-${Math.random().toString(16).slice(2)}`)
  return mod.manifest
}

async function writeManifests({ root = '.', reload = false } = {}) {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const manifest = await loadManifestBuilder(root, reload)
  for (const target of TARGETS) {
    const outdir = join(root, 'dist', target)
    await writeFile(
      join(outdir, 'manifest.json'),
      JSON.stringify(manifest(pkg.version, target === 'firefox'), null, 2) + '\n',
    )
  }
  return pkg
}

function esbuildPlans(root = '.') {
  return [
    {
      entryPoints: {
        background: join(root, 'src/background/index.ts'),
        content: join(root, 'src/content/index.ts'),
      },
      format: 'iife',
    },
    {
      entryPoints: { popup: join(root, 'src/ui/popup.tsx') },
      format: 'esm',
    },
    {
      entryPoints: { app: join(root, 'src/ui/app.tsx') },
      format: 'esm',
      external: ['./pdf/pdf.min.mjs'],
      splitting: true,
      chunkNames: 'chunks/[name]-[hash]',
    },
  ]
}

async function createTargetBundles({ dev, audioWorklet, root = '.' }) {
  const contexts = []
  const plans = esbuildPlans(root)
  for (const target of TARGETS) {
    const outdir = join(root, 'dist', target)
    const firefox = target === 'firefox'
    const options = {
      outdir,
      bundle: true,
      logLevel: 'info',
      target: firefox ? 'firefox140' : 'chrome128',
      platform: 'browser',
      legalComments: 'eof',
      minify: !dev,
      sourcemap: dev ? 'inline' : false,
      define: {
        __OT_SPEECH__: '""',
        __OT_AUDIO_WORKLET__: JSON.stringify(audioWorklet),
        ...(firefox ? { chrome: 'globalThis.browser' } : {}),
      },
      jsx: 'automatic',
      jsxImportSource: 'preact',
    }
    for (const plan of plans) {
      if (dev) {
        const ctx = await context({ ...options, ...plan })
        await ctx.watch()
        contexts.push(ctx)
      } else {
        await build({ ...options, ...plan })
      }
    }
  }
  return contexts
}

export function createWatchCoordinator({ debounceMs = 60, run, onError = console.error }) {
  let timer = null
  let active = null
  let closed = false
  const pending = new Set()

  async function drain() {
    while (!closed && pending.size > 0) {
      const batch = new Set(pending)
      pending.clear()
      try {
        await run(batch)
      } catch (error) {
        onError(error)
      }
    }
  }

  function flush() {
    timer = null
    if (closed || active || pending.size === 0) return
    active = drain().finally(() => {
      active = null
      if (!closed && pending.size > 0 && !timer) {
        timer = setTimeout(flush, debounceMs)
      }
    })
  }

  function schedule(kind) {
    if (closed) return
    pending.add(kind)
    if (timer) clearTimeout(timer)
    timer = setTimeout(flush, debounceMs)
  }

  async function close() {
    closed = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    pending.clear()
    if (active) await active
  }

  return { schedule, close }
}

export async function startBuild({
  watch: dev = false,
  root = '.',
  debounceMs = 60,
  registerSignals = false,
  onError = console.error,
} = {}) {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const [speechWorker, audioWorklet] = await Promise.all([
    buildSpeechWorker({ root }),
    buildAudioWorklet({ root }),
  ])

  for (const target of TARGETS) {
    const outdir = join(root, 'dist', target)
    await rm(outdir, { recursive: true, force: true })
    await writePublicAssets(outdir, root)
    await writeSpeechWorker(outdir, speechWorker)
    await writeVendors(outdir, pkg, root)
  }
  await writeManifests({ root, reload: false })
  let contexts = await createTargetBundles({ dev, audioWorklet, root })

  if (!dev) {
    return { close: async () => {} }
  }

  const disposeContexts = async (list) => {
    await Promise.all(list.map((ctx) => ctx.dispose()))
  }

  const coordinator = createWatchCoordinator({
    debounceMs,
    onError,
    run: async (kinds) => {
      if (kinds.has('public')) {
        for (const target of TARGETS) {
          await writePublicAssets(join(root, 'dist', target), root)
        }
      }
      if (kinds.has('manifest')) {
        await writeManifests({ root, reload: true })
      }
      if (kinds.has('speechWorker')) {
        const nextSpeechWorker = await buildSpeechWorker({ root })
        for (const target of TARGETS) {
          await writeSpeechWorker(join(root, 'dist', target), nextSpeechWorker)
        }
      }
      if (kinds.has('audioWorklet')) {
        const nextWorklet = await buildAudioWorklet({ root })
        const previous = contexts
        contexts = []
        await disposeContexts(previous)
        contexts = await createTargetBundles({ dev: true, audioWorklet: nextWorklet, root })
      }
    },
  })

  const watchers = [
    watch(join(root, 'public'), { recursive: true }, () => coordinator.schedule('public')),
    watch(join(root, 'scripts'), (_, filename) => {
      if (filename === 'manifest.mjs') coordinator.schedule('manifest')
    }),
    watch(root, (_, filename) => {
      if (filename === 'package.json') coordinator.schedule('manifest')
    }),
    watch(join(root, 'src/content'), (_, filename) => {
      if (!filename) return
      if (filename === 'speech-worklet.js') coordinator.schedule('audioWorklet')
      else if (/^speech-.*\.js$/.test(filename)) coordinator.schedule('speechWorker')
    }),
  ]

  let closing = null
  const onSignal = () => {
    close().catch((error) => {
      onError(error)
      process.exitCode = 1
    })
  }

  const close = () => {
    if (closing) return closing
    closing = (async () => {
      if (registerSignals) {
        process.off('SIGINT', onSignal)
        process.off('SIGTERM', onSignal)
      }
      for (const watcher of watchers) watcher.close()
      await coordinator.close()
      const current = contexts
      contexts = []
      await disposeContexts(current)
    })()
    return closing
  }

  if (registerSignals) {
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)
  }

  return { close, coordinator, watchers }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const dev = process.argv.includes('--watch')
  await startBuild({ watch: dev, registerSignals: dev })
  if (dev) console.log('Watching Open Translate sources')
}
