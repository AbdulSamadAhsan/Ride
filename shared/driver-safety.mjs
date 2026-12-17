import {createHash} from 'node:crypto'
import {asciiDigits} from './phone.mjs'

// Keep the fleet dashboard and a rider's selected assignment on the same
// public IDs. Membership and dispatch are always checked with private IDs.
export const fleetDriverId=driverHash=>createHash('sha256').update('roam:admin:driver:'+driverHash).digest('hex').slice(0,16)

// Labels are typed by users. Keep contact details and coordinate-like labels
// out of the dashboard even when entered in place of a name.
export function label(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || /@|https?:\/\/|(?:\d[\s().+-]*){7,}|\d+\.\d+\s*[, ]\s*\d+\.\d+|[\w-]{32,}/i.test(asciiDigits(text))) return fallback
  return text
}

function matches(entries,ride,driverHash) {
  return entries?.some(b=>b.driverHash===driverHash &&
    (ride.historyOwner ? ride.historyOwner===b.profile : ride.owner===b.owner)) ?? false
}

export const isDriverBlocked=(office,ride,driverHash)=>matches(office?.driverBlocks,ride,driverHash)
export const isDriverFavourite=(office,ride,driverHash)=>matches(office?.driverFavourites,ride,driverHash)

function details({driverHash,driver}) {
  return {driverId:fleetDriverId(driverHash),name:label(driver?.name,'Driver'),plate:label(driver?.plate,'Unknown')}
}

export function driverReportView({id,rideId,driverHash,driver,plate,topic,description,createdAt,status,reviewedAt,resolution}) {
  return {id,rideId,driverId:fleetDriverId(driverHash),driver,plate,topic,description,createdAt,status,
    ...(reviewedAt!==undefined && {reviewedAt,resolution})}
}

export function safetyView(book,profile,ride) {
  const entries=(list,date)=>(list ?? []).filter(b=>b.profile===profile)
    .map(b=>({driverId:fleetDriverId(b.driverHash),name:b.name,plate:b.plate,[date]:b[date]}))
  const blockedDrivers=entries(book.driverBlocks,'blockedAt')
  const favouriteDrivers=entries(book.driverFavourites,'favouriteAt')
  const driver=ride?.driverHash ? details(ride) : undefined
  return {
    ...(driver && {driver:{...driver,blocked:blockedDrivers.some(b=>b.driverId===driver.driverId),
      favourite:favouriteDrivers.some(b=>b.driverId===driver.driverId)}}),
    blockedDrivers,favouriteDrivers,
    reports:book.driverReports?.filter(r=>r.profile===profile).map(driverReportView) ?? [],
  }
}

export function setDriverPreference(book,profile,owner,ride,driverId,blocking,enabled,time) {
  const matches=b=>b.profile===profile && fleetDriverId(b.driverHash)===driverId
  if (!blocking && enabled && book.driverBlocks?.some(matches)) return false
  if (blocking && enabled && book.driverFavourites) book.driverFavourites=book.driverFavourites.filter(b=>!matches(b))
  const key=blocking?'driverBlocks':'driverFavourites'
  const entries=book[key] ??= []
  const index=entries.findIndex(matches)
  if (!enabled && index>=0) entries.splice(index,1)
  if (enabled && index<0) {
    const {name,plate}=details(ride)
    entries.unshift({profile,owner,driverHash:ride.driverHash,name,plate,[blocking?'blockedAt':'favouriteAt']:time})
  }
  return true
}

// Preserve the reported assignment even when the trip is later reassigned.
// A driver report never enters the dispute or lost-item queues.
export function addDriverReport(book,profile,ride,id,topic,description,time) {
  const reports=book.driverReports ??= []
  if (reports.some(r=>r.rideId===ride.id && r.driverHash===ride.driverHash)) return false
  const {name,plate}=details(ride)
  reports.unshift({id,profile,rideId:ride.id,driverHash:ride.driverHash,driver:name,plate,
    topic,description:description.trim(),createdAt:time,status:'pending'})
  return true
}
