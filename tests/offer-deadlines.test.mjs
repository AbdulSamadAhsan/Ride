import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { makeDispatch } from '../api/dispatch.mjs'
import { defaultCatalog } from '../shared/catalog.mjs'

const token = () => randomBytes(32).toString('hex')
const plan = {
  pickup: {name:'Gulberg', lat:31.5184, lon:74.3432},
  dropoff: {name:'Model Town', lat:31.4851, lon:74.3056},
  riders:1, vehicle:0, when:null,
}

async function setup(rules,categoryTimers) {
  let time = Date.UTC(2026, 1, 1), rides = [], version = 0
  let catalog = (rules || categoryTimers) && {...defaultCatalog,rules}
  if (categoryTimers) catalog.categories = catalog.categories.map(c =>
    c.id===plan.vehicle ? {...c,...categoryTimers} : c)
  const owners = new Map(), sessions = new Map()
  const post = makeDispatch({
    accounts: {authorize:async (_, body) => sessions.get(body.key)},
    sourceSalt:token(), now:() => time,
    read:async () => ({rides:structuredClone(rides), version, catalog}),
    write:async (next, expected) => {
      if (version !== expected) return false
      rides = structuredClone(next)
      version++
      return true
    },
  })
  async function send(body, expected = 200) {
    const response = await post(new Request('https://dispatch.invalid/api/dispatch', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    }))
    const text = await response.text()
    for (const owner of owners.values()) assert.ok(!text.includes(owner), 'Exposed a private driver ID')
    const data = JSON.parse(text)
    if (Array.isArray(expected)) assert.ok(expected.includes(response.status), body.action + ' ' + response.status)
    else assert.equal(response.status, expected, body.action + ' ' + (data.error ?? ''))
    return data
  }
  const rider = token()
  const {ride} = await send({action:'create', token:rider, plan})
  // Each login gets fresh credentials but sessions for one driver share an owner.
  function login(name, vehicle = 0) {
    if (!owners.has(name)) owners.set(name, token())
    const auth = {key:token(), token:token()}
    const driver = {name, car:'Sedan', plate:'TEST-' + name, vehicle}
    sessions.set(auth.key, {owner:owners.get(name), driver})
    return (action, params = {}, expected) =>
      send({action, id:ride.id, ...auth, driver, vehicle, ...params}, expected)
  }
  return {
    login, ride, now:() => time, advance:ms => {time += ms}, version:() => version,
    status:async () => (await send({action:'status', token:rider})).ride,
    cancel:async () => (await send({action:'cancel', token:rider})).ride,
    setRules:next => {
      catalog = {...(catalog??defaultCatalog),revision:(catalog?.revision??0)+1,rules:next}
      version++
    },
    clearCategoryTimers:() => {
      catalog = {...catalog,revision:catalog.revision+1,categories:defaultCatalog.categories}
      version++
    },
    bookAnother:async () => (await send({action:'create', token:token(), plan, catalogRevision:catalog?.revision})).ride,
  }
}

async function checkSearch(f) {
  const ride = await f.status()
  assert.equal(ride.id, f.ride.id)
  assert.equal(ride.status, 'searching')
  assert.equal(ride.createdAt, f.ride.createdAt)
  assert.equal(ride.searchStartedAt, f.ride.createdAt)
  assert.equal(ride.expiresAt, undefined)
  assert.equal(ride.quoteCents, f.ride.quoteCents)
  assert.deepEqual(ride.plan, f.ride.plan)
  assert.equal(ride.matchRound ?? 0, 0)
  assert.doesNotMatch(JSON.stringify(ride), /"(?:offerRound|offerRounds|offerDeadlines|acceptBy|cancellation)":/)
}

function checkOffer(offer, id, acceptBy, offerRound = 0, matchRound = 0) {
  assert.equal(offer.id, id)
  assert.equal(offer.acceptBy, acceptBy)
  assert.equal(offer.offerRound ?? 0, offerRound)
  assert.equal(offer.matchRound ?? 0, matchRound)
}

