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
  const overtime=minutes>old.minutes && ride.service.type==='rental' && ride.service.overtime===true
  if(minutes===old.minutes || (minutes>old.minutes && !overtime))return
  const base=calculateFare(ride.plan,ride.category,{bookedMinutes:minutes})
  const next=reprice(ride,ride.plan,bookedEarnings,base)
  // Only additional minutes on a metered rental can raise a confirmed total.
  const difference=next.fare.totalCents+(old.returnWaitCents??0)-old.totalCents
  if(base.baseCents!==old.baseCents || base.distanceCents!==old.distanceCents ||
     (overtime ? difference<0 : difference>0))return
  ride.fare=next.fare
  ride.earnings=next.earnings
  if(next.walletCents)ride.walletReservedCents=next.walletCents
  else delete ride.walletReservedCents
  if(old.returnWaitCents!=null)
    addReturnWait(ride,{returnWaitMinutes:old.returnWaitMinutes,returnWaitCents:old.returnWaitCents})
}

// Polling can show the current fare without updating the quote, reserving
// more credit or charging the same minute again on the next poll.
export function previewOvertime(ride,time,bookedEarnings) {
  const service=ride.service
  if(ride.status!=='riding' || service?.type!=='rental' || service.overtime!==true ||
     !Number.isSafeInteger(service.startedAt) || !(time>service.startedAt+service.hours*60*minute))return ride
  const preview={...ride,fare:{...ride.fare}}
  settleTimedFare(preview,time,bookedEarnings)
  return preview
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
    const extraMinutes=ride.fare.minutes-old.minutes
    ride.fare.rentalAdjustment={reservedMinutes:old.minutes,savingsCents:Math.max(0,savingsCents),walletReleasedCents,
      ...(extraMinutes>0 && {extraMinutes,extraCents:ride.fare.totalCents-old.totalCents})}
  } else {
    ride.fare.roundTripAdjustment={
      estimatedMinutes:old.minutes,reservedWaitMinutes,travelSavingsCents:savingsCents,
      waitSavingsCents:(reservedWaitMinutes-old.returnWaitMinutes)*category.perMinuteCents,
      walletReleasedCents,
    }
  }
}
