import {duesPaused} from './dues.mjs'
import {changingDriver} from './fleet-guard.mjs'
import {returnSchedule} from './round-trip.mjs'
import {revokeLocation,trackingSession} from './bus-tracking.mjs'
import {reservedNext,releaseInvalidNext,releaseNext} from './next-ride.mjs'
import {poolEligible,poolLock} from './pool.mjs'
import {createHash,randomBytes} from 'node:crypto'
import {fleetDriverId,label} from './driver-safety.mjs'
import {canMatch} from './matching.mjs'
import {airportRestricted} from './airport.mjs'
import {isLiveRide} from './customer.mjs'
import {arrivalState,freshFix} from './arrival.mjs'
import {defaultCatalog} from './catalog.mjs'
import {driverOfferSeconds} from './rules.mjs'
import {separateShiftPlans} from './shifts.mjs'
import {plateId} from './garage.mjs'

export const liveActions=['adminLiveRides','adminAssignDriver','adminWithdrawOffer']
const allowed=status=>['searching','accepted','arrived'].includes(status)
const digest=value=>createHash('sha256').update(value).digest('hex')
export const sessionId=hash=>digest('roam:online:'+hash)
const recent=(item,now)=>item.at<=now && now-item.at<45000
const validId=value=>typeof value==='string' && /^[a-f0-9]{32}$/.test(value)
const legacyTabs=(snapshot,now)=>snapshot.office?.onlineDrivers?.filter(item=>recent(item,now))??[]
const shifts=(snapshot,now)=>(snapshot.office?.driverShifts??[]).filter(row=>row.until>now)
const available=(snapshot,now)=>[...legacyTabs(snapshot,now),...shifts(snapshot,now).filter(row=>row.online)]

export function driverShift(snapshot,identity,time) {
  if(!identity?.sessionHash)return
  const session=sessionId(identity.sessionHash)
  return shifts(snapshot,time).find(row=>row.session===session && row.owner===identity.owner)
}

// Persist the choice against a one-way reference to the authenticated session.
// Offline markers prevent a delayed poll in another tab from restarting work.
// An ordinary check-in can update the vehicle and last contact, never the choice.
export function setAvailability(snapshot,identity,time,online,{signingOut=false}={}) {
  const {owner,driver,sessions,sessionHash}=identity
  const current=sessions?.find(s=>s.hash===sessionHash)
  if(!driver || !current || current.until<=time)return false
  const session=sessionId(sessionHash)
  const previous=driverShift(snapshot,identity,time)
  const checkingIn=online===undefined
  if(checkingIn) {
    if(previous && (!previous.online || (previous.plate===driver.plate && previous.vehicle===driver.vehicle &&
      previous.until===current.until && time-previous.at<60000)))return false
    online=true
  }
  const book=snapshot.office??={cases:[],payments:[]}
  if(signingOut) {
    const locationSession=trackingSession(sessionHash)
    for(const trip of book.busTrips??[]) {
      if(trip.driverHash===owner && trip.locationSession===locationSession)revokeLocation(trip)
    }
  }
  const valid=new Set(sessions.map(s=>sessionId(s.hash)))
  // A passive poll can overlap a login on another device. It may update
  // only its own session, never erase a newer sibling or its offline marker.
  const keep=row=>row.owner!==owner || (row.session!==session && (checkingIn || ((online || signingOut) && valid.has(row.session))))
  separateShiftPlans(book)
  book.driverShifts=shifts(snapshot,time).filter(keep)
  if(book.onlineDrivers)book.onlineDrivers=legacyTabs(snapshot,time).filter(keep)
  if(online) {
    book.driverShifts.push({owner,session,until:current.until,online,at:time,plate:driver.plate,vehicle:driver.vehicle})
  } else {
    for(const {hash,until} of signingOut?[current]:sessions)
      book.driverShifts.push({owner,session:sessionId(hash),until,online:false})
    if(!available(snapshot,time).some(d=>d.owner===owner)) {
      if(book.available)book.available=book.available.filter(d=>d.driverHash!==owner)
      withdrawProposals(snapshot,owner)
    }
  }
  return true
}