test('30 seconds from first offer per driver, shared across tabs and logins', async () => {
  const f = await setup()
  const a = f.login('A'), b = f.login('B')
  f.advance(12_000)
  const [first] = (await a('list')).rides
  checkOffer(first, f.ride.id, f.now() + 30_000)
  const version = f.version()
  f.advance(14_000)
  const otherTab = f.login('A')
  assert.equal((await otherTab('list')).rides[0].acceptBy, first.acceptBy)
  assert.equal((await a('list')).rides[0].acceptBy, first.acceptBy)
  assert.equal(f.version(), version, 'Polling must not rewrite an existing deadline')
  const next = await b('list')
  assert.equal(next.rides[0].acceptBy, f.now() + 30_000)
  assert.ok(!JSON.stringify(next).includes(String(first.acceptBy)))
  await checkSearch(f)

  f.advance(16_000)
  assert.equal(f.now(), first.acceptBy)
  await a('accept', {acceptBy:f.now()+30_000, now:first.createdAt, offerRound:0}, 409)
  await a('reject', {offerRound:0}, 409)
  const saved = f.version()
  const [renewed] = (await otherTab('list')).rides
  checkOffer(renewed, first.id, f.now()+30_000, 1)
  assert.deepEqual((await a('list')).rides, [renewed])
  assert.deepEqual((await b('list')).rides, next.rides, 'A renewal must not reset another driver’s clock')
  for (const action of ['accept','reject']) {
    for (const params of [{}, {offerRound:0}, {offerRound:2}, {offerRound:'1'}]) {
      await a(action, params, 409)
    }
  }
  assert.equal(f.version(), saved)
  await checkSearch(f)
  f.advance(13_999)
  const accepted = (await b('accept', {offerRound:0})).ride
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.acceptBy, undefined)
  f.advance(60_000)
  assert.deepEqual((await b('accept')).ride, accepted, 'An assigned ride stays assigned past the deadline')
  assert.deepEqual((await a('list')).rides, [])
  await a('accept', {offerRound:1}, 409)
})

test('driver deadlines stay with the booked rules across fleet edits, renewals and rematching', async () => {
  const f = await setup({driverOfferSeconds:10})
  const a = f.login('A'), b = f.login('B')
  const [original] = (await a('list')).rides
  checkOffer(original, f.ride.id, f.now()+10_000)
  f.advance(5_000)
  f.setRules({driverOfferSeconds:600})
  const second = await f.bookAnother()
  const both = (await a('list')).rides
  checkOffer(both.find(r=>r.id===original.id), original.id, original.acceptBy)
  checkOffer(both.find(r=>r.id===second.id), second.id, f.now()+600_000)
  f.advance(5_000)
  await a('accept', {offerRound:0,driverOfferSeconds:600}, 409)
  await a('reject', {offerRound:0}, 409)
  await b('accept', {}, 409)
  checkOffer((await a('list')).rides.find(r=>r.id===original.id), original.id, f.now()+10_000, 1)
  await a('accept', {offerRound:1})
  await a('cancelDriver')
  checkOffer((await b('list')).rides.find(r=>r.id===original.id), original.id, f.now()+10_000, 0, 1)
  f.advance(31_000)
  assert.equal((await a('accept', {id:second.id,offerRound:0})).ride.status, 'accepted')
})

test('requests without timer rules keep the original deadline even before the first driver poll', async () => {
  const f = await setup()
  f.setRules({driverOfferSeconds:90,riderCounterSeconds:15})
  f.advance(30_000)
  const a = f.login('A')
  await a('accept', {}, 409)
  checkOffer((await a('list')).rides[0], f.ride.id, f.now()+30_000)
  f.advance(30_000)
  checkOffer((await a('list')).rides[0], f.ride.id, f.now()+30_000, 1)
})

