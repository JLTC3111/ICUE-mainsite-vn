import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'

const bottomGap = view => view.scrollHeight - view.scrollTop - view.clientHeight
const findMessage = (view, id) => view.querySelector(`[data-room-message="${id}"]`)

function readPosition(view) {
  const top = view.scrollTop
  if (bottomGap(view) < 48) return { pinned: true, top }
  const edge = view.getBoundingClientRect().top
  const anchor = Array.from(view.children).find(node => node.dataset.roomMessage && node.getBoundingClientRect().bottom > edge)
  return { top, id: anchor?.dataset.roomMessage, offset: anchor?.getBoundingClientRect().top - edge }
}

export default function useRoomScroll(roomId, messages, visible, jump, firstUnread) {
  const viewRef = useRef(null), positions = useRef(new Map()), handledJump = useRef(null)
  const remember = useCallback(event => {
    if (roomId && visible) positions.current.set(roomId, readPosition(event.currentTarget))
  }, [roomId, visible])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view || !messages || !visible) return
    const position = positions.current.get(roomId)
    const target = jump?.roomId === roomId && jump !== handledJump.current && findMessage(view, jump.messageId)
    if (target) {
      handledJump.current = jump
      view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 16
      target.focus({ preventScroll: true })
    } else if (!position && firstUnread != null) {
      const anchor = findMessage(view, firstUnread)
      view.scrollTop = anchor ? view.scrollTop + anchor.getBoundingClientRect().top - view.getBoundingClientRect().top - 32 : 0
    } else if (!position || position.pinned) {
      view.scrollTop = view.scrollHeight
    } else {
      const anchor = position.id && findMessage(view, position.id)
      view.scrollTop = anchor
        ? view.scrollTop + anchor.getBoundingClientRect().top - view.getBoundingClientRect().top - position.offset
        : position.top
    }
    positions.current.set(roomId, readPosition(view))
  }, [roomId, messages, visible, jump, firstUnread])

  useEffect(() => {
    const view = viewRef.current
    if (!view || !visible || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => {
      if (positions.current.get(roomId)?.pinned) view.scrollTop = view.scrollHeight
    })
    observer.observe(view)
    return () => observer.disconnect()
  }, [roomId, visible])

  return { viewRef, remember }
}
