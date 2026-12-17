// Bill only started minutes beyond the free period. Both timestamps must
// come from dispatch. New rates never apply to old category snapshots.
export function waitingCharge(category, arrivedAt, now) {
  const {waitFreeMinutes=0,waitPerMinuteCents=0}=category ?? {}
  const elapsed = now - arrivedAt - waitFreeMinutes * 60_000
  if (!Number.isSafeInteger(arrivedAt) || !Number.isSafeInteger(now) || elapsed<=0 ||
      !Number.isSafeInteger(waitFreeMinutes) || waitFreeMinutes<0 ||
      !Number.isSafeInteger(waitPerMinuteCents) || waitPerMinuteCents<=0) {
    return {waitingMinutes:0,waitingCents:0}
  }
  const waitingMinutes = Math.ceil(elapsed/60_000)
  return {waitingMinutes,waitingCents:waitingMinutes * waitPerMinuteCents}
}

// Run once in the same write that verifies the start PIN and starts the trip.
// Keep the original subtotal, discounts, wallet hold and taxes unchanged.
export function settleWaiting(ride, time) {
  if (ride.arrivedAt == null || !ride.fare || !ride.earnings || ride.fare.waitingCents) return
  const from = Math.max(ride.arrivedAt, ride.plan.when ?? 0)
  const {waitingMinutes,waitingCents} = waitingCharge(ride.category,from,time)
  if (!waitingCents) return
  const totalCents = ride.fare.totalCents + waitingCents
  ride.fare={...ride.fare,waitingMinutes,waitingCents,totalCents,price:'Rs '+(totalCents/100).toFixed(2)}
  ride.earnings={...ride.earnings,waitingCents,netCents:ride.earnings.netCents+waitingCents}
}