test('removing a category driver timer only affects later bookings, including renewal rounds', async () => {
  const fleet = {driverOfferSeconds:45,riderCounterSeconds:80}
  const f = await setup(fleet,{driverOfferSeconds:10})
  const driver = f.login('A')
  f.clearCategoryTimers()
  const later = await f.bookAnother()
  const first = (await driver('list')).rides
  checkOffer(first.find(r=>r.id===f.ride.id), f.ride.id, f.now()+10_000)
  checkOffer(first.find(r=>r.id===later.id), later.id, f.now()+45_000)
  f.advance(10_000)
  await driver('accept', {offerRound:0}, 409)
  const renewed = (await driver('list')).rides
  checkOffer(renewed.find(r=>r.id===f.ride.id), f.ride.id, f.now()+10_000, 1)
  checkOffer(renewed.find(r=>r.id===later.id), later.id, f.now()+35_000)
  assert.equal((await driver('accept', {offerRound:1})).ride.id, f.ride.id)
})

test('independent 30-second renewals keep the original booking beyond three minutes until one driver accepts', async () => {
  const f = await setup()
  const driver = f.login('A')
  for (let round=0; round<=8; round++) {
    const {rides} = await driver('list')
    assert.equal(rides.length, 1)
    checkOffer(rides[0], f.ride.id, f.now()+30_000, round)
    f.advance(29_999)
    const written = f.version()
    assert.deepEqual((await driver('list')).rides, rides)
    await checkSearch(f)
    assert.equal(f.version(), written)
    if (round<8) {
      f.advance(1)
      await driver('accept', {offerRound:round}, 409)
    }
  }
  const accepted = (await driver('accept', {offerRound:8})).ride
  assert.equal(accepted.id, f.ride.id)
  assert.equal(accepted.quoteCents, f.ride.quoteCents)
  assert.equal(accepted.status, 'accepted')
  assert.equal((await f.status()).driver.name, 'A')
})

test('rider-mode badges count available offers without exposing routes or starting deadlines', async () => {
  const f = await setup()
  const a = f.login('A'), b = f.login('B')
  async function badge(driver, expected) {
    const before = f.version()
    const result = await driver('list', {countOnly:true})
    assert.equal(result.offerCount, expected)
    assert.deepEqual(result.rides, [])
    assert.doesNotMatch(JSON.stringify(result), /"(?:acceptBy|offerRound|offerDeadlines|pickup|dropoff|plan)":/)
    assert.equal(f.version(), before)
  }
  await badge(a, 1)
  f.advance(40_000)
  await badge(a, 1)
  await a('accept', {}, 409)
  const list = await a('list')
  assert.equal(list.now, f.now())
  assert.equal(list.rides[0].acceptBy, f.now() + 30_000)
  f.advance(30_000)
  await badge(a, 1)
  await badge(b, 1)
  const before = f.version()
  assert.deepEqual((await a('list', {tripOnly:true})).rides, [])
  assert.equal(f.version(), before)
  f.advance(12_000)
  checkOffer((await a('list')).rides[0], f.ride.id, f.now()+18_000, 1)
  assert.equal(f.version(),before)
  await a('reject', {offerRound:1})
  f.advance(180_000)
  await badge(a, 0)
  await badge(b, 1)
  assert.deepEqual((await a('list')).rides, [])
  await checkSearch(f)
})

test('a new request has an independent deadline while another request is pending', async () => {
  const f = await setup()
  const a = f.login('A')
  const [first] = (await a('list')).rides
  f.advance(18_000)
  const second = await f.bookAnother()
  const both = (await a('list')).rides
  assert.equal(both.find(r => r.id === first.id).acceptBy, first.acceptBy)
  assert.equal(both.find(r => r.id === second.id).acceptBy, f.now() + 30_000)
  f.advance(12_000)
  const updated = (await a('list')).rides
  assert.equal(updated.length, 2)
  checkOffer(updated.find(r => r.id===first.id), first.id, f.now()+30_000, 1)
  assert.deepEqual(updated.find(r => r.id===second.id), both.find(r => r.id===second.id))
  await a('accept', {}, 409)
  await a('accept', {id:second.id})
  await checkSearch(f)
})

