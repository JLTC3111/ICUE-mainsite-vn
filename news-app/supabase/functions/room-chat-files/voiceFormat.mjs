export const VOICE_DURATION_MS = 60_000
export const VOICE_LIMIT = 1_000_000
export const VOICE_WAVEFORM_BARS = 48
export const VOICE_OUTPUT_MIME = 'audio/mpeg'

export const VOICE_INPUT_EXTENSIONS = Object.freeze({
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
})

export const voiceMime = type => type?.split(';')[0].trim().toLowerCase()
