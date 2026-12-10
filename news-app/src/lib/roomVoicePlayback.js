const SPEED_KEY = 'icue.room.voice.speed'
export const VOICE_SPEEDS = [1, 1.5, 2]

export function createRoomVoicePlayback() {
  let active, speed = 1
  try {
    const saved = Number(localStorage.getItem(SPEED_KEY))
    if (VOICE_SPEEDS.includes(saved)) speed = saved
  } catch { /* Keep the preference in memory. */ }
  return {
    claim(stop) {
      if (active !== stop) active?.()
      active = stop
    },
    release(stop) { if (active === stop) active = null },
    stop() { active?.() },
    get speed() { return speed },
    rememberSpeed(value) {
      if (!VOICE_SPEEDS.includes(value)) return
      speed = value
      try { localStorage.setItem(SPEED_KEY, String(value)) } catch { /* Keep the preference in memory. */ }
    },
  }
}

export function voiceTime(seconds) {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}
