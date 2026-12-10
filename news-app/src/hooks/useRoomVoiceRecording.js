import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { VOICE_DURATION_MS, VOICE_INPUT_EXTENSIONS, VOICE_LIMIT, VOICE_WAVEFORM_BARS, voiceMime } from '../../supabase/functions/room-chat-files/voiceFormat.mjs'

const RECORDING_TYPES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4']
// Keep a little room for a recorder's final packet. The server checks decoded duration.
const STOP_AT_MS = VOICE_DURATION_MS - 300
let microphone

function releaseHardware(session) {
  session.stream?.getTracks().forEach(track => {
    track.removeEventListener('ended', session.revoked)
    track.stop()
  })
  session.stream = null
  session.permission?.removeEventListener('change', session.permissionChanged)
  session.permission = null
  if (session.context) void session.context.close().catch(() => {})
  session.context = null
  session.analyser = null
  if (microphone === session && !session.requesting) microphone = null
}

function dispose(session) {
  if (!session) return
  clearTimeout(session.timer)
  try {
    if (session.recorder) {
      session.recorder.ondataavailable = session.recorder.onstop = session.recorder.onerror = null
      if (session.recorder.state !== 'inactive') session.recorder.stop()
    }
  } catch { /* The device may have stopped the recorder already. */ }
  finally { releaseHardware(session) }
}

function stopRecording(session, timeout) {
  clearTimeout(session.timer)
  session.duration = performance.now() - session.startedAt
  try { session.recorder.stop() } finally { releaseHardware(session) }
  session.timer = setTimeout(timeout, 3500)
}

function recordingWaveform(samples, duration) {
  const bars = Array(VOICE_WAVEFORM_BARS).fill(0)
  for (const { at, level } of samples) {
    const index = Math.min(bars.length - 1, Math.floor(at / duration * bars.length))
    bars[index] = Math.max(bars[index], level)
  }
  const ceiling = Math.max(0.03, ...bars)
  return bars.map(level => Math.round(Math.sqrt(level / ceiling) * 100))
}

function permissionError(error) {
  if (['NotAllowedError', 'SecurityError', 'PermissionDeniedError'].includes(error.name)) return 'voiceDenied'
  if (['NotFoundError', 'DevicesNotFoundError'].includes(error.name)) return 'voiceNoMic'
  if (error.name === 'NotSupportedError') return 'voiceUnsupported'
  return 'voiceUnavailable'
}

function startRecorder(stream) {
  const supported = RECORDING_TYPES.filter(type => MediaRecorder.isTypeSupported?.(type))
  if (typeof MediaRecorder.isTypeSupported !== 'function') supported.push('')
  for (const mimeType of supported) {
    try {
      const recorder = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 40_000 })
      recorder.start(250)
      return { recorder, mimeType }
    } catch (error) {
      if (error.name !== 'NotSupportedError') throw error
    }
  }
  throw new DOMException('No supported voice recording format.', 'NotSupportedError')
}

