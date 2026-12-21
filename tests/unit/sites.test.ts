import test from 'node:test'
import assert from 'node:assert/strict'
import {
  independentPosts,
  knownSite,
  profileFor,
  site,
  siteExclusions,
  siteRegion,
} from '../../src/content/sites'
import profiles from '../../third_party/immersive-translate/sites.json'

function isValidCssSelectorSyntax(selector: string): boolean {
  const trimmed = selector.trim()
  if (!trimmed) return false
  // Check balanced brackets, parentheses, and quotes while splitting top-level commas.
  let depthParen = 0
  let depthBracket = 0
  let quote: string | null = null
  const parts: string[] = []
  let start = 0
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === '[') depthBracket++
    else if (ch === ']') {
      if (--depthBracket < 0) return false
    } else if (ch === '(') depthParen++
    else if (ch === ')') {
      if (--depthParen < 0) return false
    } else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
      parts.push(trimmed.slice(start, i).trim())
      start = i + 1
    }
  }
  if (quote || depthParen !== 0 || depthBracket !== 0) return false
  parts.push(trimmed.slice(start).trim())
  for (const part of parts) {
    if (!part) return false
    // Disallow leading/trailing combinators or consecutive combinators like ">>" or "> +".
    if (/^[>+~]|[>+~]$/.test(part)) return false
    if (/[>+~]\s*[>+~]/.test(part)) return false
    // Disallow invalid characters outside quotes/brackets.
    const stripped = part
      .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
      .replace(/\[[^\]]*\]/g, 'a')
    if (/[^a-zA-Z0-9_\-.*#:,>+~\s()|]/.test(stripped)) return false
    if (/:(?:contains|has-text)\b/i.test(stripped)) return false
  }
  return true
}

function withMockLocationAndDocument<T>(
  host: string,
  pathname: string,
  validSelectors: (s: string) => boolean,
  matchedSelector: (s: string) => boolean,
  fn: () => T,
): T {
  const prevLocation = globalThis.location
  const prevDocument = globalThis.document
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { hostname: host, pathname, search: '' },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createDocumentFragment() {
        return {
          querySelector(sel: string) {
            if (!validSelectors(sel)) throw new SyntaxError(`Invalid selector: ${sel}`)
            return null
          },
        }
      },
      querySelector(sel: string) {
        if (!validSelectors(sel)) throw new SyntaxError(`Invalid selector: ${sel}`)
        return matchedSelector(sel) ? ({} as Element) : null
      },
    },
  })
  try {
    return fn()
  } finally {
    if (prevLocation === undefined) delete (globalThis as { location?: Location }).location
    else Object.defineProperty(globalThis, 'location', { configurable: true, value: prevLocation })
    if (prevDocument === undefined) delete (globalThis as { document?: Document }).document
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDocument })
  }
}

test('archived site profiles match host boundaries and ordered path variants', () => {
  assert.equal(profiles.length, 54)
  assert.ok(profileFor('old.reddit.com', '/r/foo/.compact')?.include.includes('.usertext-body'))
  assert.ok(profileFor('old.reddit.com', '/r/foo/')?.include.includes('p.title > a'))
  assert.ok(profileFor('finance.yahoo.com', '/')?.include.includes('h3'))
  assert.ok(profileFor('finance.yahoo.com', '/news/story')?.include.includes('[role=article]'))
  assert.ok(profileFor('web.telegram.org', '/a/')?.include.includes('.text-content'))
  assert.ok(profileFor('web.telegram.org', '/k/')?.multilingual)
  for (const host of [
    'developer.apple.com',
    'www.notion.so',
    'ideas.notion.site',
    'work.slack.com',
    'personal.substack.com',
    'en.stackexchange.com',
    'www.google.co.uk',
    'github.com',
  ])
    assert.ok(profileFor(host, '/documentation/swift'), host)
  for (const host of [
    'notgithub.com',
    'github.com.example.org',
    'unrelatedsubstack.com',
    'notion.site.example.com',
    'www.google.com.evil.example',
    'slack.com',
    'constructor',
    'reader.example.org',
  ])
    assert.equal(profileFor(host, '/news/github.com'), undefined, host)
  assert.equal(profileFor('finance.yahoo.com', '/newsletter'), undefined)
  assert.equal(profileFor('developer.apple.com', '/other/documentation'), undefined)
  assert.equal(profileFor('www.pixelmator.com', '/community2'), undefined)
})
test('site data does not contain scripts or old account selectors', () => {
  for (const profile of profiles) {
    assert.ok(profile.hosts.length > 0)
    for (const selector of [...profile.include, ...(profile.exclude ?? [])]) {
      assert.doesNotMatch(selector, /javascript:|^script|^iframe|:contains|^\[role=article\] >/i)
      assert.ok(selector.trim().length)
    }
  }
  assert.equal(profileFor('seekingalpha.com', '/article/1')?.splitBreaks, true)
  assert.ok(!profileFor('discord.com', '/')?.include.some((selector) => selector.includes('header-')))
  assert.ok(
    !profileFor('www.facebook.com', '/')?.include.some((selector) =>
      selector.includes('[role=article]'),
    ),
  )
  assert.ok(!profileFor('mail.google.com', '/')?.include.includes('div[data-message-id]'))
})

