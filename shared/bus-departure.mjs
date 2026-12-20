import {pickupFields,pickupTimestamp} from './pakistan-time.mjs'

const day=86400000

// Drafts may retain a missed time. Only publishing opens the trip to riders.
export function departureIssue(when,now,{draft=false,last=when}={}) {
  if(!Number.isSafeInteger(when)||when<1)return 'Choose a valid departure date and time in Pakistan.'
  if(!draft && when<=now)return 'This departure time has passed. Choose a later time or date to publish.'
  if(when>now+180*day)return 'Choose a departure within the next 180 days.'
  if(last>now+180*day)return 'The last departure must be within 180 days. Choose an earlier date or fewer departures.'
  return ''
}

// Keep the chosen wall time, even when tomorrow in Pakistan is a new month or year.
export function tomorrowAt(now,time) {
  return pickupTimestamp(pickupFields(now+day).slice(0,10),time)
}

// Only the pickup being closed matters. Later reservations must remain
// available for boarding when the driver reports the next stop.
export function canAdvanceBusEarly(trip) {
  return trip.status==='boarding' && trip.stopIndex<trip.stops.length-1 &&
    !trip.tickets.some(t=>t.status==='booked' && t.from===trip.stopIndex)
}
