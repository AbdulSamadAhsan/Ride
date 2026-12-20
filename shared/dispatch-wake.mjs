import { Queue } from '@vercel/queue'
import { nextBusExpiry } from './bus.mjs'
import { pickupLead } from './arrival.mjs'
import { isLiveRide } from './customer.mjs'
import { guestBlocked } from './passenger-safety.mjs'
import { pendingOffer } from './live-dispatch.mjs'

const day=86400000
export const dispatchQueue=new Queue({region:'iad1'})

// Store no trip, passenger or account identifiers in the timer. Every delivery
// re-reads live dispatch state, which is authoritative across deployments.
export function makeEnqueue(queue,now=Date.now) {
  let scheduled
  return async function enqueue(at) {
    const time=now()
    // Stay inside the seven-day retention window even for weekly series.
    const deadline=Math.min(at,Math.floor(time/day)*day+6*day)
    const slot=Math.max(Math.ceil(deadline/1000),Math.floor(time/1000)+1)
    if(slot===scheduled)return
    const send=()=>queue.send('roam-dispatch',{version:1},{
      delaySeconds:Math.max(1,slot-Math.floor(now()/1000)),retentionSeconds:604800,
      idempotencyKey:'dispatch-v1-'+slot,
    })
    // The service may have received the first send even when its response
    // was lost. Reuse its key so a brief outage cannot create two timers.
    try { await send() }
    catch {
      await new Promise(resolve=>setTimeout(resolve,150))
      await send()
    }
    scheduled=slot
  }
}

export function nextDispatchAt(snapshot,time,alerts,retryDelay) {
  let next=nextBusExpiry(snapshot.office)??Infinity
  for(const series of snapshot.office?.repeatBookings??[]) {
    // Unblocking is itself a dispatch write, so it will re-arm this series.
    if(series.dates.length && !guestBlocked(snapshot.office,series.profile)) {
      const due=series.dates[0]-pickupLead
      // Merge repeat retries across concurrent catalog loads and dispatch
      // updates. The worker can request a shorter delay for a full batch.
      const retryAt=retryDelay==null ? (Math.floor(time/60000)+1)*60000 : time+retryDelay
      next=Math.min(next,due<=time ? retryAt : due)
    }
  }
  if(alerts)for(const ride of snapshot.rides) {
    if(ride.status!=='searching' || !isLiveRide(ride,time))continue
    const at=ride.nextRide?.until??ride.deferredAlert?.at
    if(at!=null)next=Math.min(next,Math.max(at,ride.dispatchAt??0,pendingOffer(ride,time)?.expiresAt??0))
  }
  if(Number.isFinite(next))return next
}
