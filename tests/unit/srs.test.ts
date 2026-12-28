import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildReviewQueue,
  formatBookmarksCSV,
  formatInterval,
  isDue,
  safeHttpUrl,
  sm2,
} from '../../src/shared/srs'
import type { Bookmark } from '../../src/shared/settings'

const DAY = 24 * 60 * 60 * 1000

test('sm2 handles legacy cards, increases intervals on Hard/Good/Easy, and resets on Again', () => {
  const now = 1_700_000_000_000

  // Legacy bookmark without SRS fields
  const again = sm2({}, 'again', now)
  assert.equal(again.reps, 0)
  assert.equal(again.interval, 0)
  assert.equal(again.lapses, 1)
  assert.ok(again.due > now && again.due < now + DAY)

  const hard1 = sm2({}, 'hard', now)
  assert.equal(hard1.reps, 1)
  assert.equal(hard1.interval, 1)
  assert.equal(hard1.due, now + 1 * DAY)
  assert.equal(hard1.lapses, 0)

  const good1 = sm2({}, 'good', now)
  assert.equal(good1.reps, 1)
  assert.equal(good1.interval, 1)
  assert.equal(good1.due, now + 1 * DAY)

  const easy1 = sm2({}, 'easy', now)
  assert.equal(easy1.reps, 1)
  assert.equal(easy1.interval, 4)
  assert.equal(easy1.due, now + 4 * DAY)
  assert.ok(easy1.ease > 2.5)

  // Second and third repetitions grow intervals
  const good2 = sm2(good1, 'good', now)
  assert.equal(good2.reps, 2)
  assert.equal(good2.interval, 6)
  assert.equal(good2.due, now + 6 * DAY)

  const hard3 = sm2(good2, 'hard', now)
  assert.equal(hard3.reps, 3)
  assert.ok(hard3.interval > good2.interval)

  const good3 = sm2(good2, 'good', now)
  assert.equal(good3.reps, 3)
  assert.equal(good3.interval, 15)

  const easy3 = sm2(good2, 'easy', now)
  assert.equal(easy3.reps, 3)
  assert.ok(easy3.interval > good3.interval)

  // Again on a mature card resets reps and interval to shortest step and increments lapses
  const lapsed = sm2(good3, 'again', now)
  assert.equal(lapsed.reps, 0)
  assert.equal(lapsed.interval, 0)
  assert.equal(lapsed.lapses, 1)
  assert.ok(lapsed.ease >= 1.3)
})

test('isDue defaults legacy cards to due and buildReviewQueue prioritizes due cards first', () => {
  const now = 1_700_000_000_000
  const base = {
    original: 'word',
    translation: '词',
    source: 'en' as const,
    target: 'zh-CN' as const,
  }
  const futureCard: Bookmark = { ...base, id: 'future', created: 1, due: now + 2 * DAY }
  const dueCard: Bookmark = { ...base, id: 'due', created: 2, due: now - 1000 }
  const legacyCard: Bookmark = { ...base, id: 'legacy', created: 3 }

  assert.equal(isDue(legacyCard, now), true)
  assert.equal(isDue(dueCard, now), true)
  assert.equal(isDue(futureCard, now), false)

  const queue = buildReviewQueue([futureCard, dueCard, legacyCard], now)
  assert.deepEqual(
    queue.map((c) => c.id),
    ['legacy', 'due'],
  )

  // When no cards are due, falls back to all cards sorted by earliest due
  const future2: Bookmark = { ...base, id: 'future2', created: 4, due: now + 1 * DAY }
  const fallback = buildReviewQueue([futureCard, future2], now)
  assert.deepEqual(
    fallback.map((c) => c.id),
    ['future2', 'future'],
  )
})

test('formatBookmarksCSV includes all 9 headers, quotes fields, and escapes formula prefixes', () => {
  const created = Date.UTC(2026, 0, 15, 12, 0, 0)
  const due = Date.UTC(2026, 0, 20, 12, 0, 0)
  const csv = formatBookmarksCSV([
    {
      id: '1',
      original: '=SUM(A1)',
      translation: 'Hello, "world"',
      source: 'en',
      target: 'zh-CN',
      created,
      context: '+context sentence',
      url: 'https://example.com/article?a=1',
      tags: ['reading', 'tech'],
      due,
    },
    {
      id: '2',
      original: 'legacy',
      translation: '旧词条',
      source: 'en',
      target: 'zh-CN',
      created,
    },
  ])

  assert.ok(csv.startsWith('\ufeff'))
  const lines = csv.slice(1).split('\r\n')
  assert.equal(lines[0], 'Original,Translation,From,To,Date,Context,Source URL,Tags,Next Review Date')
  assert.equal(
    lines[1],
    `"'=SUM(A1)","Hello, ""world""","en","zh-CN","2026-01-15T12:00:00.000Z","'+context sentence","https://example.com/article?a=1","reading; tech","2026-01-20T12:00:00.000Z"`,
  )
  assert.equal(lines[2], `"legacy","旧词条","en","zh-CN","2026-01-15T12:00:00.000Z","","","",""`)
})

test('formatInterval and safeHttpUrl handle edge cases cleanly', () => {
  assert.equal(formatInterval(0, 'en'), '10m')
  assert.equal(formatInterval(1, 'en'), '1d')
  assert.equal(formatInterval(6, 'zh'), '6 天')
  assert.equal(formatInterval(45, 'en'), '1.5mo')
  assert.equal(formatInterval(400, 'en'), '1.1y')

  assert.equal(safeHttpUrl('https://example.com/a'), 'https://example.com/a')
  assert.equal(safeHttpUrl('http://example.com/a'), 'http://example.com/a')
  assert.equal(safeHttpUrl('chrome-extension://abc/app.html'), undefined)
  assert.equal(safeHttpUrl('javascript:alert(1)'), undefined)
  assert.equal(safeHttpUrl('not a url'), undefined)
})
