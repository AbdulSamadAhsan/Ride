// Record an action only as part of the same conditional write that saved it.
// Never copy request bodies, staff names, document contents, wallet details,
// passwords, codes, addresses or notes into the activity feed.
const decisions=['approved','rejected','confirmed','resolved','dismissed','closed','approve','reject','confirm','uphold','deny','dismiss','resolve']
export function audit(target,body,at,actor) {
  const event={at,action:body.action,role:actor?.staffRole??'admin'}
  if (actor?.staffId) event.staffRef=actor.staffId.slice(-8)
  const ref=body.accountId??body.id
  if (typeof ref==='string' && /^[a-f0-9]{16,64}$/.test(ref)) event.ref=ref.slice(-8)
  if (body.action==='setSuspension') event.result=body.suspended?'suspended':'restored'
  else if (body.action==='setGuestBlock') event.result=body.blocked?'blocked':'restored'
  else if (body.action.startsWith('review') && decisions.includes(body.decision)) event.result=body.decision
  target.audit=[event,...(target.audit??[]).slice(0,199)]
}
export function recentActivity(book,accounts=[]) {
  const activity=[...(book?.audit??[]),...accounts].sort((a,b)=>b.at-a.at).slice(0,200)
  return activity.length ? {activity} : {}
}
