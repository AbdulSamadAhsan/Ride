import {createHmac} from 'node:crypto'
import {isLiveRide} from './customer.mjs'
import {canAssign,canReceiveOffer,driverShift,pendingOffer} from './live-dispatch.mjs'
import {reservedNext} from './next-ride.mjs'
import {poolMate} from './pool.mjs'

// Bind the short-lived check to one subscription, session and round. A
// notification is never a login, a ride token or a way to accept an offer.
function noticeFor(recipient,ride,kind,expiry) {
  const round=[recipient.subscription.keys.auth,ride.id,kind,expiry,ride.searchStartedAt,
    ride.previousDrivers?.length,ride.assignmentRevision,ride.pool?.revision,
    kind==='offer' ? ride.manualOffer?.id : ride.acceptedAt]
  return expiry+createHmac('sha256',recipient.sessionHash).update(JSON.stringify(round)).digest('hex').slice(0,24)
}

function eligible(snapshot,ride,kind,owner,driver,time) {
  if(kind==='assigned')return ride.status==='accepted' && ride.driverHash===owner &&
    ride.driver?.plate===driver.plate && isLiveRide(ride,time)
  // An exclusive offer reserves that ride, but the recipient can still
  // accept other public requests in the inbox until they take a trip.
  if(snapshot.rides.some(r=>r!==ride && (r.driverHash===owner && isLiveRide(r,time) ||
      reservedNext(r,time)?.owner===owner)))return false
  if(kind==='offer')return canReceiveOffer(snapshot,ride,owner,driver,time)
  return ride.status==='searching' && !pendingOffer(ride,time) && canAssign(snapshot,ride,owner,driver,time)
}

function online(snapshot,recipient,time) {
  const shift=driverShift(snapshot,recipient,time)
  return shift?.online && shift.vehicle===recipient.driver.vehicle && shift.plate===recipient.driver.plate
}

export async function rideAlertState({id,notice,kind},accounts,read,now) {
  const unavailable={available:false}
  if(!['request','offer','assigned'].includes(kind) || typeof id!=='string' || !/^[a-f0-9]{24}$/.test(id) ||
      typeof notice!=='string' || !/^[a-f0-9]{32}$/.test(notice))return unavailable
  const expiry=notice.slice(0,8)
  const until=parseInt(expiry,16)*1000
  if(until<=now())return unavailable
  const snapshot=await read(false,{action:'list'})
  const ride=snapshot.rides.find(r=>r.id===id)
  if(!ride || !isLiveRide(ride,now()))return unavailable
  const recipient=(await accounts.rideRecipients()).find(r=>noticeFor(r,ride,kind,expiry)===notice)
  const time=now()
  if(!recipient || until<=time || !online(snapshot,recipient,time) ||
      !eligible(snapshot,ride,kind,recipient.owner,recipient.driver,time))return unavailable
  return {available:true,muted:recipient.muted}
}

async function deliver(push,accounts,jobs) {
  const gone=[]
  async function run() {
    while(jobs.length) {
      const {recipient,payload}=jobs.pop()
      try {
        if(await push.send(recipient.subscription,payload)==='gone')gone.push(recipient)
      } catch { /* Other devices can still be reached. */ }
    }
  }
  await Promise.all(Array.from({length:Math.min(8,jobs.length)},run))
  if(gone.length)await accounts.retireRideAlerts(gone)
}

function eligibleShift(snapshot,ride,shift,time) {
  return shift.online && shift.until>time && eligible(snapshot,ride,'request',shift.owner,shift,time)
}

// A nearby driver may become unavailable partway through the priority
// window. Alert their replacement as soon as the inbox allows acceptance.
// A scheduled pickup with no initial delivery must still wait for its time.
export function requestDue(snapshot,ride,time) {
  const deferred=ride.deferredAlert
  if(!deferred)return false
  if(deferred.at<=time)return true
  if(!deferred.skip)return false
  const sent=new Set(deferred.skip)
  return snapshot.office?.driverShifts?.some(s=>!sent.has(s.session) && eligibleShift(snapshot,ride,s,time))
}

// Scheduled dispatch and priority handoffs are claimed on a regular
// dispatch check. Never start or renew the driver's inbox timer here.
export function prepareRequest(snapshot,ride,time) {
  if(ride.pool?.peer && !ride.pool.leader)ride=poolMate(snapshot,ride)??ride
  const skip=ride.deferredAlert?.skip??[]
  delete ride.deferredAlert
  if(ride.dispatchAt>time) {
    ride.deferredAlert={at:ride.dispatchAt}
    return
  }
  // Pairing resets both search clocks. Either booking can restrict the
  // first round, while only the lead booking sends the shared alert.
  const mate=poolMate(snapshot,ride)
  if(ride.pool && !ride.pool.solo && !mate)return
  const priority=r=>r?.priority && !r.rejectedBy?.length && !r.previousDrivers?.length
  if((priority(ride) || priority(mate)) && time<ride.searchStartedAt+30000) {
    const sent=new Set(skip),audience=new Set()
    for(const shift of snapshot.office?.driverShifts??[]) {
      if(!sent.has(shift.session) && eligibleShift(snapshot,ride,shift,time))audience.add(shift.session)
    }
    ride.deferredAlert={at:ride.searchStartedAt+30000,skip:[...sent,...audience]}
    // Directory reads can cross the deadline. Limit this push to the
    // sessions claimed by this write so the final handoff never rings twice.
    return {ride,kind:'request',audience}
  }
  return {ride,kind:'request',skip}
}

export function makeRideNotifier({accounts,push,background,now}) {
  if(!push || !accounts?.rideRecipients)return
  // Only invoke after the queue's conditional write succeeds. Failed push
  // delivery or subscription reads cannot roll back a committed booking.
  return async function notify(snapshot,events) {
    try {
      if(!events.some(Boolean) || !snapshot.office?.driverShifts?.some(s=>s.online && s.until>now()))return
      const recipients=await accounts.rideRecipients()
      const time=now()
      const jobs=[]
      for(const recipient of recipients) {
        if(!online(snapshot,recipient,time))continue
        for(const event of events) {
          if(!event)continue
          const {ride,kind,skip,audience}=event
          const session=driverShift(snapshot,recipient,time).session
          if((audience && !audience.has(session)) || skip?.includes(session) ||
              !eligible(snapshot,ride,kind,recipient.owner,recipient.driver,time))continue
          const expiresAt=kind==='offer' ? ride.manualOffer.expiresAt : time+45000
          const expiry=Math.ceil(expiresAt/1000).toString(16).padStart(8,'0')
          const notice=noticeFor(recipient,ride,kind,expiry)
          jobs.push({recipient,payload:{type:'roam-ride',kind,rideId:ride.id,notice,expiresAt,muted:recipient.muted}})
        }
      }
      if(jobs.length)background(deliver(push,accounts,jobs).catch(()=>{}))
    } catch { /* The live inbox is independent of Web Push. */ }
  }
}
