import {calculateFare} from './fare.mjs'
import {beforeReturn,isRoundTrip,returnCharge} from './round-trip.mjs'
import {reprice} from './route-change.mjs'

const minute=60_000

// Waiting is a separate cash item. The whole amount goes to the driver.
function addReturnWait(ride,charge) {
  const {returnWaitCents}=charge
  const totalCents=ride.fare.totalCents+returnWaitCents
  ride.fare={...ride.fare,...charge,totalCents,price:'Rs '+(totalCents/100).toFixed(2)}
  ride.earnings={...ride.earnings,returnWaitCents,netCents:ride.earnings.netCents+returnWaitCents}
}

export function startReturn(ride,time) {
  if(!beforeReturn(ride.service) || ride.service.waitingSince==null)return
  ride.service.returnStartedAt=time
  addReturnWait(ride,returnCharge(ride.service,ride.category,time))
}

// Reprice from the accepted route and booked terms. Pickup waiting is
// already preserved by reprice. Return waiting is a separate cash charge.
function billElapsedTime(ride,elapsed,bookedEarnings) {
  const old=ride.fare
  const minutes=Math.max(1,Math.ceil(elapsed/minute))
  if(minutes>=old.minutes)return
  const base=calculateFare(ride.plan,ride.category,{bookedMinutes:minutes})
  const next=reprice(ride,ride.plan,bookedEarnings,base)
  // A change in the pricing model must never raise a confirmed total.
  if(base.baseCents!==old.baseCents || base.distanceCents!==old.distanceCents ||
     next.fare.totalCents+(old.returnWaitCents??0)>old.totalCents)return
  ride.fare=next.fare
  ride.earnings=next.earnings
  if(next.walletCents)ride.walletReservedCents=next.walletCents
  else delete ride.walletReservedCents
  if(old.returnWaitCents!=null)
    addReturnWait(ride,{returnWaitMinutes:old.returnWaitMinutes,returnWaitCents:old.returnWaitCents})
}

// Both end-OTP paths call this inside the same write as wallet settlement.
// Missing or inconsistent timing data leaves the original quote intact.
export function settleTimedFare(ride,time,bookedEarnings) {
  const {service,fare:old,category}=ride
  const rental=service?.type==='rental'
  if(!rental && !isRoundTrip(service))return
  const {startedAt,waitingSince,returnStartedAt,reservedWaitMinutes}=service
  if(!category || !old || old.roundTripAdjustment || old.rentalAdjustment ||
     !Number.isSafeInteger(startedAt) || !Number.isSafeInteger(time) || startedAt>time)return
  let elapsed=time-startedAt
  if(rental) {
    if(!Number.isSafeInteger(service.hours) || service.hours<1 || old.minutes!==service.hours*60)return
  } else {
    // Exclude the entire stop, including time past the waiting cap.
    if(!Number.isSafeInteger(reservedWaitMinutes) || !Number.isSafeInteger(waitingSince) ||
       !Number.isSafeInteger(returnStartedAt) ||
       !(startedAt<=waitingSince && waitingSince<=returnStartedAt && returnStartedAt<=time))return
    elapsed-=returnStartedAt-waitingSince
  }

  const held=ride.walletReservedCents??0
  billElapsedTime(ride,elapsed,bookedEarnings)
  const walletReleasedCents=held-(ride.walletReservedCents??0)
  const savingsCents=old.totalCents-ride.fare.totalCents
  if(rental) {
    ride.fare.rentalAdjustment={reservedMinutes:old.minutes,savingsCents,walletReleasedCents}
  } else {
    ride.fare.roundTripAdjustment={
      estimatedMinutes:old.minutes,reservedWaitMinutes,travelSavingsCents:savingsCents,
      waitSavingsCents:(reservedWaitMinutes-old.returnWaitMinutes)*category.perMinuteCents,
      walletReleasedCents,
    }
  }
}
