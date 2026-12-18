// A rating and a payment can be in flight at the same time. A review
// response only owns these fields, even if the server returned a full trip.
export function reviewFields(ride, driver) {
  const field=driver ? 'riderRating' : 'rating'
  const score=driver ? 'riderScore' : 'driverScore'
  return {id:ride.id,[field]:ride[field],...(ride[score] && {[score]:ride[score]})}
}

export function mergeReceipt(current, updated, kind) {
  if(current?.id!==updated.id)return current
  if(kind==='review')return {...current,...updated}
  if(current.fare?.paidAt && !updated.fare?.paidAt)return current
  // A collection response can predate an edit that has already been saved.
  // Only a subsequent score/history refresh should reconcile that edit.
  if(current.riderRating || current.rating) {
    return {...updated,...reviewFields(current,!!current.riderRating)}
  }
  return updated
}
