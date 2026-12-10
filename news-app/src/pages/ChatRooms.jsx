import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ChevronDown, Hash, LockKeyhole, MessageSquare, Plus, Settings2, ShieldCheck, SquarePlus, Users, X } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useNewsroomTheme } from '../context/NewsroomThemeContext'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import useMediaQuery from '../hooks/useMediaQuery'
import useRoomScroll from '../hooks/useRoomScroll'
import useDmReadReceipt from '../hooks/useDmReadReceipt'
import useDmSignals from '../hooks/useDmSignals'
import useRoomAttachments from '../hooks/useRoomAttachments'
import ChatHeader from '../components/ChatHeader'
import NewsroomThemeToggle from '../components/NewsroomThemeToggle'
import LatticeLoader from '../../../shared/ui/LatticeLoader.jsx'
import RoomMessage from '../components/RoomMessage'
import RoomComposer from '../components/RoomComposer'
import { roomChatCopy } from '../lib/roomChatCopy'
import { clearAttachmentSend, clearAttachmentSends, flushRoomTextDrafts, readAttachmentSend, readRoomTextDraft, saveAttachmentSend, saveRoomTextDraft } from '../lib/roomAttachmentDrafts'
import { recordRoomNetwork, roomChatRpc, subscribeDirectInbox, subscribeRoomActivity } from '../lib/roomChat'
import { afterDmCursor, applyDmPage, newerDmState } from '../lib/directMessages'
import { EMPTY_ROOM_DOCUMENT, mergeRoomMessages, normalizeRoomDocument, roomDocumentHasContent } from '../lib/roomDocument'
import { createRoomRefresher, isRoomVoiceFile, quoteFromRoomMessage, readRoomHistory, refreshRoomTimeline } from '../lib/roomTimeline'
import { createRoomVoicePlayback } from '../lib/roomVoicePlayback'
import './ChatRooms.css'

const newDraft = () => ({ document: EMPTY_ROOM_DOCUMENT, sticker: null, pending: null, replyToId: null })
const emptyThread = () => ({ messages: [], has_more: false, revision: null })
const roomPageReader = (id, signal) => before => roomChatRpc('messages', { p_room_id: id, ...(before == null ? {} : { p_before: before }) }, { signal })
const DM_CHECK_MS = 20_000
const DM_SYNC_PAGES = 3
const chatMemberRoles = new Set(['member', 'author', 'manager', 'admin', 'owner'])
const peerName = item => personName(item.peer?.full_name, item.peer?.display_name, item.peer?.email)
const roomLabel = (item, labels) => item.kind === 'members' ? labels.members : item.kind === 'dm' ? item.peer?.alias || peerName(item) || labels.direct : item.name
const roomDetail = (item, labels) => item.archived ? labels.archived : item.kind === 'members' ? 'ICUE' : item.kind === 'staff' ? labels.staffRoom : item.kind === 'dm' ? labels.direct : labels.private
const roomMark = (item, size) => item.kind === 'customers' || item.kind === 'dm' ? <LockKeyhole size={size} aria-hidden="true" /> : <Hash size={size} aria-hidden="true" />
const readOnly = item => Boolean(item?.archived || item?.read_only)
const sidebarLimits = { min: 200, max: 520, start: 260 }
const stored = (key, fallback) => {
  try {
    if (typeof localStorage === 'undefined') return fallback
    const value = localStorage.getItem(key)
    return value == null ? fallback : value
  } catch { return fallback }
}
const remember = (key, value) => {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(key, value) } catch { /* Keep the choice for this visit when storage is blocked. */ }
}
const clampSidebar = value => Math.round(Math.min(sidebarLimits.max, Math.max(sidebarLimits.min, value)))
const placeholderName = name => { const value = name?.trim().toLowerCase(); return !value || value === 'author' || value === 'customer' }
const personName = (...values) => values.map(value => value?.trim()).find(value => !placeholderName(value)) || ''
const directoryPerson = (person = {}, extras = {}) => {
  const email = (extras.email || person.email || '').trim()
  const name = personName(extras.fullName, person.full_name, person.display_name, email)
  const alias = (extras.alias ?? person.alias)?.trim() || ''
  return { id: person.id || extras.id, name, alias, email: email && email.toLowerCase() !== name.toLowerCase() ? email : '', status: extras.status || person.status }
}

function SidebarResize({ width, onWidth, label }) {
  const origin = useRef(null)
  const move = event => { if (origin.current != null) onWidth(event.clientX - origin.current) }
  const stop = event => { origin.current = null; event.currentTarget.releasePointerCapture?.(event.pointerId) }
  return <div className="room-chat__resize" role="separator" aria-orientation="vertical" aria-label={label} aria-valuemin={sidebarLimits.min} aria-valuemax={sidebarLimits.max} aria-valuenow={width} tabIndex={0}
    onPointerDown={event => {
      if (event.button !== 0) return
      const workspace = event.currentTarget.closest('.room-chat__workspace')
      if (!workspace) return
      origin.current = workspace.getBoundingClientRect().left
      event.currentTarget.setPointerCapture(event.pointerId)
      event.preventDefault()
    }}
    onPointerMove={move} onPointerUp={stop} onPointerCancel={stop}
    onKeyDown={event => {
      const step = event.shiftKey ? 32 : 16
      if (event.key === 'ArrowRight') onWidth(width + step)
      else if (event.key === 'ArrowLeft') onWidth(width - step)
      else if (event.key === 'Home') onWidth(sidebarLimits.min)
      else if (event.key === 'End') onWidth(sidebarLimits.max)
      else return
      event.preventDefault()
    }} />
}

function CreateStaffRoom({ labels, onClose, onCreated }) {
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const alive = useRef(true), busyRef = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  async function create(event) {
    event.preventDefault()
    if (busyRef.current || !name.trim()) return
    busyRef.current = true; setBusy(true); setError('')
    try {
      const result = await roomChatRpc('create_staff', { p_name: name.trim() })
      if (alive.current) onCreated(result.room || result)
    } catch { if (alive.current) setError(labels.error) }
    finally { busyRef.current = false; if (alive.current) setBusy(false) }
  }
  return <section className="room-manager" aria-label={labels.newStaffRoom}><header><h2>{labels.newStaffRoom}</h2><button type="button" onClick={onClose} aria-label={labels.close} disabled={busy}><X size={18} aria-hidden="true" /></button></header><p>{labels.staffHint}</p>
    <form onSubmit={create}><label>{labels.roomName}<input autoFocus required value={name} maxLength={100} onChange={event => setName(event.target.value)} /></label>
      {error && <p className="room-chat__error" role="alert">{error}</p>}
      <button type="submit" className="room-chat__primary" disabled={busy || !name.trim()}>{busy ? labels.loading : labels.newStaffRoom}</button>
    </form>
  </section>
}

