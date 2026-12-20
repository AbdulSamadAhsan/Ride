import assert from 'node:assert/strict'
import test from 'node:test'
import {upcomingBuses} from '../src/bus-departures.mjs'
import {pickupTimestamp} from '../shared/pakistan-time.mjs'

const minute=60000
const start=pickupTimestamp('2026-12-20','23:55')
const trip={id:1,city:'Karachi',name:'Night bus',departsAt:start,status:'boarding',stopIndex:0,
  stops:[{name:'Saddar',minutes:0},{name:'Clifton',minutes:10},{name:'DHA',minutes:20},{name:'Campus',minutes:30}]}

test('PKT midnight, stop search, arrival and delayed pickup changes use the selected stop',()=>{
  const initial=upcomingBuses([trip],start-minute)
  assert.equal(initial.results[0].status,'boarding')
  assert.deepEqual([...initial.dates.keys()],['2026-12-20','2026-12-21'])
  const pickup=[...initial.pickups].find(([,label])=>label==='Clifton · Karachi')[0]
  const filters={pickup,date:'2026-12-21',filter:'Campus'}
  const at=start+10*minute
  assert.equal(upcomingBuses([trip],at-1,filters).results[0].status,'upcoming')
  assert.deepEqual(upcomingBuses([trip],at,filters).results,[{trip,from:1,to:3,at,status:'delayed'}])
  const arrived={...trip,stopIndex:1}
  assert.deepEqual(upcomingBuses([arrived],at,filters).results,[])
  assert.equal(upcomingBuses([arrived],at).results[0].from,2)
  assert.equal(upcomingBuses([arrived],at,{filter:'Clifton'}).results.length,0)
  assert.equal(upcomingBuses([trip],at,{filter:'DHA'}).results[0].from,2)
})

test('only upcoming pickups in the chosen city are listed in pickup order',()=>{
  const late=start+11*minute
  const later={...trip,id:2,status:'scheduled',departsAt:late+30*minute}
  const another={...later,id:3,city:'Lahore'}
  const {pickups}=upcomingBuses([trip],late)
  const pickup=[...pickups.keys()][0]
  assert.deepEqual(upcomingBuses([later,another,trip],late,{pickup}).results.map(o=>o.trip.id),[1,2])
  for(const status of ['completed','cancelled','draft'])assert.deepEqual(upcomingBuses([{...later,status}],late).results,[])
  assert.equal(upcomingBuses([{...trip,stopIndex:2}],start,{pickup}).results.length,0)
})