export function onlineFor(snapshot,owner,driver,sessions,time) {
  const valid=new Set(sessions.map(s=>sessionId(typeof s==='string'?s:s.hash)))
  return available(snapshot,time).some(d=>d.owner===owner && valid.has(d.session) &&
    d.vehicle===driver.vehicle && d.plate===driver.plate)
}

// A GPS check-in can outlive a suspension, sign-out or vehicle switch.
// Rank only drivers who can still receive requests in that vehicle.
export function refreshPresence(snapshot,directory,time) {
  if(!snapshot.office?.available?.length)return
  const active=new Map(directory.map(d=>[d.owner,d]))
  snapshot.office.available=snapshot.office.available.filter(row=>{
    const current=active.get(row.driverHash)
    if(!current || time-row.at>=90000)return false
    const {owner,driver,sessions}=current
    if(driver.vehicle!==row.vehicle || (row.plate && driver.plate!==row.plate) ||
       (onDelivery(snapshot,owner) || onBusDuty(snapshot,owner,driver.plate)))return false
    if(onlineFor(snapshot,owner,driver,sessions,time))return true
    // A legacy inbox can briefly close and reopen during a valid opt-in.
    // Drop its old position without changing its matching preferences.
    if(!row.women)return false
    delete row.lat
    delete row.lon
    return true
  })
}

// Stale counteroffers cannot become actionable again when a driver
// reopens their dashboard or quickly cancels a different assignment.
function withdrawProposals(snapshot,owner) {
  for(const ride of snapshot.rides) {
    if(ride.manualOffer?.owner===owner)delete ride.manualOffer
    if(ride.counters)ride.counters=ride.counters.filter(c=>c.owner!==owner)
  }
}

// A dues hold pauses new work without signing out or taking the driver's
// shift offline. The same conditional write invalidates pending decisions.
// A pending replacement offer never changes the current assignment.
export function withdrawDuesOffers(snapshot,owner,time) {
  const sessions=new Set(shifts(snapshot,time).filter(s=>s.owner===owner).map(s=>s.session))
  for(const ride of snapshot.rides) {
    if(!allowed(ride.status))continue
    if(ride.offerDeadlines)delete ride.offerDeadlines[owner]
    if(ride.counters)ride.counters=ride.counters.filter(c=>c.owner!==owner)
    if(ride.manualOffer?.owner===owner) {
      delete ride.manualOffer
      ride.assignmentRevision=(ride.assignmentRevision??0)+1
      if(ride.status==='searching')ride.deferredAlert={at:time}
    } else if(reservedNext(ride,time)?.owner===owner) {
      releaseNext(ride,time,{rejected:false})
      ride.deferredAlert={at:time}
    } else if(ride.deferredAlert?.skip?.some(s=>sessions.has(s))) {
      // Wake priority matching now, retaining the list of earlier recipients.
      ride.deferredAlert.at=time
    }
  }
}

// Older tabs only understand short check-ins. Ignore their visibility
// changes once a session has adopted explicit availability.
export function updateOnline(snapshot,identity,instance,now,online) {
  if(!validId(instance) || !identity.sessionHash || !identity.driver || driverShift(snapshot,identity,now))return false
  const session=sessionId(identity.sessionHash)
  const {owner,driver:{plate,vehicle}}=identity
  const all=legacyTabs(snapshot,now)
  const same=row=>row.session===session && row.instance===instance && row.owner===owner
  const previous=all.find(same)
  if(!online && !previous)return false
  if(online && previous && previous.plate===plate && previous.vehicle===vehicle && now-previous.at<20000)return false
  const rest=all.filter(row=>!same(row))
  if(online) {
    // Bound short-lived tab registrations even for a hostile client.
    const entries=rest.filter(row=>row.owner===owner)
    while(entries.length>=8)rest.splice(rest.indexOf(entries.shift()),1)
    rest.push({session,instance,owner,plate,vehicle,at:now})
  }
  const book=snapshot.office??={cases:[],payments:[]}
  book.onlineDrivers=rest
  if(!online && !available(snapshot,now).some(row=>row.owner===owner)) {
    withdrawProposals(snapshot,owner)
  }
  return true
}

