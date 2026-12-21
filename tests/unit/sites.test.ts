import test from 'node:test'
import assert from 'node:assert/strict'
import { profileFor, resolveSite } from '../../src/content/sites'
import {
  firstPartyRules,
  GOOGLE_REGIONAL_HOSTS,
  STACK_EXCHANGE_HOSTS,
} from '../../src/content/site-registry'
import { excluded, region } from '../../src/content/segments'
import { defaults } from '../../src/shared/settings'
import profiles from '../../third_party/immersive-translate/sites.json'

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
  for (const rule of firstPartyRules) {
    assert.ok(rule.hosts.length > 0)
    for (const selector of [...(rule.include ?? []), ...(rule.exclude ?? [])]) {
      assert.doesNotMatch(selector, /javascript:|^script|^iframe|:contains/i)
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

test('first-party registry covers all 13 newly added modern platforms with targeted selectors and exclusions', () => {
  const modernHosts = [
    'chatgpt.com',
    'claude.ai',
    'gemini.google.com',
    'huggingface.co',
    'medium.com',
    'dev.to',
    'developer.mozilla.org',
    'threads.net',
    'outlook.live.com',
    'wikipedia.org',
    'quora.com',
    'v2ex.com',
    'zhihu.com',
  ]
  for (const host of modernHosts) {
    const resolved = resolveSite(host, '/sample/path')
    assert.equal(resolved.knownSite, true, `${host} should be known`)
    assert.ok(resolved.profile, `${host} should resolve a profile`)
    assert.ok(resolved.include.length > 0, `${host} should have include selectors`)
    assert.ok(resolved.siteExclusions.length > 0, `${host} should have metadata exclusions`)
  }
  // Wildcard subdomains for modern platforms also resolve cleanly.
  assert.equal(resolveSite('en.wikipedia.org', '/wiki/Translation').knownSite, true)
  assert.equal(resolveSite('engineering.medium.com', '/post').knownSite, true)
  assert.equal(resolveSite('zhuanlan.zhihu.com', '/p/123').knownSite, true)
  assert.equal(resolveSite('www.threads.net', '/@user/post/1').independentPosts, true)
  // Article/doc sites keep independentPosts false so adjacent paragraph context works.
  assert.equal(resolveSite('developer.mozilla.org', '/en-US/docs/Web').independentPosts, false)
  assert.equal(resolveSite('en.wikipedia.org', '/wiki/DOM').independentPosts, false)
  // AI chat platforms set independentPosts true.
  assert.equal(resolveSite('chatgpt.com', '/c/123').independentPosts, true)
  assert.equal(resolveSite('claude.ai', '/chat/123').independentPosts, true)
  assert.equal(resolveSite('gemini.google.com', '/app').independentPosts, true)
})

test('regional Google domains and Stack Exchange sister domains share unified modern rules', () => {
  assert.equal(GOOGLE_REGIONAL_HOSTS.length, 12)
  const primaryGoogle = resolveSite('www.google.com', '/search')
  assert.equal(primaryGoogle.knownSite, true)
  assert.equal(primaryGoogle.independentPosts, true)
  assert.ok(primaryGoogle.include.includes('#rso'))
  assert.ok(!primaryGoogle.include.includes('.Uroaid'))
  assert.ok(!primaryGoogle.include.includes("div[data-content-feature='1']"))
  assert.ok(primaryGoogle.siteExclusions.includes('cite'))
  for (const host of GOOGLE_REGIONAL_HOSTS) {
    const resolved = resolveSite(host, '/search')
    assert.equal(resolved.include, primaryGoogle.include, host)
    assert.equal(resolved.siteExclusions, primaryGoogle.siteExclusions, host)
    assert.equal(resolved.independentPosts, true, host)
  }

  assert.equal(STACK_EXCHANGE_HOSTS.length, 6)
  const primarySO = resolveSite('stackoverflow.com', '/questions/1')
  assert.equal(primarySO.knownSite, true)
  assert.ok(primarySO.include.includes('.s-prose'))
  assert.ok(primarySO.siteExclusions.includes('.user-info'))
  for (const host of [
    'stackoverflow.com',
    'superuser.com',
    'askubuntu.com',
    'serverfault.com',
    'stackexchange.com',
    'math.stackexchange.com',
  ]) {
    const resolved = resolveSite(host, '/questions/1')
    assert.equal(resolved.include, primarySO.include, host)
    assert.equal(resolved.siteExclusions, primarySO.siteExclusions, host)
  }
})

test('Notion and Slack workspaces receive metadata exclusions while keeping content selectors', () => {
  for (const host of ['www.notion.so', 'team.notion.site', 'notion.site']) {
    const resolved = resolveSite(host, '/page-1')
    assert.equal(resolved.knownSite, true, host)
    assert.ok(resolved.include.includes('div[data-block-id]'), host)
    assert.ok(resolved.siteExclusions.includes('.notion-sidebar-container'), host)
    assert.ok(resolved.siteExclusions.includes('.notion-topbar'), host)
  }
  for (const host of ['work.slack.com', 'app.slack.com']) {
    const resolved = resolveSite(host, '/client/T1/C1')
    assert.equal(resolved.knownSite, true, host)
    assert.equal(resolved.independentPosts, true, host)
    assert.ok(resolved.include.includes('.p-rich_text_section'), host)
    assert.ok(resolved.siteExclusions.includes('.p-workspace__sidebar'), host)
    assert.ok(resolved.siteExclusions.includes('.c-timestamp'), host)
  }
})

test('stale hashed archive selectors are replaced and defunct archive hosts are suppressed', () => {
  // Defunct / overly broad hosts still exist in untouched MPL archive, but are suppressed by resolveSite.
  for (const host of [
    'www.getrevue.co',
    'zlibrary24tuxziyiyfr7zd46ytefdqbqd2axkmxm4o5374ptpc52fad.onion',
    'libreddit.de',
    'reader.960960.xyz',
  ]) {
    assert.ok(profileFor(host, '/'), `archive should remain untouched for ${host}`)
    const resolved = resolveSite(host, '/')
    assert.equal(resolved.profile, undefined, `${host} should be suppressed`)
    assert.equal(resolved.knownSite, false, `${host} should not be knownSite`)
    assert.equal(resolved.include, '', `${host} should have empty include`)
  }

  // Hashed CSS-module selectors from 2023 archive are replaced cleanly.
  assert.ok(!resolveSite('read.readwise.io', '/').include.includes('_titleRow_'))
  assert.ok(resolveSite('read.readwise.io', '/').include.includes('#document-text-content'))
  assert.ok(!resolveSite('www.producthunt.com', '/').include.includes('styles_htmlText__'))
  assert.ok(resolveSite('www.producthunt.com', '/').include.includes('[data-test=post-name]'))
  assert.ok(!resolveSite('app.daily.dev', '/').include.includes('markdown_markdown'))
  assert.ok(!resolveSite('kyivindependent.com', '/').include.includes('CardFeaturedBlock_'))
  assert.ok(!resolveSite('www.bloomberg.com', '/markets').include.includes('single-story-module__'))
})

test('resolveSite updates dynamically across SPA pathname transitions without module-load caching', () => {
  // finance.yahoo.com: / -> /news/story -> /quote/AAPL
  const yahooHome = resolveSite('finance.yahoo.com', '/')
  const yahooNews = resolveSite('finance.yahoo.com', '/news/story')
  const yahooQuote = resolveSite('finance.yahoo.com', '/quote/AAPL')
  assert.equal(yahooHome.include, 'h3')
  assert.equal(yahooHome.knownSite, true)
  assert.equal(yahooNews.include, '[role=article]')
  assert.equal(yahooNews.knownSite, true)
  assert.equal(yahooQuote.include, '')
  assert.equal(yahooQuote.knownSite, false)

  // www.bloomberg.com: /markets (matches ^/[A-Za-z0-9]*$) -> /news/articles/2026-01-01/story
  const bloombergHome = resolveSite('www.bloomberg.com', '/markets')
  const bloombergArticle = resolveSite('www.bloomberg.com', '/news/articles/2026-01-01/story')
  assert.equal(bloombergHome.knownSite, true)
  assert.ok(bloombergHome.siteExclusions.includes('time'))
  assert.equal(bloombergArticle.knownSite, false)
  assert.equal(bloombergArticle.siteExclusions, '')

  // web.telegram.org: /k/ (matches ^/(?:[akz]/|$)) -> /other
  const telegramChat = resolveSite('web.telegram.org', '/k/')
  const telegramOther = resolveSite('web.telegram.org', '/other')
  assert.equal(telegramChat.knownSite, true)
  assert.equal(telegramChat.independentPosts, true)
  assert.ok(telegramChat.siteExclusions.includes('.peer-title'))
  assert.equal(telegramOther.knownSite, false)
  assert.equal(telegramOther.independentPosts, false)
  assert.equal(telegramOther.siteExclusions, '')

  // developer.apple.com: / -> /documentation/swift
  const appleHome = resolveSite('developer.apple.com', '/')
  const appleDocs = resolveSite('developer.apple.com', '/documentation/swift')
  assert.equal(appleHome.knownSite, false)
  assert.equal(appleDocs.knownSite, true)
  assert.ok(appleDocs.include.includes('.contenttable .content'))

  // old.reddit.com: /r/foo/ -> /r/foo/.compact
  const redditDefault = resolveSite('old.reddit.com', '/r/foo/')
  const redditCompact = resolveSite('old.reddit.com', '/r/foo/.compact')
  assert.ok(redditDefault.include.includes('p.title > a'))
  assert.ok(redditCompact.include.includes('.usertext-body'))
  assert.ok(redditCompact.siteExclusions.includes('a.author'))
})

test('plain-text pre archive contradiction is resolved for mail.jabber.org and antirez.com only', () => {
  for (const host of ['mail.jabber.org', 'antirez.com']) {
    const resolved = resolveSite(host, '/post/1')
    assert.equal(resolved.knownSite, true, host)
    assert.equal(resolved.include, 'pre', host)
    assert.equal(resolved.allowPre, true, host)
    const skip = excluded(undefined, false, false, resolved).split(',')
    assert.ok(!skip.includes('pre'), `${host} should allow <pre> elements`)
    assert.ok(skip.includes('code'), `${host} should still exclude <code> elements`)
  }
  for (const host of ['github.com', 'chatgpt.com', 'example.com']) {
    const resolved = resolveSite(host, '/')
    assert.equal(resolved.allowPre, false, host)
    const skip = excluded(undefined, false, false, resolved).split(',')
    assert.ok(skip.includes('pre'), `${host} must keep <pre> excluded`)
  }
})

test('user custom rules retain higher priority than first-party and archived site rules', () => {
  const resolved = resolveSite('chatgpt.com', '/c/1')
  const customRule = {
    domain: 'chatgpt.com',
    action: 'manual' as const,
    include: '.my-custom-body',
    exclude: '.my-custom-skip',
  }
  assert.equal(region(defaults(), customRule, resolved), '.my-custom-body')
  const skip = excluded(customRule, false, false, resolved)
  assert.ok(skip.includes('.my-custom-skip'))
})
