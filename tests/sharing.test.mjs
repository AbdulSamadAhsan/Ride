import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { makeDispatch } from './dispatch-fixture.mjs'

const secret = () => randomBytes(32).toString('hex')
const hour = 3_600_000
const plan = {
  pickup:{name:'Park',address:'First St',lat:31.76,lon:74.41},
  stops:[{name:'Market',address:'Second St',lat:31.78,lon:74.43}],
  dropoff:{name:'Pier',address:'Third St',lat:31.81,lon:74.42},
  when:null,vehicle:0,riders:1,
}
const driver = {name:'Alex',vehicle:0,car:'Blue car',plate:'EXAMPLE'}
const point = {lat:31.77482,lon:74.41214,accuracy:19}

// Independent snapshots model the compare-and-swap used by the private queue.
async function fixture(scheduled=false) {
  const token = secret(), historyToken = secret(), auth = {key:secret(),token:secret()}
  let now = Date.UTC(2026,11,10,12), version = 0, rides = [], beforeWrite
  const post = makeDispatch({
    keyHash:createHash('sha256').update(auth.key).digest('hex'),now:()=>now,
    read:async()=>({rides:structuredClone(rides),version}),
    write:async(next,expected)=>{
      // Run a competing operation after the first snapshot has been read.
      if (beforeWrite) {
        const concurrent = beforeWrite
        beforeWrite = undefined
        await concurrent()
      }
      if (expected !== version) return false
      version++
      rides = structuredClone(next)
      return true
    },
  })
  async function send(body,expected=200) {
    const response = await post(new Request('https://dispatch.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const result = await response.json()
    assert.equal(response.headers.get('cache-control'),'no-store')
    if (expected === 'denied') assert.ok(response.status >= 400 && response.status < 500,body.action)
    else assert.equal(response.status,expected,body.action+' '+(result.error ?? ''))
    if (!response.ok) assert.deepEqual(Object.keys(result),['error'])
    return result
  }
  const {ride:{id}} = await send({action:'create',token,historyToken,requirePin:true,
    plan:scheduled ? {...plan,when:now+24*hour} : plan,
    riderName:'Private rider',pickupNote:'Private note',promoCode:'ROAM10',
  })
  const share = (op,version,fields={},expected)=>send({action:'shareTrip',token,id,op,version,...fields},expected)
  const follow = async(code,expected)=>{
    const result = await send({action:'followTrip',token:code},expected)
    if (!expected) assert.deepEqual(Object.keys(result),['trip'])
    return result.trip
  }
  const status = async()=>(await send({action:'status',token})).ride
  const drive = (action,fields={})=>send({action,...auth,id,driver,...fields})
  // Simulate a stored request that already had a link before the rollout.
  async function legacySearch() {
    const [search] = structuredClone(rides)
    delete search.searchStartedAt
    search.expiresAt=search.createdAt+180_000
    await drive('accept')
    const {shareVersion,tripShare:{code}} = await share('start',0)
    await share('position',shareVersion,point)
    rides = [{...search,shareVersion,tripShare:rides[0].tripShare}]
    return code
  }
  return {id,token,historyToken,auth,send,share,follow,status,drive,legacySearch,now:()=>now,
    advance:ms=>{now+=ms},writes:()=>version,stored:()=>JSON.stringify(rides),
    interruptWrite:fn=>{beforeWrite=fn}}
}

test('searching cannot create a link or publish GPS, even with a previously issued link',async()=>{
  const f = await fixture()
  const writes = f.writes()
  await f.share('start',0,{},409)
  await f.share('position',0,point,409)
  assert.equal(f.writes(),writes)
  assert.equal((await f.status()).tripShare,undefined)
  const code = await f.legacySearch()
  await f.follow(code,404)
  await f.share('position',1,point,409)
  assert.equal((await f.status()).tripShare,undefined)
  const offer = await f.drive('list',{vehicle:0})
  assert.equal(offer.rides[0].tripShare,undefined)
  assert.ok(!JSON.stringify(offer).includes(code))
  await f.drive('accept')
  assert.equal((await f.status()).tripShare.code,code)
  assert.equal((await f.follow(code)).position,undefined)
  await f.share('position',1,point)
  assert.deepEqual((await f.follow(code)).position,{...point,at:f.now()})
})

test('a legacy search link can be revoked before acceptance',async()=>{
  const f = await fixture()
  const code = await f.legacySearch()
  const {shareVersion} = await f.status()
  assert.deepEqual(await f.share('stop',shareVersion),{shareVersion:2})
  await f.drive('accept')
  await f.follow(code,404)
  assert.equal((await f.status()).tripShare,undefined)
})

test('cancellation and expiry clear legacy links during search',async()=>{
  for (const end of ['cancel','expire']) {
    const f = await fixture()
    const code = await f.legacySearch()
    if (end === 'cancel') await f.send({action:end,token:f.token})
    else f.advance(180_000)
    await f.follow(code,404)
    const ride = await f.status()
    assert.equal(ride.status,end === 'cancel' ? 'cancelled' : 'expired')
    assert.equal(ride.shareVersion,undefined)
    assert.equal(ride.tripShare,undefined)
    await f.share('position',1,point,409)
  }
})

test('a rider can start sharing at pickup and create a fresh link while riding',async()=>{
  const f = await fixture()
  await f.drive('accept')
  await f.drive('arrive')
  const {tripShare:{code}} = await f.share('start',0)
  assert.equal((await f.follow(code)).status,'arrived')
  await f.share('position',1,point)
  await f.share('stop',1)
  await f.drive('start',{pin:(await f.status()).startPin})
  const {tripShare:next} = await f.share('start',2)
  await f.follow(code,404)
  assert.equal((await f.follow(next.code)).status,'riding')
  assert.equal((await f.follow(next.code)).position,undefined)
})

test('a contact follows the same link from acceptance to the final stop without access to private ride fields',async()=>{
  const f = await fixture()
  await f.drive('accept')
  const {shareVersion,tripShare} = await f.share('start',0)
  const {code} = tripShare
  assert.equal(shareVersion,1)
  assert.match(code,/^[a-f0-9]{64}$/)
  assert.deepEqual((await f.status()).tripShare,tripShare)
  assert.equal(f.stored().includes(code),false)
  const writes = f.writes()
  const check = async(status,fields={})=>{
    const trip = await f.follow(code)
    assert.ok(trip.expiresAt > f.now())
    assert.deepEqual(trip,{status,plan,now:f.now(),expiresAt:trip.expiresAt,...fields})
  }
  await check('accepted',{driver})
  assert.equal(f.writes(),writes)
  await f.send({action:'contactRider',token:f.token,id:f.id,phone:'+14155550123'})
  await f.drive('messageDriver',{text:'Private chat',messageId:secret()})
  const {startPin} = await f.status()
  assert.match(startPin,/^\d{4}$/)
  f.advance(181_000) // A successful acceptance extends the original search window.
  await check('accepted',{driver})
  await f.drive('arrive')
  await check('arrived',{driver})
  await f.drive('start',{pin:startPin})
  await check('riding',{driver})
  await f.drive('stopReached',{stopNumber:1})
  await f.share('position',1,point)
  const {otp} = await f.send({action:'endOtp',id:f.id,token:f.token})
  assert.match(otp,/^\d{6}$/)
  // The link can neither request an OTP nor reveal one in the live view.
  await f.send({action:'endOtp',id:f.id,token:code},'denied')
  // Rejecting a premature finish must leave the trusted contact connected.
  await f.send({action:'finish',id:f.id,...f.auth},400)
  await check('riding',{driver,reachedStops:1,position:{...point,at:f.now()}})
  const {ride} = await f.drive('list',{vehicle:0})
  assert.doesNotMatch(JSON.stringify(ride),/tripShare|shareVersion|31\.77482|otp|endChallenge/i)
  assert.ok(!JSON.stringify(ride).includes(code))
  await f.drive('finish',{otp})
  await f.follow(code,404)
  await f.share('start',1,{},'denied')
  for (const body of [{action:'driverHistory',...f.auth},{action:'riderHistory',token:f.historyToken}]) {
    const {rides} = await f.send(body)
    assert.equal(rides[0].status,'completed')
    assert.doesNotMatch(JSON.stringify(rides),/tripShare|31\.77482|otp|endChallenge/i)
  }
  assert.ok(!f.stored().includes(String(point.lat)))
})

test('only the rider session matching the trip can start, update or revoke sharing',async()=>{
  const f = await fixture()
  await f.drive('accept')
  const {tripShare:{code}} = await f.share('start',0)
  for (const token of [f.token,f.historyToken,f.auth.token,secret()]) await f.follow(token,404)
  for (const fields of [{token:code},f.auth,{token:f.historyToken},{id:secret()},{id:undefined}]) {
    await f.share('stop',1,fields,'denied')
    await f.share('position',1,{...point,...fields},'denied')
  }
  for (const action of ['status','cancel','messageRider','contactRider']) {
    await f.send({action,token:code,id:f.id,phone:'+14155550123',text:'Message',messageId:secret()},'denied')
  }
  assert.equal((await f.follow(code)).status,'accepted')
  assert.equal((await f.follow(code)).position,undefined)
  await f.share('stop',1)
  await f.share('start',2,{token:code},'denied')
  await f.share('start',2,{token:f.historyToken},'denied')
})

test('GPS requires active sharing, valid coordinates, a server timestamp and a fresh fix',async()=>{
  const f = await fixture()
  await f.drive('accept')
  await f.share('position',0,point,'denied')
  const {tripShare:{code}} = await f.share('start',0)
  for (const fields of [{lat:91},{lon:-181},{lon:null},{lat:'37'},{accuracy:0},{accuracy:-1},{accuracy:1001},{accuracy:undefined}]) {
    await f.share('position',1,{...point,...fields},'denied')
  }
  assert.equal((await f.follow(code)).position,undefined)
  const update = await f.share('position',1,{...point,at:f.now()+hour})
  assert.equal(update.shareVersion,1)
  assert.equal(update.tripShare.positionAt,f.now())
  assert.deepEqual((await f.follow(code)).position,{...point,at:f.now()})
  f.advance(9999)
  await f.share('position',1,point,429)
  f.advance(1)
  const second = {...point,lat:31.78192}
  await f.share('position',1,second)
  assert.ok(!f.stored().includes(String(point.lat)))
  f.advance(59_999)
  assert.deepEqual((await f.follow(code)).position,{...second,at:f.now()-59_999})
  f.advance(1)
  assert.equal((await f.follow(code)).position,undefined)
})

test('a stale tab or concurrent location update cannot revive a revoked link or update a replacement',async()=>{
  const f = await fixture()
  await f.drive('accept')
  const {tripShare:{code}} = await f.share('start',0)
  f.interruptWrite(()=>f.share('position',1,point))
  const stopped = await f.share('stop',1)
  assert.deepEqual(stopped,{shareVersion:2})
  await f.follow(code,404)
  assert.ok(!f.stored().includes(String(point.lat)))
  await f.share('start',0,{},'denied')
  const {tripShare:next} = await f.share('start',2)
  assert.notEqual(next.code,code)
  await f.share('position',1,point,'denied')
  await f.share('stop',1,{},'denied')
  await f.follow(code,404)
  assert.equal((await f.follow(next.code)).position,undefined)
})

test('an in-flight GPS update is discarded if a new audience replaces the original before commit',async()=>{
  const f = await fixture()
  await f.drive('accept')
  const {tripShare:{code}} = await f.share('start',0)
  f.interruptWrite(async()=>{
    await f.share('stop',1)
    await f.share('start',2)
  })
  await f.share('position',1,point,409)
  await f.follow(code,404)
  const {tripShare,shareVersion} = await f.status()
  assert.equal(shareVersion,3)
  assert.equal((await f.follow(tripShare.code)).position,undefined)
  assert.ok(!f.stored().includes(String(point.lat)))
})

test('cancellation and ride expiry end access immediately after acceptance',async()=>{
  for (const end of ['cancel','cancelDriver','expire']) {
    const f = await fixture()
    await f.drive('accept')
    const {tripShare:{code}} = await f.share('start',0)
    if (end === 'expire') f.advance(6*hour)
    else if (end === 'cancel') await f.send({action:end,token:f.token})
    else await f.drive(end)
    await f.follow(code,404)
    assert.equal((await f.status()).tripShare,undefined)
    await f.share('position',1,point,'denied')
  }
})

test('a scheduled ride can outlive its 12-hour link and requires a fresh share',async()=>{
  const f = await fixture(true)
  await f.drive('accept')
  const {tripShare:{code,expiresAt}} = await f.share('start',0)
  assert.equal(expiresAt,f.now()+12*hour)
  f.advance(12*hour-1)
  assert.equal((await f.follow(code)).status,'accepted')
  f.advance(1)
  await f.follow(code,404)
  const ride = await f.status()
  assert.equal(ride.status,'accepted')
  assert.equal(ride.tripShare,undefined)
  assert.equal(ride.shareVersion,2)
  await f.share('position',1,point,'denied')
  const {tripShare:next} = await f.share('start',2)
  assert.notEqual(next.code,code)
  await f.follow(code,404)
  assert.equal((await f.follow(next.code)).status,'accepted')
})
