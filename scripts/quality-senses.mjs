// Offline diagnostic. The corpus is supplied locally by the developer.
// Count interventions, not semantic accuracy. No sentence is sent to a provider.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { unzipSync, strFromU8 } from 'fflate'
import { needsSense, selectionWindow, senseHints } from '../src/shared/senses.ts'
import { maskTerms } from '../src/shared/text.ts'
import { protectBrands, protectTechnical, technicalContext } from '../src/shared/brands.ts'

const path = process.argv[2]
if (!path) throw new Error('Supply the local path to cmn-eng.zip from manythings.org/anki/')
const bytes = await readFile(path)
const file = unzipSync(bytes, {
  filter: (entry) => entry.name === 'cmn.txt' && entry.originalSize <= 64 * 1024 * 1024,
})['cmn.txt']
if (!file) throw new Error('Expected cmn.txt (up to 64 MiB)')
const lines = strFromU8(file).trim().split(/\r?\n/)
const selected = [],
  paragraphs = []
const brands = []
const technical = []
let matches = 0,
  words = 0
const webMT = { source: 'auto', webMT: true }
for (const [index, row] of lines.entries()) {
  const [source] = row.split('\t')
  const matched = []
  protectBrands(source, (name) => {
    matched.push(name)
    return name
  })
  if (matched.length) brands.push({ line: index + 1, names: matched })
  const terms = []
  protectTechnical(
    source,
    (name) => {
      terms.push(name)
      return '⟦0⟧'
    },
    technicalContext(source),
  )
  if (terms.length) technical.push({ line: index + 1, terms })
  if (!needsSense(source, 'auto', 'zh-CN')) continue
  matches++
  const line = maskTerms(source, [], 'zh-CN', webMT)
  if (line.restore(line.masked) !== source) paragraphs.push(index + 1)
  for (const match of source.matchAll(/\b[A-Za-z]+\b/g)) {
    const word = match[0]
    if (!needsSense(word, 'auto', 'zh-CN')) continue
    words++
    const senses = senseHints(word, selectionWindow(source, match.index, match.index + word.length))
    const protection = maskTerms(word, [], 'zh-CN', { ...webMT, senses })
    if (protection.masked !== word)
      selected.push({
        line: index + 1,
        offset: match.index,
        word,
        choice: protection.restore(protection.masked),
      })
  }
}
console.log(
  JSON.stringify(
    {
      sha256: createHash('sha256').update(bytes).digest('hex'),
      rows: lines.length,
      matchingRows: matches,
      matchingWords: words,
      selectedWordsResolved: selected.length,
      correspondingRows: new Set(selected.map((r) => r.line)).size,
      paragraphChanges: paragraphs.length,
      brandRows: brands.length,
      technicalRows: technical.length,
      ...(process.argv.includes('--details') ? { selected, paragraphs, brands, technical } : {}),
    },
    null,
    2,
  ),
)
