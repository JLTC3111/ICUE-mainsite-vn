import { useEffect, useState, useSyncExternalStore } from 'react'
import { accountToken, connectAccount, getAccountSnapshot, subscribeAccount } from '../customer-account/account.js'
import { withDeadline } from '../resilience/requests.js'

const staffRoles = new Set(['member', 'author', 'manager', 'admin', 'owner'])

function isVerifiedAccount(user) {
  return Boolean(user?.id && user.email_confirmed_at && !user.is_anonymous && !user.deleted_at
    && !(Date.parse(user.banned_until) > Date.now()))
}

export function canShowStaffChatrooms(user, role) {
  return isVerifiedAccount(user) && staffRoles.has(role)
}

// The public header reuses the site session and reads only that user's role.
// The destination continues to enforce Chatrooms access on every request.
export function useStaffChatrooms(knownAccess) {
  const { user } = useSyncExternalStore(subscribeAccount, getAccountSnapshot, getAccountSnapshot)
  const account = knownAccess === undefined && isVerifiedAccount(user) ? user : null
  const [checked, setChecked] = useState(null)

  useEffect(() => {
    if (knownAccess !== undefined) return
    const restore = () => { void accountToken().catch(() => {}) }
    const onStorage = ({ key }) => {
      if (key === null || (key?.startsWith('sb-') && key.endsWith('-auth-token'))) restore()
    }
    restore()
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [knownAccess])

  useEffect(() => {
    if (!account) return
    const request = new AbortController()
    void withDeadline(async signal => {
      const client = await connectAccount()
      const { data, error } = await client.from('profiles').select('role').eq('id', account.id).abortSignal(signal).maybeSingle()
      return !error && canShowStaffChatrooms(account, data?.role)
    }, { signal: request.signal }).then(allowed => {
      if (!request.signal.aborted) setChecked({ account, allowed })
    }).catch(() => {})
    return () => request.abort()
  }, [account])

  return knownAccess ?? Boolean(checked?.account === account && checked.allowed)
}
