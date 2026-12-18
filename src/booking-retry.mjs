import {validBid} from '../shared/bids.mjs'

// Start a new checkout from the closed ride's public terms. Never reuse a
// receipt, fare, clock, passenger contact, consent, invite code or payment.
export function retryBooking(ride) {
  if(!['cancelled','expired'].includes(ride?.status))return
  // Restore safety preferences on the rider's own checkout only.
  return {...bookingTerms(ride),...(ride.priority && {priority:ride.priority}),...(ride.womenOnly && {womenOnly:true})}
}

function bookingTerms(ride) {
  const {service,pool,bidPercent}=ride
  if(service?.type==='rental')return {kind:'rental',hours:service.hours}
  if(service?.type==='parcel')return {kind:'parcel',size:service.size}
  if(service?.type==='roundTrip')return {kind:'roundTrip',returnAt:service.returnAt}
  if(pool)return {kind:'pool',mode:pool.mode==='public'?'public':'private'}
  if(validBid(bidPercent))return {kind:'bid',bidPercent}
  return {kind:'ride',...(ride.splitFare && {splitCount:ride.plan.riders})}
}
