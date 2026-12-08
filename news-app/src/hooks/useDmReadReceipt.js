import { useEffect, useRef } from 'react'
import { afterDmCursor, visibleDmReadTarget } from '../lib/directMessages'
import { roomChatRpc } from '../lib/roomChat'

const READ_DELAY_MS = 350
const RETRIES_MS = [1000, 3000]

export default function useDmReadReceipt({ roomId, userId, visible, viewRef, messages, state, onState, onAccessChange }) {
  const seenRef = useRef({ roomId: null, ids: new Set() })
  const firstUnread = state?.first_unread_id, lastRead = state?.last_read_id
  useEffect(() => {
    if (seenRef.current.roomId !== roomId) seenRef.current = { roomId, ids: new Set() }
    const view = viewRef.current
    if (!roomId || !visible || !view || firstUnread == null || !messages?.length || typeof IntersectionObserver === 'undefined') return undefined
    const seen = seenRef.current.ids
    for (const id of seen) if (!afterDmCursor(id, lastRead)) seen.delete(id)
    const observed = new Set()
    let timer, request, disposed = false, retries = 0
    const active = () => !disposed && !document.hidden && document.hasFocus() && navigator.onLine

    async function advance() {
      if (!active() || request) return
      for (const id of observed) seen.add(id)
      const target = visibleDmReadTarget(messages, { first_unread_id: firstUnread }, seen, userId)
      if (target == null) return
      const controller = new AbortController()
      request = controller
      try {
        const next = await roomChatRpc('dm_read', { p_room_id: roomId, p_message_id: target }, { signal: controller.signal })
        if (!disposed && !controller.signal.aborted) onState(next)
      } catch (error) {
        if (controller.signal.aborted || !active()) return
        if (error?.code === '42501' || error?.code === 'P0002') void onAccessChange()
        else if (retries < RETRIES_MS.length) timer = setTimeout(advance, RETRIES_MS[retries++])
      } finally {
        if (request === controller) request = null
      }
    }

    function schedule() {
      if (!active() || request) return
      for (const id of observed) seen.add(id)
      clearTimeout(timer)
      timer = setTimeout(advance, READ_DELAY_MS)
    }
    function pause() {
      clearTimeout(timer)
      request?.abort()
      request = null
    }
    function resume() {
      retries = 0
      if (active()) schedule()
      else pause()
    }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = entry.target.dataset.dmIncoming
        if (entry.isIntersecting && entry.intersectionRatio >= 0.5) observed.add(id)
        else observed.delete(id)
      }
      schedule()
    }, { root: view, threshold: [0, 0.5] })
    for (const element of view.querySelectorAll('[data-dm-incoming]')) {
      if (afterDmCursor(element.dataset.dmIncoming, lastRead)) observer.observe(element)
    }
    window.addEventListener('focus', resume)
    window.addEventListener('blur', pause)
    window.addEventListener('online', resume)
    window.addEventListener('offline', pause)
    document.addEventListener('visibilitychange', resume)
    return () => {
      disposed = true
      pause()
      observer.disconnect()
      window.removeEventListener('focus', resume)
      window.removeEventListener('blur', pause)
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', pause)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [roomId, userId, visible, viewRef, messages, firstUnread, lastRead, onState, onAccessChange])
}
