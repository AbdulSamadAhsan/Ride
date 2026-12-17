import test from 'node:test'
import assert from 'node:assert/strict'
import {currentDemand,pastDemand,pickupPattern} from '../src/driver-demand.mjs'

const pickup={name:'Private home',address:'Private address',lat:24.89,lon:67.05}
const ride={id:'private-ride',status:'searching',until:500,plan:{pickup},riderName:'Private rider'}
test('current heatmap groups only unexpired eligible offers without exposing exact labels, riders or positions',()=>{
  const rows=currentDemand([
    ride,{...ride,offerRound:1},
    {...ride,id:'second',plan:{pickup:{...pickup,lat:24.891},when:Date.now()+100000}},
    {...ride,id:'expired',until:400},{...ride,id:'renewing',renewing:true},
    {...ride,id:'accepted',status:'accepted'},
  ],400)
  assert.equal(rows.length,1)
  assert.deepEqual(rows[0].counts,[1,1])
  assert.equal(rows[0].total,2)
  assert.doesNotMatch(JSON.stringify(rows),/private|24\.89|67\.05/i)
  assert.deepEqual(currentDemand([ride],500),[])
  assert.deepEqual(currentDemand([],100),[])
})
test('personal history groups only completed, paid pickups by planned or requested Pakistan hour',()=>{
  const timestamp=Date.parse('2026-02-01T19:00:00Z')
  const paid={...ride,createdAt:timestamp-1,status:'completed',fare:{paidAt:timestamp+4000}}
  const pattern=pickupPattern(paid)
  const scheduled=pickupPattern({...paid,plan:{pickup,when:timestamp}})
  assert.equal(pattern.slot,3)
  assert.equal(scheduled.slot,0)
  assert.doesNotMatch(JSON.stringify(pattern),/private|24\.89|67\.05/i)
  assert.equal(pickupPattern({...paid,status:'cancelled'}),undefined)
  assert.equal(pickupPattern({...paid,fare:{}}),undefined)
  assert.deepEqual(pastDemand([{pattern},{pattern:scheduled},{}])[0].counts,[1,0,0,1])
  assert.equal(pickupPattern({...paid,plan:{pickup:{name:'Private'}}}).area,'Other areas')
})
