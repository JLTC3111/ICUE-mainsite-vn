import { useCallback, useEffect, useRef, useState } from 'react'
import { applyDmSignal, DM_TYPING_INTERVAL_MS } from '../lib/directMessages'
import { roomChatRpc } from '../lib/roomChat'

const UNKNOWN = { presence: 'unknown', typing: false }
const HEARTBEAT_MS = 18_000
const JOIN_WINDOW_MS = 4500

export default function useDmSignals(roomId, peerId, connected, receiverRef, onAccessChange) {
  const [state, setState] = useState(null)
  const sendTyping = useRef(null)
  const typing = useCallback(value => sendTyping.current?.(value), [])

  useEffect(() => {
    if (!roomId || !peerId || !connected) return undefined
    const deviceId = crypto.randomUUID()
    const devices = new Map()
    let disposed = false, visible = false, healthy = false, sequence = 0
    let heartbeat, expiry, joinedAt = 0, lastTyping = -Infinity, lastReply = -Infinity, announced = false
    let controller = new AbortController()

    function showPresence() {
      clearTimeout(expiry)
      if (disposed) return
      const now = performance.now()
      const online = [...devices.values()].filter(device => device.onlineUntil > now)
      const typingUntil = Math.max(0, ...online.map(device => device.typingUntil))
      const status = !visible || !healthy ? 'unknown' : online.length ? 'online' : now >= joinedAt ? 'offline' : 'unknown'
      setState({ roomId, presence: status, typing: visible && healthy && typingUntil > now })
      const deadlines = [joinedAt, typingUntil, ...online.map(device => device.onlineUntil)].filter(time => time > now)
      if (visible && deadlines.length) expiry = setTimeout(showPresence, Math.min(...deadlines) - now + 10)
    }

    async function signal(kind, options = { signal: controller.signal }) {
      if (!navigator.onLine) return
      try {
        await roomChatRpc('dm_signal', {
          p_room_id: roomId, p_device_id: deviceId, p_sequence: ++sequence, p_kind: kind,
        }, options)
        if (!disposed && !options.signal?.aborted && visible) { healthy = true; showPresence() }
      } catch (error) {
        if (disposed || options.signal?.aborted || !visible) return
        healthy = false
        showPresence()
        if (error?.code === '42501') void onAccessChange()
      }
    }

    function receive(payload) {
      if (!visible || payload?.room_id !== roomId || payload.sender_id !== peerId) return
      const now = performance.now()
      if (!applyDmSignal(devices, payload, now)) return
      healthy = true
      if (payload.kind === 'join' && now - lastReply >= 1000) {
        lastReply = now
        void signal('online')
      }
      showPresence()
    }

    function leave() {
      clearInterval(heartbeat)
      clearTimeout(expiry)
      controller.abort()
      if (visible) void signal('leave', {})
      visible = false
      announced = false
    }

    function resume() {
      if (document.hidden || !navigator.onLine) {
        leave()
        showPresence()
        return
      }
      if (visible) return
      visible = true
      healthy = false
      joinedAt = performance.now() + JOIN_WINDOW_MS
      devices.clear()
      lastTyping = -Infinity
      controller = new AbortController()
      void signal('join')
      heartbeat = setInterval(() => void signal('online'), HEARTBEAT_MS)
      showPresence()
    }

    receiverRef.current = receive
    sendTyping.current = value => {
      if (!visible || document.hidden || !navigator.onLine) return
      if (!value) {
        if (announced) void signal('stop_typing')
        announced = false
        return
      }
      const now = performance.now()
      if (now - lastTyping < DM_TYPING_INTERVAL_MS) return
      lastTyping = now
      announced = true
      void signal('typing')
    }
    resume()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    window.addEventListener('offline', resume)
    return () => {
      disposed = true
      leave()
      receiverRef.current = null
      sendTyping.current = null
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', resume)
    }
  }, [roomId, peerId, connected, receiverRef, onAccessChange])

  return { ...(connected && roomId && state?.roomId === roomId ? state : UNKNOWN), announceTyping: typing }
}
