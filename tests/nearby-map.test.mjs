import assert from 'node:assert/strict'
import test from 'node:test'
import {freshMarkers,markerGroups,nearbyQuery} from '../src/nearby.mjs'

test('a nearby lookup sends only route and matching fields, using the stored ride during search',()=>{
  const pickup={name:'Mazar-e-Quaid',lat:24.875,lon:67.041}
  const dropoff={name:'Terminal',lat:24.9,lon:67.16,kind:'airport',address:'Karachi'}
  const plan={pickup:{...pickup,note:'private'},dropoff,stops:[{...pickup,tag:'Home'}],
    when:12345,riders:2,vehicle:3,wallet:900,pin:'private'}
  const body=JSON.parse(JSON.stringify(nearbyQuery(plan,true)))
  assert.deepEqual(body,{pickup,dropoff,stops:[pickup],riders:2,vehicle:3,womenOnly:true})
  assert.deepEqual(nearbyQuery(plan,false,'ride-id'),{searchingId:'ride-id'})
  assert.equal(nearbyQuery({riders:1}),undefined)
})

test('marker lifetime uses server time and elapsed request time even on a phone with an incorrect clock',()=>{
  const drivers=[{expiresAt:15001},{expiresAt:18000},{expiresAt:19000}]
  const response={drivers,now:15000}
  assert.deepEqual(freshMarkers(response,1),drivers.slice(1))
  assert.deepEqual(freshMarkers(response,3000),drivers.slice(2))
  assert.deepEqual(freshMarkers(response,4000),[])
})

test('overlapping drivers cluster across ride types and remain separate from the pickup pin',()=>{
  const drivers=[{x:15,y:16,vehicle:0},{x:15,y:16,vehicle:1},{x:135,y:200,vehicle:4}]
  const groups=markerGroups(drivers,p=>[p.x,p.y],[[15,16]])
  assert.equal(groups.length,2)
  assert.equal(groups[0].count,2)
  assert.ok(Math.abs(groups[0].y-16)>=32)
  assert.deepEqual(groups[1],{x:135,y:200,vehicle:4,count:1})
})
