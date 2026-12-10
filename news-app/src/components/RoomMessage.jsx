import { useEffect, useId, useRef, useState } from 'react'
import { Check, CheckCheck, Download, FileImage, Film, Reply, SmilePlus, X } from 'lucide-react'
import { normalizeRoomDocument, roomDocumentHasContent, ROOM_STICKERS, ROOM_TEXT_COLOR_NAMES } from '../lib/roomDocument'
import { downloadRoomFile, roomChatRpc } from '../lib/roomChat'
import { isRoomVoiceFile, ROOM_REACTIONS } from '../lib/roomTimeline'
import RoomComposer from './RoomComposer'
import RoomQuote from './RoomQuote'
import { RoomLightbox, RoomThumbnail } from './RoomMedia'
import RoomVoicePlayer from './RoomVoicePlayer'
import { formatRoomFileSize } from '../lib/roomImageOptimization'

const EDIT_WINDOW = 48 * 60 * 60 * 1000
const DELETE_WINDOW = 24 * 60 * 60 * 1000
const editDocument = message => {
  const blocks = message.document?.content || []
  const paragraphs = blocks.filter(block => block.type !== 'sticker')
  return {
    document: { type: 'doc', content: paragraphs.length ? paragraphs : [{ type: 'paragraph' }] },
    stickers: blocks.filter(block => block.type === 'sticker' && ROOM_STICKERS.includes(block.attrs?.name)).map(block => block.attrs.name),
    sticker: null,
    files: [],
    pending: null,
  }
}

export function RoomSticker({ name, label }) {
  return <svg className={`room-sticker room-sticker--${name}`} viewBox="0 0 80 80" width="64" height="64" role="img" aria-label={label}>
    {name === 'wave' ? <g className="room-sticker__motion" fill="none" stroke="#bf8541" strokeLinecap="round" strokeLinejoin="round" strokeWidth="3"><path fill="#f5ce86" d="m24 43-5-17q-1-5 3-6t6 4l5 15-2-23q0-6 4-6t5 6l2 22 3-23q1-5 5-4t4 6l-2 23 6-15q2-4 6-2t2 6l-9 24q-6 18-20 15-12-2-15-12l-9-11q-3-5 1-7t7 2l6 6" /><path d="m8 16-3-5m9 3-1-7m51 41 6 1m-8 7 6 3" /></g>
      : name === 'heart' ? <g className="room-sticker__motion"><path fill="#da6984" d="M40 65 15 42C-2 26 22 5 40 25 58 5 82 26 65 42Z"/><path d="M20 27q4-5 9-2" fill="none" stroke="#ffdbdf" strokeLinecap="round" strokeWidth="4"/><circle cx="66" cy="14" r="4" fill="#e7aa73"/></g>
        : <g className="room-sticker__motion"><path d="m16 65 10-35 23 23Z" fill="#e0ad62" stroke="#b38443" strokeWidth="2"/><path d="m26 35 18 19m-23-3 11 10" stroke="#edce94" strokeWidth="5"/><path d="m38 25 7-13m11 25 13-5M28 21l-3-8m34 6 5-7m-8 46 9 7" stroke="#68ac9c" strokeLinecap="round" strokeWidth="4"/><circle cx="52" cy="27" r="4" fill="#d77b91"/><circle cx="15" cy="25" r="3" fill="#7d97bf"/><circle cx="64" cy="49" r="3" fill="#7d97bf"/></g>}
  </svg>
}

function RoomText({ child }) {
  let value = child.text
  for (const mark of child.marks || []) {
    if (mark.type === 'bold') value = <strong key="bold">{value}</strong>
    if (mark.type === 'italic') value = <em key="italic">{value}</em>
    if (mark.type === 'underline') value = <u key="underline">{value}</u>
    if (mark.type === 'strike') value = <s key="strike">{value}</s>
    // Normalised colours and sizes come only from the fixed room palette.
    if (mark.type === 'textStyle') value = <span key="style" data-room-color={ROOM_TEXT_COLOR_NAMES[mark.attrs.color]} style={{ color: mark.attrs.color, fontSize: mark.attrs.fontSize }}>{value}</span>
  }
  return value
}