export function pendingOffer(ride,time) {
  const offer=ride.manualOffer
  return offer && offer.expiresAt>time && allowed(ride.status) && isLiveRide(ride,time)
    && offer.routeVersion===(ride.routeVersion??0) ? offer : undefined
}

export function onDelivery(snapshot,owner) {
  return snapshot.office?.serviceOrders?.some(o=>o.driverHash===owner &&
    (o.status==='collecting'||o.status==='delivering'))??false
}

// A bus run temporarily occupies its assigned driver, without discarding
// their explicit shift preference when they reach the final stop.
export function onBusDuty(snapshot,owner,plate) {
  const number=typeof plate==='string' && plateId(plate)
  return snapshot.office?.busTrips?.some(trip=>trip.status==='boarding' &&
    (trip.driverHash===owner || (number && trip.plate && plateId(trip.plate)===number)))??false
}

export function canAssign(snapshot,ride,owner,driver,time) {
  if(changingDriver(snapshot,owner,time) || onDelivery(snapshot,owner) || onBusDuty(snapshot,owner,driver?.plate))return false
  if(!allowed(ride.status) || !isLiveRide(ride,time) || reservedNext(ride,time) || !poolEligible(snapshot,ride,owner,time) || ride.driverHash===owner ||
    ride.plan.vehicle!==driver?.vehicle || ride.rejectedBy?.includes(owner) ||
    ride.previousDrivers?.some(d=>d.driverHash===owner) || airportRestricted(ride.plan,ride.category))return false
  // Priority is a brief head start in the public queue. An assigned trip
  // has already left that queue. Safety filters always apply to replacements.
  return canMatch(snapshot,ride.status==='searching'?ride:{...ride,priority:undefined},owner,time)
}

export function canReceiveOffer(snapshot,ride,owner,driver,time) {
  const offer=pendingOffer(ride,time)
  return offer?.owner===owner && offer.plate===driver?.plate && canAssign(snapshot,ride,owner,driver,time)
}

// A suspended driver or a different active vehicle cannot answer the
// exclusive offer. A replacement offer must never drop the current driver.
export function releaseInvalidOffers(snapshot,directory,time) {
  const released=[]
  const drivers=new Map(directory.map(d=>[d.owner,d.driver]))
  for(const ride of snapshot.rides) {
    const offer=pendingOffer(ride,time)
    if(!offer || canReceiveOffer(snapshot,ride,offer.owner,drivers.get(offer.owner),time))continue
    delete ride.manualOffer
    ride.assignmentRevision=(ride.assignmentRevision??0)+1
    released.push(ride)
  }
  return released
}

export function pauseOffers(snapshot,owner,busId) {
  const book=snapshot.office
  for(const trip of book?.busTrips??[]) {
    if(trip.id!==busId && trip.driverHash===owner && trip.locationSession)revokeLocation(trip)
  }
  if(book?.available)book.available=book.available.filter(d=>d.driverHash!==owner)
  if(book?.onlineDrivers)book.onlineDrivers=book.onlineDrivers.filter(d=>d.owner!==owner)
  withdrawProposals(snapshot,owner)
}

export function startAssignment(snapshot,ride,owner) {
  pauseOffers(snapshot,owner)
  delete ride.manualOffer
}

// A replacement must see only an ordinary, coarse offer with their own
// commission. Never project the assigned driver's trip or private messages.
export function proposedRide(ride) {
  const {id,plan,createdAt,riderScore,rewards,fare,category,earnings,previousDrivers}=ride
  return {id,plan,createdAt,riderScore,rewards,fare,category,earnings,previousDrivers,
    service:ride.service,pool:ride.pool,splitFare:ride.splitFare,...ride.priorTerms,status:'searching'}
}

