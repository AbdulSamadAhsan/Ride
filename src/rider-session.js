import { dispatch, DispatchError, historyToken, readToken } from './dispatch.js'
import {endRiderSession, guestHistoryKey, riderSession, setRiderName, startRiderSession} from './rider-scope.mjs'

export function currentRider() {
  const session=riderSession()
  return session && {id:session.id,email:session.email,name:session.name}
}

export function hasGuestHistory() {
  try {
    return !riderSession() && [guestHistoryKey,'roam.rider.profile.1','roam.rider.name',
      'roam.pk.trips.1','roam.rider.address.1.home','roam.rider.address.1.work'].some(k=>!!localStorage.getItem(k))
  } catch { return false }
}

async function enter(credentials,link=false) {
  if (currentRider() || readToken()) throw new Error('Finish your current ride before switching accounts.')
  try {
    for (const storage of [localStorage,sessionStorage]) {
      storage.setItem('roam.rider.storage-check','1')
      storage.removeItem('roam.rider.storage-check')
    }
  } catch { throw new Error('Allow browser storage before signing in.') }
  const started=Date.now()
  const session=await dispatch(credentials)
  try {
    startRiderSession({id:session.token,key:session.key,email:session.email,name:session.name,
      persistent:session.persistent,until:started+(session.expiresAt-session.now)},session.activeToken,link)
  } catch {
    void dispatch({action:'logoutRider',key:session.key,token:session.token}).catch(()=>{})
    throw new Error('Allow browser storage and make sure there is space, then sign in again.')
  }
}
export const signInRider=(email,password)=>enter({action:'loginRider',email,password})
export async function registerRider(email,password,name,link,gender) {
  const legacyToken=link ? historyToken() : undefined
  return enter({action:'registerRider',email,password,name:name.trim(),legacyToken,...(gender && {gender})},link)
}
export async function signOutRider() {
  const account=riderSession()
  if(!account) return
  try {
    await dispatch({action:'logoutRider',key:account.key,token:account.id})
  } finally {
    endRiderSession(account.key)
  }
}
export async function updateRiderName(name) {
  const account=riderSession()
  if(!account) throw new Error('Sign in again to change your name.')
  try {
    await dispatch({action:'updateRider',key:account.key,token:account.id,name:name.trim()})
    if(riderSession()?.key!==account.key) throw new Error('Your session ended. Please sign in again.')
    setRiderName(account.key,name.trim())
  } catch (e) {
    if (e instanceof DispatchError && e.status===401) endRiderSession(account.key)
    throw e
  }
}
