import { useEffect, useRef, useState } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import { Color, FontSize, TextStyle } from '@tiptap/extension-text-style'
import { ALargeSmall, ArrowUp, Baseline, Eraser, IndentDecrease, IndentIncrease, List, ListOrdered, Maximize2, Mic, Minimize2, Paperclip, Redo2, Smile, Type, Undo2, X } from 'lucide-react'
import { RoomSticker } from './RoomMessage'
import RoomQuote from './RoomQuote'
import { EMPTY_ROOM_DOCUMENT, ROOM_FONT_SIZES, ROOM_LIST_DEPTH, ROOM_STICKERS, ROOM_TEXT_COLORS, ROOM_TEXT_COLOR_NAMES, normalizeRoomDocument, roomDocumentHasContent, roomDocumentText } from '../lib/roomDocument'
import { LocalAttachment } from './RoomMedia'
import RoomVoiceComposer from './RoomVoiceComposer'
import useRoomVoiceRecording from '../hooks/useRoomVoiceRecording'

const FORMATTING_KEY = 'icue.room.formatting'
const SIZES = [['small', ROOM_FONT_SIZES.small], ['normal', null], ['large', ROOM_FONT_SIZES.large], ['huge', ROOM_FONT_SIZES.huge]]
// Keep canonical palette values in the document and let CSS adapt their contrast.
const RoomColor = Color.extend({
  addGlobalAttributes() {
    const [style] = this.parent()
    return [{ ...style, attributes: { color: {
      ...style.attributes.color,
      renderHTML: ({ color }) => {
        const name = ROOM_TEXT_COLOR_NAMES[color]
        return name ? { style: `color: ${color}`, 'data-room-color': name } : {}
      },
    } } }]
  },
})
const isShortcut = event => (event.metaKey || event.ctrlKey) && event.shiftKey && event.key?.toLowerCase() === 'x'
const shortcutKey = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '') ? '⌘' : 'Ctrl'
const formattingPreference = () => {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem(FORMATTING_KEY) === 'open' } catch { return false }
}
const rememberFormatting = open => {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(FORMATTING_KEY, open ? 'open' : 'closed') } catch { /* Keep the choice for this visit when storage is blocked. */ }
}
const listDepth = editor => {
  const { $from } = editor.state.selection
  let depth = 0
  for (let level = $from.depth; level > 0; level--) if (['bulletList', 'orderedList'].includes($from.node(level).type.name)) depth++
  return depth
}

