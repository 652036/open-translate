// Count how much raw terminology remains visible to a translation service.
// This offline diagnostic reads local Markdown. It never prints source text.
import { readFile } from 'node:fs/promises'
import { maskTerms } from '../src/shared/text.ts'

const files = process.argv.slice(2)
if (!files.length) throw Error('Supply paths to local English Markdown files')
const terms =
  /\b(?:Gemini|[Aa]gents?|SDKs?|CLI|APIs?|MCP|ADK|LLMs?|GPT|OpenAI|Anthropic|Claude|Google|Microsoft|Python|LangChain|Copilot)\b/g
const groups = new Map()
function count(text, field) {
  for (const match of text.matchAll(terms)) {
    const word = match[0].toLowerCase()
    const entry = groups.get(word) ?? { source: 0, unmasked: 0 }
    entry[field]++
    groups.set(word, entry)
  }
}
let paragraphs = 0
for (const file of files) {
  const text = await readFile(file, 'utf8')
  const cleaned = text
    .replace(/```[\s\S]*?```/g, '\n\n')
    .replace(/<[^>\n]*>/g, '')
    .replace(/!\[[^\]\n]*\]\([^\n)]*\)/g, '')
    .replace(/\[([^\]\n]+)\]\([^\n)]*\)/g, '$1')
    .replace(/`[^`\n]+`/g, '')
    .replace(/https?:\/\/[^\s]+/g, '')
    .replace(/[*_]/g, '')
  for (const paragraph of cleaned.split(/\n\s*\n/)) {
    const source = paragraph.replace(/\s+/g, ' ').trim()
    if (!/[A-Za-z]/.test(source) || source.length >= 2000) continue
    paragraphs++
    count(source, 'source')
    count(maskTerms(source, [], 'zh-CN', { source: 'auto', webMT: true }).masked, 'unmasked')
  }
}
const result = Object.fromEntries(
  [...groups]
    .sort()
    .map(([word, { source, unmasked }]) => [word, { source, protected: source - unmasked }]),
)
console.log(JSON.stringify({ files: files.length, paragraphs, terms: result }, null, 2))
