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

// The reservation starts at the same rounded arrival shown at checkout.
// Early arrival cannot add paid minutes to this window.
export function reservedWaitMinutes(outbound,returnAt,now) {
  return (returnAt-returnWindow(outbound,now).earliest)/minute
}

export function returnWaitEnd({waitingSince,returnAt,reservedWaitMinutes}) {
  if(waitingSince==null || reservedWaitMinutes==null)return returnAt
  return Math.min(returnAt,waitingSince+reservedWaitMinutes*minute)
}

export function returnCharge(service,category,now) {
  const end=Math.min(service.returnStartedAt ?? now,returnWaitEnd(service))
  const minutes=service.waitingSince==null ? 0 : Math.max(0,Math.ceil((end-service.waitingSince)/minute))
  return {returnWaitMinutes:minutes,returnWaitCents:minutes*category.perMinuteCents}
}

// Keep the owner views limited to the timestamps needed for dispatch.
export function returnSchedule(service) {
  if(!isRoundTrip(service))return
  const {returnAt,waitingSince,returnStartedAt,reservedWaitMinutes,startedAt}=service
  return {returnAt,waitingSince,returnStartedAt,
    ...(reservedWaitMinutes!=null && {reservedWaitMinutes}),...(startedAt!=null && {startedAt})}
}
