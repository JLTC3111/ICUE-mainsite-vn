export default function RoomQuote({ quote, labels, onJump }) {
  if (!quote) return <div className="room-quote room-quote--unavailable">{labels.originalUnavailable}</div>

  const name = quote.alias || quote.display_name
  const text = quote.text || (quote.kind === 'voice' ? labels.voiceMessage
    : quote.kind === 'attachment' ? labels.quotedAttachment : quote.kind === 'sticker' ? labels.quotedSticker : '')
  const content = <>
    <span className="room-quote__author">
      <strong>{name}</strong>
      {quote.alias && (quote.full_name || quote.display_name) && <small>{quote.full_name || quote.display_name}</small>}
    </span>
    {text && <span className="room-quote__text">{text}</span>}
  </>
  return onJump
    ? <button className="room-quote" type="button" aria-label={`${labels.jumpToOriginal}: ${name}${text ? `, ${text}` : ''}`} onClick={onJump}>{content}</button>
    : <div className="room-quote">{content}</div>
}
