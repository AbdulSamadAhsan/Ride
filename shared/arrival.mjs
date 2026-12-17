import { estimateTrip } from './fare.mjs'

const minute = 60_000
export const sharingLead = 30 * minute
export const maxAccuracy = 250
export const maxMinutes = 180

function validPoint(point) {
  return Number.isFinite(point?.lat) && Math.abs(point.lat) <= 90
    && Number.isFinite(point.lon) && Math.abs(point.lon) <= 180
}

// Reduce the driver's position to an ETA. No coordinates, route or motion trail
// are needed for the rider, the queue, or either participant's history.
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
