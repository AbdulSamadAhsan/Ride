import {deviceSession,forgetDevice,rememberDevice} from './device-session.mjs'

// Guest keys keep the original names. A remembered rider is checked against
// the server and the browser's device handle before the app is displayed.
// Persistent local data is scoped by account ID, never by a login credential.
const storageKey='roam.rider.session.1'
export const guestHistoryKey='roam.rider.history.1'
export const guestActiveKey='roam.pk.request.1'
const guestProfileKey='roam.rider.profile.1'
const guestPlansKey='roam.pk.trips.1'
const guestAddressKey='roam.rider.address.1.'
const valid=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s)

function restore() {
  try {
    const session=JSON.parse(sessionStorage.getItem(storageKey) || 'null')
    if (session && valid(session.id) && /^rs_[a-f0-9]{64}$/.test(session.key) &&
        typeof session.name==='string' && typeof session.email==='string' &&
        Number.isSafeInteger(session.until) && session.until>Date.now() &&
        (!session.persistent || deviceSession('rider')?.key===session.key)) return session
    if (session) sessionStorage.removeItem(storageKey)
  } catch { /* A guest can use the site without session storage. */ }
}

let account=restore()
export const riderSession=()=>account
export const riderStorageKey=base=>account ? base+'.'+account.id : base
export let riderKey=riderStorageKey(guestProfileKey)
export let savedKey=riderStorageKey(guestPlansKey)
export let activeKey=riderStorageKey(guestActiveKey)
let timer

function expiry() {
  if (timer) clearTimeout(timer)
  // Only old tab-only accounts have a fixed sign-out timer. Remembered
  // sessions renew on return and when the site stays open.
  if (account && !account.persistent) timer=setTimeout(()=>endRiderSession(account?.key),Math.max(0,account.until-Date.now()))
}
expiry()
function install(next) {
  account=next
  riderKey=riderStorageKey(guestProfileKey)
  savedKey=riderStorageKey(guestPlansKey)
  activeKey=riderStorageKey(guestActiveKey)
  expiry()
  window.dispatchEvent(new Event('roam-rider-session'))
}
export function endRiderSession(key) {
  if (!account || key!==account.key) return
  forgetDevice('rider',key)
  try {sessionStorage.removeItem(storageKey)} catch { /* Clear in-memory state too. */ }
  install(undefined)
}
export function setRiderName(key,name) {
  if (account?.key!==key) return
  account={...account,name}
  try {sessionStorage.setItem(storageKey,JSON.stringify(account))} catch { /* Restored on next login. */ }
}
export function startRiderSession(next,activeToken,link,resuming=false) {
  if (!valid(next.id) || !/^rs_[a-f0-9]{64}$/.test(next.key) || !(next.until>Date.now())) {
    throw new Error('Could not start your rider session. Please sign in again.')
  }
  const scoped=base=>base+'.'+next.id
  // Copy before removing guest entries so storage errors never destroy data.
  if (link) {
    for (const base of [guestProfileKey,guestPlansKey,guestAddressKey+'home',guestAddressKey+'work']) {
      const value=localStorage.getItem(base)
      if(value!==null) {
        localStorage.setItem(scoped(base),value)
        localStorage.removeItem(base)
      }
    }
    localStorage.removeItem('roam.rider.name')
    localStorage.removeItem(guestHistoryKey)
  }
  if (valid(activeToken)) localStorage.setItem(scoped(guestActiveKey),activeToken)
  // A request in another tab may still be in flight while resuming. Let the
  // normal status check resolve that request rather than losing its nonce.
  else if (!resuming) localStorage.removeItem(scoped(guestActiveKey))
  if (next.persistent) rememberDevice('rider',{token:next.id,key:next.key,persistent:true})
  sessionStorage.setItem(storageKey,JSON.stringify(next))
  install(next)
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage',event=>{
    if (!account && event.key===guestHistoryKey && event.oldValue && !event.newValue) {
      window.dispatchEvent(new Event('roam-rider-session'))
    }
  })
  window.addEventListener('pageshow',()=>{
    if(account && !account.persistent && account.until<=Date.now()) endRiderSession(account.key)
  })
}
