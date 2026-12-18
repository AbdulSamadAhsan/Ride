import {createHash} from 'node:crypto'
import {fleetDriverId,label} from './driver-safety.mjs'

export const fleetRiderId=profile=>createHash('sha256').update('roam:admin:rider:'+profile).digest('hex').slice(0,16)

export function guestBlocked(office,profile) {
  return office?.guestBlocks?.some(b=>b.profile===profile) ?? false
}

// A driver's report is private. Only the owner sees the account reference.
// Derive the assignment from the stored trip, never from a supplied rider ID.
export function passengerReport(book,ride,owner,id,topic,description,createdAt) {
  const assignment=ride.driverHash===owner ? ride : ride.previousDrivers?.find(d=>d.driverHash===owner)
  if (!assignment || !(ride.historyOwner || ride.owner)) return
  const reports=book.passengerReports??=[]
  if (reports.some(r=>r.driverHash===owner && r.rideId===ride.id)) return false
  const report={
    id,rideId:ride.id,driverHash:owner,profile:ride.historyOwner || ride.owner,
    driver:label(assignment.driver?.name,'Driver'),plate:label(assignment.driver?.plate,'Unknown'),
    rider:label(ride.riderName,'Rider').split(/\s+/)[0],
    guest:!!ride.guest || ride.service?.type==='parcel',
    topic,description:description.trim(),createdAt,status:'pending',
  }
  reports.unshift(report)
  return report
}

export function passengerReportView({id,rideId,topic,description,createdAt,status,reviewedAt,resolution}) {
  return {id,rideId,topic,description,createdAt,status,
    ...(reviewedAt!==undefined && {reviewedAt,resolution})}
}

export function adminPassengerReports(book) {
  if (!book?.passengerReports?.length) return {}
  const blocked=new Set(book.guestBlocks?.map(b=>b.profile))
  return {passengerReports:book.passengerReports.map(r=>({
    ...passengerReportView(r),driver:r.driver,plate:r.plate,driverId:fleetDriverId(r.driverHash),
    rider:r.rider,riderId:fleetRiderId(r.profile),guest:r.guest,guestBlocked:blocked.has(r.profile),
  }))}
}
