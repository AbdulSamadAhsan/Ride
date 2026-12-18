import { estimateTrip } from './fare.mjs'

const minute = 60_000
export const sharingLead = 30 * minute
export const pickupLead = 15 * minute
// Early matching can reserve a driver days in advance. Opening the pickup
// window is a separate decision and never depends on when they accepted.
export const pickupOpensAt = plan => plan?.when == null ? 0 : plan.when - pickupLead
export const maxAccuracy = 250
export const maxMinutes = 180
export const positionLifetime = 60_000

function validPoint(point) {
  return Number.isFinite(point?.lat) && Math.abs(point.lat) <= 90
    && Number.isFinite(point.lon) && Math.abs(point.lon) <= 180
}

// ETA-only sharing must never enable the rider's live map.
export function pickupArrival(plan, update, now) {
  if (!Number.isSafeInteger(now) || !validPoint(plan?.pickup) || !update) return
  const scheduled = plan.when ?? 0
  if (!Number.isSafeInteger(scheduled) || scheduled > now + sharingLead) return

  const { minutes, accuracy } = update
  if (minutes !== undefined) {
    if (update.lat !== undefined || update.lon !== undefined || accuracy !== undefined
      || !Number.isInteger(minutes) || minutes < 1 || minutes > maxMinutes) return
    return { at: Math.max(scheduled, now + minutes * minute), updatedAt: now, manual: true }
  }

  if (!validPoint(update) || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > maxAccuracy) return
  const travel = estimateTrip([update, plan.pickup])
  // Avoid displaying travel beyond an assignment's six-hour pickup window.
  if (travel.minutes >= 360) return
  const duration = travel.km <= 0.2 ? 1 : travel.minutes
  return { at: Math.max(scheduled, now + duration * minute), updatedAt: now }
}

// The driver's manual estimate can count down until it elapses. Stop presenting
// GPS as live when three refreshes have been missed, even in an offline tab.
export function arrivalState(arrival, now) {
  if (!arrival) return 'waiting'
  if (arrival.updatedAt > now + 30_000 || (!arrival.manual && now - arrival.updatedAt > 65_000)) return 'stale'
  if (arrival.at <= now) return 'elapsed'
  return arrival.manual ? 'manual' : 'live'
}

// A separate opt-in lets the rider see a single recent fix. Never trust
// client timestamps, zoom metadata, movement history or extra fields.
export function driverFix(point,now) {
  if (!validPoint(point) || !Number.isSafeInteger(now) || !Number.isFinite(point.accuracy)
    || point.accuracy<=0 || point.accuracy>maxAccuracy) return
  return {lat:+point.lat.toFixed(4),lon:+point.lon.toFixed(4),accuracy:Math.max(12,Math.ceil(point.accuracy)),at:now}
}

export function freshFix(point,now) {
  return !!point && Number.isSafeInteger(point.at) && point.at<=now && now-point.at<positionLifetime
}

// Distance to the nearest segment in OSRM's road geometry, including all
// selected stops. A straight line between the booked pins is not a road.
// This runs in the rider's browser. GPS never enters a route request.
export function awayFromRoad(point,road) {
  if (!validPoint(point) || !Array.isArray(road) || road.length<2 ||
    !Number.isFinite(point.accuracy) || point.accuracy<=0 || point.accuracy>maxAccuracy) return false
  const perDegree=111_195
  const east=perDegree*Math.cos(point.lat*Math.PI/180)
  const limit=500+point.accuracy
  let x,y
  for (const p of road) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return false
    const nextX=(p[0]-point.lon)*east
    const nextY=(p[1]-point.lat)*perDegree
    if (x!==undefined) {
      const dx=nextX-x,dy=nextY-y
      const s=Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy || 1)))
      if (Math.hypot(x+s*dx,y+s*dy)<=limit) return false
    }
    x=nextX
    y=nextY
  }
  return true
}
