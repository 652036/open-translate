// Keep the browser independent of registry uptime, scripts and icons. Only the
// explicit refresh/reproduce commands fetch data. Builds check the vendored snapshot.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { unpack } from 'efrt'
import { format } from 'prettier'

const sources = [
  'simple-icons',
  '@lobehub/icons',
  'compromise',
  'an-array-of-english-words',
  '@cspell/dict-companies',
  '@cspell/dict-software-terms',
]
const dir = 'third_party/brands/'
const file = dir + 'catalog.json'
const fields = dir + 'technical.json'
const notices = dir + 'NOTICES.txt'
const lock = dir + 'sources.json'
const digest = (value) => createHash('sha256').update(value).digest('hex')
const json = (obj) => format(JSON.stringify(obj), { parser: 'json', printWidth: 105 })
const refresh = process.argv.includes('--refresh')
const reproduce = process.argv.includes('--reproduce')
const saved =
  refresh && !process.argv.includes('--pinned') ? null : JSON.parse(await readFile(lock, 'utf8'))

function verify(data, technical) {
  const seen = new Set()
  for (const list of [data.distinctive, data.ambiguous, data.fragments]) {
    for (const label of list) {
      assert.ok(valid(label), 'Invalid name: ' + label)
      const id = label.toLowerCase()
      assert.ok(!seen.has(id), 'Duplicate name: ' + label)
      seen.add(id)
    }
  }
  for (const name of ['perplexity', 'anthropic', 'openai', 'apple', 'microsoft', 'claude code', 'figma'])
    assert.ok(seen.has(name), name)
  assert.ok(seen.size > 3300 && seen.size <= 12000)
  assert.ok(data.ambiguous.length > 400)
  assert.ok(technical.products.length > 240 && technical.products.every((id) => seen.has(id)))
  assert.ok(
    technical.acronyms.length > 100 && technical.acronyms.every((id) => /^[A-Z][A-Z0-9]{2,7}$/.test(id)),
  )
  assert.ok(JSON.stringify(data).length < 320000)
  console.log(
    seen.size,
    'unique names including',
    data.ambiguous.length + data.fragments.length,
    'context-dependent entries',
  )
}
function valid(name) {
  return (
    name.length >= 3 &&
    name.length <= 64 &&
    /[a-z]/i.test(name) &&
    /^[a-z0-9][a-z0-9 .'&+!#:/-]*[a-z0-9+#]$/i.test(name) &&
    !name.includes('  ') &&
    !name.includes('://') &&
    !name.includes('*/')
  )
}

async function collect(tmp) {
  const metadata = {}
  const licenses = []
  function text(archive, ...paths) {
    return execFileSync('tar', ['-xOf', archive, ...paths], { encoding: 'utf8', maxBuffer: 6_000_000 })
  }
  async function load(name, license) {
    const spec = name + '@' + (saved?.sources[name].version ?? 'latest')
    // Only pack registry packages. Never install arbitrary peers or execute package code.
    const [pkg] = JSON.parse(
      execFileSync(
        'npm',
        [
          'pack',
          '--ignore-scripts',
          '--json',
          '--silent',
          '--pack-destination',
          tmp,
          ...(process.argv.includes('--offline') ? ['--offline'] : []),
          spec,
        ],
        { encoding: 'utf8', maxBuffer: 12_000_000 },
      ),
    )
    assert.equal(pkg.name, name)
    assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
    assert.match(pkg.filename, /^[\w.-]+\.tgz$/)
    const archive = join(tmp, pkg.filename)
    const bytes = await readFile(archive)
    assert.ok(bytes.length <= 25_000_000)
    const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
    assert.equal(integrity, pkg.integrity)
    if (saved) assert.equal(integrity, saved.sources[name].integrity)
    const info = JSON.parse(text(archive, 'package/package.json'))
    assert.equal(info.name, name)
    assert.equal(info.version, pkg.version)
    assert.equal(info.license, name === 'simple-icons' ? 'CC0-1.0' : 'MIT')
    metadata[name] = { version: pkg.version, integrity, license: info.license }
    const notice = text(archive, 'package/' + license).trim()
    assert.ok(notice.length > 850 && !notice.includes('*/'))
    licenses.push(name + '@' + pkg.version + ' · https://www.npmjs.com/package/' + name + '\n' + notice)
    return { archive, paths: pkg.files.map((f) => 'package/' + f.path) }
  }

  const icons = await load(sources[0], 'LICENSE.md')
  const entries = JSON.parse(text(icons.archive, 'package/data/simple-icons.json'))
  const products = await load(sources[1], 'LICENSE')
  const styles = products.paths.filter((path) => /^package\/es\/[\w-]+\/style\.mjs$/.test(path))
  const models = Array.from(
    text(products.archive, ...styles).matchAll(/^const TITLE = ("[^"\r\n]+");/gm),
    (m) => JSON.parse(m[1]),
  )
  const nlp = await load(sources[2], 'LICENSE')
  const lexicon = text(nlp.archive, 'package/src/shared/lexicon/_built.js').split('export default ')[1]
  const labels = JSON.parse(lexicon)
  const orgs = Object.keys(unpack(labels.Organization))
  const dictionary = await load(sources[3], 'license')
  const english = new Set(JSON.parse(text(dictionary.archive, 'package/index.json')))
  const companies = await load(sources[4], 'LICENSE')
  const tools = await load(sources[5], 'LICENSE')
  const spelling = (data) =>
    data.split(/\r?\n/).filter((word) => /^[A-Z][\w.-]{3,}$/.test(word) && /[a-z]/.test(word))
  const companyWords = spelling(text(companies.archive, 'package/dict/companies.txt'))
  const toolWords = spelling(text(tools.archive, 'package/dict/software-tools.txt'))
  assert.ok(companyWords.length > 800 && toolWords.length > 100)
  assert.ok(entries.length > 3000 && models.length > 250 && orgs.length > 250 && english.size > 200000)
  // A catalogue can also contain seasons, people, units, cities and everyday nouns.
  for (const type of ['City', 'Place', 'Region', 'FirstName', 'LastName', 'MaleName', 'FemaleName']) {
    for (const word of Object.keys(unpack(labels[type]))) {
      english.add(word)
      for (const part of word.split(' ')) english.add(part)
    }
  }
  const regions = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' })
  for (let i = 0; i < 26 * 26; i++) {
    const region = regions.of(String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)))
    if (region) english.add(region.toLowerCase())
  }
  // CSpell includes individual fragments of longer names (e.g. "America").
  // Require affirmative context for entries which have no second source.
  const names = new Map()
  for (const name of [
    ...entries.map((i) => i.title),
    ...models,
    ...entries.flatMap((i) => i.aliases?.aka ?? []),
    ...orgs.map((o) => o.replace(/\b\w/g, (c) => c.toUpperCase())),
  ]) {
    const title = name.trim().replace(/\s+/g, ' ')
    const key = title.toLowerCase()
    if (valid(title) && !names.has(key)) names.set(key, title)
  }
  const fragments = new Set()
  for (const label of [...companyWords, ...toolWords]) {
    const id = label.toLowerCase()
    if (valid(label) && !names.has(id)) {
      if (english.has(id)) fragments.add(id)
      names.set(id, label)
      english.add(id)
    }
  }
  const data = { distinctive: [], ambiguous: [], fragments: [] }
  for (const [key, title] of names) {
    const common =
      english.has(key) ||
      title.length <= 3 ||
      /^[A-Z]+$/.test(title) ||
      (key.includes(' ') && key.split(' ').every((w) => english.has(w)))
    data[fragments.has(key) ? 'fragments' : common ? 'ambiguous' : 'distinctive'].push(title)
  }
  data.distinctive.sort()
  data.ambiguous.sort()
  data.fragments.sort()
  // Keep the source category separate from the flat list. Titles from a
  // specialised catalogue are useful evidence for previously unseen compounds.
  const software = gunzipSync(
    execFileSync('tar', ['-xOf', tools.archive, 'package/dict/softwareTerms.txt.gz']),
    { maxOutputLength: 4_000_000 },
  ).toString('utf8')
  const acronyms = [
    software,
    text(tools.archive, 'package/dict/computing-acronyms.txt'),
    text(tools.archive, 'package/dict/software-tools.txt'),
  ]
    .join('\n')
    .split(/\r?\n/)
    .filter((word) => /^[A-Z][A-Z0-9]{2,7}$/.test(word) && !english.has(word.toLowerCase()))
  const technical = {
    products: [
      ...new Set(
        models
          .map((name) => name.trim().replace(/\s+/g, ' ').toLowerCase())
          .filter((name) => names.has(name)),
      ),
    ].sort(),
    acronyms: [...new Set(acronyms)].sort(),
  }
  verify(data, technical)
  const categories = await json(technical)
  const contents = await json(data)
  const notice =
    'Brand and product name index. No logos included. English word data used for ambiguity flags only.\n\n' +
    licenses.join('\n\n') +
    '\n'
  const provenance = await json({
    sources: metadata,
    raw: {
      icons: entries.length,
      ai: models.length,
      organizations: orgs.length,
      companyCandidates: companyWords.length,
      toolCandidates: toolWords.length,
    },
    dataSha256: digest(contents),
    technicalSha256: digest(categories),
    noticesSha256: digest(notice),
  })
  for (const [path, value] of [
    [file, contents],
    [fields, categories],
    [notices, notice],
    [lock, provenance],
  ]) {
    if (refresh) await writeFile(path, value)
    else assert.equal(digest(await readFile(path)), digest(value), path)
  }
}
if (refresh || reproduce) {
  await mkdir(dir, { recursive: true })
  const tmp = await mkdtemp(dir + '.download-')
  try {
    await collect(tmp)
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
} else {
  assert.deepEqual(Object.keys(saved.sources), sources)
  const data = await readFile(file)
  const technical = await readFile(fields)
  assert.equal(digest(technical), saved.technicalSha256)
  assert.equal(digest(data), saved.dataSha256)
  assert.equal(digest(await readFile(notices)), saved.noticesSha256)
  verify(JSON.parse(data), JSON.parse(technical))
}
