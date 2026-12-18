import {randomBytes} from 'node:crypto'
import {riderCounterSeconds} from './rules.mjs'
import {bidFare,validBid} from './bids.mjs'
import {customerFare,isLiveRide,withBookingTip} from './customer.mjs'
import {label} from './driver-safety.mjs'
import {canAssign,onlineFor,pendingOffer} from './live-dispatch.mjs'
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
  // A timed admin offer reserves only its own booking. The driver remains
  // free to take a different request until either assignment commits.
  return !!driver && canAssign(snapshot,ride,owner,driver,time) &&
    !snapshot.rides.some(r=>r.driverHash===owner && isLiveRide(r,time))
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

// Keep refreshed offers consistent with the checks made on acceptance.
// Read one directory snapshot for all drivers, never one per proposal.
export function pruneCounters(snapshot,rides,directory,time,bookedEarnings,withPass) {
  const active=new Map(directory.map(d=>[d.owner,d]))
  let changed=false
  for(const ride of rides) {
    const counters=validCounters(ride,time).filter(c=>{
      const d=active.get(c.owner)
      if(!d || d.driver.plate!==c.plate || !eligible(snapshot,ride,c.owner,d.driver,time) ||
          !onlineFor(snapshot,c.owner,d.driver,d.sessions,time))return false
      if(c.declined)return true
      const {fare,netCents}=counterQuote(ride,c.bidPercent,c.owner,snapshot.office,time,bookedEarnings,withPass)
      return fare.totalCents===c.totalCents && netCents===c.netCents
    })
    if(counters.length!==ride.counters.length) {
      ride.counters=counters
      changed=true
    }
  }
  return changed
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
        !eligible(snapshot,ride,owner,driver,time) ||
        !onlineFor(snapshot,owner,driver,identity.sessions,time))return unavailable()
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
  const driver=await accounts.activeDriver(choice.owner,(sessions,profile)=>
    onlineFor(snapshot,choice.owner,profile,sessions,time))
  if(driver?.plate!==choice.plate || !eligible(snapshot,ride,choice.owner,driver,time))return unavailable()
  const {fare,earnings,netCents}=counterQuote(ride,choice.bidPercent,choice.owner,snapshot.office,time,bookedEarnings,withPass)
  if(fare.totalCents!==choice.totalCents || netCents!==choice.netCents)return unavailable()
  ride.fare=fare
  ride.earnings=earnings
  if(ride.walletReservedCents>fare.totalCents)ride.walletReservedCents=fare.totalCents
  delete ride.counters
  await assign(snapshot,ride,choice.owner,driver,time)
}
