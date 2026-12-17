import assert from 'node:assert/strict'
import { test } from 'node:test'
import { displayRating } from '../src/dispatch.js'

test('unrated profiles display five stars without adding a review', () => {
  assert.deepEqual(displayRating(), {average:5, count:0})
  assert.deepEqual(displayRating({average:0, count:0}), {average:5, count:0})
})

test('the first real review replaces the starting score and later averages stay unchanged', () => {
  for (const score of [{average:1, count:1}, {average:5, count:1}, {average:3.7, count:9}]) {
    assert.deepEqual(displayRating(score), {...score})
  }
})
