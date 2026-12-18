import {randomBytes} from 'node:crypto'
import {canMatch} from './matching.mjs'
import {airportRestricted,isAirport,isAirportTrip} from './airport.mjs'
import {isLiveRide} from './customer.mjs'
import {label} from './driver-safety.mjs'
import {earningsWithBonus} from './rewards.mjs'
import {settleWaiting} from './waiting.mjs'

// Each party books and pays separately. The fleet funds the discount, so
// earning, tax, debt and tip calculations follow the normal checkout rules.
export {poolOffer} from './pool-price.mjs'
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function inviteCode(snapshot) {
  let code
  do {
    code=Array.from(randomBytes(12),b=>alphabet[b%32]).join('')
  } while(snapshot.rides.some(r=>r.pool?.code===code))
  return code
}
function normalizeCode(input) {
  if(typeof input!=='string'||input.length>32)return
  const code=input.trim().toUpperCase()
  if(/^[A-HJ-NP-Z2-9]{12}$/.test(code))return code
}

const waiting=(r,time)=>r.pool && !r.pool.peer && !r.pool.solo && r.status==='searching' && isLiveRide(r,time)
const seats=r=>r.category.seats-r.plan.riders

// A shared service has one meeting point and one drop-off. Allow nearby
// pins, including the rounded points used by the discovery list.
function samePoint(a,b) {
  const lon=(b.lon-a.lon)*Math.cos((a.lat+b.lat)*Math.PI/360)
  return Math.hypot(a.lat-b.lat,lon)*111195<=50
}
function compatible(a,b) {
  return a.historyOwner!==b.historyOwner && a.plan.vehicle===b.plan.vehicle &&
    a.plan.riders<=seats(b) && b.plan.riders<=seats(a) && !!a.womenOnly===!!b.womenOnly &&
    samePoint(a.plan.pickup,b.plan.pickup) && samePoint(a.plan.dropoff,b.plan.dropoff) &&
    isAirportTrip(a.plan)===isAirportTrip(b.plan)
}
const candidate=(snapshot,ride,time,leaving)=>snapshot.rides.find(r=>
  r!==leaving && waiting(r,time) && r.pool.mode==='public' && compatible(ride,r))

function sharedPoint(p,fallback) {
  const name=label(p.name,fallback)
  const sensitive=/[\p{N},\n]|\b(current location|house|flat|apartment|home|office|street|block|unit)\b/iu.test(name)
  return {name:sensitive||name.length>70?fallback:name,lat:+p.lat.toFixed(4),lon:+p.lon.toFixed(4),
    ...(isAirport(p)&&{kind:'airport'})}
}

// Sign-in and suspension are checked in dispatch. A private invitation can
// be looked up by code but never appears in the public list.
export function findPools(snapshot,body,profile,time,fail,reply) {
  const code=normalizeCode(body.code)
  if(body.code!==undefined && !code)return fail('Check the 12-character carpool code.')
  const pools=[]
  for(const r of snapshot.rides) {
    if(!waiting(r,time) || r.historyOwner===profile)continue
    if(code ? r.pool.mode!=='private'||r.pool.code!==code : r.pool.mode!=='public')continue
    const {pickup,dropoff,vehicle}=r.plan
    pools.push({plan:{pickup:sharedPoint(pickup,'Shared pickup'),dropoff:sharedPoint(dropoff,'Shared destination'),
      vehicle,riders:1,when:null},womenOnly:!!r.womenOnly,availableSeats:seats(r)})
  }
  return reply({pools})
}

// Invalidate outstanding driver and administrator decisions even when a
// carpool is replaced with a different partner on an otherwise identical route.
function reset(snapshot,ride,time) {
  const {mode,revision}=ride.pool
  ride.pool={mode,revision:revision+1,seats:ride.plan.riders}
  ride.assignmentRevision=(ride.assignmentRevision??0)+1
  delete ride.deferredAlert
  delete ride.offerDeadlines
  delete ride.manualOffer
  if(ride.status==='searching') {
    ride.searchStartedAt=time
    if(mode==='private')ride.pool.code=inviteCode(snapshot)
  } else ride.pool.solo=true
}

function pair(a,b,time) {
  for(const [ride,other] of [[a,b],[b,a]]) {
    const {mode,revision}=ride.pool
    ride.pool={mode,revision:revision+1,seats:a.plan.riders+b.plan.riders,peer:other.id,leader:ride===a}
    ride.assignmentRevision=(ride.assignmentRevision??0)+1
    ride.searchStartedAt=time
    delete ride.deferredAlert
    delete ride.offerDeadlines
    delete ride.manualOffer
  }
}