test('offline checks and other categories do not start the clock, late arrivals still receive 30 seconds', async () => {
  const f = await setup()
  const a = f.login('A'), b = f.login('B', 1)
  const before = f.version()
  assert.deepEqual((await a('list', {tripOnly:true})).rides, [])
  assert.deepEqual((await b('list')).rides, [])
  assert.equal(f.version(), before)
  f.advance(45_000)
  for (const driver of [a, f.login('B')]) {
    assert.equal((await driver('list')).rides[0].acceptBy, f.now() + 30_000)
  }
  f.advance(130_000)
  const late = f.login('C')
  const [offer] = (await late('list')).rides
  checkOffer(offer, f.ride.id, f.now()+30_000)
  f.advance(5_000)
  assert.deepEqual((await late('list')).rides, [offer])
  await checkSearch(f)
  f.advance(7*86_400_000)
  await checkSearch(f)
  const [renewed] = (await late('list')).rides
  checkOffer(renewed, f.ride.id, f.now()+25_000, 7*86_400_000/30_000)
  const cancelled = await f.cancel()
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.cancellation.chargeCents, 0)
  await late('accept', {offerRound:renewed.offerRound}, 409)
  f.advance(60_000)
  assert.deepEqual((await late('list')).rides, [])
  assert.deepEqual((await a('list')).rides, [])
  assert.equal((await f.status()).status, 'cancelled')
})

test('a driver cancellation starts a new match, excluding drivers who cancelled or explicitly rejected', async () => {
  const f = await setup()
  const [a,b,c] = ['A','B','C'].map(name => f.login(name))
  await a('list')
  await b('list')
  await b('reject')
  f.advance(31_000)
  checkOffer((await a('list')).rides[0], f.ride.id, f.now()+29_000, 1)
  await c('list')
  await c('accept')
  await c('cancelDriver')
  for (const excluded of [b,c]) assert.deepEqual((await excluded('list')).rides, [])
  const [replacement] = (await a('list')).rides
  checkOffer(replacement, f.ride.id, f.now()+30_000, 0, 1)
  f.advance(30_000)
  checkOffer((await a('list')).rides[0], f.ride.id, f.now()+30_000, 1, 1)
  for (const excluded of [b,c]) assert.deepEqual((await excluded('list')).rides, [])
  for (const action of ['accept','reject']) {
    await a(action, {matchRound:0, offerRound:1}, 409)
    await a(action, {matchRound:1, offerRound:0}, 409)
  }
  assert.equal((await a('accept', {matchRound:1, offerRound:1})).ride.status, 'accepted')
})

test('overlapping first polls save one deadline per driver and renewal polls are read-only', async () => {
  const f = await setup()
  const drivers = [f.login('A'), f.login('A'), f.login('B')]
  for (const round of [0,1,2]) {
    const before = f.version()
    const polls = await Promise.all(drivers.map(driver => driver('list')))
    for (const poll of polls) checkOffer(poll.rides[0], f.ride.id, f.now()+30_000, round)
    assert.equal(f.version(), round ? before : before+2)
    f.advance(30_000)
    for (const driver of drivers) await driver('accept', {offerRound:round}, 409)
  }
  await checkSearch(f)
})

test('simultaneous acceptances of a renewed request still assign exactly one driver', async () => {
  const f = await setup()
  const drivers = [f.login('A'),f.login('B')]
  for (const driver of drivers) await driver('list')
  f.advance(95_000)
  for (const driver of drivers) checkOffer((await driver('list')).rides[0], f.ride.id, f.now()+25_000, 3)
  const before = f.version()
  const results = await Promise.all(drivers.map(driver=>driver('accept',{offerRound:3},[200,409])))
  assert.equal(results.filter(r=>r.ride?.status==='accepted').length,1)
  const winner = results.findIndex(r=>r.ride?.status==='accepted')
  const loser = 1-winner
  assert.ok(results[loser].error)
  const assigned = await f.status()
  assert.equal(assigned.id, f.ride.id)
  assert.equal(assigned.driver.name, winner===0 ? 'A' : 'B')
  assert.equal(f.version(), before+1)
  f.advance(90_000)
  assert.deepEqual((await drivers[loser]('list')).rides,[])
  assert.equal((await drivers[winner]('list')).ride.id, f.ride.id)
})
