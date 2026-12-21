// Parse the pinned upstream rule literals as data. Never run third-party JavaScript.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { parsers } from 'prettier/plugins/babel'
import { format } from 'prettier'

const dir = 'third_party/immersive-translate/'
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
assert.equal(
  sha(await readFile(dir + 'LICENSE')),
  '1f256ecad192880510e84ad60474eab7589218784b9a50bc7ceee34c2b91f1d5',
)
const js = await readFile(dir + 'specialRules.js.txt')
assert.equal(sha(js), '1c9cd68e62304cdb37060844fe12f867fd0a725557b9f1d657899820ea680ce9')

function literal(node) {
  if (node.type === 'ArrayExpression') return node.elements.map(literal)
  if (node.type === 'ObjectExpression')
    return Object.fromEntries(
      node.properties.map((p) => {
        assert.equal(p.type, 'ObjectProperty')
        assert.equal(p.key.type, 'StringLiteral')
        return [p.key.value, literal(p.value)]
      }),
    )
  if (['StringLiteral', 'BooleanLiteral'].includes(node.type)) return node.value
  throw new Error('Expected a literal site rule')
}
const file = parsers.babel.parse(js.toString('utf8'))
const rules = literal(file.program.body[0].declarations[0].init)
assert.equal(rules.length, 54)

// Replace the old unanchored URL regexes with domain-boundary checks and
// explicit path patterns. Never search a query string for a domain.
const routes = {
  oldRedditCompact: [['old.reddit.com'], '/\\.compact$'],
  'finance.yahoo.com/$': [['finance.yahoo.com'], '^/$'],
  'www.bloomberg.com/[A-Za-z0-9]+$': [['www.bloomberg.com'], '^/[A-Za-z0-9]*$'],
  'translatewebpages.org/result/.+$': [['translatewebpages.org'], '^/result/.+'],
  'finance.yahoo.com/news': [['finance.yahoo.com'], '^/news(?:/|$)'],
  '.substack.com/': [['*.substack.com', 'substack.com']],
  'web.telegram.org/z/': [['web.telegram.org'], '^/(?:[akz]/|$)'],
  '.slack.com/': [['*.slack.com']],
  'stackexchange.com': [['stackexchange.com', '*.stackexchange.com']],
  '^https://www.google.': [
    [
      'www.google.com',
      'www.google.co.uk',
      'www.google.com.hk',
      'www.google.com.tw',
      'www.google.co.jp',
      'www.google.de',
      'www.google.fr',
      'www.google.ca',
      'www.google.com.au',
      'www.google.co.in',
      'www.google.es',
      'www.google.it',
    ],
  ],
  'www.pixelmator.com/community/': [['www.pixelmator.com'], '^/community(?:/|$)'],
  'notion.site': [['*.notion.site', 'notion.site']],
  'developer.apple.com/documentation': [['developer.apple.com'], '^/documentation(?:/|$)'],
}
const array = (value) => (value ? [value].flat() : [])
const clean = (value) => [...new Set(array(value).map((s) => s.trim()))]
const profiles = rules.map((raw) => {
  const route = raw.regex
    ? routes[raw.name === 'oldRedditCompact' ? raw.name : array(raw.regex)[0]]
    : undefined
  if (raw.regex) assert.ok(route, 'Unmapped route ' + raw.regex)
  const [hosts, path] = route ?? [[]]
  const include = clean([...array(raw.selectors), ...array(raw.containerSelectors)]).filter(
    (selector) =>
      // Drop legacy header/anonymous wrapper rules that also select author names.
      !(raw.hostname === 'www.facebook.com' && selector.includes('[role=article]')) &&
      !(raw.name === 'discord' && selector.includes('header-')) &&
      !(raw.hostname === 'mail.google.com' && selector === 'div[data-message-id]'),
  )
  if (raw.blockElements) {
    assert.equal(raw.hostname, 'mail.google.com')
    include.push(
      'div[data-message-id] :is(' + raw.blockElements.map((tag) => tag.toLowerCase()).join(',') + ')',
    )
  }
  return {
    hosts: clean([...array(raw.hostname), ...hosts]),
    path,
    include,
    exclude: raw.noTranslateSelectors,
    splitBreaks: raw.brToParagraph,
    multilingual: raw.detectLanguage,
  }
})
const json = await format(JSON.stringify(profiles), { parser: 'json', printWidth: 105 })
const out = dir + 'sites.json'
if (process.argv.includes('--check'))
  assert.equal(await readFile(out, 'utf8'), json, 'Run npm run import:sites')
else await writeFile(out, json)
console.log('Verified upstream rule data and', profiles.length, 'MPL site profiles.')
