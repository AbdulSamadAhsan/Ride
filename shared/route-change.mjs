import {createHmac,randomBytes} from 'node:crypto'
import {estimateTrip,routePoints} from './fare.mjs'
import {minimumRentalHours,serviceFare} from './services.mjs'
import {splitWalletTotal} from './totals.mjs'
import {airportRestricted} from './airport.mjs'
import {isPakistanPoint} from './region.mjs'
import {customerFare,withBookingTip} from './customer.mjs'
import {earningsWithBonus} from './rewards.mjs'

export const riderRouteActions=['quoteRoute','requestRoute','withdrawRoute']

// Offers, public tracking links, receipts and former assignments never carry
// the proposal. Only the assigned driver sees the projected net payment.
export function routeView(ride,rider,change=ride.routeChange) {
  const {id,plan,fare,earnings,walletCents}=change
  // The comparison shows travel time for both routes. Rental quotes use
  // the original reservation until the final OTP confirms elapsed time.
  const minutes=ride.service?.type==='rental' ? estimateTrip(routePoints(plan)).minutes : fare.minutes
  return {id,plan,km:fare.km,minutes,totalCents:fare.totalCents,walletCents,
    ...(!rider && {netCents:earningsWithBonus({earnings,rewards:ride.rewards}).netCents})}
}

// Route edits and timed rides use the original pricing terms.
export function reprice(ride,plan,bookedEarnings,base=serviceFare(plan,ride.category,ride.service)) {
  const old=ride.fare
  // Pre-upgrade promo bookings have only a saved discount. Preserve that
  // credit up to the new fare instead of guessing a rate from today's rules.
  const offer=ride.routeOffer ?? (old.promoCode && {code:old.promoCode,percent:100,cap:old.discountCents})
  let fare=customerFare(base,offer,old.priorFeeCents,old.priorPenaltyCents)
  fare=withBookingTip(fare,old.bookingTipCents,old.driverTipPercent)
  const earnings=bookedEarnings(plan.vehicle,fare,ride.category)
  // A lower fare releases excess credit. An increase or pickup waiting
  // never silently reserves a second payment from the rider's balance.
  const walletCents=Math.min(ride.walletReservedCents??0,ride.splitFare ? splitWalletTotal(fare,plan.riders) : fare.totalCents)
  if (old.waitingCents) {
    const {waitingCents,waitingMinutes}=old
    const totalCents=fare.totalCents+waitingCents
    fare={...fare,waitingCents,waitingMinutes,totalCents,price:'Rs '+(totalCents/100).toFixed(2)}
    earnings.netCents+=waitingCents
    earnings.waitingCents=waitingCents
  }
  return {plan,fare,earnings,walletCents}
}

export function clearRouteRequest(ride) {
  delete ride.routeChange
  delete ride.routeDecision
}

// Runs inside dispatch's conditional write loop. A quote is read-only.
// Recheck the assignment, reached waypoints and money on each submission.
export function editRoute({ride,body,owner,parsePlan,bookedEarnings,fail,reply}) {
  const {action,decision,proposalId}=body
  const driver=action==='decideRoute'
  if (driver && ride.driverHash!==owner) return fail('You are not assigned to this ride.',403)
  if (!['accepted','arrived','riding'].includes(ride.status) || !ride.driverHash ||
      !ride.category || ride.fare?.currency!=='PKR') return fail('This trip can’t be edited right now.',409)
  if(ride.plan.intercity)return fail('City-to-city bookings have a fixed route.',409)
  if(ride.plan.pickupOnly)return fail('This metered ride uses actual distance and time. Tell your driver where to stop.',409)
  if(ride.service?.type==='roundTrip') return fail('Round trips have a fixed route and return time.',409)
  if(ride.pool || ride.service?.type==='parcel' || ride.fare.bidPercent!==undefined)
    return fail('Shared rides, parcel deliveries and negotiated fares have a fixed route.',409)
  const pending=ride.routeChange
  if(driver || action==='withdrawRoute') {
    if(!pending || pending.id!==proposalId)return fail('This route request is no longer pending.',409)
    if(driver && !['accepted','declined'].includes(decision))return fail('Accept or decline this route change.')
    clearRouteRequest(ride)
    if(!driver)return
    ride.routeDecision=decision
    if(decision==='declined')return
    // Completion codes already shown for the old destination are stale.
    delete ride.adminEnd
    delete ride.endChallenge
    for (const former of ride.previousDrivers??[]) former.plan??=ride.plan
    const {plan,fare,earnings,walletCents}=pending
    Object.assign(ride,{plan,fare,earnings,routeVersion:(ride.routeVersion??0)+1})
    if(walletCents)ride.walletReservedCents=walletCents
    else delete ride.walletReservedCents
    // A pass belongs to the current driver. If they cancel before pickup,
    // the next driver should see the revised route at the original rates.
    if(ride.priorTerms)ride.priorTerms.earnings=bookedEarnings(plan.vehicle,fare,ride.priorTerms.category)
    return
  }
  if(pending)return fail('Withdraw your pending route request before sending another.',409)
  if(body.routeVersion!==(ride.routeVersion??0) || body.matchRound!==(ride.previousDrivers?.length??0))
    return fail('Your route or driver changed. Refresh and review the trip.',409)
  const original=ride.plan
  // Parse with the booked category and unchanged pickup. The original
  // scheduled time can already have passed, so validate only new geography.
  if (!Array.isArray(body.stops)) return fail('Check the stops and destination.')
  const plan=parsePlan({...original,when:null,dropoff:body.dropoff,stops:body.stops},0,null,ride.category)
  if(!plan || !routePoints(plan).every(isPakistanPoint))return fail('Choose distinct locations in Pakistan within the route limit.')
  plan.when=original.when
  if(airportRestricted(plan,ride.category))return fail('This ride category can’t serve an airport.')
  if(ride.service?.type==='rental' && minimumRentalHours(plan)>ride.service.hours)
    return fail('The proposed route takes longer than your booked rental. Choose a shorter route.')
  for(let i=0;i<(ride.reachedStops??0);i++) {
    if(JSON.stringify(plan.stops?.[i])!==JSON.stringify(original.stops[i]))return fail('You can’t change a stop already reached.',409)
  }
  if(JSON.stringify(routePoints(original))===JSON.stringify(routePoints(plan)))return fail('Choose a different stop or destination.')
  const change=reprice(ride,plan,bookedEarnings)
  const signature=createHmac('sha256',Buffer.from(ride.owner,'hex')).update(JSON.stringify([
    'roam:route:v1',ride.id,ride.driverHash,ride.routeVersion,ride.reachedStops,ride.status,change,
  ])).digest('hex')
  if(action==='quoteRoute')return reply({proposal:routeView(ride,true,{...change,id:signature})})
  if(body.quoteId!==signature)return fail('This quote changed. Review the new fare before sending.',409)
  delete ride.routeDecision
  ride.routeChange={...change,id:randomBytes(16).toString('hex')}
}
