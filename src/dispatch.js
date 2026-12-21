import {activeKey,endRiderSession,guestHistoryKey,riderSession} from './rider-scope.mjs'
export {activeKey} from './rider-scope.mjs'

// The starting score is for display only. Only submitted reviews count.
export function displayRating(score) {
  return score?.count ? score : { average: 5, count: 0 }
}

export function newToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b=>b.toString(16).padStart(2,'0')).join('')
}

export class DispatchError extends Error {
  status
  activeToken
  catalog
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

const riderActions=new Set(['applyMerchant','merchantServices','merchantItem','merchantStep','riderServices','orderService','riderServiceStep','nearbyDrivers','busSchedule','busTickets','bookBus','cancelBusTicket','findPools','takeCounter','declineCounter','reviewSplit','paySplit','quoteRoute','requestRoute','withdrawRoute','repeatBookings','cancelRepeat','cashTopUpStatus','requestTopUp','requestCashTopUp','create','status','cancel','cancelQuote','wallet','riderHistory','rate',
  'riderGroups','createGroup','joinGroup','leaveGroup','rotateGroupInvite','removeGroupMember','allocateGroupFunds',
  'messageRider','callRider','contactRider','shareTrip','endOtp','decideMeter','alertsRider','reportRide','resolveItem',
  'buyRiderPass','driverSafety','reportDriver','setDriverBlock','setDriverFavourite'])
export async function dispatch(body) {
  try {
    const session=riderActions.has(body.action) ? riderSession() : undefined
    const payload=session ? {...body,riderId:session.id,riderKey:session.key}
      : 'password' in body && body.action!=='loginAdmin' ? {...body,remember:true} : body
    const response = await fetch('/api/dispatch', {
      method: 'POST', headers: { 'Content-Type':'application/json' },
      keepalive: body.action==='rate' || body.action==='rateRider' || ('op' in body && body.op === 'end') || body.action.startsWith('logout') || body.action==='setDriverAvailability',
      cache:'no-store',redirect:'error',credentials:'same-origin',
      body: JSON.stringify(payload), signal: AbortSignal.timeout(['uploadDocument','reportIncident'].includes(body.action) ? 90000 : 'password' in body ? 25000 : 12000),
    })
    const result = await response.json()
    if (!response.ok) {
      if (response.status===401 && session) endRiderSession(session.key)
      if (response.status===401 && 'key' in body && body.key.startsWith('ds_') &&
          body.action!=='resumeDriver' && body.action!=='logoutDriver' && body.action!=='driverOffline' && typeof window!=='undefined') {
        window.dispatchEvent(new CustomEvent('roam-driver-expired',{detail:body.key}))
      }
      const error=new DispatchError(result.error || 'Please retry your request.', response.status)
      if (body.action==='create' && response.status===409 && result.catalog) error.catalog=result.catalog
      if (body.action==='create' && session && response.status===409 && /^[a-f0-9]{64}$/.test(result.activeToken)) {
        error.activeToken=result.activeToken
      }
      throw error
    }
    return result
  } catch (error) {
    if (error instanceof DispatchError) throw error
    throw new DispatchError('Couldn’t reach dispatch. Check your connection and try again.',0)
  }
}

export function readToken() {
  try {return localStorage.getItem(activeKey) || ''} catch {return ''}
}

// Separate the long-lived browser identity from each ride's recovery token.
// An in-flight request from an earlier release can seed the initial identity.
export function historyToken() {
  const account=riderSession()
  if (account) return account.id
  const key = guestHistoryKey
  const value = localStorage.getItem(key)
  if (value && /^[a-f0-9]{64}$/.test(value)) return value
  const current = readToken()
  const token = /^[a-f0-9]{64}$/.test(current) ? current : newToken()
  localStorage.setItem(key, token)
  return token
}
export function activeRide(ride) {
  return !['completed','cancelled','expired'].includes(ride.status)
}

// Call responses cannot roll back the ride, a newer call, or its messages.
export function updateCall(ride,id,signal,call) {
  if (!ride || ride.id !== id || !ride.driver || !activeRide(ride)) return ride
  if (ride.call && ride.call.id !== signal.callId) return ride
  if (signal.op === 'keep' && !ride.call) return ride
  return {...ride,call}
}
