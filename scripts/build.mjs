import { build, context } from 'esbuild'
import { Resvg } from '@resvg/resvg-js'
import { cp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { watch } from 'node:fs'
import { manifest } from './manifest.mjs'
import { siteNotices } from './site-notices.mjs'
import { speechWorker, audioWorklet } from './speech-worker.mjs'
const dev = process.argv.includes('--watch')
const pkg = JSON.parse(await readFile('package.json', 'utf8'))

async function assets(out) {
  await cp('public', out, { recursive: true })
  const svg = await readFile('public/icons/mark.svg')
  for (const width of [16, 32, 48, 128]) {
    const png = new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng()
    await writeFile(`${out}/icons/${width}.png`, png)
  }
  await cp('LICENSE', out + '/LICENSE')
  // Only a confirmed audio session asks the extension for this file.
  await writeFile(out + '/speech-worker.js', speechWorker)
}
async function vendors(out) {
  const ocr = out + '/ocr'
  await mkdir(ocr, { recursive: true })
  for (const lang of Object.keys(pkg.dependencies).filter((name) =>
    name.startsWith('@tesseract.js-data/'),
  )) {
    const file = lang.split('/')[1] + '.traineddata.gz'
    await cp('node_modules/' + lang + '/4.0.0_best_int/' + file, ocr + '/' + file)
  }
  await cp('node_modules/tesseract.js/dist/worker.min.js', ocr + '/worker.min.js')
  await cp(
    'node_modules/tesseract.js/dist/worker.min.js.LICENSE.txt',
    ocr + '/worker.min.js.LICENSE.txt',
  )
  await cp(
    'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
    ocr + '/tesseract-core-simd-lstm.wasm.js',
  )
  for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    await cp('node_modules/pdfjs-dist/legacy/build/' + name, out + '/pdf/' + name)
  }
  for (const name of ['cmaps', 'standard_fonts', 'wasm']) {
    await cp('node_modules/pdfjs-dist/' + name, out + '/pdf/' + name, {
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
    'vosk-browser',
  ]) {
    const dir = 'node_modules/' + name
    const info = JSON.parse(await readFile(dir + '/package.json', 'utf8'))
    notices.push(`${name} ${info.version} · ${info.license}`)
    const license = (await readdir(dir)).find((f) => /^licen[sc]e(\.(md|txt))?$/i.test(f))
    if (license) notices.push(await readFile(dir + '/' + license, 'utf8'))
    else if (name === 'vosk-browser') {
      notices.push(
        [
          `Copyright ${info.author ?? 'vosk-browser contributors'}`,
          'Licensed under the Apache License, Version 2.0 (the "License");',
          'you may not use this file except in compliance with the License.',
          'You may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0',
          'Full Apache License 2.0 text is included below (third_party/vosk/LICENSE).',
        ].join('\n'),
      )
    }
  }
  notices.push(siteNotices)
  await writeFile(out + '/THIRD_PARTY_NOTICES.txt', notices.join('\n\n'))
}

for (const target of ['chromium', 'firefox']) {
  const outdir = 'dist/' + target,
    firefox = target === 'firefox'
  await rm(outdir, { recursive: true, force: true })
  await assets(outdir)
  await vendors(outdir)
  await writeFile(
    outdir + '/manifest.json',
    JSON.stringify(manifest(pkg.version, firefox), null, 2) + '\n',
  )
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
  for (const plan of [
    {
      entryPoints: { background: 'src/background/index.ts', content: 'src/content/index.ts' },
      format: 'iife',
    },
    {
      entryPoints: { popup: 'src/ui/popup.tsx', app: 'src/ui/app.tsx' },
      format: 'esm',
      external: ['./pdf/pdf.min.mjs'],
      splitting: true,
      chunkNames: 'chunks/[name]-[hash]',
    },
  ]) {
    if (dev) {
      const ctx = await context({ ...options, ...plan })
      await ctx.watch()
    } else await build({ ...options, ...plan })
  }
  if (dev) watch('public', { recursive: true }, () => assets(outdir).catch(console.error))
}