function CustomerSelector({ labels, selected, onSelect, excluded = [] }) {
  const [search, setSearch] = useState(''), [state, setState] = useState({ customers: [], loading: true, error: false }), [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      setState(previous => ({ ...previous, loading: true }))
      void roomChatRpc('customers', { p_search: search }, { signal: controller.signal }).then(data => {
        if (!controller.signal.aborted) setState({ customers: data.customers || [], loading: false, error: false })
      }).catch(() => { if (!controller.signal.aborted) setState({ customers: [], loading: false, error: true }) })
    }, search ? 250 : 0)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [search, revision])
  return <fieldset className="room-manager__customers"><legend>{labels.customers}</legend><input type="search" value={search} onChange={event => setSearch(event.target.value)} maxLength={120} placeholder={labels.search} aria-label={labels.search} />
    {state.loading && <LatticeLoader label={labels.loading} compact />}
    {state.error && <p role="alert">{labels.error} <button type="button" onClick={() => setRevision(value => value + 1)}>{labels.retry}</button></p>}
    <div className="room-manager__customer-list">{state.customers.filter(customer => !excluded.includes(customer.id)).map(customer => <label key={customer.id}><input type="checkbox" checked={selected.includes(customer.id)} onChange={event => onSelect(event.target.checked ? [...selected, customer.id] : selected.filter(id => id !== customer.id))} /><span><strong>{customer.display_name}</strong><small>{customer.email}</small></span></label>)}</div>
    <small>{selected.length} / 30</small>
  </fieldset>
}

function CreateRoom({ labels, onClose, onCreated }) {
  const [name, setName] = useState(''), [customers, setCustomers] = useState([]), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const alive = useRef(true), busyRef = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  async function create(event) {
    event.preventDefault()
    if (busyRef.current || !name.trim() || !customers.length || customers.length > 30) return
    busyRef.current = true; setBusy(true); setError('')
    try {
      const result = await roomChatRpc('create', { p_name: name.trim(), p_customer_ids: customers })
      if (alive.current) onCreated(result.room || result)
    } catch { if (alive.current) setError(labels.error) }
    finally { busyRef.current = false; if (alive.current) setBusy(false) }
  }
  return <section className="room-manager" aria-label={labels.newRoom}><header><h2>{labels.newRoom}</h2><button type="button" onClick={onClose} aria-label={labels.close} disabled={busy}><X size={18} aria-hidden="true" /></button></header><p>{labels.customerHint}</p>
    <form onSubmit={create}><label>{labels.roomName}<input autoFocus required value={name} maxLength={80} onChange={event => setName(event.target.value)} /></label><CustomerSelector labels={labels} selected={customers} onSelect={setCustomers} />
      {error && <p className="room-chat__error" role="alert">{error}</p>}
      <button type="submit" className="room-chat__primary" disabled={busy || !name.trim() || !customers.length || customers.length > 30}>{busy ? labels.loading : labels.create}</button>
    </form>
  </section>
}

function NetworkActivity({ roomId, labels, locale }) {
  const [state, setState] = useState({ events: [], loading: true, error: false }), [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void roomChatRpc('network_events', { p_room_id: roomId }, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ events: data.events || [], loading: false, error: false })
    }).catch(() => { if (!controller.signal.aborted) setState({ events: [], loading: false, error: true }) })
    return () => controller.abort()
  }, [roomId, revision])
  const status = value => ['yes', 'true', 'detected'].includes(String(value)) ? labels.detected : ['no', 'false', 'not_detected'].includes(String(value)) ? labels.notDetected : labels.unknown
  return <section className="room-network"><h3>{labels.network}</h3><p>{labels.networkHint}</p>
    {state.loading && <LatticeLoader label={labels.loading} compact />}
    {state.error && <p role="alert">{labels.error} <button type="button" onClick={() => setRevision(value => value + 1)}>{labels.retry}</button></p>}
    {!state.loading && !state.error && !state.events.length && <p>{labels.networkEmpty}</p>}
    <div className="room-network__events">{state.events.map(event => <article key={event.id}><strong>{event.display_name}</strong><code>{event.ip}</code><small>{new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(event.created_at))}</small><span>{labels.vpn}: {status(event.vpn_status)} · {labels.proxy}: {status(event.proxy_status)} · {labels.firewall}: {labels.unknown}</span><small>{event.provider} · {event.source}</small></article>)}</div>
  </section>
}

function ManageRoom({ room, userId, labels, locale, onClose, onChanged }) {
  const [participants, setParticipants] = useState(null), [selected, setSelected] = useState([]), [busy, setBusy] = useState(false), [error, setError] = useState(false), [revision, setRevision] = useState(0), [network, setNetwork] = useState(false)
  const alive = useRef(true), busyRef = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    const controller = new AbortController()
    void roomChatRpc('participants', { p_room_id: room.id }, { signal: controller.signal }).then(data => { if (!controller.signal.aborted) { setParticipants(data.participants || []); setError(false) } }).catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [room.id, revision])
  async function change(name, args) {
    if (busyRef.current) return false
    busyRef.current = true; setBusy(true); setError(false)
    try {
      const result = await roomChatRpc(name, { p_room_id: room.id, ...args })
      if (!alive.current) return false
      if (result.participants) setParticipants(result.participants)
      onChanged()
      return true
    } catch { if (alive.current) setError(true); return false }
    finally { busyRef.current = false; if (alive.current) setBusy(false) }
  }
  async function addCustomers() {
    for (const id of selected) { if (!await change('members', { p_user_id: id, p_action: 'add' })) return }
    if (alive.current) setSelected([])
  }
  return <section className="room-manager" aria-label={labels.manage}><header><h2>{labels.manage}</h2><button type="button" onClick={onClose} aria-label={labels.close}><X size={18} aria-hidden="true" /></button></header><p>{room.name}</p>
    {error && <p className="room-chat__error" role="alert">{labels.error} <button type="button" onClick={() => setRevision(value => value + 1)}>{labels.retry}</button></p>}
    {!participants && !error && <LatticeLoader label={labels.loading} compact />}
    {room.kind === 'customers' && <><h3>{labels.participants}</h3><p>{labels.removeHint}</p><ul className="room-manager__participants">{participants?.map(person => <li key={person.id}><span>{person.display_name}{person.id === userId ? ` · ${labels.current}` : ''}<small>{person.role}</small></span>{person.id !== userId && <button type="button" disabled={busy} aria-label={`${labels.removeMember}: ${person.display_name}`} onClick={() => change('members', { p_user_id: person.id, p_action: 'remove' })}>{labels.remove}</button>}</li>)}</ul>
      {!room.archived && <><CustomerSelector labels={labels} selected={selected} onSelect={setSelected} excluded={(participants || []).map(person => person.id)} /><button className="room-chat__primary" type="button" disabled={busy || !selected.length || selected.length > 30} onClick={addCustomers}>{labels.add}</button></>}
      <button type="button" className="room-manager__archive" disabled={busy} onClick={() => { if (room.archived || window.confirm(labels.confirmArchive)) void change('archive', { p_archived: !room.archived }) }}>{room.archived ? labels.reopen : labels.archive}</button>
    </>}
    <button type="button" className="room-manager__network-toggle" aria-expanded={network} onClick={() => setNetwork(value => !value)}><ShieldCheck size={16} aria-hidden="true" />{labels.network}</button>{network && <NetworkActivity roomId={room.id} labels={labels} locale={locale} />}
  </section>
}