// The selected partner and the new booking are committed by the same
// optimistic queue write. On contention dispatch re-runs matching.
export function joinPool(snapshot,ride,body,time,fail) {
  if(body.pool===undefined)return
  const {plan}=ride
  if(!ride.accountRequest || !ride.historyOwner)return fail('Sign in to book a shared ride.',403)
  const {mode,code}=body.pool??{}
  if(!['public','private'].includes(mode) || (mode==='public' && code!==undefined))
    return fail('Choose a public or private carpool.')
  if(plan.when!==null || plan.stops?.length || body.guest || body.requirePin || body.repeat ||
    body.splitFare || body.service || body.bidPercent!==undefined || body.promoCode!==undefined)
    return fail('Choose a direct pickup now for yourself without a promo, start PIN or other booking option.')
  if(seats(ride)<1)return fail('Choose a category with room for another passenger.')
  ride.pool={mode,revision:0,seats:plan.riders}
  if(mode==='public') {
    const other=candidate(snapshot,ride,time)
    if(other)pair(other,ride,time)
  } else if(code===undefined) {
    ride.pool.code=inviteCode(snapshot)
  } else {
    const invitation=normalizeCode(code)
    if(!invitation)return fail('Check the 12-character carpool code.')
    const other=snapshot.rides.find(r=>waiting(r,time) && r.pool.mode==='private' && r.pool.code===invitation)
    if(!other || !compatible(other,ride))
      return fail('This invitation is unavailable or your pickup, destination, seats, category or driver preferences differ.',409)
    pair(other,ride,time)
  }
}

export function poolMate(snapshot,ride) {
  if(!ride?.pool?.peer)return
  return snapshot.rides.find(r=>r.id===ride.pool.peer && r.pool?.peer===ride.id &&
    ['searching','accepted','arrived','riding'].includes(r.status))
}

export function poolLock(ride) {
  if(!ride.pool || ride.pool.solo)return
  if(!ride.pool.peer)return 'Waiting for a second carpool booking.'
  if(!ride.pool.leader)return 'Manage both bookings from carpool #'+ride.pool.peer.slice(0,8).toUpperCase()+'.'
}

// Offer only one card. Both riders' safety restrictions and both sets of
// previous assignments still apply to that single card, including for admins.
export function poolEligible(snapshot,ride,owner,time) {
  if(!ride.pool)return true
  if(poolLock(ride))return false
  const mate=poolMate(snapshot,ride)
  if(!ride.pool.solo && (!mate || mate.status!==ride.status || mate.driverHash!==ride.driverHash))return false
  return [ride,...(mate?[mate]:[])].every(r=>isLiveRide(r,time) &&
    !r.rejectedBy?.includes(owner) && !r.previousDrivers?.some(d=>d.driverHash===owner) &&
    !airportRestricted(r.plan,r.category) &&
    canMatch(snapshot,r.status==='searching'?r:{...r,priority:undefined},owner,time))
}

export function rejectPoolMate(snapshot,ride,owner) {
  const other=poolMate(snapshot,ride)
  if(other && !other.rejectedBy?.includes(owner))other.rejectedBy=[...(other.rejectedBy??[]),owner]
}

// A rider cancelling after acceptance must never cancel the other booking,
// increase its quote or charge its wallet. A waiting private booking receives
// a new one-use code. An already assigned survivor keeps the existing driver.
export function leavePool(snapshot,ride,time) {
  if(!ride.pool)return
  const mate=poolMate(snapshot,ride)
  delete ride.pool.code
  delete ride.pool.peer
  delete ride.pool.leader
  ride.pool.seats=ride.plan.riders
  if(!mate)return
  reset(snapshot,mate,time)
  if(mate.status==='searching' && mate.pool.mode==='public') {
    const other=candidate(snapshot,mate,time,ride)
    if(other) {
      pair(other,mate,time)
      return other
    }
  }
}

// Arrival and departure are physical events shared by the two trips. End
// codes, chat, contact information, payments and receipts remain independent.
export function advancePool(snapshot,ride,time,clearCoordination) {
  const mate=poolMate(snapshot,ride)
  if(!mate || mate.driverHash!==ride.driverHash)return
  if(ride.status==='arrived' && mate.status==='accepted') {
    mate.status='arrived'
    mate.arrivedAt=time
    if(mate.feeStartsAt)mate.feeStartsAt=Math.min(mate.feeStartsAt,time)
    delete mate.arrival
  }
  if(ride.status==='riding' && mate.status==='arrived') {
    settleWaiting(mate,time)
    mate.status='riding'
    mate.expiresAt=ride.expiresAt
    clearCoordination(mate)
  }
}

export function poolView(ride,isRider) {
  if(!ride.pool)return {}
  const {mode,seats,peer,solo,code,revision}=ride.pool
  return {pool:{mode,seats,matched:!!peer,...(solo&&{solo:true}),...(!isRider&&{revision}),
    ...(isRider&&mode==='private'&&ride.status==='searching'&&!peer&&code&&{code})}}
}

export function poolPreview(snapshot,ride,owner,time,withPass) {
  if(!ride.pool)return {}
  const {pool}=poolView(ride,false)
  const mate=poolMate(snapshot,ride)
  if(mate) {
    const base={...mate,...mate.priorTerms}
    const quote=withPass(base,snapshot.office,owner,time)
    pool.partnerRiders=mate.plan.riders
    pool.partnerNetCents=earningsWithBonus(quote).netCents
    pool.partnerQuoteCents=mate.fare.totalCents-(mate.fare.priorFeeCents??0)
  }
  return {pool}
}
