import {createHash} from 'node:crypto'
import {driverFix,freshFix,sharingLead} from './arrival.mjs'
import {estimateTrip} from './fare.mjs'
import {isPakistanPoint} from './region.mjs'

const minute=60_000
export const trackingSession=hash=>createHash('sha256').update('roam:bus:'+hash).digest('hex')

// A revoked version cannot be revived by a late GPS callback, even if the
// same driver is still signed in on another device.
export function revokeLocation(trip) {
  delete trip.busPosition
  delete trip.locationSession
  delete trip.shareWithFleet
  trip.locationVersion=(trip.locationVersion??0)+1
}

export function updateLocation(trip,body,time,identity,busy) {
  const version=trip.locationVersion??0
  if(body.revision!==trip.revision || body.version!==version ||
    !['scheduled','boarding'].includes(trip.status))
    return {status:409,error:'Sharing changed. Refresh your departure.'}
  if(body.stop===true) {
    revokeLocation(trip)
  } else {
    if(time<trip.departsAt-sharingLead)
      return {status:409,error:'Location sharing starts 30 minutes before departure.'}
    if(busy())return {status:409,error:'Finish your other trip or stop sharing its location first.'}
    const session=trackingSession(identity.sessionHash)
    // Expiring a point hides the map, but does not transfer consent to
    // another device. Stop first so the old device cannot later resume.
    if(trip.locationSession && session!==trip.locationSession)
      return {status:409,error:'Stop bus location before switching devices.'}
    if(freshFix(trip.busPosition,time) && time-trip.busPosition.at<10000)
      return {status:429,error:'Wait a few seconds before updating your location.'}
    const point=driverFix(body,time)
    if(!point || !isPakistanPoint(body) || !isPakistanPoint(point))
      return {status:400,error:'Use an accurate GPS position in Pakistan.'}
    trip.busPosition=point
    trip.locationSession=session
    // Older driver screens only asked to share with ticket holders.
    trip.shareWithFleet=body.shareWithFleet===true
  }
  return {changed:true,location:{updated:true,version:trip.locationVersion??0}}
}

// Use GPS for the approach to the next pinned stop. Later legs use their
// own timetable intervals, so a bus that loops back near a rider doesn't
// appear to be arriving before the intervening stops have been served.
export function pickupEstimate(trip,from,point) {
  const {departsAt,stops,stopIndex,status,stopReportedAt}=trip
  const scheduled=i=>departsAt+stops[i].minutes*minute
  const boarding=status==='boarding'
  if(boarding && from===stopIndex)
    return {source:'arrived',at:stopReportedAt??scheduled(from)}
  if(point) {
    const upcoming=boarding ? stopIndex+1 : 0
    let next=upcoming
    while(next<=from && !Number.isFinite(stops[next].lat))next++
    if(next<=from) {
      const travel=estimateTrip([point,stops[next]])
      if(travel.minutes<360) {
        const duration=(travel.km<=0.2 ? 1 : travel.minutes)*minute
        // A missing pin can conceal an entire leg. Only predict an
        // early arrival when GPS covers the very next stop.
        const leaving=boarding ? Math.max(point.at,scheduled(stopIndex)) : point.at
        const arrival=leaving+duration
        const at=from===upcoming ? arrival : Math.max(arrival,scheduled(next))+scheduled(from)-scheduled(next)
        return {source:'gps',at,updatedAt:point.at}
      }
    }
  }
  if(boarding && Number.isSafeInteger(stopReportedAt)) {
    const delay=Math.max(0,stopReportedAt-scheduled(stopIndex))
    return {source:'progress',at:scheduled(from)+delay,updatedAt:stopReportedAt}
  }
  return {source:'schedule',at:scheduled(from)}
}
