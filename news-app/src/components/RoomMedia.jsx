import { useEffect, useRef, useState } from 'react'
import { FileImage, Film, X } from 'lucide-react'
import { readRoomMedia } from '../lib/roomChat'

import { formatRoomFileSize } from '../lib/roomImageOptimization'

export function LocalAttachment({ item, roomId, attachments, labels, locale, locked }) {
  const draftBlob = item.prepared?.blob || (item.source?.size <= 4 * 1024 * 1024 ? item.source : null), [preview, setPreview] = useState(null)
  const image = /\.(png|jpe?g|webp)$/i.test(item.name)
  useEffect(() => {
    if (!image || !draftBlob || !URL.createObjectURL) return
    const url = URL.createObjectURL(draftBlob)
    let mounted = true
    queueMicrotask(() => { if (mounted) setPreview(url) })
    return () => { mounted = false; URL.revokeObjectURL(url) }
  }, [draftBlob, image])
  const active = ['queued', 'optimizing', 'uploading'].includes(item.state)
  const status = labels[item.issue] || labels[`media_${item.state}`]
  return <li className="room-media-draft" data-state={item.state}>
    {image && preview
      ? <img className="room-media-draft__preview" src={preview} alt="" width="38" height="38" loading="lazy" decoding="async" onError={() => setPreview(null)} />
      : image ? <FileImage size={18} aria-hidden="true" /> : <Film size={18} aria-hidden="true" />}
    <div className="room-media-draft__text">
      <strong title={item.name}>{item.name}</strong>
      <small>{formatRoomFileSize(item.file?.size || item.prepared?.blob.size || item.size, locale)} <span role="status">{status}</span></small>
      {item.state === 'uploading' && <progress value={item.progress} max={100} aria-label={`${labels.media_uploading} ${item.name}`} />}
      {item.volatile && <small role="status">{labels.mediaVolatile}</small>}
    </div>
    <div className="room-media-draft__actions">
      {active && <button type="button" disabled={locked} onClick={() => attachments.cancel(roomId, item.id)}
        aria-label={`${labels.cancelUpload} ${item.name}`}>{labels.cancel}</button>}
      {item.source && ['failed', 'cancelled'].includes(item.state) && <button type="button" disabled={locked}
        onClick={() => attachments.retry(roomId, item.id)} aria-label={`${labels.retry} ${item.name}`}>{labels.retry}</button>}
      <button type="button" disabled={locked} onClick={() => attachments.remove(roomId, item.id)}
        aria-label={`${labels.remove} ${item.name}`} title={labels.remove}><X size={15} aria-hidden="true" /></button>
    </div>
  </li>
}

function useRoomMediaBlob(roomId, fileId, userId, thumbnail, active) {
  const [result, setResult] = useState({})
  useEffect(() => {
    if (!active) return
    const abort = new AbortController()
    let url
    void readRoomMedia(roomId, fileId, thumbnail, { accountId: userId, signal: abort.signal }).then(blob => {
      if (abort.signal.aborted) return
      url = URL.createObjectURL(blob)
      setResult({ url, fileId })
    }).catch(() => {
      if (!abort.signal.aborted) setResult({ failed: true, fileId })
    })
    return () => { abort.abort(); if (url) URL.revokeObjectURL(url) }
  }, [roomId, fileId, userId, thumbnail, active])
  return result.fileId === fileId ? result : {}
}

export function RoomThumbnail({ roomId, file, userId, labels, onOpen }) {
  const button = useRef(null), [visible, setVisible] = useState(() => typeof IntersectionObserver !== 'function')
  useEffect(() => {
    if (!button.current || typeof IntersectionObserver !== 'function') return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect() }
    }, { rootMargin: '160px' })
    observer.observe(button.current)
    return () => observer.disconnect()
  }, [])
  const { url, failed } = useRoomMediaBlob(roomId, file.id, userId, true, visible)
  return <button className="room-media-thumbnail" ref={button} type="button" onClick={onOpen}
    style={{ '--room-thumb-ratio': `${file.thumbnail_width} / ${file.thumbnail_height}` }}
    aria-label={`${labels.mediaView} ${file.name}`}>
    {url ? <img src={url} width={file.thumbnail_width} height={file.thumbnail_height} alt="" decoding="async" />
      : <FileImage size={21} aria-hidden="true" />}
    {failed && <span className="room-chat__sr-only">{labels.mediaUnavailable}</span>}
  </button>
}

export function RoomLightbox({ roomId, file, userId, labels, onClose }) {
  const dialog = useRef(null), { url, failed } = useRoomMediaBlob(roomId, file.id, userId, false, true)
  useEffect(() => {
    const modal = dialog.current
    modal?.showModal()
    return () => { if (modal?.open) modal.close() }
  }, [])
  return <dialog className="room-media-lightbox" ref={dialog} aria-label={file.name}
    onCancel={event => { event.preventDefault(); onClose() }} onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <button type="button" autoFocus aria-label={labels.close} onClick={onClose}><X size={21} aria-hidden="true" /></button>
    {url ? <img src={url} alt={file.name} decoding="async" /> : <p role="status">{failed ? labels.mediaUnavailable : labels.loading}</p>}
  </dialog>
}
