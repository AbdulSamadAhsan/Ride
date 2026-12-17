import test from 'node:test'
import assert from 'node:assert/strict'
import { pickupArrival, arrivalState, sharingLead } from '../shared/arrival.mjs'

const now = Date.UTC(2026, 10, 4, 16)
const pickup = {lat:37.775, lon:-122.413}
const plan = {pickup, when:null}
const position = {lat:37.8, lon:-122.4, accuracy:15}

test('pickup ETA follows the latest position and contains only an estimate and timestamp', () => {
  const first = pickupArrival(plan,position,now)
  const closer = pickupArrival(plan,{...position,lat:37.777},now+20_000)
  assert.deepEqual(Object.keys(first).sort(),['at','updatedAt'])
  assert.equal(first.updatedAt,now)
  assert.ok(closer.at < first.at)
  assert.equal(closer.updatedAt,now+20_000)
  assert.deepEqual(pickupArrival(plan,{...pickup,accuracy:3},now),{at:now+60_000,updatedAt:now})
})

test('invalid fixes, estimates and implausible travel are rejected', () => {
  for (const invalid of [null, {}, {lat:91}, {lon:-181}, {lat:'37.77'}, {lon:NaN}, {accuracy:undefined}, {accuracy:-1}, {accuracy:251}, {accuracy:Infinity}, {lat:0,lon:0}, {minutes:5}]) {
    const update = !invalid || !Object.keys(invalid).length ? invalid : {...position,...invalid}
    assert.equal(pickupArrival(plan,update,now),undefined)
  }
  for (const minutes of [0,-1,1.5,181,Infinity,'5',null]) {
    assert.equal(pickupArrival(plan,{minutes},now),undefined)
  }
})

test('scheduled rides wait for the pickup window and never suggest an early departure', () => {
  const schedule = {...plan,when:now+sharingLead}
  for (const update of [position,{minutes:5}]) {
    assert.equal(pickupArrival(schedule,update,now-1),undefined)
    assert.equal(pickupArrival(schedule,update,now).at,schedule.when)
    assert.ok(pickupArrival(schedule,update,schedule.when).at > schedule.when)
  }
})

test('rider distinguishes live, paused, manual and elapsed estimates without automatic arrival', () => {
  const live = pickupArrival(plan,position,now)
  assert.equal(arrivalState(undefined,now),'waiting')
  assert.equal(arrivalState(live,now+20_000),'live')
  assert.equal(arrivalState(live,now+66_000),'stale')
  assert.equal(arrivalState(live,now-60_000),'stale')
  const manual = pickupArrival(plan,{minutes:5},now)
  assert.deepEqual(manual,{at:now+300_000,updatedAt:now,manual:true})
  assert.equal(arrivalState(manual,now+120_000),'manual')
  assert.equal(arrivalState(manual,now+300_000),'elapsed')
})
