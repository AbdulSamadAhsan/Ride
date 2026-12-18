import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { displayRating } from '../src/dispatch.js'
import {mergeReceipt,reviewFields} from '../src/receipt-updates.mjs'

test('payment and review responses preserve both changes when delivered out of order',()=>{
  for(const driver of [true,false]) {
    const field=driver?'riderRating':'rating'
    const score=driver?'riderScore':'driverScore'
    const stale={id:'a'.repeat(24),status:'completed',fare:{totalCents:69000},[field]:2}
    const paid={...stale,fare:{...stale.fare,paidAt:123456,method:'cash'},cashTopUp:{status:'pending'}}
    const saved={[field]:4,[score]:{count:1,average:4}}
    const patch=reviewFields({...stale,...saved},driver)
    assert.deepEqual(patch,{id:stale.id,...saved})
    assert.deepEqual(mergeReceipt(paid,patch,'review'),{...paid,...saved})
    const reviewed=mergeReceipt(stale,patch,'review')
    assert.deepEqual(mergeReceipt(reviewed,paid),{...paid,...saved})
    assert.equal(mergeReceipt(paid,stale),paid)
    assert.equal(mergeReceipt(paid,{...patch,id:'other'},'review'),paid)
    assert.equal(mergeReceipt(undefined,patch,'review'),undefined)
  }
})

test('unrated profiles display five stars without adding a review', () => {
  assert.deepEqual(displayRating(), {average:5, count:0})
  assert.deepEqual(displayRating({average:0, count:0}), {average:5, count:0})
})

test('the first real review replaces the starting score and later averages stay unchanged', () => {
  for (const score of [{average:1, count:1}, {average:5, count:1}, {average:3.7, count:9}]) {
    assert.deepEqual(displayRating(score), {...score})
  }
})

test('both receipts distinguish the current personal and counterpart averages from the stars given on one trip',async()=>{
  const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true},logLevel:'silent'})
  try {
    const {ReceiptDialog}=await server.ssrLoadModule('/src/Receipts.jsx')
    const {RideRating}=await server.ssrLoadModule('/src/Rating.jsx')
    const ride={id:'a'.repeat(24),status:'completed',expiresAt:Date.UTC(2026,11,17),
      plan:{pickup:{name:'F-7'},dropoff:{name:'F-8'},vehicle:0,riders:1},
      guest:{name:'Guest'},driver:{name:'Ali',plate:'TEST-123'},riderName:'Ahmed',
      fare:{totalCents:30000,method:'cash',paidAt:Date.UTC(2026,11,17)},
      riderScore:{average:5,count:1},driverScore:{average:5,count:1}}
    const rider={average:3.5,count:2},driver={average:4.7,count:3}
    for(const driving of [false,true]) {
      const refreshed=renderToStaticMarkup(createElement(RideRating,{
        driver:driving?{}:undefined,ride:{[driving?'riderRating':'rating']:2},scores:{submittedRating:4},
      }))
      assert.match(refreshed,/4 out of 5/)
      assert.doesNotMatch(refreshed,/2 out of 5/)
      const receipt=review=>renderToStaticMarkup(createElement(ReceiptDialog,{
        ride:{...ride,...review},driver:driving?{}:undefined,
        historyScores:driving?{own:driver,other:rider}:{own:rider,other:driver},
      }))
      const unrated=receipt()
      assert.match(unrated,driving?/Rate your rider/:/Rate your driver/)
      assert.match(unrated,/Tap a star to save your rating/)
      for(let n=1;n<=5;n++)assert.ok(unrated.includes('aria-label="'+n+(n===1?' star':' stars')+'"'))
      assert.doesNotMatch(unrated,/Save rating|Edit rating/)
      const html=receipt(driving?{riderRating:2}:{rating:4})
      assert.match(html,/Edit rating/)
      assert.doesNotMatch(html,/Save rating|Choose a star rating/)
      assert.match(html,driving?/Your driver rating.*driver rating 4.7/:/Your rider rating.*rider rating 3.5/)
      assert.match(html,/rider rating 3.5 out of 5, 2 ratings/)
      assert.match(html,/driver rating 4.7 out of 5, 3 ratings/)
      assert.match(html,driving?/You rated your rider.*2 out of 5/:/You rated your driver.*4 out of 5/)
      assert.doesNotMatch(html,/rating 5 out of 5/)
    }
  } finally { await server.close() }
})
