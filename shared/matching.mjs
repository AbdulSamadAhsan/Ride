import {duesPaused} from './dues.mjs'
import {isDriverBlocked,isDriverFavourite} from './driver-safety.mjs'
import {isPakistanPoint} from './region.mjs'
import {pickupOpensAt} from './arrival.mjs'

// Only opt-in, short-lived availability is used. An offer is always accepted
// by a driver, even when the first invitation goes to the nearest one.
export function updatePresence(book,owner,driver,body,now,session) {
  const {nearby,women,lat,lon,riderMap=false}=body
  if(typeof nearby!=='boolean'||typeof women!=='boolean'||!driver)return false
  if(typeof riderMap!=='boolean' || (riderMap && (!nearby || !session)))return false
  if(nearby && (!Number.isFinite(lat)||!Number.isFinite(lon)||!isPakistanPoint({lat,lon})))return false
  const pool=(book.available??[]).filter(d=>d.driverHash!==owner && now-d.at<90000)
  if(nearby||women)pool.push({driverHash:owner,vehicle:driver.vehicle,at:now,women,
    // Dispatch GPS alone never authorizes sharing with customers. Bind the
    // additional opt-in to the submitting session, even on multi-device logins.
    ...(riderMap && {riderMapSession:session}),
    ...(nearby && {name:driver.name,plate:driver.plate,lat:+lat.toFixed(3),lon:+lon.toFixed(3)})})
  book.available=pool
  return true
}
export function filterAvailability(book,now) {
  // Preserve GPS consent while paused, but never let a paused driver
  // appear on an availability map or win the first nearby invitation.
  return (book?.available??[]).filter(d=>now>=d.at && now-d.at<90000 && !duesPaused(book,d.driverHash))
}
export function mountMatch(ride,body,time) {
  if(body.autoDispatch===true && pickupOpensAt(ride.plan)>time) {
    ride.dispatchAt=pickupOpensAt(ride.plan)
    ride.searchStartedAt=ride.dispatchAt
  }
  if(body.womenOnly===true)ride.womenOnly=true
  if(body.priority==='nearby'||body.priority==='favourite')ride.priority=body.priority
}
export function canMatch(snapshot,ride,owner,time) {
  const book=snapshot.office
  if(ride.dispatchAt>time || duesPaused(book,owner) || isDriverBlocked(book,ride,owner))return false
  if(!ride.priority && !ride.womenOnly)return true
  const pool=filterAvailability(book,time)
  if(ride.womenOnly&&!pool.some(d=>d.driverHash===owner&&d.women))return false
  if(!ride.priority||time-ride.searchStartedAt>=30000||ride.rejectedBy?.length||ride.previousDrivers?.length)return true
  if(ride.priority==='favourite')return isDriverFavourite(book,ride,owner)
  const busy=new Set(snapshot.rides.filter(r=>['accepted','arrived','riding'].includes(r.status)).map(r=>r.driverHash))
  const p=ride.plan.pickup
  const dx=Math.cos(p.lat*Math.PI/180)
  let best,nearest=Infinity
  for(const d of pool) {
    if(d.vehicle!==ride.plan.vehicle||!Number.isFinite(d.lat)||busy.has(d.driverHash)||isDriverBlocked(book,ride,d.driverHash)||(ride.womenOnly&&!d.women))continue
    const distance=(p.lat-d.lat)**2+((p.lon-d.lon)*dx)**2
    if(distance<nearest){nearest=distance;best=d.driverHash}
  }
  return !best || best===owner
}