export default function useRoomVoiceRecording({ enabled, onRecorded, beforeStart }) {
  const [state, setState] = useState('idle'), [issue, setIssue] = useState(null)
  const active = useRef(null)
  const cancel = useCallback((error = null) => {
    const session = active.current
    active.current = null
    dispose(session)
    setState('idle')
    setIssue(error)
  }, [])
  useLayoutEffect(() => () => {
    const session = active.current
    active.current = null
    dispose(session)
  }, [])
  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') return undefined
    const leave = () => { if (active.current) cancel('voiceInterrupted') }
    const visibility = () => { if (document.hidden) leave() }
    window.addEventListener('pagehide', leave)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('pagehide', leave)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [cancel, enabled])

  function stop(session = active.current) {
    if (!session || active.current !== session || session.recorder?.state !== 'recording') return
    setState('encoding')
    try { stopRecording(session, () => cancel('voiceUnavailable')) }
    catch { cancel('voiceUnavailable') }
  }

  async function start() {
    if (!enabled || active.current) return
    if (microphone) { setIssue('voiceBusy'); return }
    if (typeof MediaRecorder !== 'function' || !navigator.mediaDevices?.getUserMedia) { setIssue('voiceUnsupported'); return }
    if (typeof MediaRecorder.isTypeSupported === 'function' && !RECORDING_TYPES.some(type => MediaRecorder.isTypeSupported(type))) {
      setIssue('voiceUnsupported')
      return
    }
    beforeStart?.()
    const session = { requesting: true, samples: [], chunks: [], bytes: 0 }
    active.current = microphone = session
    setIssue(null)
    setState('permission')
    const AudioContextClass = window.AudioContext || window.webkitAudioContext
    if (AudioContextClass) {
      try {
        session.context = new AudioContextClass()
        void session.context.resume().catch(() => {})
      } catch { /* A missing meter does not prevent recording. */ }
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: { ideal: 1 }, echoCancellation: true } })
      session.requesting = false
      session.stream = stream
      if (active.current !== session) { releaseHardware(session); return }
      if (!stream.getAudioTracks().length || stream.getAudioTracks().some(track => track.readyState === 'ended')) {
        cancel('voiceNoMic')
        return
      }
      session.revoked = () => { if (active.current === session) cancel('voiceInterrupted') }
      stream.getAudioTracks().forEach(track => track.addEventListener('ended', session.revoked))
      if (navigator.permissions?.query) {
        void navigator.permissions.query({ name: 'microphone' }).then(permission => {
          if (active.current !== session || !session.stream) return
          session.permission = permission
          session.permissionChanged = () => { if (permission.state === 'denied') session.revoked() }
          permission.addEventListener('change', session.permissionChanged)
          session.permissionChanged()
        }).catch(() => {})
      }
      if (session.context) {
        try {
          const analyser = session.context.createAnalyser()
          analyser.fftSize = 256
          session.context.createMediaStreamSource(stream).connect(analyser)
          session.analyser = analyser
          session.samplesBuffer = new Uint8Array(analyser.fftSize)
        } catch { /* The recorder can still use this stream. */ }
      }
      const { recorder, mimeType } = startRecorder(stream)
      session.recorder = recorder
      recorder.ondataavailable = ({ data }) => {
        if (active.current !== session || !data.size) return
        session.bytes += data.size
        if (session.bytes > VOICE_LIMIT) { cancel('voiceTooLarge'); return }
        session.chunks.push(data)
      }
      recorder.onerror = () => { if (active.current === session) cancel('voiceUnavailable') }
      recorder.onstop = () => {
        if (active.current !== session) return
        if (!session.duration) { cancel('voiceInterrupted'); return }
        const mime = voiceMime(session.chunks[0]?.type || recorder.mimeType || mimeType)
        const extension = VOICE_INPUT_EXTENSIONS[mime]
        if (!extension || !session.bytes) { cancel('voiceInvalid'); return }
        if (session.duration < 100) { cancel('voiceTooShort'); return }
        const durationMs = Math.min(Math.round(session.duration), VOICE_DURATION_MS)
        const source = new File(session.chunks, `voice-message.${extension}`, { type: mime })
        cancel()
        onRecorded(source, { durationMs, waveform: recordingWaveform(session.samples, durationMs) })
      }
      session.startedAt = performance.now()
      session.timer = setTimeout(() => stop(session), STOP_AT_MS)
      setState('recording')
    } catch (error) {
      session.requesting = false
      if (active.current === session) cancel(permissionError(error))
      else releaseHardware(session)
    }
  }
  return { state, issue, active, start, stop: () => stop(), cancel: () => cancel() }
}

export function sampleRoomVoice(session) {
  if (!session?.startedAt) return { at: 0, level: 0 }
  const at = Math.min(VOICE_DURATION_MS, performance.now() - session.startedAt)
  const buffer = session.samplesBuffer
  let energy = 0
  if (session.analyser && buffer) {
    session.analyser.getByteTimeDomainData(buffer)
    for (const value of buffer) energy += ((value - 128) / 128) ** 2
  }
  const level = Math.sqrt(energy / (buffer?.length || 1))
  if (session.samples.length < 1500) session.samples.push({ at, level })
  return { at, level }
}