test('all 54 site profiles in sites.json have valid CSS selector syntax', () => {
  for (const profile of profiles) {
    for (const selector of [...profile.include, ...(profile.exclude ?? [])]) {
      assert.ok(
        isValidCssSelectorSyntax(selector),
        `Invalid CSS selector "${selector}" in profile for ${profile.hosts.join(', ')}`,
      )
    }
  }
})

test('all 8 path-scoped site profiles resolve dynamically after SPA navigation', () => {
  const pathScoped = profiles.filter((p) => 'path' in p && typeof p.path === 'string')
  assert.equal(pathScoped.length, 8)

  const transitions: Array<{
    host: string
    beforePath: string
    afterPath: string
    expectedInclude: string
    expectMultilingual?: boolean
    beforeKnown?: boolean
  }> = [
    {
      host: 'old.reddit.com',
      beforePath: '/r/foo/',
      afterPath: '/r/foo/.compact',
      expectedInclude: '.usertext-body',
      expectMultilingual: true,
      beforeKnown: true,
    },
    {
      host: 'finance.yahoo.com',
      beforePath: '/newsletter',
      afterPath: '/',
      expectedInclude: 'h3',
    },
    {
      host: 'www.bloomberg.com',
      beforePath: '/news/articles/123',
      afterPath: '/markets',
      expectedInclude: 'article h3',
    },
    {
      host: 'translatewebpages.org',
      beforePath: '/',
      afterPath: '/result/123',
      expectedInclude: 'div',
    },
    {
      host: 'finance.yahoo.com',
      beforePath: '/newsletter',
      afterPath: '/news/story',
      expectedInclude: '[role=article]',
    },
    {
      host: 'web.telegram.org',
      beforePath: '/faq',
      afterPath: '/a/',
      expectedInclude: '.text-content',
      expectMultilingual: true,
      beforeKnown: true,
    },
    {
      host: 'www.pixelmator.com',
      beforePath: '/community2',
      afterPath: '/community/topic',
      expectedInclude: '.topic-title',
    },
    {
      host: 'developer.apple.com',
      beforePath: '/design/',
      afterPath: '/documentation/swift',
      expectedInclude: 'h3.title',
    },
  ]

  assert.equal(transitions.length, 8)

  for (const t of transitions) {
    withMockLocationAndDocument(
      t.host,
      t.beforePath,
      isValidCssSelectorSyntax,
      (sel) => sel !== '#mastodon' && !sel.startsWith('meta['),
      () => {
        const loc = globalThis.location as { hostname: string; pathname: string }
        if (!t.beforeKnown) {
          assert.equal(site(), undefined, `${t.host}${t.beforePath} should not match`)
          assert.equal(knownSite(), false, `${t.host}${t.beforePath} should not be a known site`)
          assert.equal(siteRegion(), '', `${t.host}${t.beforePath} should have empty siteRegion`)
        } else {
          assert.ok(
            !siteRegion()
              .split(',')
              .map((s) => s.trim())
              .includes(t.expectedInclude),
            `${t.host}${t.beforePath} should not include ${t.expectedInclude}`,
          )
        }

        // Simulate client-side SPA navigation without reloading the module
        loc.pathname = t.afterPath

        const matched = site()
        assert.ok(matched, `${t.host}${t.afterPath} should match a profile`)
        assert.equal(knownSite(), true, `${t.host}${t.afterPath} should be a known site`)
        assert.ok(
          siteRegion()
            .split(',')
            .map((s) => s.trim())
            .includes(t.expectedInclude),
          `${t.host}${t.afterPath} siteRegion should include ${t.expectedInclude}`,
        )
        if (t.expectMultilingual) {
          assert.equal(independentPosts(), true)
          assert.ok(siteExclusions().includes('time,[role=toolbar]'))
        } else {
          assert.equal(independentPosts(), false)
        }
      },
    )
  }
})

test('siteRegion ignores malformed selectors without throwing SyntaxError', () => {
  withMockLocationAndDocument(
    'example.com',
    '/page',
    isValidCssSelectorSyntax,
    (sel) => sel === '.good',
    () => {
      const region = siteRegion('example.com', '/page', {
        hosts: ['example.com'],
        include: ['[unclosed', '.good', 'div >'],
      })
      assert.equal(region, '.good')

      const empty = siteRegion('example.com', '/page', {
        hosts: ['example.com'],
        include: ['[unclosed', 'div >'],
      })
      assert.equal(empty, '')
    },
  )
})