function RoomBlocks({ blocks, labels }) {
  return blocks.map((block, index) => {
    if (block.type === 'sticker') return <RoomSticker key={index} name={block.attrs.name} label={labels[block.attrs.name]} />
    if (block.type === 'paragraph') return <p key={index}>{(block.content || []).map((child, i) => <span key={i}><RoomText child={child} /></span>)}</p>
    const items = block.content.map((item, i) => <li key={i}><RoomBlocks blocks={item.content} labels={labels} /></li>)
    return block.type === 'orderedList' ? <ol key={index} start={block.attrs?.start}>{items}</ol> : <ul key={index}>{items}</ul>
  })
}

export function RoomDocument({ document, labels }) {
  let safe
  try { safe = normalizeRoomDocument(document) } catch { return null }
  return <RoomBlocks blocks={safe.content} labels={labels} />
}

export default function RoomMessage({ message, roomId, userId, locale, labels, archived = false, allowReactions = false, onUpdated, onReply, onJump, onRefresh, direct, receipt, voicePlayback, onMediaDenied }) {
  const [busy, setBusy] = useState(null), [error, setError] = useState(false), [editing, setEditing] = useState(false), [editDraft, setEditDraft] = useState(null), [confirm, setConfirm] = useState(null)
  const [pickerOpen, setPickerOpen] = useState(false), [reacting, setReacting] = useState(false)
  const [lightbox, setLightbox] = useState(null)
  const [now, setNow] = useState(() => Date.now())
  const controller = useRef(null), alive = useRef(true)
  const pickerId = useId(), pickerButton = useRef(null), pickerGroup = useRef(null), reactionController = useRef(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false; controller.current?.abort() } }, [])
  useEffect(() => () => reactionController.current?.abort(), [])
  useEffect(() => {
    if (!pickerOpen) return undefined
    pickerGroup.current?.querySelector('button')?.focus({ preventScroll: true })
    const closeOutside = event => {
      if (!pickerGroup.current?.contains(event.target) && !pickerButton.current?.contains(event.target)) setPickerOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [pickerOpen])
  const own = message.user_id === userId
  const deleted = Boolean(message.deleted_at)
  const sentAt = new Date(message.created_at).getTime()
  const age = now - sentAt
  useEffect(() => {
    if (!own || deleted || archived || !Number.isFinite(sentAt)) return undefined
    const next = [sentAt + DELETE_WINDOW, sentAt + EDIT_WINDOW].find(limit => limit > Date.now())
    if (!next) return undefined
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - Date.now() + 50, 2 ** 31 - 1))
    return () => clearTimeout(timer)
  }, [own, deleted, archived, sentAt, now])
  const canEdit = own && !deleted && !archived && age < EDIT_WINDOW && roomDocumentHasContent(message.document)
  const canDelete = own && !deleted && !archived && age < DELETE_WINDOW
  const canReact = allowReactions && !deleted && !archived
  const voiceReplyOnly = direct && !message.files?.some(isRoomVoiceFile)
  const reactions = deleted || !allowReactions ? [] : (message.reactions || []).filter(reaction => Object.hasOwn(ROOM_REACTIONS, reaction.emoji))
  const reactionLabel = emoji => labels[`reaction_${emoji}`]
  function closePicker() {
    setPickerOpen(false)
    pickerButton.current?.focus({ preventScroll: true })
  }
  async function changeReaction(emoji) {
    if (!canReact || reactionController.current) return
    if (pickerOpen) closePicker()
    const request = new AbortController()
    reactionController.current = request
    setReacting(true); setError(false)
    try {
      await roomChatRpc('set_reaction', {
        p_room_id: roomId, p_message_id: message.id, p_emoji: emoji,
        p_active: !reactions.some(reaction => reaction.emoji === emoji && reaction.mine),
      }, { signal: request.signal })
    } catch {
      if (alive.current && !request.signal.aborted) setError('reactionError')
    } finally {
      // Counts always come from a checked read, including when a write succeeds
      // but its response is lost. The visible poll also retries after reconnect.
      if (!request.signal.aborted) await onRefresh?.()
      reactionController.current = null
      if (alive.current) setReacting(false)
    }
  }
  async function download(file) {
    if (busy) return
    setBusy(file.id); setError(false)
    controller.current = new AbortController()
    try { await downloadRoomFile(roomId, file, { signal: controller.current.signal, accountId: userId }) } catch { if (alive.current) setError(true) } finally { if (alive.current) setBusy(null) }
  }
  async function change(name, args) {
    if (busy) return
    setBusy(name); setError(false)
    try {
      const data = await roomChatRpc(name, { p_room_id: roomId, ...args })
      if (!data?.message) throw new Error('ROOM_RESPONSE')
      onUpdated?.(data.message)
      if (alive.current) { setEditing(false); setConfirm(null); void onRefresh?.() }
    } catch (cause) {
      if (alive.current) {
        setError(name === 'media_restore' ? 'mediaUnavailable' : cause?.code === '22023' ? 'expired' : 'error')
        if (name === 'media_restore') void onRefresh?.()
      }
    } finally { if (alive.current) setBusy(null) }
  }
  function saveEdit() {
    let document
    try {
      document = normalizeRoomDocument({ type: 'doc', content: [...(editDraft?.document?.content || []).filter(block => block.type !== 'sticker'), ...(editDraft?.stickers || []).map(name => ({ type: 'sticker', attrs: { name } }))] })
    } catch { setError('error'); return }
    if (!roomDocumentHasContent(document)) return
    void change('edit', { p_message_id: message.id, p_document: document })
  }
  return <article className={`room-message${own ? ' room-message--self' : ''}`} data-room-message={message.id} tabIndex={-1}>
    <header><strong>{message.alias || message.display_name}</strong>{message.alias && (message.full_name || message.display_name) ? <span className="room-message__realname">{message.full_name || message.display_name}</span> : null}<time dateTime={message.created_at}>{new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(message.created_at))}</time>{message.edited_at && !deleted && <span className="room-message__edited">{labels.edited}</span>}
      {direct && own && !deleted && <span className="room-message__receipt" data-state={receipt ? 'read' : 'sent'}>
        {receipt ? <CheckCheck size={13} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}{receipt ? labels.dmRead : labels.dmSent}
      </span>}
    </header>
    {direct && !own && !deleted && <span className="room-message__read-target" data-dm-incoming={message.id} aria-hidden="true" />}
    {!deleted && message.reply_to_id != null && <RoomQuote quote={message.quote} labels={labels} onJump={message.quote && onJump ? () => onJump(message.reply_to_id) : undefined} />}
    {editing ? <RoomComposer key={locale} roomId={roomId} draft={editDraft} onDraft={setEditDraft} onSend={saveEdit} sending={busy === 'edit'} labels={labels} editing onCancel={() => { setEditing(false); setError(false) }} />
      : (deleted || roomDocumentHasContent(message.document)) && <div className="room-message__body">{deleted ? <p className="room-message__notice">{labels.deleted}</p> : <RoomDocument document={message.document} labels={labels} />}</div>}
    {!editing && message.files?.length > 0 && <div className="room-message__files">
      {message.files.map(file => <div className="room-media-attachment" key={file.id}>
        {confirm !== file.id && file.thumbnail_width > 0 && file.thumbnail_height > 0 &&
          <RoomThumbnail roomId={roomId} file={file} userId={userId} labels={labels} onOpen={() => setLightbox(file.id)} />}
        <div className="room-message__file">{confirm === file.id
          ? <p className="room-message__confirm">{file.thumbnail_width || file.recoverable ? labels.mediaConfirmDetach : labels.confirmDeleteFile}
            {' '}<button type="button" onClick={() => change('delete_file', { p_file: file.id })} disabled={Boolean(busy)}>{labels.deleteFile}</button>
            {' '}<button type="button" onClick={() => setConfirm(null)} disabled={Boolean(busy)}>{labels.cancel}</button></p>
          : <>
            {isRoomVoiceFile(file) && voicePlayback ? <RoomVoicePlayer playback={voicePlayback}
              voice={{ durationMs: file.voice_duration_ms, waveform: file.voice_waveform }}
              roomId={roomId} userId={userId} fileId={file.id} labels={labels} onUnavailable={onMediaDenied} />
              : <button className="room-message__download" type="button" onClick={() => download(file)} disabled={Boolean(busy)}
              aria-label={`${file.original ? labels.mediaDownloadOriginal : labels.download}: ${file.name}`}>
              {file.mime === 'video/mp4' ? <Film size={20} aria-hidden="true" /> : <FileImage size={20} aria-hidden="true" />}
              <span><strong>{file.name}</strong><small>{formatRoomFileSize(file.size, locale)}</small></span><Download size={16} aria-hidden="true" />
            </button>}
            {canDelete && <button className="room-message__file-delete" type="button" aria-label={`${labels.deleteFile}: ${file.name}`}
              disabled={Boolean(busy)} onClick={() => setConfirm(file.id)}><X size={14} aria-hidden="true" /></button>}
          </>}
        </div>
        {!deleted && lightbox === file.id && <RoomLightbox roomId={roomId} file={file} userId={userId} labels={labels} onClose={() => setLightbox(null)} />}
      </div>)}
    </div>}
    {own && !archived && !editing && message.recoverable_files?.length > 0 &&
      <ul className="room-media-recovery" aria-label={labels.mediaRecoverable}>
        {message.recoverable_files.map(file => <li key={file.id}>
          <span>{labels.mediaRecoverable} · {file.name}</span>
          <button type="button" disabled={Boolean(busy)} aria-label={`${labels.mediaUndo} ${file.name}`}
            onClick={() => change('media_restore', { p_file: file.id })}>{labels.mediaUndo}</button>
        </li>)}
      </ul>}
    {!editing && confirm === 'message' && <p className="room-message__confirm">{labels.confirmDelete} <button type="button" onClick={() => change('delete', { p_message_id: message.id })} disabled={Boolean(busy)}>{labels.deleteMessage}</button> <button type="button" onClick={() => setConfirm(null)} disabled={Boolean(busy)}>{labels.cancel}</button></p>}
    {!editing && reactions.length > 0 && <div className="room-message__reactions" role="group" aria-label={labels.reactions}>
      {reactions.map(({ emoji, count, mine }) => {
        const content = <><span aria-hidden="true">{ROOM_REACTIONS[emoji]}</span><span>{count}</span></>
        const label = `${reactionLabel(emoji)}, ${count}`
        return canReact
          ? <button key={emoji} type="button" className="room-reaction" aria-pressed={mine} aria-label={label} aria-disabled={reacting} onClick={() => void changeReaction(emoji)}>{content}</button>
          : <span key={emoji} className="room-reaction" data-mine={mine} title={label}><span aria-hidden="true">{ROOM_REACTIONS[emoji]} {count}</span><span className="room-chat__sr-only">{label}{mine ? `, ${labels.current}` : ''}</span></span>
      })}
    </div>}
    {!editing && confirm !== 'message' && !deleted && !archived && (onReply || canReact || canEdit || canDelete) && <div className="room-message__actions"
      onKeyDown={event => { if (event.key === 'Escape' && pickerOpen) { event.stopPropagation(); closePicker() } }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPickerOpen(false) }}>
      {onReply && <button type="button" onClick={() => voiceReplyOnly ? onReply(message.id, true) : onReply(message.id)}><Reply size={15} aria-hidden="true" />{voiceReplyOnly ? labels.voiceReply : labels.reply}</button>}
      {canReact && <button ref={pickerButton} type="button" aria-label={labels.addReaction} title={labels.addReaction} aria-expanded={pickerOpen} aria-controls={pickerOpen ? pickerId : undefined} aria-disabled={reacting} onClick={() => { if (!reacting) setPickerOpen(value => !value) }}><SmilePlus size={17} aria-hidden="true" /></button>}
      {canEdit && <button type="button" onClick={() => { setEditDraft(editDocument(message)); setEditing(true); setPickerOpen(false); setError(false) }} disabled={Boolean(busy)}>{labels.edit}</button>}
      {canDelete && <button type="button" onClick={() => { setConfirm('message'); setPickerOpen(false) }} disabled={Boolean(busy)}>{labels.deleteMessage}</button>}
      {canReact && pickerOpen && <div className="room-message__picker-row"><div ref={pickerGroup} className="room-message__picker" id={pickerId} role="group" aria-label={labels.reactions}>
        {Object.entries(ROOM_REACTIONS).map(([emoji, glyph]) => <button key={emoji} type="button" aria-label={reactionLabel(emoji)} title={reactionLabel(emoji)} aria-pressed={reactions.some(reaction => reaction.emoji === emoji && reaction.mine)} onClick={() => void changeReaction(emoji)}>{glyph}</button>)}
      </div></div>}
    </div>}
    {error && <p className="room-chat__error" role="alert">{labels[error] || labels.error} <button type="button" onClick={() => setError(false)}>{labels.close}</button></p>}
  </article>
}
