import test from 'node:test'
import assert from 'node:assert/strict'
import { profileFor } from '../../src/content/sites'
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
  assert.equal(profileFor('seekingalpha.com', '/article/1')?.splitBreaks, true)
  assert.ok(!profileFor('discord.com', '/')?.include.some((selector) => selector.includes('header-')))
  assert.ok(
    !profileFor('www.facebook.com', '/')?.include.some((selector) =>
      selector.includes('[role=article]'),
    ),
  )
  assert.ok(!profileFor('mail.google.com', '/')?.include.includes('div[data-message-id]'))
})
