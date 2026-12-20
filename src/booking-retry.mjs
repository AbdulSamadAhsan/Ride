import {validBid} from '../shared/bids.mjs'
import {isRoundTrip,outboundRoute} from '../shared/round-trip.mjs'

// Start a new checkout from the closed ride's public terms. Never reuse a
// receipt, fare, clock, passenger contact, consent, invite code or payment.
export function retryBooking(ride) {
  if(!['cancelled','expired'].includes(ride?.status))return
  return {...bookingTerms(ride),...(isRoundTrip(ride.service) && {returnAt:ride.service.returnAt})}
}

// Keep the draft mounted through a retry's first route edit. Subsequent
// changes of category can remount checkout, so matching choices live above it.
export function checkoutDraft(retry,defaults,selection,invitation) {
  const key=retry ?? defaults?.retryId
  const selected=selection?.key===key ? selection : undefined
  return {key,hours:selected?.hours??defaults?.hours,
    match:selected?.match ?? {autoDispatch:true,priority:defaults?.priority??'all',
      womenOnly:!!(defaults?.womenOnly??invitation?.womenOnly)}}
}

// A receipt starts a fresh trip at current prices. For a return trip the
// stored route already includes the leg home. Ask for a new return time.
export function receiptBooking(ride) {
  const plan=isRoundTrip(ride.service) ? outboundRoute(ride.plan) : bookingPlan(ride.plan)
  return {plan:{...plan,when:null},booking:bookingTerms(ride)}
}

// A metered trip's recorded end point is not a requested destination.
export function bookingPlan(plan) {
  if(!plan.pickupOnly)return plan
  const {pickup,vehicle,riders,when}=plan
  return {pickupOnly:true,pickup,vehicle,riders,when}
}

function bookingTerms(ride) {
  return {...serviceTerms(ride),...(ride.priority && {priority:ride.priority}),...(ride.womenOnly && {womenOnly:true})}
}

function serviceTerms(ride) {
  if(ride.plan?.intercity)return {kind:'intercity'}
  const {service,pool,bidPercent}=ride
  if(service?.type==='rental')return {kind:'rental',hours:service.hours}
  if(service?.type==='parcel')return {kind:'parcel',size:service.size}
  if(service?.type==='roundTrip')return {kind:'roundTrip'}
  if(pool)return {kind:'pool',mode:pool.mode==='public'?'public':'private'}
  if(validBid(bidPercent))return {kind:'bid',bidPercent}
  return {kind:'ride',...(ride.splitFare && {splitCount:ride.plan.riders})}
}
