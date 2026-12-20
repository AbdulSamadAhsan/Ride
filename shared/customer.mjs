import { pakistanOffset } from './pakistan-time.mjs'

// Promotions are funded by the fleet. Never rewrite the fare components used
// for tax, insurance, airport charges or driver earnings.
export const offers = Object.freeze([
  { code:'WELCOME20', percent:20, cap:30000, first:true },
  { code:'ROAM10', percent:10, cap:15000, first:false },
])
export const graceMs = 120_000
export const cancellationPercent = 10

// New searches end by acceptance or cancellation. Older requests keep their
// original expiry, including rows that have not yet been marked expired.
export const searchesContinuously = r => r.status==='searching' && Number.isSafeInteger(r.searchStartedAt)
// An unassigned round trip expires at its return time. Older expired
// searches can lack a stored timestamp, even after a later queue write.
export const expiredRideTime = r => r.expiresAt ?? (r.service?.type==='roundTrip' ? r.service.returnAt : undefined)
// Started intercity rides, metered rides, rentals and round trips keep the hold and assignment until verified
// completion. An expired or otherwise closed record can never be reopened.
export const activeTimedTrip = r => r.status==='riding' && (r.plan?.pickupOnly===true || r.plan?.intercity===true || r.service?.type==='rental' || r.service?.type==='roundTrip')
export const isLiveRide = (r,now) => searchesContinuously(r) ?
  (r.service?.type!=='roundTrip' || now<r.service.returnAt) :
  (r.expiresAt===undefined ? activeTimedTrip(r) :
    ['accepted','arrived','riding','searching'].includes(r.status) && r.expiresAt>now)

// Choose the rules in force at booking, independent of a scheduled pickup.
// Only an older catalog without overrides falls back to the original offers.
export function configuredOffers({builtInPromotions=offers,promotions=[]}={}) {
  return [...builtInPromotions,...promotions].filter(p=>p.code!=='PASS')
}

export function promotionActive(offer,time) {
  if (!offer) return false
  const {schedule}=offer
  if (schedule===undefined || schedule==='always') return true
  const local=new Date(time+pakistanOffset)
  if (schedule==='friday') return local.getUTCDay()===5
  if (schedule==='august14') return local.getUTCMonth()===7 && local.getUTCDate()===14
  return false
}

export function offerFor(input,rules) {
  if (typeof input !== 'string' || input.length > 32) return
  const code = input.trim().toUpperCase()
  const choices = configuredOffers(Array.isArray(rules) ? {promotions:rules} : rules)
  return choices.find(offer=>offer.code===code)
}

export function customerFare(fare, offer, priorFeeCents = 0, priorPenaltyCents = 0) {
  if (!offer && !priorFeeCents) return fare
  const discountCents = offer ? Math.min(offer.cap, Math.round(fare.totalCents * offer.percent / 100)) : 0
  const totalCents = fare.totalCents - discountCents + priorFeeCents
  return {...fare, ...(offer && {promoCode:offer.code,discountCents}), ...(priorFeeCents && {priorFeeCents}), ...(priorPenaltyCents && {priorPenaltyCents}),
    totalCents, price:'Rs '+(totalCents/100).toFixed(2)}
}

// Apply a voluntary tip last. Its gross amount is part of the payment,
// while the driver earns only the share locked in when the rider confirms.
export const driverTipAmount = (amountCents,percent) => Math.round(amountCents*percent/100)

export function withBookingTip(fare,tipCents,driverTipPercent=100) {
  if (!tipCents) return fare
  const totalCents=fare.totalCents+tipCents
  return {...fare,bookingTipCents:tipCents,driverTipPercent,
    driverTipCents:driverTipAmount(tipCents,driverTipPercent),totalCents,
    price:'Rs '+(totalCents/100).toFixed(2)}
}

// Percentage cancellation fees, dispute penalties and fare refunds all
// use the price of this trip alone, excluding earlier debts and tips.
export const tripFareCents = fare => (fare?.totalCents ?? 0) - (fare?.priorFeeCents ?? 0) - (fare?.bookingTipCents ?? 0)

// Each late cancellation posts its outstanding amount exactly once. An active
// booking holds the debt. Expiry or cancellation returns it to the next quote.
// A completed booking owns the debt permanently, even if cash is still due.
export function checkoutState(records, now) {
  let pendingFeeCents = 0
  let pendingPenaltyCents = 0
  let welcomeEligible = true
  let welcomeHeld = false
  let feeHeld = false
  for (const r of records) {
    const active = isLiveRide(r,now)
    if (r.status === 'cancelled') pendingFeeCents += r.cancellation?.deferredCents ?? 0
    if (r.status === 'completed' || active) {
      welcomeEligible = false
      for (const report of r.cases ?? []) {
        const deferred = report.penalty?.deferredCents ?? 0
        pendingPenaltyCents += deferred
        pendingFeeCents += deferred
      }
      pendingPenaltyCents -= r.fare?.priorPenaltyCents ?? 0
      pendingFeeCents -= r.fare?.priorFeeCents ?? 0
      if (active && (r.firstPromo || r.fare?.promoCode === 'WELCOME20')) welcomeHeld = true
      if (active && r.fare?.priorFeeCents) feeHeld = true
    }
  }
  if (!Number.isSafeInteger(pendingFeeCents) || pendingFeeCents < 0) throw new Error('Invalid prior fee balance')
  if (pendingPenaltyCents < 0 || pendingPenaltyCents > pendingFeeCents) throw new Error('Invalid penalty balance')
  return {pendingFeeCents,...(pendingPenaltyCents && {pendingPenaltyCents}),welcomeEligible,welcomeHeld,feeHeld}
}

export function canCancelRide(status) {
  return status === 'searching' || status === 'accepted' || status === 'arrived'
}

export function chargeFor(ride, now) {
  // Arrival ends the free window immediately. Requests booked before
  // cancellation terms were introduced have no fee deadline and stay free.
  if (!ride.feeStartsAt) return 0
  if (ride.status !== 'arrived' && !(ride.status === 'accepted' && now >= ride.feeStartsAt)) return 0
  if (ride.category?.cancelFlatCents != null) return ride.category.cancelFlatCents
  const trip = tripFareCents(ride.fare)
  // Charge the terms accepted at booking, excluding any earlier debt.
  const basisPoints = Math.round((ride.category?.cancelPercent ?? cancellationPercent) * 100)
  return Math.round(trip * basisPoints / 10_000)
}

export function cancellation(ride, by, chargeCents = 0, available = 0) {
  const held = ride.walletReservedCents ?? 0
  const walletPaidCents = Math.min(chargeCents, held + available)
  return {by, chargeCents, walletPaidCents, releasedCents:Math.max(0, held-walletPaidCents),
    deferredCents:chargeCents-walletPaidCents}
}
