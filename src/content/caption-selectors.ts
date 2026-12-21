// The reader leaves the original cues to the player even when captions are off.
export const players = [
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
  '.rc-CaptionsOverlay .caption-text',
  '.rc-CaptionsOverlay [data-testid="captions-text"]',
]

export type MeetingRule = {
  exact?: readonly string[]
  suffix?: readonly string[]
  selector: string
}

export const meetings: readonly MeetingRule[] = [
  { exact: ['meet.google.com'], selector: '.iOzk7,.ygicle' },
  {
    exact: ['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft'],
    selector: '[data-tid="closed-caption-text"]',
  },
  {
    suffix: ['zoom.us'],
    selector: '.live-transcription-subtitle__item,.closed-caption-subtitle__item',
  },
  {
    suffix: ['webex.com'],
    selector: '[data-test="closed-caption-text"],.closed-caption-text,.captions-text',
  },
]

export function meetingSelector(hostname: string): string | undefined {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')
  if (!host) return undefined
  for (const entry of meetings) {
    if (entry.exact?.includes(host)) return entry.selector
    if (entry.suffix?.some((domain) => host === domain || host.endsWith('.' + domain)))
      return entry.selector
  }
  return undefined
}

export const xCaptions =
  ':is([data-testid=videoPlayer],[data-testid=videoComponent]) :is([data-testid=videoCaptions],[data-testid=videoCaption],[data-testid=videoSubtitle],[data-testid=videoSubtitles])'
