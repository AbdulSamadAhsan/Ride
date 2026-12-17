import {randomBytes} from 'node:crypto'
import {riderCounterSeconds} from './rules.mjs'
import {bidFare,validBid} from './bids.mjs'
import {customerFare,isLiveRide,withBookingTip} from './customer.mjs'
import {label} from './driver-safety.mjs'
import {canAssign,pendingOffer} from './live-dispatch.mjs'
import {earningsWithBonus} from './rewards.mjs'

const open=(r,t)=>r.status==='searching' && validBid(r.fare?.bidPercent) &&
  isLiveRide(r,t) && !pendingOffer(r,t) && !r.driverHash && !r.plan.when
const validCounters=(ride,time)=>(ride.counters??[]).filter(c=>c.expiresAt>time &&
  c.round===(ride.previousDrivers?.length??0) && !ride.rejectedBy?.includes(c.owner))

// Driver IDs, contact details, plates and earnings stay out of rider offers.
// The rider sees the actual checkout total after the booked promo, tip and
// prior charges. An increase is due in cash. A decrease frees excess credit.
export function negotiationView(ride,isRider,time) {
  if(!validBid(ride.fare?.bidPercent))return {}
  const {bidPercent,adjustmentCents}=ride.fare
  const view={bidPercent,adjustmentCents}
  if(ride.status==='searching')view.riderCounterSeconds=riderCounterSeconds(ride)
  if(isRider && open(ride,time)) {
    view.counterNow=time
    view.counterOffers=validCounters(ride,time).filter(c=>!c.declined)
      .map(({id,name,bidPercent,expiresAt,totalCents})=>({
        id,name,bidPercent,expiresAt,totalCents,walletCents:Math.min(ride.walletReservedCents??0,totalCents),
      }))
  }
  return view
}

export function driverBidView(ride,owner,time) {
  if(!open(ride,time))return {}
  const mine=validCounters(ride,time).find(c=>c.owner===owner)
  if(!mine)return {}
  const {expiresAt,bidPercent,netCents,declined}=mine
  return {counterNow:time,myCounter:{expiresAt,bidPercent,netCents,declined}}
}

function eligible(snapshot,ride,owner,driver,time) {
  return !!driver && canAssign(snapshot,ride,owner,driver,time) &&
    snapshot.office?.onlineDrivers?.some(d=>d.owner===owner && d.at<=time && time-d.at<45000 &&
      d.vehicle===driver.vehicle && d.plate===driver.plate) &&
    !snapshot.rides.some(r=>(r.driverHash===owner && isLiveRide(r,time)) || pendingOffer(r,time)?.owner===owner)
}

function counterQuote(ride,percent,owner,office,time,bookedEarnings,withPass) {
  const old=ride.fare
  const base=bidFare(ride.plan,ride.category,percent)
  const quoted=customerFare(base,ride.routeOffer,old.priorFeeCents,old.priorPenaltyCents)
  const fare=withBookingTip(quoted,old.bookingTipCents,old.driverTipPercent)
  const earnings=bookedEarnings(ride.plan.vehicle,fare,ride.category)
  const preview=withPass({...ride,fare,earnings},office,owner,time)
  return {fare,earnings,netCents:earningsWithBonus(preview).netCents}
}

// Called inside dispatch's queue transaction. Counteroffers never change
// the public request or reserve a driver. Acceptance changes fare, wallet
// hold and assignment in one conditional write, retrying all checks on races.
export async function handleNegotiation({snapshot,ride,body,owner,identity,time,assign,accounts,
  current,currentOffer,bookedEarnings,fail,withPass}) {
  const {action,id,matchRound,bidPercent,expectedPlate,expectedNetCents,counterId,expectedTotalCents}=body
  const unavailable=()=>fail('This offer is no longer available. Refresh the ride.',409)
  if(!open(ride,time) || id!==ride.id || matchRound!==(ride.previousDrivers?.length??0))return unavailable()
  if(identity?.suspended)return fail('This account is suspended.',403)
  const counters=validCounters(ride,time)
  if(action==='counterFare') {
    const driver=identity?.driver
    if(!validBid(bidPercent) || bidPercent===ride.fare.bidPercent)
      return fail('Choose a different offer between 80% and 120%.')
    if(current || !driver || expectedPlate!==driver.plate || !currentOffer(ride,owner,body,time) ||
        !eligible(snapshot,ride,owner,driver,time))return unavailable()
    if(counters.some(c=>c.owner===owner))return fail('Wait for your previous offer to expire.',409)
    if(counters.length>=20)return fail('The rider is reviewing other offers. Try again shortly.',409)
    const {fare,netCents}=counterQuote(ride,bidPercent,owner,snapshot.office,time,bookedEarnings,withPass)
    if(netCents!==expectedNetCents)return fail('Your earnings changed. Check your requests and try again.',409)
    ride.counters=[...counters,{id:randomBytes(16).toString('hex'),owner,plate:driver.plate,
      name:label(driver.name,'Driver').split(/\s+/)[0],round:matchRound,bidPercent,netCents,
      totalCents:fare.totalCents,expiresAt:time+riderCounterSeconds(ride)*1000}]
    return
  }
  if(ride.owner!==owner)return unavailable()
  const choice=counters.find(c=>c.id===counterId && !c.declined)
  if(!choice || choice.totalCents!==expectedTotalCents)return unavailable()
  if(action==='declineCounter') {
    choice.declined=true
    ride.counters=counters
    return
  }
  if(action!=='takeCounter')return unavailable()
  const driver=await accounts.activeDriver(choice.owner)
  if(driver?.plate!==choice.plate || !eligible(snapshot,ride,choice.owner,driver,time))return unavailable()
  const {fare,earnings,netCents}=counterQuote(ride,choice.bidPercent,choice.owner,snapshot.office,time,bookedEarnings,withPass)
  if(fare.totalCents!==choice.totalCents || netCents!==choice.netCents)return unavailable()
  ride.fare=fare
  ride.earnings=earnings
  if(ride.walletReservedCents>fare.totalCents)ride.walletReservedCents=fare.totalCents
  delete ride.counters
  await assign(snapshot,ride,choice.owner,driver,time)
}
