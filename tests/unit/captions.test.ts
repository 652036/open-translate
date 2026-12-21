import test from 'node:test'
import assert from 'node:assert/strict'
import { meetings, meetingSelector, players, xCaptions } from '../../src/content/caption-selectors'
import { defaults, importPreferences, normalizeSettings, portable } from '../../src/shared/settings'

test('meeting pattern registry matches exact hosts and subdomains while rejecting lookalikes', () => {
  assert.ok(meetings.length >= 4)
  assert.equal(meetingSelector('meet.google.com'), '.iOzk7,.ygicle')
  for (const host of ['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft']) {
    assert.equal(meetingSelector(host), '[data-tid="closed-caption-text"]', host)
  }
  for (const host of ['app.zoom.us', 'company.zoom.us', 'sub.company.zoom.us', 'ZOOM.US.']) {
    assert.equal(
      meetingSelector(host),
      '.live-transcription-subtitle__item,.closed-caption-subtitle__item',
      host,
    )
  }
  for (const host of ['company.webex.com', 'meet.webex.com', 'webex.com']) {
    assert.ok(meetingSelector(host)?.includes('closed-caption-text'), host)
  }
  for (const host of [
    '',
    'example.com',
    'notzoom.us',
    'zoom.us.evil.example',
    'evil-webex.com',
    'webex.com.example.org',
    'sub.meet.google.com',
    'teams.cloud.microsoft.example.com',
  ]) {
    assert.equal(meetingSelector(host), undefined, host)
  }
})

test('built-in player selectors cover major streaming and course platforms alongside existing players', () => {
  const expected = [
    '.ytp-caption-segment',
    '.player-timedtext-text-container',
    '.vjs-text-track-display .vjs-text-track-cue',
    '.bpx-player-subtitle-panel-text',
    '.bilibili-player-video-subtitle-panel-text',
    '.dplayer-subtitle',
    '.plyr__captions .plyr__caption',
    '[data-purpose="captions-cue-text"]',
    '.vp-captions',
    '.player-captions-container__caption-line',
    '.atvwebplayersdk-captions-text',
    '.dss-subtitle-renderer-cue',
    '.rc-VideoCaptions .caption-text',
  ]
  for (const selector of expected) {
    assert.ok(players.includes(selector), `missing built-in player selector: ${selector}`)
  }
  assert.ok(xCaptions.includes('videoCaptions'))
})

test('caption appearance settings validate hex colors, clamp numeric ranges, and survive portable import/export', () => {
  const base = defaults()
  assert.equal(base.captionColor, '#ffffff')
  assert.equal(base.captionBgOpacity, 90)
  assert.equal(base.captionOffset, 0)
  assert.equal(base.captionHideOriginal, false)

  const custom = normalizeSettings({
    captionScale: 135,
    captionColor: '#FFE066',
    captionBgOpacity: 65,
    captionOffset: 18,
    captionHideOriginal: true,
  })
  assert.equal(custom.captionScale, 135)
  assert.equal(custom.captionColor, '#ffe066')
  assert.equal(custom.captionBgOpacity, 65)
  assert.equal(custom.captionOffset, 18)
  assert.equal(custom.captionHideOriginal, true)

  const exported = portable(custom)
  const imported = importPreferences({ version: 1, preferences: exported }, base)
  assert.equal(imported.captionScale, 135)
  assert.equal(imported.captionColor, '#ffe066')
  assert.equal(imported.captionBgOpacity, 65)
  assert.equal(imported.captionOffset, 18)
  assert.equal(imported.captionHideOriginal, true)

  const invalid = normalizeSettings({
    captionColor: 'red;background:url(x)',
    captionBgOpacity: 250,
    captionOffset: 99,
    captionHideOriginal: 'yes',
  })
  assert.equal(invalid.captionColor, '#ffffff')
  assert.equal(invalid.captionBgOpacity, 100)
  assert.equal(invalid.captionOffset, 40)
  assert.equal(invalid.captionHideOriginal, false)

  const lowerBound = normalizeSettings({
    captionColor: '#fff',
    captionBgOpacity: -20,
    captionOffset: -50,
  })
  assert.equal(lowerBound.captionColor, '#ffffff')
  assert.equal(lowerBound.captionBgOpacity, 0)
  assert.equal(lowerBound.captionOffset, -10)

  const fallback = importPreferences({ version: 1, preferences: {} }, custom)
  assert.equal(fallback.captionColor, '#ffffff')
  assert.equal(fallback.captionBgOpacity, 90)
  assert.equal(fallback.captionOffset, 0)
  assert.equal(fallback.captionHideOriginal, false)
})
