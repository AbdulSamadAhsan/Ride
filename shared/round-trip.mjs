import {estimateTrip,maxKm,maxStops,routePoints,validRoute} from './fare.mjs'

const minute = 60_000
// Dispatch expires trips ten hours after starting. Leave an hour for delays.
const maxDuration = 9 * 60 * minute
export const roundTripStops = maxStops - 1
export const isRoundTrip = service => service?.type === 'roundTrip'
export const beforeReturn = service => isRoundTrip(service) && service.returnStartedAt == null

// A booking request describes the outbound leg only. The server appends the
// turnaround as the last stop and always returns directly to the pickup.
export function roundTripRoute(outbound) {
  return {...outbound, stops:[...outbound.stops ?? [], outbound.dropoff], dropoff:outbound.pickup}
}

export function outboundRoute({stops, ...plan}) {
  return {...plan, dropoff:stops.at(-1), ...(stops.length > 1 && {stops:stops.slice(0,-1)})}
}

export function roundTripRouteError(outbound) {
  if (outbound.stops?.length > roundTripStops) return 'Use up to '+roundTripStops+' stops before your round-trip destination.'
  if (!validRoute(roundTripRoute(outbound))) return 'Choose a different destination and keep both legs within '+maxKm+' km in total.'
}

export function returnWindow(outbound, now=Date.now()) {
  const start=outbound.when ?? now
  const arrival=start + estimateTrip(routePoints(outbound)).minutes * minute
  const returning=estimateTrip([outbound.dropoff,outbound.pickup]).minutes * minute
  return {earliest:Math.ceil(arrival/minute)*minute,
    latest:Math.floor((start+maxDuration-returning)/minute)*minute, returning}
}

export function returnTimeError(outbound, returnAt, now) {
  const problem=roundTripRouteError(outbound)
  if(problem)return problem
  const {earliest,latest}=returnWindow(outbound,now)
  if(earliest>latest)return 'Choose a shorter route. Both legs and the wait must fit within 9 hours.'
  if(!Number.isSafeInteger(returnAt) || returnAt%minute!==0)return 'Choose a return date and time in Pakistan.'
  if(returnAt<earliest)return 'Choose a return time after the estimated arrival at your destination.'
  if(returnAt>latest)return 'Choose an earlier return. Both legs and the wait must fit within 9 hours.'
}

export function returnCharge(service, category, now) {
  const end=Math.min(service.returnStartedAt ?? now,service.returnAt)
  const minutes=service.waitingSince==null ? 0 : Math.max(0,Math.ceil((end-service.waitingSince)/minute))
  return {returnWaitMinutes:minutes,returnWaitCents:minutes*category.perMinuteCents}
}

// Only the assigned driver marking the turnaround starts the clock. Starting
// the return settles the actual wait once. The booked time caps the charge,
// including after a lost connection. The wallet hold covers travel only.
export function startReturn(ride, time) {
  if (!beforeReturn(ride.service) || ride.service.waitingSince==null) return
  ride.service.returnStartedAt=time
  const charge=returnCharge(ride.service,ride.category,time)
  const {returnWaitCents}=charge
  const totalCents=ride.fare.totalCents+returnWaitCents
  ride.fare={...ride.fare,...charge,totalCents,price:'Rs '+(totalCents/100).toFixed(2)}
  ride.earnings={...ride.earnings,returnWaitCents,netCents:ride.earnings.netCents+returnWaitCents}
}

// Keep the owner views limited to the timestamps needed for dispatch.
export function returnSchedule(service) {
  if(!isRoundTrip(service))return
  const {returnAt,waitingSince,returnStartedAt}=service
  return {returnAt,waitingSince,returnStartedAt}
}
