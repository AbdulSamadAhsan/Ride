import {defaultCatalog} from './catalog.mjs'
import {pakistanOffset} from './pakistan-time.mjs'

const day=86_400_000
const periods=['day','week']
const off={enabled:false,target:0,amountCents:0}
const conflict=error=>({error,status:409})

function startOf(period,time) {
  const local=new Date(time+pakistanOffset)
  const midnight=local.setUTCHours(0,0,0,0)-pakistanOffset
  return period==='day'?midnight:midnight-(local.getUTCDay()+6)%7*day
}

function terms(period,periodStart,rule=off) {
  const {enabled,target,amountCents}=rule
  return {period,periodStart,periodEnd:periodStart+(period==='day'?day:7*day),
    startsAt:Math.max(periodStart,rule.savedAt??0),enabled,target,amountCents}
}

export function categorySettings(book,catalog=defaultCatalog,time) {
  const plan=(vehicle,period)=>terms(period,startOf(period,time),
    book.categoryChallenges?.find(r=>r.vehicle===vehicle && r.period===period))
  return {categoryRevision:book.categoryRevision??0,catalogRevision:catalog.revision,
    categoryTargets:catalog.categories.map(({id,title})=>({
      vehicle:id,title,day:plan(id,'day'),week:plan(id,'week'),
    }))}
}

export function saveCategoryChallenge(book,snapshot,body,time) {
  const {vehicle,period,periodStart,catalogRevision,revision,enabled,target,amountCents}=body
  const catalog=snapshot.catalog??defaultCatalog
  if (revision!==(book.categoryRevision??0) || catalogRevision!==catalog.revision)
    return conflict('The categories or targets changed. Refresh and review the new settings.')
  if (!Number.isInteger(vehicle) || catalog.categories[vehicle]?.id!==vehicle || !periods.includes(period) ||
      typeof enabled!=='boolean' || (enabled && (!Number.isInteger(target) || target<1 || target>1000 ||
      !Number.isInteger(amountCents) || amountCents<1 || amountCents>10_000_000)))
    return {error:'Check the category, period, paid ride target and bonus amount.',status:400}
  if (periodStart!==startOf(period,time))return conflict('A new period has started. Refresh before saving.')

  const rules=book.categoryChallenges??=[]
  const prior=rules.find(r=>r.vehicle===vehicle && r.period===period)??off
  if (prior.savedAt>time)return conflict('This target just changed. Refresh and try again.')
  if (prior.enabled===enabled && (!enabled || (prior.target===target && prior.amountCents===amountCents)))
    return conflict('These settings are already in effect.')
  // Resolve payments already present in the same millisecond on the earlier
  // terms. Never copy receipts, account data or balances into challenge rules.
  const paidBefore=snapshot.rides.filter(r=>r.plan?.vehicle===vehicle && r.fare?.paidAt===time).map(r=>r.id)
  book.categoryRevision=revision+1
  rules.unshift({vehicle,period,savedAt:time,categoryTitle:catalog.categories[vehicle].title,
    ...(paidBefore.length && {paidBefore}),...(enabled?{enabled,target,amountCents}:off)})
}

// Each driver can earn a single award per category and PKT calendar period.
// Retain earlier versions so an earned but unclaimed bonus survives an edit
// or deactivation, including when the driver's paid trips have been archived.
const key=({vehicle,period,periodStart})=>vehicle+'-'+period+'-'+periodStart
export function categoryProgress(book,catalog=defaultCatalog,rides,items,time) {
  if (!book.categoryChallenges?.length)return []
  const histories=new Map()
  for (const rule of book.categoryChallenges) {
    const id=rule.vehicle+'-'+rule.period
    if (!histories.has(id))histories.set(id,[])
    histories.get(id).push(rule)
  }
  const counts=new Map()
  for (const ride of rides) {
    const paid=ride.fare?.paidAt
    if (!Number.isSafeInteger(paid) || paid<=0 || paid>time)continue
    const vehicle=ride.plan?.vehicle
    if (!Number.isInteger(vehicle))continue
    for (const period of periods) {
      const rules=histories.get(vehicle+'-'+period)
      if (!rules || paid<rules.at(-1).savedAt)continue
      const rule=rules.find(r=>r.savedAt<paid || (r.savedAt===paid && !r.paidBefore?.includes(ride.id)))
      if (!rule?.enabled)continue
      if (!counts.has(rule))counts.set(rule,new Map())
      const totals=counts.get(rule)
      const start=startOf(period,paid)
      totals.set(start,(totals.get(start)??0)+1)
    }
  }

  const progress=new Map()
  for (const rules of histories.values()) {
    const latest=rules[0]
    const {vehicle,period}=latest
    const current=startOf(period,time)
    if (latest.enabled) {
      const goal={vehicle,categoryTitle:catalog.categories[vehicle]?.title??latest.categoryTitle,
        ...terms(period,current,latest),count:counts.get(latest)?.get(current)??0,claimed:false,eligible:false}
      progress.set(key(goal),goal)
    }
    // Earlier earned terms take precedence over later changes in the same period.
    for (const rule of rules) {
      for (const [start,count] of counts.get(rule)??[]) {
        if (count<rule.target)continue
        const categoryTitle=start===current ? catalog.categories[vehicle]?.title??rule.categoryTitle : rule.categoryTitle
        const goal={vehicle,categoryTitle,...terms(period,start,rule),
          count,claimed:false,eligible:true}
        progress.set(key(goal),goal)
      }
    }
  }
  for (const item of items) {
    if (item.kind!=='category')continue
    progress.delete(key(item))
    if (item.periodEnd<=time)continue
    const {vehicle,categoryTitle,period,periodStart,periodEnd,startsAt,target,count,amountCents}=item
    progress.set(key(item),{vehicle,categoryTitle,period,periodStart,periodEnd,startsAt,target,count,
      amountCents,enabled:true,claimed:true,eligible:false})
  }
  return [...progress.values()].sort((a,b)=>b.periodStart-a.periodStart || a.vehicle-b.vehicle)
}
