import {pickupFields} from '../shared/pakistan-time.mjs'
import {busStopTime,pickupStatus} from '../shared/bus-departure.mjs'

export const dayOf=stamp=>pickupFields(stamp).slice(0,10)
const stopKey=(city,name)=>JSON.stringify([city.toLowerCase(),name.toLowerCase()])

// Keep the selected boarding point separate from the free-text search.
// If a bus passes that stop, never substitute a different pickup for it.
export function upcomingBuses(trips,now,{filter='',date='',pickup=''}={}) {
  const dates=new Map(),pickups=new Map(),results=[]
  const query=filter.trim().toLowerCase()
  for(const trip of trips) {
    const options=[]
    for(let i=trip.stopIndex;i<trip.stops.length-1;i++) {
      const status=pickupStatus(trip,i,now)
      if(!status)continue
      const at=busStopTime(trip,i),day=dayOf(at)
      const key=stopKey(trip.city,trip.stops[i].name)
      pickups.set(key,trip.stops[i].name+' · '+trip.city)
      if(pickup && key!==pickup)continue
      dates.set(day,at)
      if(!date || date===day)options.push({from:i,at,status})
    }
    if(!options.length)continue
    const match=trip.stops.findIndex((stop,i)=>i>=options[0].from && stop.name.toLowerCase().includes(query))
    if(match<0 && ![trip.name,trip.city].some(s=>s.toLowerCase().includes(query)))continue
    const option=options.find(o=>o.from===match)??options[0]
    const to=match>option.from?match:trip.stops.length-1
    results.push({trip,...option,to})
  }
  results.sort((a,b)=>a.at-b.at)
  return {dates,pickups,results}
}
