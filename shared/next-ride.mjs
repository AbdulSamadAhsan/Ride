import {duesPaused} from './dues.mjs'
import {changingDriver} from './fleet-guard.mjs'
import {isLiveRide,graceMs} from './customer.mjs'
import {earningsWithBonus} from './rewards.mjs'
import {isDriverBlocked} from './driver-safety.mjs'
import {canMatch} from './matching.mjs'
import {airportRestricted} from './airport.mjs'

const hour=3600000

// A reservation is still a free-to-cancel search. Contacts, coordinates,
// timers and PINs stay private until the previous trip is actually finished.
export function reservedNext(ride,time) {
  const next=ride.nextRide
  return next && next.until>time && ride.status==='searching' && isLiveRide(ride,time) ? next : undefined
}

export function nextEligible(current,ride,time) {
  return current?.status==='riding' && isLiveRide(current,time) && !current.pool &&
    ride.status==='searching' && isLiveRide(ride,time) && !reservedNext(ride,time) &&
    !ride.driverHash && ride.id!==current.id && !ride.service && !ride.pool &&
    !ride.negotiation && ride.fare?.bidPercent==null && !(ride.manualOffer?.expiresAt>time)
}

export function queuedView(ride,offer) {
  const {category,earnings}=ride.nextRide
  // Reuse the public request projection, including rounded waypoints.
  return offer({...ride,category,earnings})
}

export function releaseNext(ride,time,{rejected=true}={}) {
  const {owner}=ride.nextRide
  if(rejected)ride.rejectedBy=[...(ride.rejectedBy??[]),owner]
  delete ride.nextRide
  delete ride.deferredAlert
  delete ride.offerDeadlines
  ride.searchStartedAt=time
  delete ride.expiresAt
  ride.assignmentRevision=(ride.assignmentRevision??0)+1
}

// A reservation is conditional on the driver's eligibility, even when the
// first trip still has hours to go. Reopen only the waiting booking. The
// active driver keeps all contact, safety, completion and payment actions.
export function releaseInvalidNext(snapshot,directory,time) {
  const released=[]
  const drivers=new Map(directory.map(d=>[d.owner,d.driver]))
  for(const ride of snapshot.rides) {
    const next=reservedNext(ride,time)
    if(!next)continue
    const driver=drivers.get(next.owner)
    if(driver && !duesPaused(snapshot.office,next.owner) && driver.plate===next.driver.plate && driver.vehicle===next.driver.vehicle &&
        !isDriverBlocked(snapshot.office,ride,next.owner) && snapshot.rides.some(r=>
          r.id===next.afterId && r.driverHash===next.owner && r.status==='riding' && isLiveRide(r,time)))continue
    releaseNext(ride,time,{rejected:!duesPaused(snapshot.office,next.owner)})
    released.push(ride)
  }
  return released
}

export async function nextAction({snapshot,current,ride,driver,owner,body,time,currentOffer,assign,fail}) {
  if (current?.status!=='riding' || current.id!==body.currentId || current.driverHash!==owner ||
      !isLiveRide(current,time)) return fail('The current trip changed. Refresh your dashboard.',409)
  const reserved=reservedNext(ride,time)
  if(body.action==='releaseNext') {
    if(reserved?.owner!==owner || reserved.afterId!==current.id)
      return fail('This next ride is no longer reserved for you.',409)
    releaseNext(ride,time)
    return
  }
  if(duesPaused(snapshot.office,owner))return fail('Clear your full Due to Roam balance to accept new rides.',403)
  if(reserved?.owner===owner && reserved.afterId===current.id)return
  if(!driver || driver.plate!==body.expectedPlate || driver.plate!==current.driver?.plate ||
      driver.vehicle!==ride.plan.vehicle || driver.vehicle!==current.plan.vehicle ||
      !nextEligible(current,ride,time) || ride.rejectedBy?.includes(owner) ||
      ride.previousDrivers?.some(d=>d.driverHash===owner) || airportRestricted(ride.plan,ride.category) ||
      !canMatch(snapshot,ride,owner,time))
    return fail('This request is no longer available for your next ride.',409)
  if(!Number.isSafeInteger(ride.offerDeadlines?.[owner]) || !currentOffer(ride,owner,body,time))
    return fail('This offer has expired. Check your latest requests.',409)
  if(snapshot.rides.some(r=>reservedNext(r,time)?.owner===owner))
    return fail('You already accepted a next ride. Finish this ride or release the next pickup.',409)

  // Lock exactly the commission, driver pass, and net earnings accepted on
  // this offer. Do not start a second assignment while the first is live.
  const preview={...ride}
  await assign(snapshot,preview,owner,driver,time)
  if(body.expectedNetCents!==undefined && body.expectedNetCents!==earningsWithBonus(preview).netCents)
    return fail('Your earnings changed. Review the updated offer.',409)
  const {driverScore,category,earnings,priorTerms}=preview
  // A timed trip has no automatic end. Keep the next rider's reservation bounded.
  ride.nextRide={owner,afterId:current.id,until:current.expiresAt??time+10*hour,driver:preview.driver,
    driverScore,category,earnings,priorTerms}
  ride.assignmentRevision=(ride.assignmentRevision??0)+1
  delete ride.offerDeadlines
  delete ride.manualOffer
}

// The queue write that closes the first ride also opens the next one.
// A conflicting rider cancellation or driver release wins on the retry.
export async function resolveNext(snapshot,completed,time,accounts) {
  const ride=snapshot.rides.find(r=>reservedNext(r,time)?.afterId===completed.id)
  if(!ride || completed.status!=='completed')return
  const {owner,driver,driverScore,category,earnings,priorTerms}=ride.nextRide
  let active=driver
  if(accounts?.activeDriver) {
    // A failed directory lookup must never strand a rider at drop-off.
    try { active=await accounts.activeDriver(owner) } catch { active=undefined }
  }
  if(owner!==completed.driverHash || duesPaused(snapshot.office,owner) || changingDriver(snapshot,owner,time) || !active || active.plate!==driver.plate || active.vehicle!==driver.vehicle ||
      isDriverBlocked(snapshot.office,ride,owner) || snapshot.rides.some(r=>r.driverHash===owner &&
        ['accepted','arrived','riding'].includes(r.status) && isLiveRide(r,time))) {
    releaseNext(ride,time,{rejected:!duesPaused(snapshot.office,owner)})
    return ride
  }
  delete ride.nextRide
  delete ride.searchStartedAt
  delete ride.offerDeadlines
  Object.assign(ride,{driver,driverHash:owner,driverScore,category,earnings,priorTerms,status:'accepted',previousTripId:completed.id,
    acceptedAt:time,expiresAt:Math.max(time,ride.plan.when??time)+6*hour})
  if(ride.cancellationTerms)ride.feeStartsAt=time+graceMs
}
