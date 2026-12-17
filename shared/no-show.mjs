import {chargeFor} from './customer.mjs'

// The waiting rate may be zero even when the category allows extra time.
// Use the original booking and the dispatch clock for every decision.
export const noShowMinutes = category => Math.max(5,category?.waitFreeMinutes ?? 0)

export function noShowAt(ride) {
  if (ride.status!=='arrived' || ride.service?.type==='parcel' || !Number.isSafeInteger(ride.arrivedAt)) return
  const from=Math.max(ride.arrivedAt,ride.plan.when ?? 0)
  return from + noShowMinutes(ride.category)*60_000
}

export function noShowView(ride,now) {
  if (ride.noShow) return {noShow:true}
  const deadline=noShowAt(ride)
  return deadline===undefined ? {} : {noShowAt:deadline,noShowFeeCents:chargeFor(ride,now)}
}
