import test from 'node:test'
import assert from 'node:assert/strict'
import {pickupEstimate} from '../shared/bus-tracking.mjs'

const minute=60000
const departsAt=Date.UTC(2026,11,18,3)
const stops=[
  {minutes:0,lat:24.87,lon:67.03},
  {minutes:12,lat:24.9,lon:67.07},
  {minutes:30,lat:24.87,lon:67.031},
  {minutes:55,lat:24.95,lon:67.11},
]
const trip={departsAt,stops,status:'scheduled',stopIndex:0}
const time=minutes=>departsAt+minutes*minute
const run={...trip,status:'boarding',stopReportedAt:time(4)}
const near=(i,m)=>({...stops[i],at:time(m)})

test('early approach to the origin cannot bring later pickups forward',()=>{
  assert.deepEqual(pickupEstimate(trip,0,near(0,-10)),{source:'gps',updatedAt:time(-10),at:time(-9)})
  assert.equal(pickupEstimate(trip,2,near(0,-10)).at,time(30))
  assert.equal(pickupEstimate(trip,2,near(0,4)).at,time(35))
})

test('a loop close to a later pickup still goes through the next scheduled stop',()=>{
  const here=near(2,7)
  const next=pickupEstimate(run,1,here)
  const later=pickupEstimate(run,2,here)
  assert.ok(next.at>time(8))
  assert.equal(later.at,next.at+18*minute)
  assert.equal(later.source,'gps')
  assert.equal(later.updatedAt,here.at)
  assert.equal(pickupEstimate(run,1,near(1,9)).at,time(10))
})

test('the marked stop overrides GPS and reported delays apply when a fix is absent',()=>{
  assert.deepEqual(pickupEstimate(run,0,near(1,6)),{source:'arrived',at:time(4)})
  assert.deepEqual(pickupEstimate(run,2),{source:'progress',at:time(34),updatedAt:time(4)})
  assert.deepEqual(pickupEstimate(trip,2),{source:'schedule',at:time(30)})
  assert.equal(pickupEstimate({...run,stopReportedAt:time(-5)},1,near(1,-5)).at,time(1))
  assert.equal(pickupEstimate({...run,stopIndex:1,stopReportedAt:time(19)},2).at,time(37))
})

test('partial pins, legacy schedules and distant fixes fall back without skipping mandatory stops',()=>{
  const partial={...trip,stops:[{minutes:0},{minutes:12},...stops.slice(2)]}
  assert.equal(pickupEstimate(partial,1,near(0,-20)).source,'schedule')
  assert.equal(pickupEstimate(partial,2,near(2,-20)).at,time(30))
  assert.equal(pickupEstimate({...partial,status:'boarding'},1).source,'schedule')
  assert.equal(pickupEstimate(run,1,{lat:33.69,lon:73.04,at:time(2)}).source,'progress')
})
