import {calculateFare,earningsFor} from './fare.mjs'

export const minBid=80, maxBid=120
// A driver's proposal has its own deadline, independent of the driver inbox timer.
export const counterOfferSeconds=60
export const validBid=percent=>Number.isInteger(percent) && percent>=minBid && percent<=maxBid
export function bidFare(plan,category,percent) {
  if(percent===undefined)return calculateFare(plan,category)
  if(!validBid(percent))throw new RangeError('Choose an offer from 80% to 120% of the regular fare.')
  return calculateFare(plan,category,{farePercent:percent})
}

// The driver sees coarse pins. Repricing those coordinates would produce
// the wrong amount. Start with the server's exact, unadjusted subtotal.
export function counterEarnings(ride,percent) {
  if(!validBid(percent))throw new RangeError('Invalid offer.')
  const regular=ride.quoteSubtotalCents-ride.adjustmentCents
  const subtotalCents=Math.round(regular*percent/100)
  const {netCents}=earningsFor(ride.plan.vehicle,subtotalCents,ride.quoteAirportCents!==undefined,ride.category)
  return {subtotalCents,netCents:netCents+(ride.earnings?.tipCents??0)+(ride.earnings?.bonusCents??0)}
}
