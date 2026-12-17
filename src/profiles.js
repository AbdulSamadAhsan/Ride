import {riderKey,riderSession} from './rider-scope.mjs'
import {deviceSession,forgetDevice,rememberDevice} from './device-session.mjs'
export {riderKey} from './rider-scope.mjs'

const oldNameKey = 'roam.rider.name'
const sessionKey = 'roam.driver.1'
const accountKey = 'roam.driver.account.2'
export const driverKey = (token) => 'roam.driver.profile.1.' + token
const validToken = (token) => !!token && /^[a-f0-9]{64}$/.test(token)
const validCategory = (value) => Number.isSafeInteger(value) && value >= 0
const validVehicle = driver => driver.busOnly===true
  ? driver.vehicle===null && driver.plate==='' && driver.car==='Bus'
  : validCategory(driver.vehicle)
const storageError = 'Couldn’t save your profile. Allow browser storage and check available space.'

function personal(value) {
  const field = (s) => typeof s === 'string' ? s : ''
  return {name:field(value.name), lastName:field(value.lastName), phone:field(value.phone),
    email:field(value.email), photo:field(value.photo)}
}

export function loadRider() {
  const account=riderSession()
  try {
    const stored = localStorage.getItem(riderKey)
    if (account) return {...(stored ? personal(JSON.parse(stored)) : {}),name:account.name}
    if (stored) return personal(JSON.parse(stored))
    return {name:localStorage.getItem(oldNameKey) || ''}
  } catch {return {name:account?.name||''}}
}

export function saveRider(profile) {
  try {
    localStorage.setItem(riderKey,JSON.stringify(personal(profile)))
    if (!riderSession()) localStorage.removeItem(oldNameKey)
  } catch {throw new Error(storageError)}
}

// Use the original plate lookup so drivers keep their pre-profile history.
export function normalizedPlate(plate) {
  return plate.trim().toUpperCase().normalize('NFKC').replace(/[\s-]/g, '')
}

export function validPlate(plate) {
  return plate.length<=16 && /^[\p{L}\p{N}]+$/u.test(normalizedPlate(plate))
}

async function plateKey(plate) {
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(normalizedPlate(plate)))
  return 'roam.driver.token.' + Array.from(new Uint8Array(digest), n=>n.toString(16).padStart(2,'0')).join('')
}

export async function driverToken(plate) {
  const token = localStorage.getItem(await plateKey(plate))
  return validToken(token) ? token : undefined
}

// Explicitly limit the fields that leave this device when accepting a ride.
export function publicDriver({name,plate,car,vehicle,busOnly}) {
  return {name,plate,car,vehicle,...(busOnly===true && {busOnly:true})}
}

const serializeDriver = (driver) => JSON.stringify({...personal(driver),...publicDriver(driver)})

export function loadDriver(token) {
  try {
    const value = JSON.parse(localStorage.getItem(driverKey(token)) || 'null')
    if (value && typeof value.name === 'string' && typeof value.plate === 'string' &&
        typeof value.car === 'string' && validVehicle(value)) {
      return {...personal(value), ...publicDriver(value)}
    }
  } catch { /* Fall back to the existing tab session. */ }
}

export function restore() {
  try {
    const value = JSON.parse(sessionStorage.getItem(sessionKey) || 'null')
    if (value?.key && validToken(value.token) && value.driver?.name && validCategory(value.driver.vehicle)) {
      return {...value, driver:loadDriver(value.token) ?? value.driver}
    }
  } catch { /* A private window may have disabled session storage. */ }
  return null
}

export function signOut(key) {
  const tab=restoreAccount()
  if (key && tab && tab.key!==key) return
  const current=key ?? tab?.key
  if (current) forgetDevice('driver',current)
  sessionStorage.removeItem(sessionKey)
  sessionStorage.removeItem(accountKey)
}

// A tab cache is only usable for the same browser session. An authenticated
// resume refreshes the profile when opening the site.
export function restoreAccount() {
  try {
    sessionStorage.removeItem(sessionKey)
    const value = JSON.parse(sessionStorage.getItem(accountKey) || 'null')
    if (typeof value?.key === 'string' && /^ds_[a-f0-9]{64}$/.test(value.key) &&
        validToken(value.token) && typeof value.email === 'string' && value.expiresAt > Date.now() &&
        (!value.persistent || deviceSession('driver')?.key===value.key) &&
        value.driver?.name && validVehicle(value.driver)) {
      const local=loadDriver(value.token)
      // Use the signed-in account type, even if the local profile is stale.
      return {...value,driver:local && local.busOnly===value.driver.busOnly ? local : value.driver}
    }
    sessionStorage.removeItem(accountKey)
  } catch { /* Signing in still works when this browser blocks storage. */ }
  return null
}

export function rememberAccount({token,key,email,expiresAt,driver,persistent},login=false) {
  try {
    if (persistent) {
      if (login) rememberDevice('driver',{token,key,persistent})
      else if (deviceSession('driver')?.key!==key) return false
    }
    sessionStorage.setItem(accountKey,JSON.stringify({token,key,email,expiresAt,persistent,driver:publicDriver(driver)}))
    localStorage.setItem(driverKey(token),serializeDriver(driver))
    return true
  } catch {return false}
}

export function sameProfile(a,b) {
  return serializeDriver(a)===serializeDriver(b)
}

export async function saveDriver(session, previous) {
  const {driver,token,key} = session
  const target = await plateKey(driver.plate)
  const old = previous ? await plateKey(previous.plate) : target
  const profileKey = driverKey(token)
  function commit() {
    const bound = localStorage.getItem(target)
    if (bound && bound !== token) {
      throw new Error('This plate belongs to another driver profile in this browser. Use a different plate or go offline and sign in with that profile.')
    }
    const saved = localStorage.getItem(profileKey)
    if ((previous && saved && saved !== serializeDriver(previous)) ||
        (old !== target && localStorage.getItem(old) !== token) ||
        (!previous && saved && bound !== token)) {
      throw new Error('This profile changed in another tab. Reopen it and try again.')
    }
    // Move the plate lookup without changing the identity used by dispatch or
    // encrypted history keys. Keep the original binding until every write succeeds.
    try {
      localStorage.setItem(target,token)
      localStorage.setItem(profileKey,serializeDriver(driver))
      sessionStorage.setItem(sessionKey,JSON.stringify({token,key,driver:publicDriver(driver)}))
      if (old !== target && localStorage.getItem(old) === token) localStorage.removeItem(old)
    } catch {
      if (!bound && localStorage.getItem(target) === token) localStorage.removeItem(target)
      if (saved) localStorage.setItem(profileKey,saved)
      else localStorage.removeItem(profileKey)
      throw new Error(storageError)
    }
  }
  if (navigator.locks) await navigator.locks.request('roam.driver.profile',async ()=>commit())
  else commit()
}
