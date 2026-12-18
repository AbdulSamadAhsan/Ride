import {createHash,randomBytes} from 'node:crypto'
import {calculateFare} from './fare.mjs'
import {checkoutState,customerFare,isLiveRide} from './customer.mjs'
import {walletReservation,walletState} from './totals.mjs'
import {pickupLead as lead} from './arrival.mjs'

const minute=60_000, day=1440*minute
const lateLimit=30*minute
const hash=value=>createHash('sha256').update(value).digest('hex')
const hasActive=(rides,profile,time)=>rides.find(r=>r.historyOwner===profile && isLiveRide(r,time))
const schedules=snapshot=>snapshot.office?.repeatBookings??[]
const prune=snapshot=>{
  if(snapshot.office?.repeatBookings) {
    snapshot.office.repeatBookings=schedules(snapshot).filter(s=>s.dates.length)
    if(!snapshot.office.repeatBookings.length)delete snapshot.office.repeatBookings
  }
}

// The first trip is a normal booking. Store one immutable template for the
// following dates, never a set of live rides holding the same wallet balance.
export function schedulePickup({snapshot,ride,body,time,profile,riderAccount,fail}) {
  if(!riderAccount)return fail('Sign in to schedule repeat rides.',403)
  const {plan,category,legacyOwner,riderName,guest,pickupNote,pinRequired,priority,womenOnly}=ride
  const booked=schedules(snapshot).filter(s=>s.profile===profile).flatMap(s=>s.dates)
  const conflict=()=>fail('You already have a pickup scheduled at this time. Manage your dates in My rides.',409)
  // A single scheduled pickup can collide with a later date in a series.
  if(booked.includes(plan.when))return conflict()
  if(body.repeat===undefined)return
  const {frequency,count,expectedCents}=body.repeat??{}
  const step=frequency==='daily'?day:frequency==='weekly'?7*day:0
  if(!step || !Number.isInteger(count) || count<2 || count>30 || !Number.isSafeInteger(plan.when) ||
      plan.when<=time || plan.when+(count-1)*step>time+30*day) {
    return fail('Choose daily or weekly rides with all pickups in the next 30 days.')
  }
  // All occurrences have the same local time and pickup. Freeze the base
  // quote, without repeating checkout-only credits, fees, referral or tip.
  const fare=calculateFare(plan,category)
  if(body.expectedTotalCents!==ride.fare.totalCents || expectedCents!==fare.totalCents)
    return fail('Review the price for every ride before confirming the schedule.',409)
  const dates=Array.from({length:count-1},(_,i)=>plan.when+(i+1)*step)
  if(booked.some(d=>dates.includes(d)))return conflict()
  if(booked.length+count>30)return fail('You can have up to 30 scheduled pickups. Manage your dates in My rides.',409)
  const series={id:randomBytes(16).toString('hex'),frequency,count,dates,profile,legacyOwner,
    driverOfferSeconds:ride.driverOfferSeconds,plan,category,fare,riderName,guest:guest && {...guest},pickupNote,pinRequired,priority,womenOnly,
    useWallet:body.useWallet===true,loyaltyCents:ride.rewards?.loyaltyCents,driverBonusCents:ride.rewards?.driverBonusCents}
  const book=snapshot.office??={payments:[],cases:[]}
  book.repeatBookings??=[]
  book.repeatBookings.push(series)
  ride.repeat={frequency,count,number:1}
}

export function repeatView(snapshot,profile,time) {
  const series=schedules(snapshot).filter(s=>s.profile===profile).map(s=>({
    id:s.id,frequency:s.frequency,count:s.count,plan:s.plan,categoryTitle:s.category.title,
    totalCents:s.fare.totalCents,dates:s.dates,
  })).sort((a,b)=>a.dates[0]-b.dates[0])
  const activeToken=hasActive(snapshot.rides,profile,time)?.accountRequest
  return {series,activeToken,...(series.length && {checkInMs:Math.max(15000,series[0].dates[0]-lead-time)})}
}