const aliasErrors = { 54000: 'aliasWait', 23505: 'aliasTaken', 22023: 'aliasInvalid' }

function AliasEditor({ alias, locale, labels, onSaved }) {
  const current = alias?.alias || ''
  const [value, setValue] = useState(current), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const alive = useRef(true)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const nextAt = alias?.next_change_at ? new Date(alias.next_change_at).getTime() : 0
  useEffect(() => {
    if (!nextAt || nextAt <= now) return undefined
    const timer = setTimeout(() => setNow(Date.now()), Math.min(nextAt - now + 50, 2 ** 31 - 1))
    return () => clearTimeout(timer)
  }, [nextAt, now])
  const next = nextAt ? new Date(nextAt) : null
  const locked = nextAt > now
  const nextLabel = next ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(next) : ''
  const trimmed = value.trim().replace(/\s+/g, ' ')
  async function save(event) {
    event.preventDefault()
    if (busy || locked || trimmed === current || (trimmed && trimmed.length < 2)) return
    if (typeof window !== 'undefined' && !window.confirm(labels.aliasConfirm)) return
    setBusy(true); setError('')
    try {
      const result = await roomChatRpc('set_alias', { p_alias: trimmed })
      if (alive.current) onSaved(result)
    } catch (cause) { if (alive.current) setError(aliasErrors[cause?.code] || 'error') }
    finally { if (alive.current) setBusy(false) }
  }
  return <form className="room-chat__alias" onSubmit={save}>
    <label>{labels.alias}<input value={value} maxLength={40} disabled={busy || locked} placeholder={labels.aliasPlaceholder} onChange={event => setValue(event.target.value)} /></label>
    <small>{locked ? labels.aliasNext.replace('{date}', nextLabel) : labels.aliasHint}</small>
    {error && <p className="room-chat__error" role="alert">{labels[error]}</p>}
    {!locked && <button type="submit" disabled={busy || trimmed === current || (trimmed.length > 0 && trimmed.length < 2)}>{busy ? labels.loading : current && !trimmed ? labels.aliasClear : labels.aliasSave}</button>}
  </form>
}

function AccountSummary({ account, user, profile, locale, labels, alias, onAlias }) {
  const [open, setOpen] = useState(() => stored('icue.room.account', 'open') !== 'closed')
  const fullName = profile?.full_name?.trim()
  const email = user?.email?.trim()
  const signedIn = user?.last_sign_in_at ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(user.last_sign_in_at)) : ''
  const rows = [[labels.fullName, fullName], [labels.email, email], [labels.role, account?.role], [labels.signedIn, signedIn]].filter(([, value]) => value)
  return <section className={`room-chat__identity${open ? ' room-chat__identity--open' : ''}`}>
    <button type="button" aria-expanded={open} aria-controls="room-account-details" onClick={() => setOpen(value => { const next = !value; remember('icue.room.account', next ? 'open' : 'closed'); return next })}><strong>{labels.myAccount}</strong><ChevronDown size={16} aria-hidden="true" /></button>
    {open && rows.length > 0 && <dl id="room-account-details">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {open && alias !== undefined && alias !== null && <AliasEditor key={`${alias.alias || ''}-${alias.changed_at || ''}`} alias={alias} locale={locale} labels={labels} onSaved={onAlias} />}
  </section>
}

