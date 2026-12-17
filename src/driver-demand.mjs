import { pakistanOffset } from '../shared/pakistan-time.mjs'
import { searchLocal } from './places.js'

// Round to roughly ten-kilometre cells before finding a public landmark.
// Neither the typed pickup label nor rider coordinates become display labels.
function area(point,cache) {
  if (!Number.isFinite(point?.lat)||!Number.isFinite(point?.lon)) return 'Other areas'
  const lat=Math.round(point.lat*10)/10,lon=Math.round(point.lon*10)/10
  const cell=lat+','+lon
  if (!cache.has(cell)) {
    const nearest=searchLocal('',{lat,lon})[0]
    const nearby=nearest&&Math.hypot(nearest.lat-lat,nearest.lon-lon)<0.18
    cache.set(cell,nearby?nearest.name:'Other areas')
  }
  return cache.get(cell)
}

export function pickupPattern(ride,cache=new Map()) {
  const at=ride.plan?.when??ride.createdAt
  if (ride.status!=='completed'||!ride.fare?.paidAt||!Number.isFinite(at)) return
  return {area:area(ride.plan?.pickup,cache),slot:Math.floor(new Date(at+pakistanOffset).getUTCHours()/6)}
}

function rowsFor(entries,columns) {
  const groups=new Map()
  for(const sample of entries) {
    if(!sample)continue
    const row=groups.get(sample.area)??{area:sample.area,counts:Array(columns).fill(0),total:0}
    row.counts[sample.slot]++
    row.total++
    groups.set(sample.area,row)
  }
  return [...groups.values()].sort((a,b)=>b.total-a.total||a.area.localeCompare(b.area))
}

export function currentDemand(offers,now) {
  const seen=new Set(),cache=new Map(),entries=[]
  for(const offer of offers) {
    if (offer.status!=='searching'||offer.renewing||!(offer.until>now)||seen.has(offer.id))continue
    seen.add(offer.id)
    entries.push({area:area(offer.plan?.pickup,cache),slot:offer.plan?.when==null?0:1})
  }
  return rowsFor(entries,2)
}
export const pastDemand=rides=>rowsFor(rides.map(r=>r.pattern),4)
