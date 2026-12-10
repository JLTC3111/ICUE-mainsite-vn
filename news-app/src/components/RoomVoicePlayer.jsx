import { memo, useLayoutEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { readRoomMedia } from '../lib/roomChat'
import { VOICE_SPEEDS, voiceTime } from '../lib/roomVoicePlayback'

const VoiceBars = memo(function VoiceBars({ waveform }) {
  return waveform.map((level, index) => <i key={index} style={{ '--voice-height': level, '--voice-at': index / waveform.length * 100 }} />)
})

export default function RoomVoicePlayer({ playback, voice, labels, source, roomId, userId, fileId, onUnavailable }) {
  const duration = voice.durationMs / 1000
  const [time, setTime] = useState(0), [phase, setPhase] = useState('idle')
  const [speed, setSpeed] = useState(() => playback.speed)
  const current = useRef(null), cursor = useRef(0)
  useLayoutEffect(() => () => current.current?.dispose(true), [playback, roomId, userId, fileId, source])

  function position(value) {
    cursor.current = Math.max(0, Math.min(duration, value))
    setTime(cursor.current)
  }
  function seek(value) {
    position(value)
    current.current?.seek(cursor.current)
  }
  function changeSpeed(value) {
    playback.rememberSpeed(value)
    setSpeed(value)
    current.current?.setRate(value)
  }
  async function play(resource) {
    try {
      await resource.audio.play()
    } catch (error) {
      if (current.current !== resource) return
      if (error.name === 'NotAllowedError') setPhase('ready')
      else {
        resource.dispose()
        setPhase('failed')
      }
    }
  }
  async function toggle() {
    const loaded = current.current
    if (loaded) {
      if (phase === 'loading') { loaded.dispose(); return }
      if (!loaded.audio.paused) { loaded.audio.pause(); return }
      void play(loaded)
      return
    }
    if (cursor.current >= duration) position(0)
    const audio = new Audio(), controller = new AbortController()
    const resource = {
      audio, url: null,
      seek(value) { if (audio.readyState >= 1) audio.currentTime = value },
      setRate(value) { audio.playbackRate = value },
      dispose(quiet = false) {
        if (current.current !== resource) return
        current.current = null
        controller.abort()
        audio.onloadedmetadata = audio.ontimeupdate = audio.onplaying = audio.onpause = audio.onended = audio.onerror = null
        audio.pause()
        audio.removeAttribute('src')
        audio.load()
        if (resource.url) URL.revokeObjectURL(resource.url)
        playback.release(resource.dispose)
        if (!quiet) setPhase('idle')
      },
    }
    current.current = resource
    playback.claim(resource.dispose)
    setPhase('loading')
    setSpeed(playback.speed)
    audio.preload = 'none'
    audio.playbackRate = playback.speed
    audio.onloadedmetadata = () => {
      if (cursor.current > 0) audio.currentTime = Math.min(cursor.current, audio.duration || duration)
    }
    audio.ontimeupdate = () => position(audio.currentTime)
    audio.onplaying = () => setPhase('playing')
    audio.onpause = () => { if (current.current === resource) setPhase('ready') }
    audio.onended = () => { position(duration); resource.dispose() }
    audio.onerror = () => { resource.dispose(); setPhase('failed') }
    try {
      const bytes = source || await readRoomMedia(roomId, fileId, false, { signal: controller.signal, accountId: userId })
      if (current.current !== resource) return
      resource.url = URL.createObjectURL(bytes)
      audio.src = resource.url
      void play(resource)
    } catch (error) {
      if (current.current !== resource) return
      resource.dispose()
      setPhase('failed')
      if ([401, 403].includes(error.status)) void onUnavailable?.()
    }
  }

  const playLabel = phase === 'loading' ? labels.voiceCancelPlayback : phase === 'playing' ? labels.voicePause
    : phase === 'failed' ? labels.voiceRetryPlayback : labels.voicePlay
  const totalLabel = voiceTime(Math.ceil(duration))
  const elapsedLabel = time >= duration ? totalLabel : voiceTime(time)
  return <div className="room-voice" data-voice-state={phase} role="group" aria-label={source ? labels.voicePreview : labels.voiceMessage}>
    <button className="room-voice__play" type="button" aria-label={playLabel} title={playLabel} onClick={() => void toggle()}>
      {phase === 'playing' ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
    </button>
    <div className="room-voice__timeline">
      <div className="room-voice__wave" style={{ '--voice-played': time / duration * 100 }}>
        <div className="room-voice__bars" aria-hidden="true"><VoiceBars waveform={voice.waveform} /></div>
        <input type="range" min="0" max={duration} step="any" value={time} aria-label={labels.voiceSeek}
          aria-valuetext={`${elapsedLabel} / ${totalLabel}`} onChange={event => seek(Number(event.target.value))} />
      </div>
      <span className="room-voice__time">{elapsedLabel} <span aria-hidden="true">/</span> {totalLabel}</span>
    </div>
    <select className="room-voice__speed" aria-label={labels.voiceSpeed} value={speed}
      onChange={event => changeSpeed(Number(event.target.value))}>
      {VOICE_SPEEDS.map(rate => <option key={rate} value={rate}>{rate === 1.5 ? labels.voiceOneAndHalf : `${rate}×`}</option>)}
    </select>
    {['failed', 'loading'].includes(phase) && <span className="room-voice__status" role="status">
      {phase === 'failed' ? labels.voicePlaybackError : labels.voiceLoading}
    </span>}
  </div>
}