export function cancelRepeat(snapshot,profile,body,fail) {
  const series=schedules(snapshot).find(s=>s.profile===profile && s.id===body.seriesId)
  if(!series)return fail('This schedule is no longer available. Check My rides.',404)
  if(body.all===true && body.when===undefined)series.dates=[]
  else if(body.all===undefined && series.dates.includes(body.when))series.dates=series.dates.filter(t=>t!==body.when)
  else return fail('This pickup is no longer scheduled. Check your active ride.',409)
  prune(snapshot)
}

// Driver inbox polls and signed-in rider checks share a single queue CAS.
// Only due dates need account and history lookups. Simultaneous requests
// can never publish two trips or reserve the same credit twice.
export function dueRepeats(snapshot,time,profile) {
  const due=[]
  for(const s of schedules(snapshot)) {
    if((profile && profile!==s.profile) || s.dates[0]>time+lead)continue
    if(s.dates[0]+lateLimit<time || !hasActive(snapshot.rides,s.profile,time))due.push(s)
  }
  return due.sort((a,b)=>a.dates[0]-b.dates[0])
}

export async function advanceRepeats({snapshot,due,time,activeRider,history,bookedEarnings,ratingSummary}) {
  const {rides}=snapshot
  const live=rides.filter(r=>isLiveRide(r,time))
  const assigned=new Set(live.map(r=>r.historyOwner))
  let changed=false,checks=0,capacity=100-live.length
  for(const s of due) {
    while(s.dates.length && s.dates[0]+lateLimit<time) {
      s.dates.shift()
      changed=true
    }
    const when=s.dates[0]
    if(!when || when>time+lead || assigned.has(s.profile))continue
    if(checks>=5 || capacity<=0)break
    const access=await activeRider(s.profile)
    if(access==='paused') {
      // Leave future dates intact during a timed suspension. Early
      // restoration can still dispatch a pickup that hasn't happened.
      if(when<=time) {
        s.dates.shift()
        changed=true
      }
      continue
    }
    if(access!==true) {
      // A permanent suspension or missing account retires the schedule.
      s.dates=[]
      changed=true
      continue
    }
    const {profile,legacyOwner,category,riderName,guest,pickupNote,pinRequired,priority,womenOnly}=s
    // Only billable dispatches need a history lookup. Paused riders retain
    // their place without consuming every check on every driver poll.
    checks++
    const records=await history(legacyOwner,profile)
    // Before single pickups were checked, an account could have two trips
    // at the same time. Never redispatch one that already completed.
    if(records.some(r=>r.status==='completed' && r.plan?.when===when)) {
      s.dates.shift()
      changed=true
      continue
    }
    const {pendingFeeCents,pendingPenaltyCents,feeHeld,welcomeHeld}=checkoutState(records,time)
    if(feeHeld || welcomeHeld)continue
    const fare=customerFare(s.fare,undefined,pendingFeeCents,pendingPenaltyCents)
    const wallet=walletState(records,time,snapshot.office?.topUps,profile)
    const reserve=walletReservation(wallet.walletBalanceCents,fare.totalCents,{forGuest:!!guest,useWallet:s.useWallet})
    const accountRequest=randomBytes(32).toString('hex')
    const owner=hash('account-ride:'+legacyOwner+':'+accountRequest)
    const plan={...s.plan,when}
    const number=1+(when-s.plan.when)/(s.frequency==='daily'?day:7*day)
    const ride={id:hash('trip:'+owner).slice(0,24),accountRequest,owner,legacyOwner,historyOwner:profile,
      driverOfferSeconds:s.driverOfferSeconds,category,plan,status:'searching',cancellationTerms:true,createdAt:time,searchStartedAt:time,
      fare,earnings:bookedEarnings(plan.vehicle,fare,category),riderScore:ratingSummary(records,'riderRating'),
      riderName,guest:guest && {...guest},pickupNote,pinRequired,priority,womenOnly,
      repeat:{frequency:s.frequency,count:s.count,number}}
    if(reserve)ride.walletReservedCents=reserve
    if(s.driverBonusCents || s.loyaltyCents)ride.rewards={driverBonusCents:s.driverBonusCents,loyaltyCents:s.loyaltyCents}
    rides.push(ride)
    assigned.add(profile)
    capacity--
    s.dates.shift()
    changed=true
  }
  prune(snapshot)
  return changed
}
