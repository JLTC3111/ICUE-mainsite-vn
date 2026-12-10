import { useEffect, useState } from 'react'
import { ArrowUp, Mic, Square, X } from 'lucide-react'
import RoomVoicePlayer from './RoomVoicePlayer'
import { sampleRoomVoice } from '../hooks/useRoomVoiceRecording'
import { voiceTime } from '../lib/roomVoicePlayback'

function RecordingMeter({ session, labels }) {
  const [reading, setReading] = useState({ time: 0, levels: Array(24).fill(0) })
  useEffect(() => {
    const timer = setInterval(() => {
      const { at, level } = sampleRoomVoice(session.current)
      setReading(previous => ({ time: at / 1000, levels: [...previous.levels.slice(1), Math.min(1, Math.sqrt(level) * 2)] }))
    }, 50)
    return () => clearInterval(timer)
  }, [session])
  return <>
    <span className="room-voice-recording__dot" aria-hidden="true" />
    <span className="room-voice-recording__time" aria-label={labels.voiceRecording}>{voiceTime(reading.time)}</span>
    <div className="room-voice__bars" aria-hidden="true">
      {reading.levels.map((level, index) => <i key={index} style={{ '--voice-height': 100 * level }} />)}
    </div>
  </>
}

export default function RoomVoiceComposer({ recorder, item, playback, labels, pending, sending, locked, canReply, onSend, onCancel, onDiscard, onRecordAgain }) {
  const { state, issue } = recorder
  if (state !== 'idle') {
    return <div className="room-voice-recording" data-state={state}>
      {state === 'recording' ? <RecordingMeter session={recorder.active} labels={labels} />
        : <span role="status">{state === 'permission' ? labels.voicePermission : labels.voiceEncoding}</span>}
      {state === 'recording' && <button type="button" aria-label={labels.voiceStop} title={labels.voiceStop} onClick={recorder.stop}>
        <Square size={16} aria-hidden="true" />
      </button>}
      <button type="button" aria-label={labels.voiceDiscard} title={labels.voiceDiscard} onClick={recorder.cancel}>
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  }
  if (!item && !pending) return issue && <p className="room-chat__error" role="alert">{labels[issue]}</p>
  const uploading = Boolean(pending && sending && !pending.files.length)
  const submitting = Boolean(pending && sending && pending.files.length)
  const failed = !sending && (pending || ['failed', 'cancelled'].includes(item?.state))
  const canSend = !sending && (pending || (!locked && canReply && item))
  return <div className="room-voice-draft" data-state={submitting ? 'submitting' : uploading ? 'uploading' : failed ? 'failed' : 'preview'}>
    {item && <RoomVoicePlayer playback={playback} voice={item.voice} source={item.source} labels={labels} />}
    {(uploading || submitting || failed || item?.volatile) && <div className="room-voice-draft__feedback" role="status">
      {uploading && <><span>{item?.progress === 100 ? labels.voiceVerifying : labels.voiceUploading}</span>
        <progress max="100" value={item?.progress || 0} aria-label={labels.voiceUploading} /></>}
      {submitting && labels.voiceSubmitting}
      {failed && labels[item?.issue || (item?.state === 'cancelled' ? 'media_cancelled' : 'voiceSendFailed')]}
      {item?.volatile && <small>{labels.mediaVolatile}</small>}
    </div>}
    <div className="room-voice-draft__actions">
      {uploading && <button type="button" onClick={onCancel}>{labels.cancelUpload}</button>}
      {!locked && item && <>
        <button type="button" aria-label={labels.voiceDiscard} title={labels.voiceDiscard} onClick={onDiscard}><X size={18} aria-hidden="true" /></button>
        <button type="button" aria-label={labels.voiceRecordAgain} title={labels.voiceRecordAgain} onClick={onRecordAgain}><Mic size={18} aria-hidden="true" /></button>
      </>}
      {canSend && <button type="button" className="room-chat__primary" onClick={onSend}>
        <ArrowUp size={17} aria-hidden="true" />{failed ? labels.voiceRetrySend : labels.voiceSend}
      </button>}
    </div>
  </div>
}
