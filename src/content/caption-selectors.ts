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
]
export const meetings: Record<string, string> = {
  'meet.google.com': '.iOzk7,.ygicle',
  'teams.microsoft.com': '[data-tid="closed-caption-text"]',
  'teams.live.com': '[data-tid="closed-caption-text"]',
  'teams.cloud.microsoft': '[data-tid="closed-caption-text"]',
  'app.zoom.us': '.live-transcription-subtitle__item,.closed-caption-subtitle__item',
}
export function meetingSelector(host: string): string | undefined {
  const normalized = host.toLowerCase()
  if (Object.hasOwn(meetings, normalized)) return meetings[normalized]
  if (/(?:^|\.)teams\.cloud\.microsoft$/.test(normalized)) return meetings['teams.cloud.microsoft']
  if (/(?:^|\.)zoom\.us$/.test(normalized)) return meetings['app.zoom.us']
  return undefined
}
export const xCaptions =
  ':is([data-testid=videoPlayer],[data-testid=videoComponent]) :is([data-testid=videoCaptions],[data-testid=videoCaption],[data-testid=videoSubtitle],[data-testid=videoSubtitles])'