function RoomDirectory({ people, currentDirect, userId, labels, availability, onStatus, onDirect, opening, error, onClose }) {
  const dialog = useRef(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return <dialog ref={dialog} className="room-manager room-directory" aria-labelledby="room-directory-title"
    onCancel={event => { event.preventDefault(); onClose() }}>
    <header><h2 id="room-directory-title">{labels.directory}</h2><button type="button" autoFocus onClick={onClose} aria-label={labels.close}><X size={18} aria-hidden="true" /></button></header>
    <div className="room-chat__status" role="group" aria-label={labels.setStatus}>
      {['available', 'busy'].map(status => <button key={status} type="button" aria-pressed={availability === status} onClick={() => onStatus(status)}>{labels[status]}</button>)}
    </div>
    {error && <p className="room-chat__error" role="alert">{labels.dmError}</p>}
    <ul className="room-chat__members" aria-label={labels.directory}>{people.map(person => {
      const status = labels[person.status] || labels.offline, name = person.alias || person.name || person.email
      const content = <><span className="room-chat__presence" data-status={person.status} aria-hidden="true" />
        <span><strong>{name}</strong>{person.alias && person.name && <small className="room-chat__realname">{person.name}</small>}
          {person.email && <small>{person.email}</small>}<small>{status}</small></span></>
      return <li key={person.id}>{person.id === userId ? content : <button type="button" className="room-chat__member"
        aria-label={`${labels.messagePerson}: ${name}, ${status}`} aria-pressed={currentDirect === person.id} disabled={Boolean(opening)} onClick={() => onDirect(person.id)}>{content}</button>}</li>
    })}</ul>
  </dialog>
}

function RoomWorkspace({ userId, user, profile, locale, labels }) {
  const attachments = useRoomAttachments(userId)
  const [voicePlayback] = useState(createRoomVoicePlayback)
  const [bootstrap, setBootstrap] = useState(null)
  const [selectedId, setSelectedId] = useState('')
  const [threads, setThreads] = useState({})
  const [drafts, setDrafts] = useState({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [denied, setDenied] = useState(false)
  const [sending, setSending] = useState(() => new Set())
  const [older, setOlder] = useState(false)
  const [panel, setPanel] = useState(null)
  const [directory, setDirectory] = useState([])
  const [availability, setAvailability] = useState('available')
  const [presenceTick, setPresenceTick] = useState(0)
  const [opening, setOpening] = useState(null)
  const [directError, setDirectError] = useState(false)
  const [threadOpen, setThreadOpen] = useState(false)
  const [jump, setJump] = useState(null)
  const [jumpError, setJumpError] = useState(false)
  const [dmStates, setDmStates] = useState({})
  const [dmConnected, setDmConnected] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(stored('icue.room.sidebar', ''))
    return saved >= sidebarLimits.min && saved <= sidebarLimits.max ? saved : sidebarLimits.start
  })
  const mobile = useMediaQuery('(max-width: 760px)')
  const alive = useRef(true), selectedRef = useRef(''), threadsRef = useRef({}), draftsRef = useRef({})
  const allowedRef = useRef(new Set()), sends = useRef(new Map()), history = useRef(null), refresh = useRef(null)
  const dmStatesRef = useRef({}), dmReceiver = useRef(null)
  const openingRef = useRef(false), lastNetwork = useRef(0), availabilityRef = useRef('available')
  const sidebar = useRef(null), heading = useRef(null), focusAfterNavigation = useRef(false)

  const room = bootstrap?.rooms.find(item => item.id === selectedId)
  const roomId = room?.id
  const roomActions = Boolean(roomId && room.kind !== 'dm')
  const directMode = Boolean(room?.dm_state)
  const dmEnabled = Boolean(bootstrap?.dm_realtime)
  const includeDirectory = !directMode || panel === 'directory'
  const dmState = dmStates[roomId] || room?.dm_state
  const current = roomId ? threads[roomId] : null
  const writableRoom = roomId && !readOnly(room) ? roomId : null
  const draft = drafts[selectedId] || newDraft()
  const threadVisible = !mobile || threadOpen
  useLayoutEffect(() => () => voicePlayback.stop(), [voicePlayback, roomId, threadVisible])
  const dmVisible = threadVisible && !panel
  const { viewRef, remember: rememberScroll } = useRoomScroll(roomId, current?.messages, threadVisible, jump, dmState?.first_unread_id)
  const requestRefresh = useCallback(() => refresh.current?.({ bootstrap: true, sync: true }), [])
  const requestDmSync = useCallback(() => refresh.current?.({ sync: true }), [])
  const dmLive = useDmSignals(directMode && dmVisible && !readOnly(room) ? roomId : null, room?.peer?.id,
    dmEnabled && dmConnected, dmReceiver, requestRefresh)

  const acceptDmState = useCallback(state => {
    const id = state?.room_id
    if (!alive.current || state?.user_id !== userId || !allowedRef.current.has(id)) return false
    const previous = dmStatesRef.current[id]
    const next = newerDmState(previous, state)
    if (next === previous) return false
    dmStatesRef.current = { ...dmStatesRef.current, [id]: next }
    setDmStates(dmStatesRef.current)
    return true
  }, [userId])

  useDmReadReceipt({
    roomId: directMode ? roomId : null, userId, visible: dmVisible, viewRef,
    messages: current?.messages, state: dmState, onState: acceptDmState, onAccessChange: requestRefresh,
  })

  useEffect(() => {
    alive.current = true
    const activeSends = sends.current
    const exitPage = () => { flushRoomTextDrafts(); voicePlayback.stop() }
    const visibility = () => { if (document.hidden) voicePlayback.stop() }
    window.addEventListener('pagehide', exitPage)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      alive.current = false
      window.removeEventListener('pagehide', exitPage)
      document.removeEventListener('visibilitychange', visibility)
      flushRoomTextDrafts()
      history.current?.abort()
      for (const controller of activeSends.values()) controller.abort()
    }
  }, [voicePlayback])

  useEffect(() => {
    if (!chatMemberRoles.has(bootstrap?.account?.role)) return undefined
    let disposed = false, timer = 0, currentRequest
    const stop = () => { clearTimeout(timer); timer = 0 }
    const beat = () => {
      stop()
      if (disposed || document.hidden) return null
      const controller = new AbortController()
      void roomChatRpc('presence', {
        p_status: availabilityRef.current, ...(!includeDirectory ? { p_include_directory: false } : {}),
      }, { signal: controller.signal }).then(data => {
        if (!disposed && !controller.signal.aborted && Array.isArray(data?.members)) setDirectory(data.members)
      }).catch(() => {}).finally(() => {
        if (!disposed && !controller.signal.aborted && !document.hidden) timer = setTimeout(beat, 20000)
      })
      return controller
    }
    const resume = () => { currentRequest?.abort(); currentRequest = beat() }
    resume()
    document.addEventListener('visibilitychange', resume)
    return () => { disposed = true; stop(); currentRequest?.abort(); document.removeEventListener('visibilitychange', resume) }
  }, [bootstrap?.account?.role, presenceTick, includeDirectory])

  const updateDraft = useCallback((id, next) => {
    if (!alive.current || !allowedRef.current.has(id)) return
    draftsRef.current = { ...draftsRef.current, [id]: next }
    setDrafts(draftsRef.current)
    saveRoomTextDraft(userId, id, next)
  }, [userId])

  const updateThread = useCallback((id, next) => {
    if (!alive.current || !allowedRef.current.has(id)) return
    threadsRef.current = { ...threadsRef.current, [id]: next }
    setThreads(threadsRef.current)
    const saved = draftsRef.current[id], pending = saved?.pending
    if (pending && next.messages.some(message => message.client_id === pending.id && message.user_id === userId)) {
      attachments.consume(id, pending.files, pending.voiceId)
      clearAttachmentSend(userId, id)
      updateDraft(id, pending.voiceId
        ? { ...saved, pending: null, replyToId: null, replyVoiceOnly: false, replyUnavailable: false, attachmentUnavailable: false }
        : newDraft())
    }
  }, [attachments, updateDraft, userId])

  const pruneRooms = useCallback(allowed => {
    allowedRef.current = allowed
    attachments.allow(allowed)
    clearAttachmentSends(userId, allowed)
    for (const [id, controller] of sends.current) {
      if (!allowed.has(id)) controller.abort()
    }
    if (Object.keys(threadsRef.current).some(id => !allowed.has(id))) {
      threadsRef.current = Object.fromEntries(Object.entries(threadsRef.current).filter(([id]) => allowed.has(id)))
      setThreads(threadsRef.current)
    }
    if (Object.keys(draftsRef.current).some(id => !allowed.has(id))) {
      draftsRef.current = Object.fromEntries(Object.entries(draftsRef.current).filter(([id]) => allowed.has(id)))
      setDrafts(draftsRef.current)
    }
    if (Object.keys(dmStatesRef.current).some(id => !allowed.has(id))) {
      dmStatesRef.current = Object.fromEntries(Object.entries(dmStatesRef.current).filter(([id]) => allowed.has(id)))
      setDmStates(dmStatesRef.current)
    }
  }, [attachments, userId])

  useEffect(() => {
    if (!writableRoom) return
    void attachments.hydrate(writableRoom)
    const restored = readAttachmentSend(userId, writableRoom)
    if (draftsRef.current[writableRoom]) return
    if (!Array.isArray(restored?.pending?.files)) {
      const textDraft = readRoomTextDraft(userId, writableRoom)
      if (textDraft) updateDraft(writableRoom, { ...newDraft(), ...textDraft })
    } else if (threadsRef.current[writableRoom]?.messages.some(message => message.client_id === restored.pending.id && message.user_id === userId)) {
      clearAttachmentSend(userId, writableRoom)
      if (restored.pending.voiceId) updateDraft(writableRoom, { ...newDraft(), document: restored.document, sticker: restored.sticker })
    } else updateDraft(writableRoom, restored)
  }, [attachments, updateDraft, userId, writableRoom])

  useEffect(() => {
    let timer, disposed = false, checkAccount = true, catchUp = false
    const refresher = createRoomRefresher(async signal => {
      const currentRequest = () => !disposed && !signal.aborted && selectedRef.current === selectedId
      const check = !directMode || checkAccount
      const sync = catchUp
      checkAccount = false
      catchUp = false
      let checkingAccount = check
      let nextDelay = directMode ? DM_CHECK_MS : 2500
      try {
        if (check) {
          const result = await roomChatRpc('bootstrap', {}, { signal })
          if (!currentRequest()) return
          if (!Array.isArray(result?.rooms) || result.account?.id !== userId) throw new Error('ROOM_RESPONSE')
          checkingAccount = false
          setBootstrap(result); setDenied(false)
          const allowed = new Set(result.rooms.map(item => item.id))
          pruneRooms(allowed)
          const states = { ...dmStatesRef.current }
          let changed = false
          for (const { id, dm_state } of result.rooms) {
            if (dm_state?.user_id !== userId || dm_state.room_id !== id) continue
            const state = newerDmState(states[id], dm_state)
            if (state !== states[id]) { states[id] = state; changed = true }
          }
          if (changed) { dmStatesRef.current = states; setDmStates(states) }
          if (Date.now() - lastNetwork.current > 60_000) {
            lastNetwork.current = Date.now()
            void recordRoomNetwork({ signal }).catch(() => {})
          }
          if (!allowed.has(selectedId)) {
            history.current?.abort()
            history.current = null
            setOlder(false)
            const next = (result.rooms.find(item => item.kind === 'members') || result.rooms[0])?.id || ''
            selectedRef.current = next
            setSelectedId(next)
            if (!next) setThreadOpen(false)
          }
        }

        if (allowedRef.current.has(selectedId) && currentRequest()) {
          const previous = threadsRef.current[selectedId]
          if (directMode && threadVisible) {
            const version = dmStatesRef.current[selectedId]?.message_version
            let cursor = previous?.dmCursor
            if (cursor == null || sync || (version != null && afterDmCursor(version, cursor))) {
              for (let pageNumber = 0; pageNumber < DM_SYNC_PAGES; pageNumber++) {
                const page = await roomChatRpc('dm_sync', { p_room_id: selectedId, p_since: cursor ?? null }, { signal })
                if (!currentRequest()) return
                if (page?.state?.room_id !== selectedId || page.state.user_id !== userId
                  || (page.has_newer && !afterDmCursor(page.cursor, cursor))) throw new Error('ROOM_RESPONSE')
                acceptDmState(page.state)
                updateThread(selectedId, applyDmPage(threadsRef.current[selectedId], page))
                cursor = page.cursor
                if (!page.has_newer) break
                if (pageNumber === DM_SYNC_PAGES - 1) { catchUp = true; nextDelay = 50 }
              }
            }
          } else if (!directMode) {
            const snapshot = await refreshRoomTimeline(roomPageReader(selectedId, signal), previous)
            if (!currentRequest()) return
            if (threadsRef.current[selectedId] === previous) updateThread(selectedId, snapshot)
          }
        }
        setError(false)
      } catch (cause) {
        if (!currentRequest()) return
        if (cause?.code === '42501') {
          if (checkingAccount) {
            pruneRooms(new Set())
            setBootstrap(null)
          } else {
            pruneRooms(new Set([...allowedRef.current].filter(id => id !== selectedId)))
            history.current?.abort()
            setBootstrap(previous => previous && { ...previous, rooms: previous.rooms.filter(item => item.id !== selectedId) })
            setThreadOpen(false)
          }
          setDenied(true)
          setPanel(null)
        }
        setError(true)
      } finally {
        if (!disposed && !signal.aborted && !document.hidden) {
          setLoading(false)
          clearTimeout(timer)
          timer = setTimeout(() => request({ bootstrap: nextDelay !== 50 }), nextDelay)
        }
      }
    })
    function request({ bootstrap = false, sync = false } = {}) {
      clearTimeout(timer)
      checkAccount ||= bootstrap
      catchUp ||= sync
      return document.hidden ? undefined : refresher.refresh()
    }
    const resume = () => {
      if (document.hidden) {
        clearTimeout(timer)
        refresher.pause()
      } else void request({ bootstrap: true, sync: true })
    }
    refresh.current = request
    void request()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    window.addEventListener('pageshow', resume)
    return () => {
      disposed = true
      clearTimeout(timer)
      refresher.dispose()
      refresh.current = null
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
      window.removeEventListener('pageshow', resume)
    }
  }, [userId, selectedId, directMode, threadVisible, pruneRooms, updateThread, acceptDmState])

  useEffect(() => {
    if (!dmEnabled) return undefined
    return subscribeDirectInbox(userId, {
      onState(state) {
        if (state?.user_id !== userId || !state.room_id) return
        if (!allowedRef.current.has(state.room_id)) { void refresh.current?.({ bootstrap: true }); return }
        if (!acceptDmState(state) || state.room_id !== selectedRef.current) return
        const cursor = threadsRef.current[state.room_id]?.dmCursor
        if (cursor == null || afterDmCursor(state.message_version, cursor)) void refresh.current?.()
      },
      onSignal: signal => dmReceiver.current?.(signal),
      onConnected(connected) {
        setDmConnected(connected)
        if (connected) void refresh.current?.({ bootstrap: true, sync: true })
      },
    })
  }, [dmEnabled, userId, acceptDmState])

  useEffect(() => {
    if (!roomActions) return undefined
    return subscribeRoomActivity(roomId, requestRefresh)
  }, [roomActions, roomId, requestRefresh])

  useLayoutEffect(() => {
    if (!mobile || !focusAfterNavigation.current) return
    const target = threadOpen ? heading.current : sidebar.current?.querySelector('[aria-pressed="true"]')
    if (target) {
      focusAfterNavigation.current = false
      target.focus()
    }
  }, [mobile, threadOpen, roomId])

  function cancelHistory() {
    history.current?.abort()
    history.current = null
    setOlder(false)
    setJumpError(false)
  }

  function selectConversation(id) {
    cancelHistory()
    selectedRef.current = id
    focusAfterNavigation.current = mobile
    setSelectedId(id)
    setThreadOpen(true)
    setPanel(null)
  }

  function showConversations() {
    cancelHistory()
    focusAfterNavigation.current = true
    setThreadOpen(false)
    setPanel(null)
  }

  function resizeSidebar(next) {
    const width = clampSidebar(next)
    setSidebarWidth(width)
    remember('icue.room.sidebar', String(width))
  }

  function mergeMessage(id, message) {
    const previous = threadsRef.current[id] || emptyThread()
    updateThread(id, { ...previous, revision: null, messages: mergeRoomMessages(previous.messages, [message]) })
  }

  async function send({ withoutAttachments = false, voiceId = null } = {}) {
    const id = selectedRef.current, saved = draftsRef.current[id] || newDraft()
    if (id !== roomId || readOnly(room) || sends.current.has(id)) return
    let pending = saved.pending
    if (!pending) {
      if (saved.replyToId != null && !quoteForDraft) return
      if (voiceId) {
        if (attachments.voice(id)?.id !== voiceId) return
        pending = { id: voiceId, voiceId, document: EMPTY_ROOM_DOCUMENT, files: [], replyToId: saved.replyToId }
      } else {
        if (saved.replyVoiceOnly) return
        const files = withoutAttachments ? [] : attachments.ready(id)
        if (!withoutAttachments && (attachments.loading(id) || attachments.items(id).length !== files.length)) return
        let document
        try {
          document = normalizeRoomDocument({ ...saved.document, content: [...saved.document.content, ...(saved.sticker ? [{ type: 'sticker', attrs: { name: saved.sticker } }] : [])] })
        } catch { setError(true); return }
        if (!roomDocumentHasContent(document) && !files.length) return
        pending = { id: crypto.randomUUID(), document, files: files.map(file => file.id), replyToId: saved.replyToId }
      }
    }
    const controller = new AbortController()
    let confirmed = false
    if (directMode) dmLive.announceTyping(false)
    sends.current.set(id, controller)
    setSending(previous => new Set(previous).add(id))
    const sendingDraft = { ...saved, pending, attachmentUnavailable: false }
    updateDraft(id, sendingDraft)
    if (pending.voiceId || pending.files.length || withoutAttachments) saveAttachmentSend(userId, id, sendingDraft)
    try {
      if (pending.voiceId && !pending.files.length) {
        const file = await attachments.stageVoice(id, pending.voiceId, controller.signal)
        if (!file?.id || controller.signal.aborted || draftsRef.current[id]?.pending?.id !== pending.id) return
        pending = { ...pending, files: [file.id] }
        const staged = { ...sendingDraft, pending }
        updateDraft(id, staged)
        saveAttachmentSend(userId, id, staged)
      }
      const data = await roomChatRpc('send', {
        p_room_id: id, p_client_id: pending.id, p_document: pending.document, p_files: pending.files,
        ...(pending.replyToId == null ? {} : { p_reply_to_id: pending.replyToId }),
      }, { signal: controller.signal })
      if (!alive.current || controller.signal.aborted) return
      if (!data?.message || data.message.client_id !== pending.id || data.message.user_id !== userId) throw new Error('ROOM_RESPONSE')
      if (!directMode || draftsRef.current[id]?.pending?.id === pending.id) mergeMessage(id, data.message)
      confirmed = true
      setError(false)
    } catch (cause) {
      if (alive.current && !controller.signal.aborted && draftsRef.current[id]?.pending?.id === pending.id) {
        if (pending.voiceId && !pending.files.length) {
          clearAttachmentSend(userId, id)
          updateDraft(id, { ...saved, pending: null, attachmentUnavailable: !attachments.voice(id) })
          if (cause?.status === 403) void requestRefresh()
        } else if (cause?.code === 'P0002') {
          clearAttachmentSend(userId, id)
          updateDraft(id, { ...saved, pending: null, replyUnavailable: true, attachmentUnavailable: false })
        } else if (cause?.code === '42501' && cause.message === 'Files unavailable.') {
          // The RPC checks for a previously committed send before rejecting its files.
          clearAttachmentSend(userId, id)
          if (pending.voiceId) attachments.recheckVoice(id, pending.voiceId)
          updateDraft(id, { ...saved, pending: null, attachmentUnavailable: true })
        } else if (cause?.code === '42501') {
          setError(true)
          if (pending.voiceId) void requestRefresh()
        }
      }
    } finally {
      sends.current.delete(id)
      if (alive.current) {
        setSending(previous => {
          const next = new Set(previous)
          next.delete(id)
          return next
        })
        if (!directMode) void requestRefresh()
        else if (!confirmed || !dmConnected) void requestDmSync()
      }
    }
  }

  async function loadEarlier(targetId = null) {
    const id = selectedRef.current
    const before = current?.messages[0]?.id
    if (!before || id !== roomId || history.current) return
    setJumpError(false)
    const found = targetId != null && current.messages.find(message => String(message.id) === String(targetId))
    if (found && !found.deleted_at) { setJump({ roomId: id, messageId: targetId }); return }
    if (found || !current.has_more) {
      if (targetId != null) { setJumpError(true); void requestRefresh() }
      return
    }
    const controller = new AbortController()
    history.current = controller
    setOlder(true)
    try {
      const readPage = directMode
        ? before => roomChatRpc('dm_sync', { p_room_id: id, p_before: before }, { signal: controller.signal })
        : roomPageReader(id, controller.signal)
      const page = await readRoomHistory(readPage, await readPage(before), targetId)
      if (controller.signal.aborted || !alive.current || selectedRef.current !== id || !allowedRef.current.has(id)) return
      const previous = threadsRef.current[id]
      updateThread(id, {
        ...previous,
        ...page,
        messages: mergeRoomMessages(page.messages, previous.messages),
        revision: page.revision === previous.revision ? page.revision : null,
      })
      if (targetId != null) {
        if (page.messages.some(message => String(message.id) === String(targetId) && !message.deleted_at)) setJump({ roomId: id, messageId: targetId })
        else { setJumpError(true); void requestRefresh() }
      }
    } catch {
      if (alive.current && !controller.signal.aborted) {
        if (targetId != null) setJumpError(true)
        else setError(true)
        void requestRefresh()
      }
    } finally {
      if (history.current === controller) {
        history.current = null
        if (alive.current) setOlder(false)
      }
    }
  }

  async function openDirect(personId) {
    if (openingRef.current) return
    openingRef.current = true; setOpening(personId); setDirectError(false)
    try {
      const data = await roomChatRpc('direct', { p_user_id: personId })
      if (!alive.current) return
      const opened = data?.room
      if (opened?.kind !== 'dm' || !opened.id || opened.peer?.id !== personId) throw new Error('ROOM_RESPONSE')
      addConversation(opened)
    } catch { if (alive.current) setDirectError(true) }
    finally { openingRef.current = false; if (alive.current) setOpening(null) }
  }

  function addConversation(opened) {
    if (!opened.id) return
    allowedRef.current.add(opened.id)
    setBootstrap(previous => previous && !previous.rooms.some(item => item.id === opened.id) ? { ...previous, rooms: [opened, ...previous.rooms] } : previous)
    selectConversation(opened.id)
  }

  function setReply(messageId, voiceOnly = false) {
    const saved = draftsRef.current[roomId] || newDraft()
    if (saved.pending || sends.current.has(roomId)) return
    updateDraft(roomId, { ...saved, replyToId: messageId, replyUnavailable: false, replyVoiceOnly: voiceOnly })
    const control = voiceOnly ? '.room-composer__mic' : '.room-composer__input'
    viewRef.current?.parentElement.querySelector(`.room-chat__thread > .room-composer ${control}`)?.focus({ preventScroll: true })
  }

  const canManageRoom = Boolean(bootstrap?.can_manage && room && room.kind !== 'dm')
  const showDirectory = chatMemberRoles.has(bootstrap?.account?.role)
  const chooseStatus = next => {
    if (next === availabilityRef.current) return
    availabilityRef.current = next
    setAvailability(next)
    setPresenceTick(value => value + 1)
  }
  const sharedRooms = bootstrap?.rooms.filter(item => item.kind !== 'dm') || []
  const directRooms = showDirectory ? bootstrap.rooms.filter(item => item.kind === 'dm') : []
  const statusOf = id => directory.find(person => person.id === id)?.status || 'offline'
  const dmStatusLabel = status => ({ online: labels.dmOnline, offline: labels.dmOffline, unknown: labels.dmConnectionUnknown })[status]
  const firstUnread = dmState?.first_unread_id
  const earlierUnread = firstUnread != null && current?.has_more && current.messages.length > 0
    && afterDmCursor(current.messages[0].id, firstUnread)
  const unreadSeparator = <p className="room-chat__unread" role="separator" aria-label={labels.dmUnread}><span>{labels.dmUnread}</span></p>
  const self = directory.find(person => person.id === userId)
  const people = panel === 'directory' && showDirectory
    ? [directoryPerson(self || { id: userId, display_name: bootstrap.account?.display_name }, {
      fullName: profile?.full_name, email: user?.email, status: availability, alias: bootstrap.alias ? bootstrap.alias.alias || '' : undefined,
    }), ...directory.filter(person => person.id !== userId).map(person => directoryPerson(person))]
    : []
  const togglePanel = name => setPanel(previous => previous === name ? null : name)
  const messagesById = new Map(current?.messages.map(message => [String(message.id), message]))
  const quoteForDraft = draft.replyUnavailable ? null : quoteFromRoomMessage(messagesById.get(String(draft.replyToId)))

  return <>
    {loading && !bootstrap && <div className="room-chat__notice"><LatticeLoader label={labels.checking} /></div>}
    {error && <div className="room-chat__error" role="alert">{denied ? labels.denied : labels.error} <button type="button" onClick={requestRefresh}>{labels.retry}</button></div>}
    {bootstrap && <div className={`room-chat__workspace${threadOpen && room ? ' room-chat__workspace--thread' : ''}`} style={{ '--room-sidebar': `${sidebarWidth}px` }}>
      <aside ref={sidebar} className="room-chat__sidebar">
        <div className="room-chat__sidebar-heading"><h2>{labels.rooms}</h2>
          <div className="room-chat__controls">
            {bootstrap.can_manage && <button type="button" aria-label={labels.newRoom} title={labels.newRoom} onClick={() => togglePanel('create')}><Plus size={18} aria-hidden="true" /></button>}
            {showDirectory && bootstrap.can_manage && <button type="button" aria-label={labels.newStaffRoom} title={labels.newStaffRoom} onClick={() => togglePanel('staff')}><SquarePlus size={18} aria-hidden="true" /></button>}
            {showDirectory && <button type="button" aria-label={labels.directory} title={labels.directory} aria-haspopup="dialog" aria-expanded={panel === 'directory'} onClick={() => togglePanel('directory')}><Users size={18} aria-hidden="true" /></button>}
          </div>
        </div>
        <nav aria-label={labels.rooms}>{sharedRooms.map(item => <button type="button" key={item.id} aria-pressed={item.id === selectedId} onClick={() => selectConversation(item.id)}>
          {roomMark(item, 17)}<span><strong>{roomLabel(item, labels)}</strong><small>{roomDetail(item, labels)}</small></span>
        </button>)}</nav>
        {!sharedRooms.length && <p>{labels.noRooms}</p>}
        {showDirectory && <section className="room-chat__direct" aria-label={labels.directMessages}><h2>{labels.directMessages}</h2>
          {directRooms.length ? <ul>{directRooms.map(item => {
            const unread = (dmStates[item.id] || item.dm_state)?.unread_count || 0
            const status = item.dm_state ? item.id === roomId ? dmLive.presence : 'unknown' : statusOf(item.peer?.id)
            const unreadLabel = labels.dmUnreadCount.replace('{count}', new Intl.NumberFormat(locale).format(unread))
            return <li key={item.id}><button type="button" aria-pressed={item.id === selectedId} onClick={() => selectConversation(item.id)}>
              <span className="room-chat__presence" data-status={status} aria-hidden="true" />
              <span className="room-chat__dm-name"><strong>{roomLabel(item, labels)}</strong><small>{item.dm_state ? dmStatusLabel(status) : labels[status]}</small></span>
              {unread > 0 && <span className="room-chat__unread-badge"><span aria-hidden="true">{unread > 99 ? '99+' : unread}</span><span className="room-chat__sr-only">{unreadLabel}</span></span>}
            </button></li>
          })}</ul> : <p>{labels.noDirect}</p>}
        </section>}
        <AccountSummary account={bootstrap.account} user={user} profile={profile} locale={locale} labels={labels} alias={bootstrap.alias}
          onAlias={next => { setBootstrap(previous => previous && { ...previous, alias: next }); setPresenceTick(value => value + 1) }} />
      </aside>
      <SidebarResize width={sidebarWidth} onWidth={resizeSidebar} label={labels.resize} />
      <div className="room-chat__main">
        {room ? <section className="room-chat__thread" aria-label={roomLabel(room, labels)}>
          <header className="room-chat__thread-heading">
            <button className="room-chat__back" type="button" aria-label={labels.backToConversations} title={labels.backToConversations} onClick={showConversations}><ArrowLeft size={20} aria-hidden="true" /></button>
            {roomMark(room, 20)}
            <div className="room-chat__thread-title">
              <h2 ref={heading} tabIndex={-1}>{roomLabel(room, labels)}</h2>
              <small>{room.kind === 'dm' && room.peer?.alias && peerName(room) ? `${peerName(room)} · ` : ''}{room.kind === 'dm' && !readOnly(room) ? labels.dmHint : roomDetail(room, labels)}</small>
              {directMode && !readOnly(room) && <small className="room-chat__dm-status" data-status={dmLive.presence}>
                <span className="room-chat__presence" data-status={dmLive.presence} aria-hidden="true" />{dmStatusLabel(dmLive.presence)}
              </small>}
            </div>
            {canManageRoom && <div className="room-chat__controls"><button type="button" aria-label={labels.manage} title={labels.manage} onClick={() => togglePanel('manage')}><Settings2 size={19} aria-hidden="true" /></button></div>}
          </header>
          {jumpError && <div className="room-chat__jump-error" role="status">{labels.originalUnavailable}<button type="button" aria-label={labels.close} onClick={() => setJumpError(false)}><X size={16} aria-hidden="true" /></button></div>}
          <div ref={viewRef} className="room-chat__messages" role="log" aria-label={labels.timeline} aria-live="polite" aria-relevant="additions text" tabIndex={0} onScroll={rememberScroll}>
            {current?.has_more && <button className="room-chat__earlier" type="button" disabled={older} onClick={() => void loadEarlier()}>{older ? labels.loading : earlierUnread ? labels.dmEarlierUnread : labels.earlier}</button>}
            {earlierUnread && unreadSeparator}
            {!current ? <div className="room-chat__notice"><LatticeLoader label={labels.loading} compact /></div> : !current.messages.length ? <p className="room-chat__empty"><MessageSquare size={28} aria-hidden="true" />{labels.empty}</p> : current.messages.map(message => <Fragment key={message.id}>
              {firstUnread != null && String(message.id) === String(firstUnread) && unreadSeparator}
              <RoomMessage roomId={roomId} userId={userId} message={message} labels={labels} locale={locale} archived={readOnly(room)}
                direct={directMode} receipt={directMode && !afterDmCursor(message.id, dmState.peer_read_id)}
                onUpdated={directMode ? undefined : next => mergeMessage(roomId, next)}
                onReply={!draft.pending && !sending.has(roomId) ? setReply : undefined}
                onJump={id => void loadEarlier(id)} onRefresh={directMode ? requestDmSync : requestRefresh}
                allowReactions={roomActions || message.files?.some(isRoomVoiceFile)}
                voicePlayback={voicePlayback} onMediaDenied={requestRefresh} />
            </Fragment>)}
          </div>
          {directMode && !readOnly(room) && <div className="room-chat__typing" role="status">
            {dmLive.typing && <span><i aria-hidden="true" />{labels.dmTyping}</span>}
          </div>}
          {current && threadVisible && (readOnly(room) ? <p className="room-chat__read-only">{room.archived ? labels.archived : labels.dmReadOnly}</p> : <RoomComposer
            key={`${roomId}:${locale}`} roomId={roomId} draft={draft} onDraft={next => updateDraft(roomId, next)} onSend={send} sending={sending.has(roomId)} labels={labels}
            attachments={attachments} locale={locale} voicePlayback={voicePlayback}
            direct={directMode} onTyping={directMode ? dmLive.announceTyping : undefined}
            quote={quoteForDraft} onClearQuote={() => updateDraft(roomId, { ...draftsRef.current[roomId], replyToId: null, replyUnavailable: false, replyVoiceOnly: false })} />)}
        </section> : <div className="room-chat__empty"><MessageSquare size={32} aria-hidden="true" /><p>{bootstrap.rooms.length ? labels.choose : labels.noRooms}</p></div>}
      </div>
      {panel === 'directory' && showDirectory && <RoomDirectory people={people} currentDirect={room?.peer?.id} userId={userId} labels={labels}
        availability={availability} onStatus={chooseStatus} onDirect={openDirect} opening={opening} error={directError} onClose={() => setPanel(null)} />}
      {panel === 'create' && bootstrap.can_manage && <CreateRoom labels={labels} onClose={() => setPanel(null)} onCreated={addConversation} />}
      {panel === 'staff' && bootstrap.can_manage && <CreateStaffRoom labels={labels} onClose={() => setPanel(null)} onCreated={addConversation} />}
      {panel === 'manage' && canManageRoom && <ManageRoom key={roomId} room={room} userId={userId} labels={labels} locale={locale} onClose={() => setPanel(null)} onChanged={requestRefresh} />}
    </div>}
  </>
}

