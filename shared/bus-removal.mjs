import {plateId} from './garage.mjs'

// Older departures may have only a manually entered registration number.
export function busAssignments(trips,bus) {
  const number=plateId(bus.plate)
  return trips.filter(t=>!t.deletedAt && ['draft','scheduled','boarding'].includes(t.status) &&
    (t.busId===bus.id || (t.plate && plateId(t.plate)===number)))
}

// Only a generated series ID joins departures. Names, stops and plates can
// coincide on independent routes, and individual dates may have been edited.
export function removalTargets(trips,trip,scope) {
  if(!trip || trip.deletedAt)return []
  if(scope==='one')return [trip]
  if(scope!=='series' || !trip.series?.id || trip.status!=='scheduled')return []
  return trips.filter(t=>!t.deletedAt && t.status==='scheduled' && t.series?.id===trip.series.id)
    .sort((a,b)=>a.departsAt-b.departsAt || a.id.localeCompare(b.id))
}

// Starting boarding and adding a ticket do not increment the trip revision.
export const removalKeys=targets=>targets.map(t=>[t.id,t.revision,t.status,t.tickets.length].join(':'))
export function matchesRemoval(targets,expected) {
  return targets.length>0 && Array.isArray(expected) && targets.length===expected.length &&
    removalKeys(targets).every((key,i)=>key===expected[i])
}

export function removalBlock(t) {
  if(t.status==='boarding')return 'Boarding is in progress. Finish the trip or cancel it if no passengers have boarded.'
  if(!['draft','scheduled','cancelled','completed'].includes(t.status))return 'Review the departure status first.'
  if(t.tickets.some(b=>b.status==='booked'||b.status==='boarded'))
    return 'Cancel the departure and refund outstanding reservations before deleting it.'
  if(t.tickets.some(b=>b.walletPaidCents && !b.paidAt && !b.walletRefundedAt))
    return 'Review the outstanding wallet refund before deleting this departure.'
  return ''
}
