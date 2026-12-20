import { pickupFields, pickupTimestamp } from '../shared/pakistan-time.mjs'
import { paidTotals } from '../shared/totals.mjs'

export const expenseTypes = ['Fuel','Maintenance','Tolls','Parking','Other']
export const breakMinutes = [0,30,60,90,120,180,240]
export const idleMinutes = [0,5,10,15,30,60]
export const localDay = time => pickupFields(time).slice(0,10)
const validDay = day => typeof day==='string' && Number.isFinite(pickupTimestamp(day,'00:00'))
const amount = n => Number.isSafeInteger(n) && n>0 && n<=99_999_999 ? n : 0
const label = value => typeof value==='string' ? value.trim().slice(0,70) : ''
const validId = value => typeof value==='string' && /^[a-f0-9-]{8,64}$/.test(value)
const list = value => Array.isArray(value) ? value : []
const options = (choices,value) => choices.includes(value) ? value : 0

// Only the public driver ID scopes the browser store. Never persist a credential,
// vehicle location, passenger name or a copy of the driver's payment history.
export function toolsKey(driverId) {
  if (typeof driverId==='string' && /^[a-f0-9]{64}$/.test(driverId)) return 'roam.driver.tools.1.'+driverId
}

export function preferences(value) {
  return {
    daily:amount(value?.daily), weekly:amount(value?.weekly),
    destination:label(value?.destination),
    rest:options(breakMinutes,value?.rest), idle:options(idleMinutes,value?.idle),
    expenses:list(value?.expenses).filter(e=>validId(e?.id) && validDay(e.day) && expenseTypes.includes(e.type) && amount(e.cents))
      .map(({id,day,type,cents})=>({id,day,type,cents})),
    services:list(value?.services).filter(e=>validId(e?.id) && validDay(e.day) && label(e.title))
      .map(({id,day,title})=>({id,day,title:label(title)})).sort((a,b)=>a.day.localeCompare(b.day)),
    decisions:Object.fromEntries(Object.entries(value?.decisions ?? {}).filter(([id,choice])=>
      validId(id) && ['accept','reject','cancelDriver'].includes(choice))),
  }
}

export function readTools(driverId,storage) {
  const key=toolsKey(driverId)
  if (!key) return preferences()
  return preferences(JSON.parse(storage.getItem(key) || 'null'))
}

export function saveTools(driverId,data,storage) {
  const key=toolsKey(driverId)
  if (!key) throw new Error('Sign in to save driver tools.')
  const next=preferences(data)
  storage.setItem(key,JSON.stringify(next))
  return next
}

export function decisionStats(decisions) {
  const values=Object.values(decisions)
  const cancelled=values.filter(value=>value==='cancelDriver').length
  const accepted=cancelled+values.filter(value=>value==='accept').length
  const rejected=values.length-accepted
  return {accepted,rejected,cancelled,acceptance:ratio(accepted,values.length),cancellation:ratio(cancelled,accepted)}
}

export function ratio(value,total) {
  return total ? Math.round(value/total*100) : undefined
}

export function sortedOffers(offers,destination) {
  const query=destination.trim().toLocaleLowerCase()
  if (!query) return offers
  const matches=offer=>offer.plan.dropoff?.name.toLocaleLowerCase().includes(query)
  // Stable partition, keeping the original order within each group.
  return [...offers.filter(matches),...offers.filter(offer=>!matches(offer))]
}

export function progress(rides,expenses,now) {
  const today=localDay(now)
  const midnight=pickupTimestamp(today,'00:00')
  const monday=midnight-((new Date(today+'T00:00Z').getUTCDay()+6)%7)*86_400_000
  const period=start=>{
    const startDay=localDay(start)
    const costs=expenses.filter(e=>e.day>=startDay && e.day<=today)
    const spent=costs.reduce((total,e)=>total+e.cents,0)
    const paid=rides.filter(r=>r.fare?.paidAt>=start && r.fare.paidAt<=now)
    const {count,netCents}=paidTotals(paid)
    return {count,netCents,spent,remaining:netCents-spent}
  }
  return {daily:period(midnight),weekly:period(monday)}
}

export function shiftStatus({online,trip,busy,lastInput,started,idle,rest,now}) {
  return {
    inactive:!!(online && !trip && !busy && idle && now-lastInput>=idle*60_000),
    takeBreak:!!(online && rest && now-started>=rest*60_000),
  }
}

export function tripSummary(ride) {
  if (!ride?.driver || !['accepted','arrived','riding'].includes(ride.status)) return ''
  const {plan,driver}=ride
  const route=plan.dropoff ? [plan.pickup,...(plan.stops ?? []),plan.dropoff].map(p=>p.name).join(' → ')
    : 'Metered ride from '+plan.pickup.name+' · No destination set'
  return ['My Roam ride '+ride.id.slice(0,8).toUpperCase(),route,driver.car+' · '+driver.plate].join('\n')
}
