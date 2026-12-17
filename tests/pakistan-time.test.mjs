import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pickupFields, pickupTimestamp } from '../shared/pakistan-time.mjs'

test('the pickup date rolls over at 19:00 UTC and converts back to the correct instant',()=>{
  const boundary = Date.UTC(2025,11,31,19)
  assert.equal(pickupFields(boundary - 1),'2025-12-31T23:59')
  assert.equal(pickupFields(boundary),'2026-01-01T00:00')
  assert.equal(pickupTimestamp('2026-01-01','00:00'),boundary)
  assert.equal(pickupTimestamp('2026-08-14','07:15'),Date.UTC(2026,7,14,2,15))
})

test('pickups reject invalid times and dates instead of shifting the date',()=>{
  for (const [date,time] of [['2026-02-29','08:00'],['2026-04-01','24:00'],['','12:30'],['2026-08-14','']]) {
    assert.ok(Number.isNaN(pickupTimestamp(date,time)))
  }
})