export default function RoomComposer({ roomId, draft, onDraft, onSend, sending, labels, archived, editing = false, onCancel, quote, onClearQuote, direct, onTyping, attachments, locale, voicePlayback }) {
  const [stickersOpen, setStickersOpen] = useState(false), [error, setError] = useState('')
  const [formatting, setFormatting] = useState(formattingPreference), [expanded, setExpanded] = useState(false), [menu, setMenu] = useState(null)
  const fileInput = useRef(null), originalInput = useRef(null)
  const files = attachments?.items(roomId) || []
  const upload = !editing && (attachments?.loading(roomId) || files.some(item => item.state !== 'uploaded'))
  const pending = draft.pending, voicePending = pending?.voiceId ? pending : null
  const voice = voicePlayback && attachments?.voice(roomId)
  const voiceEnabled = Boolean(voicePlayback && !editing && !archived && !sending && !pending && !attachments?.loading(roomId))
  const recorder = useRoomVoiceRecording({
    enabled: voiceEnabled,
    onRecorded: (source, details) => attachments.addVoice(roomId, source, details),
    beforeStart: voicePlayback?.stop,
  })
  const blockTextSend = Boolean(voicePending || draft.replyVoiceOnly || recorder.state !== 'idle')
  const latest = useRef({ draft, onDraft, onSend, sending, archived, upload, editing, onTyping, blockTextSend })
  useEffect(() => {
    latest.current = { draft, onDraft, onSend, sending, archived, upload, editing, onTyping, blockTextSend }
  }, [draft, onDraft, onSend, sending, archived, upload, editing, onTyping, blockTextSend])
  useEffect(() => {
    if (!menu) return undefined
    const close = event => { if (!event.target?.closest?.('.room-composer__menu-anchor')) setMenu(null) }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [menu])
  const formatHint = labels.formatHint?.replace('{key}', shortcutKey())
  const editor = useEditor({
    extensions: [StarterKit.configure({ blockquote: false, code: false, codeBlock: false, heading: false, horizontalRule: false, link: false, hardBreak: false }), TextStyle, RoomColor, FontSize, Placeholder.configure({ placeholder: labels.editor })],
    content: draft.document || EMPTY_ROOM_DOCUMENT,
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    onUpdate: ({ editor }) => {
      const document = editor.getJSON()
      const active = latest.current
      if (active.onTyping && !active.sending && !active.draft.pending) {
        const text = roomDocumentText(document)
        if (text !== roomDocumentText(active.draft.document)) active.onTyping(Boolean(text.trim()))
      }
      active.draft = { ...active.draft, document }
      active.onDraft(active.draft)
      try { normalizeRoomDocument(document); setError('') }
      catch (cause) { setError(cause?.message === 'ROOM_LENGTH' ? 'tooLong' : 'tooComplex') }
    },
    editorProps: {
      attributes: { class: 'room-composer__input', role: 'textbox', 'aria-multiline': 'true', 'aria-label': labels.editor },
      handleKeyDown: (_view, event) => {
        if (event.key === 'Tab' && !event.shiftKey && editor && listDepth(editor) >= ROOM_LIST_DEPTH) { event.preventDefault(); return true }
        if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return false
        if (event.shiftKey) { event.preventDefault(); return editor ? editor.commands.splitListItem('listItem') || editor.commands.splitBlock() : false }
        event.preventDefault()
        const current = latest.current
        const text = roomDocumentText(current.draft.document)
        const ready = !current.editing || roomDocumentHasContent(current.draft.document) || current.draft.stickers?.length
        if (!current.sending && !current.archived && !current.blockTextSend && (current.draft.pending || !current.upload)
          && text.length <= 4000 && ready) current.onSend()
        return true
      },
      handlePaste: (_view, event) => {
        // Keep pasted files in the explicit, verified upload flow.
        if (event.clipboardData?.files?.length) { event.preventDefault(); return true }
        return false
      },
    },
  })
  useEffect(() => { editor?.setEditable(!pending && !sending && !archived) }, [editor, pending, sending, archived])
  useEffect(() => {
    if (!editor) return
    if (JSON.stringify(editor.getJSON()) !== JSON.stringify(draft.document || EMPTY_ROOM_DOCUMENT)) editor.commands.setContent(draft.document || EMPTY_ROOM_DOCUMENT, { emitUpdate: false })
  }, [editor, draft.document])

  function chooseFiles(event, original) {
    const selected = [...event.target.files]
    event.target.value = ''
    if (editing || pending || sending || archived || selected.length === 0) return
    if (selected.length + files.length > 5) { setError('maxFiles'); return }
    setError('')
    attachments?.add(roomId, selected, original)
  }
  const length = roomDocumentText(draft.document).length
  const hasContent = roomDocumentHasContent(draft.document)
  const canStart = !archived && !sending && !blockTextSend && length <= 4000
  const canReply = draft.replyToId == null || Boolean(quote)
  const canSend = editing
    ? !sending && length <= 4000 && (hasContent || draft.stickers?.length)
    : canStart && (pending || (!upload && canReply && (hasContent || draft.sticker || files.length)))
  const canSendWithoutFiles = !editing && canStart && canReply && !pending && upload && files.length > 0 && (hasContent || draft.sticker)
  const issue = draft.attachmentUnavailable ? 'mediaUnavailable' : error
  const submitLabel = editing ? (sending ? labels.sending : labels.saveEdit) : sending ? labels.sending : pending ? labels.retry : labels.send
  const locked = !editor || Boolean(pending || sending || archived)
  const run = command => { if (editor) command(editor.chain().focus()).run(); setMenu(null) }
  const toggleFormatting = () => {
    if (formatting) setExpanded(false)
    setFormatting(!formatting)
    rememberFormatting(!formatting)
    setMenu(null)
  }
  const depth = editor ? listDepth(editor) : 0
  const style = editor?.getAttributes('textStyle') || {}
  const tool = (key, label, icon, { active, disabled, onClick, ...rest }) => <button key={key} type="button" aria-label={label} title={label} aria-pressed={active === undefined ? undefined : Boolean(active)} disabled={locked || disabled} onMouseDown={event => event.preventDefault()} onClick={onClick} {...rest}>{icon}</button>
  const marks = [['bold', <b key="b">B</b>], ['italic', <i key="i">I</i>], ['underline', <u key="u">U</u>], ['strike', <s key="s">S</s>]]
  return <form className={`room-composer${expanded ? ' room-composer--expanded' : ''}`} onSubmit={event => { event.preventDefault(); if (canSend) onSend() }}
    onKeyDown={event => { if (isShortcut(event)) { event.preventDefault(); toggleFormatting() } else if (event.key === 'Escape' && menu) { event.stopPropagation(); setMenu(null) } }}>
    {pending && !voicePending && (direct || !sending) && <p className="room-composer__pending" data-state={direct ? sending ? 'sending' : 'failed' : undefined} role="status">
      {sending ? labels.sending : direct ? labels.dmSendFailed : labels.failed}
    </p>}
    {issue && <p className="room-chat__error" role="alert">{labels[issue]} <button type="button"
      onClick={() => draft.attachmentUnavailable ? onDraft({ ...draft, attachmentUnavailable: false }) : setError('')}>{labels.close}</button></p>}
    {draft.replyToId != null && !editing && <div className="room-composer__quote" role="group" aria-label={labels.replyingTo}>
      <RoomQuote quote={quote} labels={labels} />
      <button type="button" aria-label={labels.dismissQuote} title={labels.dismissQuote} disabled={Boolean(pending || sending)} onClick={onClearQuote}><X size={17} aria-hidden="true" /></button>
    </div>}
    {stickersOpen && <div className="room-composer__stickers" role="group" aria-label={labels.stickers}>{ROOM_STICKERS.map(name => <button type="button" key={name} onClick={() => { onDraft(editing ? { ...draft, stickers: [...(draft.stickers || []), name] } : { ...draft, sticker: name }); setStickersOpen(false) }} aria-label={labels[name]}><RoomSticker name={name} label={labels[name]} /></button>)}</div>}
    {draft.sticker && !editing && <div className="room-composer__sticker"><RoomSticker name={draft.sticker} label={labels[draft.sticker]} /><button type="button" aria-label={labels.remove} disabled={Boolean(pending || sending || archived)} onClick={() => onDraft({ ...draft, sticker: null })}><X size={16} aria-hidden="true" /></button></div>}
    {editing && draft.stickers?.map((name, index) => <div className="room-composer__sticker" key={`${name}-${index}`}><RoomSticker name={name} label={labels[name]} /><button type="button" aria-label={labels.remove} disabled={Boolean(sending)} onClick={() => onDraft({ ...draft, stickers: draft.stickers.filter((_, item) => item !== index) })}><X size={16} aria-hidden="true" /></button></div>)}
    {!editing && files.length > 0 && <ul className="room-media-drafts" aria-label={labels.attach}>
      {files.map(item => <LocalAttachment key={item.id} item={item} roomId={roomId} attachments={attachments}
        labels={labels} locale={locale} locked={Boolean(pending || sending || archived)} />)}
    </ul>}
    {voicePlayback && <RoomVoiceComposer recorder={recorder} item={voice} playback={voicePlayback} labels={labels}
      pending={voicePending} sending={sending} locked={!voiceEnabled} canReply={canReply}
      onSend={() => onSend({ voiceId: voicePending?.voiceId || voice.id })}
      onCancel={() => attachments.cancel(roomId, voicePending.voiceId)}
      onDiscard={() => attachments.remove(roomId, voice.id)}
      onRecordAgain={() => { attachments.remove(roomId, voice.id); void recorder.start() }} />}
    {canSendWithoutFiles && <button className="room-composer__send-without-files" type="button"
      onClick={() => onSend({ withoutAttachments: true })}>{labels.mediaSendWithoutFiles}</button>}
    <div className="room-composer__row">
      <div className="room-composer__editor"><EditorContent editor={editor} /></div>
      <div className="room-composer__toolbar" role="group" aria-label={labels.composerActions}>
        <button type="button" aria-label={labels.stickers} title={labels.stickers} aria-expanded={stickersOpen} disabled={Boolean(pending || sending || archived)} onClick={() => setStickersOpen(value => !value)}><Smile size={19} aria-hidden="true" /></button>
        {!editing && <div className="room-composer__menu-anchor">
          <button type="button" aria-label={labels.attach} title={labels.attach} aria-expanded={menu === 'media'}
            disabled={Boolean(pending || sending || archived || files.length >= 5)} onClick={() => setMenu(menu === 'media' ? null : 'media')}>
            <Paperclip size={19} aria-hidden="true" />
          </button>
          {menu === 'media' && <div className="room-composer__menu room-composer__media-menu" role="group" aria-label={labels.attach}>
            <button type="button" onClick={() => { setMenu(null); fileInput.current?.click() }}>{labels.mediaChoose}</button>
            <button type="button" aria-describedby={`room-media-original-${roomId}`}
              onClick={() => { setMenu(null); originalInput.current?.click() }}>{labels.mediaOriginal}</button>
            <small id={`room-media-original-${roomId}`}>{labels.mediaOriginalHint}</small>
          </div>}
          <input ref={fileInput} type="file" name="room-media" accept=".png,.jpg,.jpeg,.webp,.mp4" multiple hidden onChange={event => chooseFiles(event, false)} />
          <input ref={originalInput} type="file" name="room-original" accept=".png,.jpg,.jpeg,.webp" multiple hidden onChange={event => chooseFiles(event, true)} />
        </div>}
        {voicePlayback && <button type="button" className="room-composer__mic" aria-label={labels.voiceRecord} title={labels.voiceRecord}
          disabled={!voiceEnabled || Boolean(voice) || recorder.state !== 'idle'} onClick={() => void recorder.start()}>
          <Mic size={19} aria-hidden="true" />
        </button>}
        <button type="button" className="room-composer__format-toggle" aria-label={labels.formatting} title={formatHint} aria-pressed={formatting} aria-controls={formatting ? `room-format-${roomId}${editing ? '-edit' : ''}` : undefined} onClick={toggleFormatting}><Type size={19} aria-hidden="true" /></button>
        {editing && <button type="button" aria-label={labels.cancel} title={labels.cancel} onClick={onCancel} disabled={Boolean(sending)}><X size={19} aria-hidden="true" /></button>}
        <button className="room-chat__primary room-composer__send" type="submit" disabled={!canSend} aria-label={submitLabel} title={pending ? submitLabel : labels.keyboard}><ArrowUp size={20} aria-hidden="true" /><span>{submitLabel}</span></button>
      </div>
    </div>
    {formatting && <div className="room-composer__format" id={`room-format-${roomId}${editing ? '-edit' : ''}`} role="toolbar" aria-label={labels.formatting}>
      {marks.map(([mark, icon]) => tool(mark, labels[mark], icon, { active: editor?.isActive(mark), onClick: () => run(chain => chain.toggleMark(mark)) }))}
      <span className="room-composer__menu-anchor">
        {tool('size', labels.textSize, <ALargeSmall size={18} aria-hidden="true" />, { active: Boolean(style.fontSize), 'aria-haspopup': 'true', 'aria-expanded': menu === 'size', onClick: () => setMenu(value => value === 'size' ? null : 'size') })}
        {menu === 'size' && <div className="room-composer__menu" role="group" aria-label={labels.textSize}>{SIZES.map(([name, size]) => <button key={name} type="button" className={`room-composer__size room-composer__size--${name}`} aria-pressed={(style.fontSize || null) === size} onMouseDown={event => event.preventDefault()} onClick={() => run(chain => size ? chain.setFontSize(size) : chain.unsetFontSize())}>{labels[`size_${name}`]}</button>)}</div>}
      </span>
      <span className="room-composer__menu-anchor">
        {tool('color', labels.textColor, <Baseline size={18} aria-hidden="true" style={style.color ? { color: style.color } : undefined} />, { active: Boolean(style.color), 'aria-haspopup': 'true', 'aria-expanded': menu === 'color', onClick: () => setMenu(value => value === 'color' ? null : 'color') })}
        {menu === 'color' && <div className="room-composer__menu room-composer__menu--colors" role="group" aria-label={labels.textColor}>
          <button type="button" className="room-composer__swatch room-composer__swatch--default" aria-label={labels.colorDefault} title={labels.colorDefault} aria-pressed={!style.color} onMouseDown={event => event.preventDefault()} onClick={() => run(chain => chain.unsetColor())} />
          {Object.entries(ROOM_TEXT_COLORS).map(([name, color]) => <button key={name} type="button" className="room-composer__swatch" style={{ background: color }} aria-label={labels[`color_${name}`]} title={labels[`color_${name}`]} aria-pressed={style.color === color} onMouseDown={event => event.preventDefault()} onClick={() => run(chain => chain.setColor(color))} />)}
        </div>}
      </span>
      {tool('clear', labels.clearFormat, <Eraser size={18} aria-hidden="true" />, { onClick: () => run(chain => chain.unsetAllMarks().clearNodes()) })}
      <i className="room-composer__divider" aria-hidden="true" />
      {tool('bullet', labels.bulletList, <List size={18} aria-hidden="true" />, { active: editor?.isActive('bulletList'), onClick: () => run(chain => chain.toggleBulletList()) })}
      {tool('ordered', labels.orderedList, <ListOrdered size={18} aria-hidden="true" />, { active: editor?.isActive('orderedList'), onClick: () => run(chain => chain.toggleOrderedList()) })}
      {tool('indent', labels.indent, <IndentIncrease size={18} aria-hidden="true" />, { disabled: !editor || depth === 0 || depth >= ROOM_LIST_DEPTH || !editor.can().sinkListItem('listItem'), onClick: () => run(chain => chain.sinkListItem('listItem')) })}
      {tool('outdent', labels.outdent, <IndentDecrease size={18} aria-hidden="true" />, { disabled: !editor || depth === 0 || !editor.can().liftListItem('listItem'), onClick: () => run(chain => chain.liftListItem('listItem')) })}
      <i className="room-composer__divider" aria-hidden="true" />
      {tool('undo', labels.undo, <Undo2 size={18} aria-hidden="true" />, { disabled: !editor?.can().undo(), onClick: () => run(chain => chain.undo()) })}
      {tool('redo', labels.redo, <Redo2 size={18} aria-hidden="true" />, { disabled: !editor?.can().redo(), onClick: () => run(chain => chain.redo()) })}
      <span />
      <button type="button" aria-label={expanded ? labels.collapse : labels.expand} title={expanded ? labels.collapse : labels.expand} aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? <Minimize2 size={18} aria-hidden="true" /> : <Maximize2 size={18} aria-hidden="true" />}</button>
    </div>}
    {length >= 3800 && <small className="room-composer__count">{length}/4,000 {labels.count}</small>}
  </form>
}
