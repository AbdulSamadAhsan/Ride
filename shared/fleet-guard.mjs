import {guestBlocked} from './passenger-safety.mjs'
import {randomInt,randomUUID} from 'node:crypto'
import {setTimeout as pause} from 'node:timers/promises'
import {isLiveRide} from './customer.mjs'
import {plateId,plateTaken} from './garage.mjs'

// Account profiles and the active queue have independent conditional writes.
// Publish a short reservation in the *other* document before saving a change.
// This invalidates earlier snapshots. New readers check the reservation before
// using the profile or plate. Release only our token, including on conflicts.
// Abandoned reservations outlive the maximum lifetime of a server request.
const lifetime=30*60_000
function reservations(record,time) {
  return (record?.fleetReservations??[]).filter(item=>item.until>time)
}
function holds(record,key,time) {
  return reservations(record,time).some(item=>item.key===key)
}
export const changingDriver=(snapshot,owner,time)=>holds(snapshot.office,owner,time)
export const riderReservation=profile=>'rider:'+profile
export const changingMerchant=(snapshot,profile,time)=>holds(snapshot.office,'merchant:'+profile,time)
export const changingRider=(snapshot,profile,time)=>holds(snapshot.office,riderReservation(profile),time)
export const claimingPlate=(data,plate,time)=>holds(data,plateId(plate),time)

// A suspension reserves this rider in the queue before changing the
// directory. If the reservation predates the snapshot, check for it and
// then revalidate the session. If it comes later the queue write loses.
export async function riderBookingError({snapshot,identity,body,request,accounts,time,fail}) {
  if(changingRider(snapshot,identity.profile,time))return fail('Account access is changing. Refresh and try again.',409)
  const latest=await accounts.authorize('rider',{action:body.action,token:body.riderId,key:body.riderKey},request)
  if(latest instanceof Response)return latest
  if(latest?.owner!==identity.owner || latest.profile!==identity.profile)return fail('Sign in again.',401)
  if(latest.suspended || guestBlocked(snapshot.office,identity.profile))return fail('This account is suspended. Contact Roam support.',403)
}

async function reserve({load,key,now,unavailable},save) {
  const id=randomUUID()
  for(let attempt=0;attempt<6;attempt++) {
    const {record,write,source}=await load()
    const time=now()
    if(holds(record,key,time) || unavailable(source,time))return 'unavailable'
    record.fleetReservations=[...reservations(record,time),{key,id,until:time+lifetime}]
    if(!await write())continue
    try {
      return await save()
    } finally {
      // The primary save may already have succeeded, even after a lost
      // response. A cleanup failure must never report it as a failed save.
      try {
        for(let retry=0;retry<6;retry++) {
          const {record,write}=await load()
          if(!record.fleetReservations?.some(item=>item.id===id))break
          const keep=reservations(record,now()).filter(item=>item.id!==id)
          if(keep.length)record.fleetReservations=keep
          else delete record.fleetReservations
          if(await write())break
        }
      } catch { console.warn('Fleet reservation cleanup deferred') }
    }
  }
  return false
}

export function onDelivery(snapshot,owner) {
  return snapshot.office?.serviceOrders?.some(o=>o.driverHash===owner &&
    (o.status==='collecting'||o.status==='delivering'))??false
}

export function protectDriver(read,commit,now) {
  return (owner,checkRide,save)=>reserve({
    key:owner,now,
    async load() {
      const source=await read(true,{action:'list'})
      const record=source.office??={cases:[],payments:[]}
      return {record,source,write:()=>commit(source.rides,source.version,source)}
    },
    unavailable:(source,time)=>checkRide && (onDelivery(source,owner) ||
      source.rides.some(r=>r.driverHash===owner && isLiveRide(r,time))),
  },save)
}

export function protectBusPlate(storage,now) {
  return async (plate,save)=>{
    const result=await reserve({
      key:plateId(plate),now,
      async load() {
        const {data,version}=await storage.read(true)
        return {record:data,source:data,write:()=>storage.write(data,version)}
      },
      unavailable:data=>plateTaken(data,plate),
    },save)
    // Vehicle edits reserve dispatch first and bus changes reserve accounts
    // first. After a lost write, let the edit finish before the bus retries
    // so that the two independent retries do not invalidate one another.
    if(result===false)await pause(randomInt(25,100))
    return result
  }
}
