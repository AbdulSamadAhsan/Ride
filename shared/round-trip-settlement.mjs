import {calculateFare} from './fare.mjs'
import {beforeReturn,returnCharge} from './round-trip.mjs'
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

// Called after an end OTP is verified, inside the same conditional write as
// wallet settlement. Round combined travel once and omit the entire interval
// at the turnaround, including any time after the wait charge stopped.
export function settleRoundTrip(ride,time,bookedEarnings) {
  const {startedAt,waitingSince,returnStartedAt,reservedWaitMinutes}=ride.service
  const old=ride.fare
  // In-progress bookings made before timing was available keep their terms.
  if(!Number.isSafeInteger(reservedWaitMinutes) || !Number.isSafeInteger(startedAt) ||
     !(startedAt<=waitingSince && waitingSince<=returnStartedAt && returnStartedAt<=time) ||
     old.roundTripAdjustment)return
  const estimatedMinutes=old.minutes
  const elapsed=(waitingSince-startedAt)+(time-returnStartedAt)
  const minutes=Math.min(estimatedMinutes,Math.max(1,Math.ceil(elapsed/minute)))
  const held=ride.walletReservedCents??0
  if(minutes<estimatedMinutes) {
    const base=calculateFare(ride.plan,ride.category,{bookedMinutes:minutes})
    const next=reprice(ride,ride.plan,bookedEarnings,base)
    // Preserve the same distance, base and frozen waiting charges. Never
    // allow a later pricing-model change to raise a confirmed fare.
    if(base.baseCents===old.baseCents && base.distanceCents===old.distanceCents &&
       next.fare.totalCents<=old.totalCents-old.returnWaitCents) {
      ride.fare=next.fare
      ride.earnings=next.earnings
      if(next.walletCents)ride.walletReservedCents=next.walletCents
      else delete ride.walletReservedCents
      addReturnWait(ride,{returnWaitMinutes:old.returnWaitMinutes,returnWaitCents:old.returnWaitCents})
    }
  }
  ride.fare.roundTripAdjustment={
    estimatedMinutes,reservedWaitMinutes,
    travelSavingsCents:old.totalCents-ride.fare.totalCents,
    waitSavingsCents:(reservedWaitMinutes-old.returnWaitMinutes)*ride.category.perMinuteCents,
    walletReleasedCents:held-(ride.walletReservedCents??0),
  }
}