function versionOf(ride,time) {
  // Location and ETA refreshes should not invalidate an otherwise safe
  // decision. A reassignment, approval, new offer or progress must do so.
  return digest(JSON.stringify([ride.id,ride.status,ride.driverHash,ride.previousDrivers?.length,
    ride.routeVersion,ride.fare?.totalCents,ride.assignmentRevision,pendingOffer(ride,time)?.id])).slice(0,24)
}

export function driverInventory(snapshot,accounts,time) {
  const leases=available(snapshot,time)
  const busy=new Set()
  for(const ride of snapshot.rides) {
    if(ride.driverHash && isLiveRide(ride,time))busy.add(ride.driverHash)
    const offer=pendingOffer(ride,time)
    if(offer)busy.add(offer.owner)
    if(reservedNext(ride,time))busy.add(ride.nextRide.owner)
  }
  const drivers=[]
  for(const {owner,driverId,driver,sessions} of accounts) {
    if(busy.has(owner) || duesPaused(snapshot.office,owner) || onDelivery(snapshot,owner) || onBusDuty(snapshot,owner,driver.plate))continue
    const valid=new Set(sessions.map(sessionId))
    const matches=leases.filter(row=>row.owner===owner && valid.has(row.session) &&
      row.plate===driver.plate && row.vehicle===driver.vehicle)
    if(matches.length)drivers.push({owner,driverId,driver,lastSeen:Math.max(...matches.map(d=>d.at)),
      online:matches.some(d=>d.online),until:Math.max(...matches.map(d=>d.online ? d.until : d.at+45000))})
  }
  return drivers
}

const descriptor=driver=>({name:label(driver.name,'Driver'),plate:driver.plate,car:label(driver.car,'Vehicle')})
const waypoint=p=>({name:label(p.name,'Location'),lat:+p.lat.toFixed(3),lon:+p.lon.toFixed(3)})
function lock(ride,time) {
  if(!allowed(ride.status))return 'The ride has started. Driver changes are locked.'
  if(reservedNext(ride,time))return 'Reserved as a driver’s next pickup.'
  if(ride.pool && poolLock(ride))return poolLock(ride)
  if(ride.dispatchAt>time && ride.status==='searching')return 'Matching has not opened for this scheduled ride.'
  if(pendingOffer(ride,time))return 'Waiting for the selected driver to respond.'
}
function liveView(snapshot,drivers,time) {
  const rides=snapshot.rides.filter(r=>isLiveRide(r,time)).map(ride=>{
    const {id,plan,status,driver,driverPosition,arrival,createdAt,dispatchAt}=ride
    const offer=pendingOffer(ride,time)
    const reason=lock(ride,time)
    const eligible=reason?[]:drivers.filter(d=>canAssign(snapshot,ride,d.owner,d.driver,time)).map(d=>d.driverId)
    const live=driver && ride.adminPositionAt===driverPosition?.at && freshFix(driverPosition,time)
    return {id,status,createdAt,driverOfferSeconds:driverOfferSeconds(ride),when:plan.when,dispatchAt,vehicle:plan.vehicle,
      riderName:label(ride.guest?.name||ride.riderName,'Rider').split(/\s+/)[0],
      categoryTitle:ride.category?.title??defaultCatalog.categories[plan.vehicle]?.title??'Ride',
      totalCents:ride.fare?.totalCents??0,matchRound:ride.previousDrivers?.length??0,
      pickup:waypoint(plan.pickup),stops:(plan.stops??[]).map(waypoint),
      // An older officer dashboard expects a label on each live row. A
      // metered request has no planned destination or coordinates to plot.
      ...(plan.pickupOnly ? {pickupOnly:true,dropoff:{name:'Metered ride'}} : {dropoff:waypoint(plan.dropoff)}),
      roundTrip:returnSchedule(ride.service),
      reachedStops:ride.reachedStops??0,assignmentAllowed:!reason,lockReason:reason,
      version:versionOf(ride,time),eligible,
      ...(driver && {driver:{driverId:fleetDriverId(ride.driverHash),...descriptor(driver)}}),
      ...(live && {position:{lat:driverPosition.lat,lon:driverPosition.lon,at:driverPosition.at,accuracy:driverPosition.accuracy}}),
      ...(status==='accepted' && ['manual','live'].includes(arrivalState(arrival,time)) && {arrivalAt:arrival.at}),
      ...(offer && {manualOffer:{name:label(offer.name,'Driver'),plate:offer.plate,expiresAt:offer.expiresAt}})}
  })
  return {now:time,rides,drivers:drivers.map(({driverId,driver,lastSeen,online})=>({
    driverId,...descriptor(driver),vehicle:driver.vehicle,lastSeen,...(online && {online})}))}
}

