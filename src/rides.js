import {savedKey} from './rider-scope.mjs'
export {savedKey} from './rider-scope.mjs'
import { pickupStamp } from './time.js'
import { calculateFare, estimatePlan, estimateTrip, routePoints, validRoute, vehicleRates } from '../shared/fare.mjs'

import {effectiveCategory,emptyRules} from '../shared/rules.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {rulesForCategory} from '../shared/programs.mjs'

const colors=['#e2f5eb','#fff1d5','#e8efff','#e0f5f9','#ffe7e4','#ebf3cc']
const forDisplay=(category)=>({
  ...category,color:colors[category.template],rate:vehicleRates[category.template],
})
export let vehicles=defaultCatalog.categories.map(forDisplay)
export let rideRules=emptyRules
let currentCatalog=defaultCatalog
export const programsFor=vehicle=>rulesForCategory(currentCatalog,vehicle)
export let catalogRevision=defaultCatalog.revision
const listeners=new Set()
export function subscribeCatalog(notify) {
  listeners.add(notify)
  return ()=>{listeners.delete(notify)}
}
export function installCatalog(catalog) {
  if (!Number.isSafeInteger(catalog?.revision) || !Array.isArray(catalog.categories) ||
      catalog.categories.length<defaultCatalog.categories.length || !catalog.categories.every((c,i)=>
        c?.id===i && Number.isInteger(c.template) && colors[c.template] && typeof c.title==='string')) {
    throw new Error('Invalid ride categories.')
  }
  // Responses to a background refresh can arrive after a newer checkout quote.
  if (catalog.revision<=catalogRevision) return
  currentCatalog=catalog
  rideRules=catalog.rules??emptyRules
  vehicles=catalog.categories.map(forDisplay)
  catalogRevision=catalog.revision
  listeners.forEach(notify=>notify())
}

export function vehicleFor(index,booked) {
  if (booked) return forDisplay(booked)
  return vehicles[index] ?? {...vehicles[0],title:'Ride category'}
}

export const ratesFor=plan=>effectiveCategory(vehicles[plan.vehicle],plan,rideRules)
export const getEstimate = (plan)=>calculateFare(plan,ratesFor(plan))

// A rider previews the entire route. Drivers navigate from their current
// position, so omit the origin when opening directions for them.
export function directionsLink({pickup,stops,dropoff}) {
  if (!dropoff) return
  const coords = (place) => place.lat + ',' + place.lon
  const url = new URL('https://www.google.com/maps/dir/')
  url.searchParams.set('api','1')
  url.searchParams.set('travelmode','driving')
  if (pickup) url.searchParams.set('origin',coords(pickup))
  url.searchParams.set('destination',coords(dropoff))
  if (stops?.length) url.searchParams.set('waypoints',stops.map(coords).join('|'))
  return url.href
}

export const countLabel = (number) => number === 1 ? '1 rider' : number + ' riders'
export function timeLabel(when) {
  return when ? pickupStamp(when) : 'Pickup now'
}

export function loadPlans() {
  try {
    const parsed = JSON.parse(localStorage.getItem(savedKey) ?? '[]')
    // Saved plans can load before the fleet's additional categories arrive.
    if (Array.isArray(parsed)) return parsed.filter(p => p?.pickup && (p.dropoff || p.pickupOnly===true) && Number.isSafeInteger(p.vehicle) && p.vehicle>=0
      && validRoute(p) && routePoints(p).every(place=>typeof place.name==='string' && typeof place.address==='string'))
  } catch { /* Storage may be unavailable in private windows. */ }
  return []
}

export function travelTime(minutes,intercity) {
  if(!intercity || minutes<60)return minutes+' min'
  return Math.floor(minutes/60)+' h'+(minutes%60?' '+minutes%60+' min':'')
}

export function samePlan(a, b) {
  const target = routePoints(b)
  return !!a.intercity===!!b.intercity && !!a.pickupOnly===!!b.pickupOnly && routePoints(a).length===target.length && a.vehicle === b.vehicle && a.riders === b.riders && a.when === b.when
    && (a.stops?.length ?? 0) === (b.stops?.length ?? 0)
    && routePoints(a).every((p,i)=>p.lon === target[i].lon && p.lat === target[i].lat)
}

export function tripCalendar(plan,returnAt,rentalHours) {
  if (!plan.when) return ''
  const turnaround=returnAt && plan.stops?.at(-1)
  const end=turnaround ? returnAt+estimateTrip([turnaround,plan.pickup]).minutes*60000
    : Number.isSafeInteger(rentalHours) && rentalHours>0 ? plan.when+rentalHours*3600000
    : plan.when+estimatePlan(plan).minutes*60000
  const date = (when) => new Date(when).toISOString().replace(/[-:]|\.\d{3}/g, '')
  const safe = (s) => s.replace(/\\/g, '\\\\').replace(/[\r\n]+/g, ' ').replace(/([,;])/g, '\\$1')
  const content = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Roam//Trip Planner//EN', 'BEGIN:VEVENT',
    'UID:' + plan.when + '-' + routePoints(plan).map(p=>p.lat+'_'+p.lon).join('-') + '@roam.local',
    'DTSTAMP:' + date(Date.now()), 'DTSTART:' + date(plan.when),
    ...(!plan.pickupOnly ? ['DTEND:' + date(end)] : []),
    plan.pickupOnly ? 'SUMMARY:Metered pickup at '+safe(plan.pickup.name) : turnaround ? 'SUMMARY:Round trip to '+safe(turnaround.name) : 'SUMMARY:Planned ride to ' + safe(plan.dropoff.name),
    'LOCATION:' + safe(plan.pickup.name + ', ' + plan.pickup.address),
    'DESCRIPTION:' + safe('Pickup at ' + timeLabel(plan.when) + '. '
      + (plan.stops?.length ? 'Via ' + plan.stops.map(p=>p.name).join(' → ') + '. ' : '')
      + (turnaround ? 'Return from '+turnaround.name+' at '+timeLabel(returnAt)+'. ' : '')
      + 'Reminder only. Check your booking in Roam.'),
    'BEGIN:VALARM', 'TRIGGER:-PT15M', 'ACTION:DISPLAY', 'DESCRIPTION:Check your ride',
    'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n')
  return 'data:text/calendar;charset=utf-8,' + encodeURIComponent(content)
}
