import {randomBytes} from 'node:crypto'

export const shiftActions=['driverShifts','saveDriverShift','cancelDriverShift']
const minute=60_000
const day=24*60*minute
const token=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const time=value=>Number.isSafeInteger(value) && value%minute===0

// Older releases stored private calendar plans and online sessions in the
// same list. Split them on either writer's next conditional commit. Keep
// session records in place so existing availability and push reads still work.
export function separateShiftPlans(office) {
  const legacy=office.driverShifts?.filter(row=>Number.isSafeInteger(row.endsAt))
  if(!legacy?.length)return
  const plans=new Map((office.driverShiftPlans??[]).map(row=>[row.id,row]))
  for(const row of legacy) {
    if(!plans.has(row.id) || plans.get(row.id).revision<row.revision)plans.set(row.id,row)
  }
  office.driverShiftPlans=[...plans.values()]
  office.driverShifts=office.driverShifts.filter(row=>!Number.isSafeInteger(row.endsAt))
}

// A shift is a private calendar entry, never evidence of hours worked or
// consent to go online. Keep it separate from assignments and availability.
function schedule(rows,owner,now) {
  return {now,shifts:rows.filter(s=>s.driverHash===owner && s.endsAt>now)
    .map(({id,revision,startsAt,endsAt})=>({id,revision,startsAt,endsAt}))
    .sort((a,b)=>a.startsAt-b.startsAt)}
}

function update(shifts,owner,body,now,fail) {
  const {action,id,revision,startsAt,endsAt,weeks=1}=body
  const cancelling=action==='cancelDriverShift'
  const existing=cancelling || id!==undefined || revision!==undefined
  let old
  if(existing) {
    old=shifts.find(s=>s.id===id && s.driverHash===owner)
    if(!old || old.revision!==revision)
      return fail('This shift changed. Refresh your schedule and try again.',409)
    if(cancelling) {
      shifts.splice(shifts.indexOf(old),1)
      return
    }
    if(old.startsAt<=now)return fail('This shift has already started. Refresh to end it early.',409)
  }
  if(!time(startsAt) || !time(endsAt) || startsAt<=now || endsAt<=startsAt || endsAt-startsAt>=day)
    return fail('Choose a future start and a different end time within 24 hours.')
  if(!Number.isInteger(weeks) || weeks<1 || weeks>12 || (old && weeks!==1))
    return fail('Choose up to 12 weekly shifts. Edit each shift separately.')
  const last=startsAt+(weeks-1)*7*day
  if(last>now+90*day)return fail('All shifts must start within the next 90 days.')
  const others=shifts.filter(s=>s.driverHash===owner && s!==old)
  if(others.length+weeks>128)return fail('You can plan up to 128 shifts at a time.')
  const planned=[]
  for(let i=0;i<weeks;i++) {
    const start=startsAt+i*7*day,end=endsAt+i*7*day
    if(others.some(s=>start<s.endsAt && end>s.startsAt))
      return fail('A shift overlaps another one on your schedule. Check your dates and times.',409)
    planned.push({id:old?.id??randomBytes(12).toString('hex'),driverHash:owner,
      revision:(old?.revision??0)+1,startsAt:start,endsAt:end})
  }
  if(old)shifts.splice(shifts.indexOf(old),1)
  shifts.push(...planned)
}

export async function handleShifts({body,request,accounts,read,write,now,fail,reply}) {
  if(!token(body.token))return fail('Sign in as a driver.',401)
  const writing=body.action!=='driverShifts'
  for(let attempt=0;attempt<6;attempt++) {
    const identity=await accounts.authorize('driver',body,request)
    if(identity instanceof Response)return identity
    if(!token(identity?.owner) || !identity.driver)return fail('Sign in as a driver.',401)
    if(identity.suspended)return fail('This account is suspended.',403)
    const snapshot=await read(writing,{action:'list'})
    const at=now()
    const office=writing ? (snapshot.office??={cases:[],payments:[]}) : {...snapshot.office}
    separateShiftPlans(office)
    const rows=office.driverShiftPlans??[]
    if(!writing)return reply(schedule(rows,identity.owner,at))
    // Only retain current and upcoming plans. A concurrent reservation,
    // account change or edit requires rechecking the complete series.
    const shifts=rows.filter(s=>s.endsAt>at)
    const error=update(shifts,identity.owner,body,at,fail)
    if(error)return error
    office.driverShiftPlans=shifts
    if(await write(snapshot.rides,snapshot.version,snapshot))
      return reply(schedule(shifts,identity.owner,at))
  }
  return fail('Your schedule changed. Refresh before trying again.',409)
}