export default function ChatRooms() {
  const { user, profile, loading } = useAuth(), { i18n } = useTranslation()
  const { theme, isDark } = useNewsroomTheme()
  const locale = i18n.resolvedLanguage || i18n.language || 'vi', labels = roomChatCopy(locale)
  useDocumentTitle(labels.title)
  return <div className={`icue-app room-chat-page${isDark ? ' icue-app--news-theme-dark' : ''}`} data-theme={theme}>
    <ChatHeader locale={locale} appearance={theme} /><main className="room-chat" lang={locale}><div className="room-chat__shell">
    <div className="room-chat__title"><h1>{labels.title}</h1><NewsroomThemeToggle /></div>
    {loading ? <div className="room-chat__notice"><LatticeLoader label={labels.checking} /></div> : !user ? <section className="room-chat__login"><LockKeyhole size={28} aria-hidden="true" /><h2>{labels.signIn}</h2><p>{labels.signInHint}</p><Link className="room-chat__primary" to={`/portal?next=chatrooms&lang=${locale}`}>{labels.signIn}</Link></section> : <RoomWorkspace key={user.id} userId={user.id} user={user} profile={profile} locale={locale} labels={labels} />}
    <p className="room-chat__privacy">{labels.privacy}</p>
  </div></main></div>
}
