import test from 'node:test'
import assert from 'node:assert/strict'
import { OfferAlerts } from '../src/offerAlerts.js'

const offer = id=>({id,expiresAt:200,status:'searching'})

test('an expired personal deadline cannot ring while the rider is still searching',()=>{
  const alerts=new OfferAlerts()
  assert.equal(alerts.shouldRing(true,[{...offer('a'),acceptBy:120}],false,120),false)
  assert.equal(alerts.shouldRing(true,[{...offer('a'),acceptBy:150,alertUntil:119}],false,120),false)
  assert.equal(alerts.shouldRing(true,[{...offer('a'),acceptBy:150,matchRound:1}],false,121),true)
})

test('the first offers and each new batch ring once across refresh, rejection and category changes',()=>{
  const alerts = new OfferAlerts()
  const check = (...ids)=>alerts.shouldRing(true,ids.map(offer),false,100)
  assert.equal(check('a','b'),true)
  assert.equal(check('b','a'),false)
  assert.equal(check('a'),false)
  assert.equal(check(),false)
  assert.equal(check('c','d','c'),true)
  assert.equal(check('a','b'),false)
  assert.equal(check('c','d'),false)
  assert.equal(check('c','e'),true)
})

test('muted or busy drivers never hear a backlog, and closed or expired offers are silent',()=>{
  const alerts = new OfferAlerts()
  assert.equal(alerts.shouldRing(true,[offer('a')],true,100),false)
  assert.equal(alerts.shouldRing(true,[offer('a')],false,101),false)
  assert.equal(alerts.shouldRing(true,[{...offer('b'),status:'accepted'}],false,102),false)
  assert.equal(alerts.shouldRing(true,[offer('c')],false,200),false)
  assert.equal(alerts.shouldRing(false,[offer('d')],false,100),false)
  assert.equal(alerts.shouldRing(true,[offer('d')],false,100),true)
})

test('a returned booking rings once each round, even between polls, and late responses stay silent',()=>{
  const alerts=new OfferAlerts()
  const first=offer('a')
  const second={...first,matchRound:1,expiresAt:250}
  const third={...first,matchRound:2,expiresAt:300}
  const check=(...offers)=>alerts.shouldRing(true,offers,false,100)
  assert.equal(check(first),true)
  assert.equal(check(second),true)
  assert.equal(check(first),false)
  assert.equal(check(second),false)
  assert.equal(check(),false)
  assert.equal(check(third,third),true)
  assert.equal(check(first,second,third),false)
  const fourth={...third,matchRound:3}
  assert.equal(alerts.shouldRing(true,[fourth],true,100),false)
  assert.equal(check(fourth),false)
  assert.equal(alerts.shouldRing(true,[{...fourth,matchRound:4}],false,300),false)
})

test('a renewed offer rings once per driver timer, separately from reassignments and muted offers',()=>{
  const alerts = new OfferAlerts()
  const check = (matchRound,offerRound,quiet=false) =>
    alerts.shouldRing(true,[{...offer('a'),matchRound,offerRound,acceptBy:150+offerRound}],quiet,100)
  assert.equal(check(0,0),true)
  assert.equal(check(0,0),false)
  // A poll can deliver a renewal before the old client-side timer fires.
  assert.equal(check(0,1),true)
  assert.equal(check(0,1),false)
  assert.equal(check(0,0),false)
  assert.equal(check(0,2,true),false)
  assert.equal(check(0,2),false)
  assert.equal(check(0,3),true)
  assert.equal(check(1,0),true)
  assert.equal(check(0,4),false)
  assert.equal(check(1,0),false)
  assert.equal(check(1,1),true)
  assert.equal(check(1,1),false)
})

test('reload retains only the IDs and deadlines in this tab and going offline clears them',t=>{
  const original = Object.getOwnPropertyDescriptor(globalThis,'sessionStorage')
  const saved = new Map()
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
    getItem:key=>saved.get(key), setItem:(key,value)=>saved.set(key,value), removeItem:key=>saved.delete(key),
  }})
  t.after(()=>{
    if (original) Object.defineProperty(globalThis,'sessionStorage',original)
    else delete globalThis.sessionStorage
  })
  const current = [{...offer('one'),riderName:'private'}]
  assert.equal(new OfferAlerts().shouldRing(true,current,false,100),true)
  assert.deepEqual([...saved.values()],['[["one",200]]'])
  assert.equal(new OfferAlerts().shouldRing(true,current,false,110),false)
  const rematch=[{...current[0],matchRound:1}]
  assert.equal(new OfferAlerts().shouldRing(true,rematch,false,111),true)
  assert.deepEqual([...saved.values()],['[["one",200,1]]'])
  assert.equal(new OfferAlerts().shouldRing(true,current,false,112),false)
  assert.equal(new OfferAlerts().shouldRing(true,rematch,false,113),false)
  const renewed=[{...rematch[0],offerRound:1,acceptBy:210}]
  assert.equal(new OfferAlerts().shouldRing(true,renewed,false,114),true)
  assert.equal(new OfferAlerts().shouldRing(true,renewed,false,115),false)
  assert.equal(new OfferAlerts().shouldRing(true,rematch,false,116),false)
  assert.doesNotMatch([...saved.values()].join(''),/private/)
  assert.equal(new OfferAlerts().shouldRing(false,current,false,120),false)
  assert.equal(saved.size,0)
  assert.equal(new OfferAlerts().shouldRing(true,current,false,130),true)
  assert.equal(new OfferAlerts().shouldRing(true,current,false,200),false)
  assert.equal(saved.size,0)
})
