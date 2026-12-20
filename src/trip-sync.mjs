import {pickupOpensAt} from '../shared/arrival.mjs'

// Keep a small, replayable list of driver milestones. Never persist the trip
// itself, addresses, contact details, session keys, verification codes or cash.
export const progressKey=token=>'roam.driver.progress.1.'+token.slice(0,32)
const rank=status=>['accepted','arrived','riding'].indexOf(status)
const label=step=>step==='arrive'?'Arrival':step==='start'?'Ride start':'Stop '+step
export const describeProgress=queue=>queue.steps.map(label).join(' · ')

export function readProgress(token) {
  if(!token)return
  try {
    const saved=JSON.parse(localStorage.getItem(progressKey(token)))
    if(saved && /^[a-f0-9]{24}$/.test(saved.id) &&
      Number.isSafeInteger(saved.matchRound) && Number.isSafeInteger(saved.routeVersion) &&
      Array.isArray(saved.steps) && saved.steps.length && saved.steps.length<=32 &&
      saved.steps.every(s=>s==='arrive'||s==='start'||(Number.isSafeInteger(s)&&s>0)))return saved
  } catch { /* A browser may disable storage. */ }
}

export function storeProgress(token,queue) {
  try {
    const key=progressKey(token)
    if(queue)localStorage.setItem(key,JSON.stringify(queue))
    else localStorage.removeItem(key)
    return true
  } catch {return false}
}

function matches(queue,ride) {
  return ride && rank(ride.status)>=0 && !ride.pool && !ride.routeChange &&
    ride.id===queue.id && (ride.matchRound??0)===queue.matchRound && (ride.routeVersion??0)===queue.routeVersion
}

// Check the current state before EACH send. If another tab (or a response
// lost to a network failure) advanced further, never rewind a trip.
function checkStep(ride,step) {
  if(step==='arrive')return rank(ride.status)>=1?'done':'send'
  if(step==='start') {
    if(ride.status==='riding')return 'done'
    if(ride.status==='arrived'&&!ride.plan?.pickupOnly&&!ride.pinRequired&&!ride.category?.waitPerMinuteCents&&!['rental','roundTrip'].includes(ride.service?.type))return 'send'
    return 'conflict'
  }
  const reached=ride.reachedStops??0
  if(ride.status!=='riding'||!Number.isSafeInteger(step)||step<1||step>(ride.plan.stops?.length??0))return 'conflict'
  if(step<=reached)return 'done'
  if(ride.service?.type==='roundTrip' && step===ride.plan.stops.length)return 'conflict'
  return step===reached+1?'send':'conflict'
}

// This preview only suggests the next action on the pending-updates panel.
// Never present a queued step as a confirmed change to a rider or driver.
export function nextProgress(ride,queue,now=Date.now()) {
  if(!ride || ride.pool || ride.routeChange || (queue && !matches(queue,ride)))return
  if((ride.status==='accepted'||ride.status==='arrived') && now<pickupOpensAt(ride.plan))return
  const preview={...ride}
  for(const step of queue?.steps??[]) {
    const decision=checkStep(preview,step)
    if(decision==='conflict')return
    if(decision==='done')continue
    if(step==='arrive')preview.status='arrived'
    else if(step==='start')preview.status='riding'
    else preview.reachedStops=step
  }
  if(preview.status==='accepted')return 'arrive'
  if(preview.status==='arrived' && checkStep(preview,'start')==='send')return 'start'
  const stop=(preview.reachedStops??0)+1
  if(checkStep(preview,stop)==='send')return stop
}

export function appendProgress(ride,queue,step) {
  if(step===undefined || step!==nextProgress(ride,queue))return
  return {id:ride.id,matchRound:ride.matchRound??0,routeVersion:ride.routeVersion??0,steps:[...queue?.steps??[],step]}
}

export async function syncProgress(ride,queue,send,valid) {
  const conflict=()=>({ride,conflict:true})
  for(const step of queue.steps) {
    if(!valid())return {interrupted:true}
    if(!matches(queue,ride))return conflict()
    const decision=checkStep(ride,step)
    if(decision==='conflict')return conflict()
    if(decision==='done')continue
    if((step==='arrive'||step==='start') && (ride.serverNow??Date.now())<pickupOpensAt(ride.plan))return conflict()
    const {id,matchRound,routeVersion}=queue
    const action=typeof step==='number'?'stopReached':step
    try {
      const result=await send({action,id,routeVersion,matchRound,syncTrip:true,...(action==='stopReached'&&{stopNumber:step})})
      ride=result.ride
      if(!matches(queue,ride)||checkStep(ride,step)!=='done')return conflict()
    } catch(error) {
      if([400,403,404,409].includes(error.status))return conflict()
      throw error // Keep the queue for the next authenticated poll.
    }
  }
  return {ride}
}