// Only the active ledger is needed. Both owner privileges and driver
// availability are resolved again on every optimistic write retry.
export async function manageDispatch({body,request,accounts,read,write,now,assign,notify,fail,reply}) {
  const {action,id,mode,driverId,expectedVersion,expectedPlate}=body
  const viewing=action==='adminLiveRides'
  for(let attempt=0;attempt<6;attempt++) {
    const snapshot=await read(!viewing,{action:'list'})
    const directory=await accounts.dispatchDrivers(body,request)
    if(directory instanceof Response)return directory
    const time=now()
    refreshPresence(snapshot,directory,time)
    releaseInvalidOffers(snapshot,directory,time)
    // The map projects the same release as the next inbox poll. If an
    // admin write wins first, persist the handoff for that poll to claim.
    for(const ride of releaseInvalidNext(snapshot,directory,time)) {
      if(notify)ride.deferredAlert={at:time}
    }
    const drivers=driverInventory(snapshot,directory,time)
    if(viewing)return reply(liveView(snapshot,drivers,time))
    const ride=snapshot.rides.find(r=>r.id===id && isLiveRide(r,time))
    if(!ride)return fail('Ride unavailable. Refresh Live rides.',404)
    if(versionOf(ride,time)!==expectedVersion)return fail('This trip changed. Check Live rides and try again.',409)
    if(action==='adminWithdrawOffer') {
      if(!pendingOffer(ride,time))return fail('This offer has already ended.',409)
      delete ride.manualOffer
    } else {
      const reason=lock(ride,time)
      if(reason)return fail(reason,409)
      if(!['direct','offer'].includes(mode))return fail('Choose direct assignment or a driver offer.')
      const chosen=drivers.find(d=>d.driverId===driverId)
      if(!chosen || expectedPlate!==chosen.driver.plate || !canAssign(snapshot,ride,chosen.owner,chosen.driver,time))
        return fail('This driver or vehicle is no longer eligible. Refresh Live rides.',409)
      if(mode==='offer') {
        delete ride.counters
        // Private dispatch invalidates the original public notification.
        // If the driver takes a different ride or the offer ends, the next
        // dispatch poll can notify replacements once. Assignment clears it.
        if(notify && ride.status==='searching') {
          // Only the selected driver has received an intervening offer.
          // Other priority recipients need a fresh, actionable notice on
          // reopening, even if the first round fell back to everyone.
          const prior=ride.deferredAlert?.skip
          const skip=prior && shifts(snapshot,time).filter(s=>s.owner===chosen.owner &&
            prior.includes(s.session)).map(s=>s.session)
          ride.deferredAlert={at:time,...(skip?.length && {skip})}
        }
        ride.manualOffer={id:randomBytes(16).toString('hex'),owner:chosen.owner,plate:chosen.driver.plate,
          name:chosen.driver.name,routeVersion:ride.routeVersion??0,expiresAt:time+driverOfferSeconds(ride)*1000}
      } else {
        await assign(snapshot,ride,chosen.owner,chosen.driver,time,'direct')
      }
    }
    ride.assignmentRevision=(ride.assignmentRevision??0)+1
    if(await write(snapshot.rides,snapshot.version,snapshot)) {
      if(action==='adminAssignDriver')await notify?.(snapshot,[{ride,kind:mode==='offer'?'offer':'assigned'}])
      return reply({ok:true})
    }
  }
  return fail('Live rides changed. Refresh and retry.',409)
}
