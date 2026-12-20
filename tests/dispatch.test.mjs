import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { makeDispatch } from './dispatch-fixture.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const token = () => randomBytes(32).toString('hex')
const key = randomBytes(16).toString('hex')
const rider = token()
const secondRider = token()
const driver = { key, token: token() }
const otherDriver = { key, token: token() }
const car = { name: 'Test Driver', car: 'Blue Sedan', plate: 'TEST123', vehicle: 0 }
const plan = {
  pickup: { name: 'Gulberg', address: 'Main Boulevard, Gulberg, Lahore', lat: 31.518432, lon: 74.343157 },
  dropoff: { name: 'Model Town', address: 'Model Town, Lahore', lat: 31.485121, lon: 74.305578 },
  when: null, riders: 2, vehicle: 0,
}

// Each test gets an isolated, versioned store. Reads return independent snapshots
// so two overlapping driver requests can only succeed by respecting the version.
function fixture(existing = []) {
  let rides = structuredClone(existing)
  let version = 0
  let conflicts = 0
  let now = Date.now()
  const secrets = new Set()
  const riderSessions = new Map()
  const post = makeDispatch({
    read: async () => ({ rides: structuredClone(rides), version }),
    write: async (next, expectedVersion) => {
      if (version !== expectedVersion) {
        conflicts++
        return false
      }
      rides = structuredClone(next)
      version++
      return true
    },
    keyHash: hash(key),
    now: () => now,
  })

  async function send(body) {
    const response = await post(new Request('https://dispatch.invalid/api/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }))
    const text = await response.text()
    assert.equal(response.headers.get('cache-control'), 'no-store')
    // Include credentials from earlier requests, even when the current caller
    // has a different session or role.
    for (const value of [rider, secondRider, key, driver.token, otherDriver.token, body.key, body.token, body.historyToken]) {
      if (typeof value !== 'string' || value.length < 16) continue
      secrets.add(value)
      for (const prefix of ['', 'rider:', 'driver:', 'history:']) secrets.add(hash(prefix + value))
    }
    for (const secret of secrets) assert.ok(!text.includes(secret), body.action + ' leaked credentials')
    assert.doesNotMatch(text, /"(owner|driverHash|historyOwner|source|key|token|historyToken)"\s*:/)
    assert.doesNotMatch(text, /"(pin|pinHash|pinFailures|pinLockedUntil)"\s*:/)
    assert.doesNotMatch(text, /"(endChallenge|endCode|endFailures|endLockedUntil)"\s*:/)
    if (!response.ok || body.action !== 'endOtp') {
      assert.doesNotMatch(text, /"[^"]*otp[^"]*"\s*:/i, body.action + ' leaked drop-off authorization')
    }
    if (!response.ok || body.action !== 'reject') {
      assert.doesNotMatch(text, /"(?:reject|declin)[^"]*"\s*:/i, body.action + ' leaked rejection information')
    }
    if (!response.ok || !['driverHistory', 'rateRider', 'collect', 'finish'].includes(body.action)) {
      assert.doesNotMatch(text, /"riderRating"\s*:/, body.action + ' leaked an individual driver review')
    }
    if (!response.ok || body.action !== 'riderHistory') {
      assert.doesNotMatch(text, /"riderRatingSummary"\s*:/)
    }
    if (!response.ok || !['wallet', 'riderHistory'].includes(body.action)) {
      assert.doesNotMatch(text, /"walletBalanceCents"\s*:/, body.action + ' disclosed a rider wallet balance')
    }
    if (!response.ok || !body.detailsId || !['driverHistory','riderHistory'].includes(body.action)) {
      assert.doesNotMatch(text, /"counterpartScore"\s*:/)
    }
    if (!response.ok || !['create', 'status', 'messageRider'].includes(body.action)) {
      assert.doesNotMatch(text, /"startPin"\s*:/, body.action + ' disclosed the pickup PIN')
    }
    if (!response.ok || ['create', 'status', 'cancel', 'riderHistory', 'wallet', 'rate', 'messageRider'].includes(body.action)) {
      assert.doesNotMatch(text, /"(earnings|earningsSummary|percent|feeCents|driverGstCents|driverInsuranceCents|driverAirportCents|netCents)"\s*:/, body.action + ' disclosed driver deductions')
      assert.doesNotMatch(text, /"ratingSummary"\s*:/)
    } else {
      assert.doesNotMatch(text, /"rating"\s*:/, body.action + ' disclosed an individual rating')
    }
    return { status: response.status, data: JSON.parse(text) }
  }

  async function ok(body) {
    const { status, data } = await send(body)
    assert.ok(status >= 200 && status < 300, body.action + ' failed with HTTP ' + status)
    if (body.action === 'create') riderSessions.set(data.ride.id, body.token)
    return data
  }

  // Preserve the separate rider and driver requests, even when a test books
  // several trips on one profile. Legacy snapshots use the default rider.
  async function authorizeFinish(id, who = driver) {
    const session = riderSessions.get(id) ?? rider
    const { otp } = await ok({ action: 'endOtp', token: session, id })
    assert.match(otp, /^\d{6}$/)
    return { action: 'finish', ...who, id, otp }
  }

  async function denied(body, expectedStatus) {
    const { status, data } = await send(body)
    assert.ok(status >= 400 && status < 500, body.action + ' expected a client error, got HTTP ' + status)
    if (expectedStatus) assert.equal(status, expectedStatus)
    assert.deepEqual(Object.keys(data), ['error'])
  }

  return {
    ok, denied, send, authorizeFinish,
    create: async (person = rider, changes = {}) =>
      (await ok({ action: 'create', token: person, plan: { ...plan, ...changes } })).ride,
    status: async () => (await ok({ action: 'status', token: rider })).ride,
    list: (vehicle = 0) => ok({ action: 'list', ...driver, vehicle }),
    // Simulate the stored format of a request from before continuous search.
    legacySearch(id) {
      const ride = rides.find(r=>r.id===id)
      assert.equal(ride.status,'searching')
      delete ride.searchStartedAt
      ride.expiresAt = ride.createdAt + 180_000
      version++
    },
    legacyDeadline(id) {
      const ride=rides.find(r=>r.id===id)
      assert.equal(ride.status,'riding')
      ride.expiresAt=now+10*hour
      version++
    },
    advance: ms => { now += ms },
    clock: () => now,
    snapshot: () => structuredClone(rides),
    version: () => version,
    conflicts: () => conflicts,
  }
}

const accept = (id, who = driver, details = car) => ({ action: 'accept', id, ...who, driver: details })
const reject = (id, who = driver, vehicle = 0) => ({ action: 'reject', id, ...who, vehicle })

test('only the requested vehicle class sees a ride, with approximate locations until acceptance', async () => {
  const { create, list, ok } = fixture()
  const first = await create()
  const second = await create(secondRider, { vehicle: 2, riders: 6 })
  assert.equal(first.status, 'searching')
  assert.ok(first.id)
  assert.notEqual(first.id, second.id)
  const shortlist = await list()
  assert.deepEqual(shortlist.rides.map(r => r.id), [first.id])
  assert.deepEqual((await list(2)).rides.map(r => r.id), [second.id])
  const publicData = JSON.stringify(shortlist)
  for (const place of [plan.pickup, plan.dropoff]) {
    for (const value of [place.address, place.lat, place.lon]) {
      assert.ok(!publicData.includes(String(value)), 'unassigned driver received exact location')
    }
  }
  const { ride } = await ok(accept(first.id))
  assert.deepEqual(ride.plan.pickup, plan.pickup)
  assert.deepEqual(ride.plan.dropoff, plan.dropoff)
  assert.equal((await list()).ride.id, first.id)
})

test('the rider observes the assigned driver and all ride transitions in order', async () => {
  const { create, status, ok, denied, authorizeFinish } = fixture()
  const { id } = await create()
  await ok(accept(id))
  assert.equal((await status()).status, 'accepted')
  assert.equal((await status()).driver.plate, car.plate)
  await denied({ action: 'finish', ...driver, id })
  for (const [action, expected] of [['arrive', 'arrived'], ['start', 'riding'], ['finish', 'completed']]) {
    const result = await ok(action === 'finish' ? await authorizeFinish(id) : { action, ...driver, id })
    assert.equal(result.ride.status, expected)
    if (expected === 'riding') {
      await denied({ action: 'cancel', token: rider })
      await denied({ action: 'cancelDriver', ...driver, id })
    }
    assert.equal((await status()).status, expected)
  }
})

test('driver key and trip ownership are required to change a ride', async () => {
  const { create, denied, ok, status } = fixture()
  const { id } = await create()
  const invalid = { ...otherDriver, key: randomBytes(16).toString('hex') }
  await denied({ action: 'status', token: secondRider, id })
  await denied({ action: 'cancel', token: secondRider, id })
  await denied({ action: 'list', ...invalid, vehicle: 0 })
  await denied(accept(id, invalid))
  await denied(accept(id, driver, { ...car, vehicle: 1 }))
  assert.equal((await status()).status, 'searching')
  await ok(accept(id))
  await denied({ action: 'arrive', ...otherDriver, id })
  await denied({ action: 'cancelDriver', ...otherDriver, id })
  assert.equal((await status()).status, 'accepted')
})

test('repeated create and accept preserve one assignment and do not double-book a driver', async () => {
  const { create, list, ok, denied } = fixture()
  const first = await create()
  const second = await create(secondRider)
  assert.equal((await create()).id, first.id)
  assert.equal((await list()).rides.length, 2)
  await ok(accept(first.id))
  assert.equal((await ok(accept(first.id))).ride.id, first.id)
  assert.deepEqual((await list()).rides, [])
  await denied(accept(second.id))
  await ok({ action: 'cancel', token: rider })
  assert.deepEqual((await list()).rides.map(r => r.id), [second.id])
})

test('only valid routes, capacities and pickup times enter the queue', async () => {
  const { denied, list } = fixture()
  const invalid = [
    { pickup: { ...plan.pickup, lat: 91 } }, { pickup: plan.dropoff },
    { riders: 5 }, { riders: 0 }, { riders: 1.5 }, { vehicle: -1 }, { vehicle: 6 },
    { when: Date.now() - 10_000 }, { when: Date.now() + 31 * 86_400_000 },
  ]
  for (const changes of invalid) {
    await denied({ action: 'create', token: rider, plan: { ...plan, ...changes } })
  }
  assert.deepEqual((await list()).rides, [])
})

test('every pickup, stop and destination must be in Pakistan even on short routes across the border', async () => {
  const f = fixture()
  const outside = { ...plan.pickup, lat: 31.634, lon: 74.872 } // Amritsar, with a Lahore address
  for (const changes of [{ pickup: outside }, { stops: [outside] }, { dropoff: outside }]) {
    const { status, data } = await f.send({ action: 'create', token: rider, plan: { ...plan, ...changes } })
    assert.equal(status, 400)
    assert.match(data.error, /Pakistan/)
  }
  assert.equal(f.version(), 0)
})

test('each vehicle accepts its full capacity but rejects one extra passenger', async () => {
  for (const [vehicle, riders] of [4, 4, 6, 4, 1, 3].entries()) {
    const f = fixture()
    await f.denied({ action: 'create', token: rider, plan: { ...plan, vehicle, riders: riders + 1 } }, 400)
    assert.equal(f.version(), 0)
    const { id } = await f.create(rider, { vehicle, riders })
    assert.deepEqual((await f.list(vehicle)).rides.map(r => r.id), [id])
    assert.deepEqual((await f.list((vehicle + 1) % 6)).rides, [])
    const { ride } = await f.ok(accept(id, driver, { ...car, vehicle }))
    assert.equal(ride.plan.riders, riders)
  }
})

test('only one driver can claim a ride when two accept the same snapshot', async () => {
  const { create, send, status, conflicts } = fixture()
  const { id } = await create()
  const cars = [car, { ...car, name: 'Second Driver', plate: 'QA456' }]
  const replies = await Promise.all([driver, otherDriver].map((who, i) => send(accept(id, who, cars[i]))))
  assert.ok(conflicts() > 0, 'the test must exercise the conflicting write path')
  const winner = replies.findIndex(r => r.status >= 200 && r.status < 300)
  assert.notEqual(winner, -1)
  assert.ok(replies[1 - winner].status >= 400 && replies[1 - winner].status < 500)
  const assigned = await status()
  assert.equal(assigned.status, 'accepted')
  assert.equal(assigned.driver.plate, cars[winner].plate)
})

test('rider cancellation removes a searching ride and prevents later acceptance', async () => {
  const { create, list, ok, denied, status } = fixture()
  const { id } = await create()
  const { ride } = await ok({ action: 'cancel', token: rider })
  assert.equal(ride.status, 'cancelled')
  assert.deepEqual((await list()).rides, [])
  await denied(accept(id))
  assert.equal((await status()).status, 'cancelled')
})

test('rejection hides just one request from one driver and leaves matching open for everyone else', async () => {
  const f = fixture()
  const first = await f.create()
  const next = await f.create(secondRider)
  const original = await f.list()
  for (const body of [
    reject(first.id, { ...driver, key: token() }),
    { ...reject(first.id), key: undefined }, { ...reject(first.id), token: undefined },
    { ...reject(first.id), vehicle: undefined }, reject(first.id, driver, '0'), reject(first.id, driver, 1),
    reject('missing'), { ...reject(first.id), id: undefined },
  ]) await f.denied(body)
  assert.deepEqual(await f.list(), original)
  assert.deepEqual(await f.ok(reject(first.id)), { rejected: true })
  const writes = f.version()
  assert.deepEqual(await f.ok(reject(first.id)), { rejected: true })
  assert.equal(f.version(), writes)
  assert.deepEqual(await f.status(), first)
  assert.deepEqual(await f.ok(driverHistory()), { rides: [] })
  assert.deepEqual(await f.ok(riderHistory(rider)), { rides: [] })

  const restored = fixture(f.snapshot())
  assert.deepEqual((await restored.list()).rides.map(r=>r.id), [next.id])
  const other=await restored.ok({ action:'list', ...otherDriver, vehicle:0 })
  assert.equal(other.now,restored.clock())
  assert.deepEqual(other.rides,original.rides.map(r=>({...r,acceptBy:restored.clock()+30_000})))
  await restored.denied(accept(first.id))
  await restored.ok(accept(first.id, otherDriver))
  assert.equal((await restored.status()).status, 'accepted')
  assert.deepEqual(restored.snapshot().find(r => r.id === first.id).rejectedBy, [hash('driver:'+driver.token)])
  await restored.denied(reject(first.id, otherDriver))
  await restored.denied(reject(first.id))
  await restored.denied(reject(next.id, otherDriver))
  await restored.ok(accept(next.id))
  assert.equal((await restored.list()).ride.id, next.id)
})

test('concurrent rejections are private, durable, and never end the rider’s search early', async () => {
  const f = fixture()
  const original = await f.create()
  const {id} = original
  assert.equal(original.searchStartedAt,f.clock())
  assert.equal(original.expiresAt,undefined)
  await Promise.all([driver, otherDriver].map(who=>f.ok(reject(id,who))))
  assert.ok(f.conflicts() > 0)
  for (const who of [driver, otherDriver]) {
    assert.deepEqual((await f.ok({ action:'list', ...who, vehicle:0 })).rides, [])
    await f.denied(accept(id, who))
  }
  f.advance(12*hour)
  assert.deepEqual(await f.status(),original)
  const newcomer = {key,token:token()}
  const [offer] = (await f.ok({action:'list',...newcomer,vehicle:0})).rides
  assert.equal(offer.id,id)
  assert.equal(offer.acceptBy,f.clock()+30_000)
  assert.deepEqual((await f.ok({action:'list',...otherDriver,vehicle:0})).rides,[])
  const later = await f.create(secondRider)
  assert.deepEqual((await f.list()).rides.map(r=>r.id), [later.id])
})

test('a stale offer cannot be accepted and rejected concurrently by the same driver', async () => {
  for (const reverse of [false,true]) {
    const f = fixture()
    const { id } = await f.create()
    const requests = [accept(id),reject(id)]
    if (reverse) requests.reverse()
    const results = await Promise.all(requests.map(request=>f.send(request)))
    assert.ok(f.conflicts() > 0)
    assert.equal(results.filter(r=>r.status === 200).length, 1)
    assert.equal(results.filter(r=>r.status >= 400 && r.status < 500).length, 1)
    assert.deepEqual((await f.list()).rides, [])
    const claimed = results.some(r=>r.data.ride?.status === 'accepted')
    assert.equal((await f.status()).status, claimed ? 'accepted' : 'searching')
    if (!claimed) await f.ok(accept(id,otherDriver))
  }
})

test('arrival invalidates a free confirmation and starting the ride closes cancellation', async () => {
  const f = fixture()
  const { id } = await f.create()
  await f.ok(accept(id))
  const cancel = { action:'cancel', token:rider }
  const [arrival, stale] = await Promise.all([f.ok({action:'arrive', ...driver, id}), f.send(cancel)])
  assert.ok(f.conflicts() > 0)
  assert.equal(stale.status, 409)
  assert.equal(arrival.ride.status,'arrived')
  assert.equal(arrival.ride.feeStartsAt,f.clock())
  const writes = f.version()
  await f.denied(cancel, 409)
  assert.equal(f.version(),writes)
  assert.deepEqual(await f.status(),riderCopy(arrival.ride))
  const quote = { action:'cancelQuote', token:rider }
  const {cancellation,feeStartsAt} = await f.ok(quote)
  assert.equal(feeStartsAt,undefined)
  assert.equal(cancellation.chargeCents,Math.round(arrival.ride.quoteCents/10))
  assert.equal(cancellation.deferredCents,cancellation.chargeCents)
  await f.ok({ action:'start', ...driver, id })
  await f.denied(quote,409)
  await f.denied({...cancel,expectedChargeCents:cancellation.chargeCents,expectedWalletPaidCents:0},409)
  assert.equal((await f.ok(wallet(rider))).pendingFeeCents??0,0)
  await f.denied({action:'cancelDriver', ...driver, id},409)
  assert.equal((await f.status()).status,'riding')
})

test('a pre-arrival rider cancellation beats a stale arrival without reopening the ride', async () => {
  const f = fixture()
  const { id } = await f.create()
  await f.ok(accept(id))
  const [cancelled, stale] = await Promise.all([
    f.ok({action:'cancel',token:rider}), f.send({action:'arrive', ...driver, id}),
  ])
  assert.ok(f.conflicts() > 0)
  assert.equal(stale.status,409)
  assert.equal(cancelled.ride.status,'cancelled')
  assert.deepEqual(await f.status(),cancelled.ride)
  assert.equal((await f.list()).ride,undefined)
})

test('a driver cancellation reopens the same request until another driver accepts', async () => {
  const { create, ok, status, advance, clock, list, denied } = fixture()
  const { id } = await create()
  await ok(accept(id))
  advance(200_000)
  const { ride, rematching } = await ok({ action: 'cancelDriver', ...driver, id })
  assert.equal(ride.status, 'cancelled')
  assert.equal(rematching,true)
  assert.deepEqual((await ok(driverHistory())).rides,[ride])
  const search=await status()
  assert.equal(search.id,id)
  assert.equal(search.status,'searching')
  assert.equal(search.matchRound,1)
  assert.equal(search.searchStartedAt,clock())
  assert.equal(search.expiresAt,undefined)
  assert.equal(search.driver,undefined)
  assert.equal(search.cancellation,undefined)
  assert.deepEqual((await list()).rides,[])
  await denied(accept(id),409)
  assert.deepEqual((await ok({action:'list',...otherDriver,vehicle:0})).rides.map(r=>r.id),[id])
  advance(180_000)
  assert.deepEqual(await status(),search)
  assert.deepEqual((await ok(driverHistory())).rides,[ride])
  await denied(accept(id,otherDriver),409)
  const [renewed] = (await ok({action:'list',...otherDriver,vehicle:0})).rides
  assert.equal(renewed.matchRound,1)
  assert.equal(renewed.offerRound,180_000/30_000)
  assert.equal(renewed.acceptBy,clock()+30_000)
  await denied({...accept(id,otherDriver),matchRound:1,offerRound:0},409)
  const {ride:assigned} = await ok({...accept(id,otherDriver),matchRound:1,offerRound:renewed.offerRound})
  assert.equal(assigned.id,id)
  assert.equal(assigned.status,'accepted')
  assert.equal(assigned.expiresAt,clock()+6*hour)
  assert.deepEqual((await ok(driverHistory())).rides,[ride])
})

test('a scheduled search accepted after its original pickup still receives a live assignment', async () => {
  const f = fixture()
  const when = f.clock()+hour
  const {id} = await f.create(rider,{when})
  await f.list()
  f.advance(8*hour)
  const [offer] = (await f.list()).rides
  assert.equal(offer.id,id)
  assert.equal(offer.plan.when,when)
  assert.equal(offer.offerRound,8*hour/30_000)
  const {ride} = await f.ok({...accept(id),offerRound:offer.offerRound})
  assert.equal(ride.expiresAt,f.clock()+6*hour)
  assert.equal((await f.status()).status,'accepted')
  f.advance(6*hour)
  assert.equal((await f.status()).status,'expired')
  assert.deepEqual((await f.list()).rides,[])
})

test('a legacy request expires after three minutes and stale offers cannot be claimed', async () => {
  const { create, list, status, advance, denied, legacySearch } = fixture()
  const { id } = await create()
  legacySearch(id)
  advance(179_000)
  assert.equal((await status()).status, 'searching')
  advance(2_000)
  await denied(accept(id))
  assert.equal((await status()).status, 'expired')
  assert.deepEqual((await list()).rides, [])
})

test('an optional rider name stays private until a driver accepts', async () => {
  const { ok, list, status } = fixture()
  const { ride } = await ok({action:'create', token:rider, plan, riderName:'  Casey  '})
  assert.equal((await list()).rides[0].riderName, undefined)
  const match = await ok(accept(ride.id))
  assert.equal(match.ride.riderName, 'Casey')
  assert.equal((await status()).riderName, 'Casey')
  assert.equal((await list()).ride.riderName, 'Casey')
  const other = await ok({action:'list', ...otherDriver, vehicle:0})
  assert.deepEqual(other.rides, [])
  assert.equal(other.ride, undefined)
})

test('a guest request has the same reference before and after acceptance', async () => {
  const { create, ok, list, status } = fixture()
  const original = await create()
  const [offer] = (await list()).rides
  assert.equal(offer.id, original.id)
  const match = await ok(accept(offer.id))
  assert.equal(match.ride.id, original.id)
  assert.equal(match.ride.riderName, undefined)
  assert.equal((await status()).status, 'accepted')
})

const hour = 3_600_000
const month = 30 * 24 * hour
const collect = (id, method = 'cash', who = driver) => ({ action: 'collect', id, method, ...who })
const riderHistory = token => ({ action: 'riderHistory', token })
const driverHistory = (who = driver) => ({ action: 'driverHistory', ...who })
const riderCopy = ({earnings, ...ride}) => ride
const rate = (token, id, rating) => ({ action: 'rate', token, id, rating })
const rateRider = (id, rating, who = driver) => ({ action: 'rateRider', ...who, id, rating })
const legacyFare = {
  miles: 4.2, minutes: 17, price: '$16–$21', baseCents: 450, distanceCents: 727,
  timeCents: 646, minimumCents: 0, totalCents: 1823,
}
const gstOnlyFare = {
  ...legacyFare, price: '$18–$24', subtotalCents: 1823, gstPercent: 13, gstCents: 237, totalCents: 2060,
}
const gstOnlyEarnings = { percent: 15, feeCents: 273, gstPercent: 15, gstCents: 233, netCents: 1317 }

function checkQuote(ride, subtotal, tax, insurance, airport = 0) {
  assert.equal(ride.quoteSubtotalCents, subtotal)
  assert.equal(ride.quoteGstPercent, 13)
  assert.equal(ride.quoteGstCents, tax)
  assert.equal(ride.quoteInsurancePercent, 12)
  assert.equal(ride.quoteInsuranceCents, insurance)
  assert.equal(ride.quoteAirportPercent, airport ? 10 : undefined)
  assert.equal(ride.quoteAirportCents, airport || undefined)
  assert.equal(ride.quoteCents, subtotal + tax + insurance + airport)
  assert.equal(ride.fare, undefined)
}

function noQuote(ride) {
  for (const field of ['quoteCents', 'quoteSubtotalCents', 'quoteGstCents', 'quoteGstPercent',
    'quoteInsuranceCents', 'quoteInsurancePercent', 'quoteAirportCents', 'quoteAirportPercent']) {
    assert.equal(ride[field], undefined)
  }
}

async function complete(f, id, who = driver) {
  await f.ok(accept(id, who))
  await f.ok({ action: 'arrive', ...who, id })
  await f.ok({ action: 'start', ...who, id })
  return (await f.ok(await f.authorizeFinish(id, who))).ride
}

test('the server fixes the fare at booking, ignores rider and driver price fields, and issues one receipt', async () => {
  const f = fixture()
  const historyToken = token()
  const fake = {
    currency: 'USD', km: 1, subtotalCents: 1, gstPercent: 0, gstCents: 0, insurancePercent: 0, insuranceCents: 0,
    airportPercent: 10, airportCents: 500, totalCents: 1, paidAt: 1, method: 'transfer',
  }
  const tamper = {
    ...fake, fare: fake, quoteCents: 1, quoteSubtotalCents: 1, quoteGstCents: 0, quoteGstPercent: 0,
    quoteInsuranceCents: 0, quoteInsurancePercent: 0, quoteAirportCents: 500, quoteAirportPercent: 10,
    plan: { ...plan, vehicle: 2 },
  }
  const original = await f.ok({
    ...tamper, action: 'create', token: rider, historyToken,
    plan: { ...plan, fare: fake, totalCents: 1, airport: true, isAirport: true },
  })
  const { id } = original.ride
  const fare = {
    currency: 'PKR', km: 6.8, minutes: 17, price: 'Rs 461–574', baseCents: 10000, distanceCents: 23800,
    timeCents: 6800, minimumCents: 0, subtotalCents: 40600, gstPercent: 13, gstCents: 5278,
    insurancePercent: 12, insuranceCents: 4872, totalCents: 50750,
  }
  checkQuote(original.ride, 40600, 5278, 4872)
  assert.deepEqual(original.ride.plan, plan)
  const retry = await f.ok({ action: 'create', token: rider, ...tamper })
  assert.deepEqual(retry, original)
  const [offer] = (await f.list()).rides
  checkQuote(offer, 40600, 5278, 4872)
  for (const action of ['accept', 'arrive', 'start']) {
    const { ride } = await f.ok({ action, ...driver, id, driver: car, ...tamper })
    checkQuote(ride, 40600, 5278, 4872)
  }
  f.advance(hour)
  const { ride: finished } = await f.ok({ ...await f.authorizeFinish(id), ...tamper })
  assert.equal(finished.status, 'completed')
  noQuote(finished)
  assert.deepEqual(finished.fare, fare)
  assert.deepEqual((await f.ok(riderHistory(historyToken))).rides, [riderCopy(finished)])
  assert.deepEqual((await f.ok(driverHistory())).rides, [finished])

  f.advance(15_000)
  const { ride: receipt } = await f.ok({ ...tamper, ...collect(id, 'cash') })
  assert.deepEqual(receipt, { ...finished, fare: { ...fare, method: 'cash', paidAt: f.clock() } })
  assert.deepEqual(await f.status(), riderCopy(receipt))
  assert.deepEqual((await f.ok(riderHistory(historyToken))).rides, [riderCopy(receipt)])
  assert.deepEqual((await f.ok(driverHistory())).rides, [receipt])
})

test('only the assigned driver can record a valid payment method after completion', async () => {
  const f = fixture()
  const { id } = await f.create()
  await f.denied(collect(id), 403)
  await f.ok(accept(id))
  await f.denied(collect(id), 409)
  for (const action of ['arrive', 'start']) {
    await f.ok({ action, ...driver, id })
    await f.denied(collect(id), 409)
  }
  const { ride } = await f.ok(await f.authorizeFinish(id))
  const version = f.version()
  for (const who of [otherDriver, { token: driver.token }, { ...driver, key: token() }, { token: rider, key }]) {
    await f.denied(collect(id, 'cash', who), 403)
  }
  await f.denied(collect('missing'), 404)
  for (const method of [undefined, null, '', 'card', 'Cash', 'transfer ', 1, ['cash'], {}]) {
    await f.denied({ ...collect(id), method }, 400)
  }
  assert.equal(f.version(), version)
  assert.deepEqual(await f.status(), riderCopy(ride))
  const { ride: paid } = await f.ok(collect(id, 'transfer'))
  assert.equal(paid.fare.method, 'transfer')
  assert.equal(paid.fare.paidAt, f.clock())
  await f.denied(collect(id, 'cash', otherDriver), 403)
  assert.deepEqual(await f.status(), riderCopy(paid))
})

test('cancelled and expired assignments have no receipt and cannot be collected', async () => {
  const f = fixture()
  for (const [action, status] of [['cancel', 'cancelled'], ['cancelDriver', 'cancelled'], ['timeout', 'expired']]) {
    const person = token()
    const { id } = await f.create(person)
    await f.ok(accept(id))
    if (action === 'timeout') f.advance(6 * hour)
    else if (action === 'cancel') await f.ok({ action, token: person })
    else {
      const {ride:withdrawn}=await f.ok({action,...driver,id})
      assert.equal(withdrawn.status,'cancelled')
      assert.equal(withdrawn.fare,undefined)
      noQuote(withdrawn)
      assert.deepEqual((await f.ok(driverHistory())).rides[0],withdrawn)
      await f.ok({action:'cancel',token:person})
    }
    await f.denied(collect(id), action==='cancelDriver'?403:409)
    const { ride } = await f.ok({ action: 'status', token: person })
    assert.equal(ride.status, status)
    assert.equal(ride.fare, undefined)
    noQuote(ride)
    assert.deepEqual((await f.ok(riderHistory(person))).rides, [ride])
    const { cancellation, ...driverRecord } = ride
    assert.equal(cancellation.chargeCents, 0)
    assert.equal(cancellation.by, action === 'timeout' ? 'expiry' : 'rider')
    if (action==='cancelDriver') assert.equal(driverRecord.driver,undefined)
    else assert.deepEqual((await f.ok(driverHistory())).rides[0], driverRecord)
  }
})

test('competing collection methods produce one immutable payment and retries do not write again', async () => {
  const f = fixture()
  const previous = await complete(f, (await f.create()).id)
  const { id } = previous
  const version = f.version()
  const [first, second] = await Promise.all(['cash', 'transfer'].map(method => f.ok(collect(id, method))))
  assert.ok(f.conflicts() > 0, 'simultaneous payments must exercise the conflicting write path')
  assert.deepEqual(first, second)
  const { method, paidAt } = first.ride.fare
  assert.ok(['cash', 'transfer'].includes(method))
  assert.equal(paidAt, f.clock())
  assert.deepEqual(first.ride.fare, { ...previous.fare, method, paidAt })
  assert.deepEqual(first.ride.earnings, {
    percent: 15, feeCents: 6090, gstPercent: 15, gstCents: 5177, insurancePercent: 12, insuranceCents: 3520, netCents: 25813,
  })
  f.advance(2 * hour)
  for (const action of [collect(id), collect(id, 'transfer'), { action: 'finish', ...driver, id }]) {
    assert.deepEqual(await f.ok(action), first)
  }
  assert.equal(f.version(), version + 1)
  assert.deepEqual((await f.ok(driverHistory())).rides, [first.ride])
  assert.deepEqual((await f.ok(riderHistory(rider))).rides, [riderCopy(first.ride)])
})

test('cash change belongs to the booking profile and leaves fare, taxes and driver earnings intact', async () => {
  const f = fixture()
  const profile = token()
  const { ride: { id } } = await f.ok({ action: 'create', token: rider, historyToken: profile, plan })
  const completed = await complete(f, id)
  const total = completed.fare.totalCents
  const fake = { totalCents: 1, walletCreditCents: 88888, walletBalanceCents: 99999 }
  const { ride: paid } = await f.ok({
    ...collect(id), ...fake, fare: fake, earnings: { netCents: 1 }, cashReceivedCents: total + 221,
    historyToken: secondRider, targetId: secondRider,
  })
  assert.deepEqual(paid, {
    ...completed,
    fare: { ...completed.fare, paidAt: f.clock(), method: 'cash', cashReceivedCents: total + 221, walletCreditCents: 221 },
  })
  assert.deepEqual(await f.status(), riderCopy(paid))
  assert.deepEqual((await f.ok(driverHistory())).rides, [paid])
  assert.deepEqual(await f.ok(riderHistory(profile)), { rides: [riderCopy(paid)], walletBalanceCents: 221 })
  for (const person of [rider, secondRider, driver.token]) {
    assert.deepEqual(await f.ok(riderHistory(person)), { rides: [] })
  }
  const restored = fixture(f.snapshot())
  await restored.ok(rate(profile, id, 4))
  const history = await restored.ok(riderHistory(profile))
  assert.equal(history.walletBalanceCents, 221)
  assert.deepEqual(history.rides[0].fare, paid.fare)
})

test('only the assigned driver can record valid cash received on an unpaid completed ride', async () => {
  const f = fixture()
  const { id, quoteCents } = await f.create()
  await f.ok(accept(id))
  await f.denied({ ...collect(id), cashReceivedCents: quoteCents + 100 }, 409)
  for (const action of ['arrive', 'start']) await f.ok({ action, ...driver, id })
  await f.ok(await f.authorizeFinish(id))
  const unpaid = await f.status()
  const total = unpaid.fare.totalCents
  const version = f.version()
  await f.denied({ ...collect(id, 'cash', otherDriver), cashReceivedCents: total + 1 }, 403)
  await f.denied({ ...collect(id, 'cash', { token: rider }), cashReceivedCents: total + 1 }, 403)
  for (const amount of [null, '', String(total + 1), false, [total], {}, -1, 0, total - 1,
    total + 0.5, 100_000_000, Number.MAX_SAFE_INTEGER + 1]) {
    await f.denied({ ...collect(id), cashReceivedCents: amount }, 400)
  }
  for (const amount of [total, total + 1]) {
    await f.denied({ ...collect(id, 'transfer'), cashReceivedCents: amount }, 400)
  }
  assert.equal(f.version(), version)
  assert.deepEqual(await f.ok(riderHistory(rider)), { rides: [unpaid] })
  const { ride } = await f.ok({ ...collect(id), cashReceivedCents: 99_999_999 })
  assert.equal(ride.fare.walletCreditCents, 99_999_999 - total)
  assert.equal((await f.ok(riderHistory(rider))).walletBalanceCents, 99_999_999 - total)
})

test('exact cash and transfer receipts cannot acquire wallet credits through forged fields or later retries', async () => {
  for (const payment of [{ method: 'cash' }, { method: 'cash', exact: true }, { method: 'transfer' }]) {
    const f = fixture()
    const completed = await complete(f, (await f.create()).id)
    const { id, fare } = completed
    const result = await f.ok({
      ...collect(id, payment.method), walletCreditCents: 500, walletBalanceCents: 500,
      ...(payment.exact && { cashReceivedCents: fare.totalCents }),
    })
    assert.deepEqual(result.ride.fare, { ...fare, method: payment.method, paidAt: f.clock() })
    const retry = await f.ok({ ...collect(id), cashReceivedCents: fare.totalCents + 500 })
    assert.deepEqual(retry, result)
    assert.deepEqual(await f.ok(riderHistory(rider)), { rides: [riderCopy(result.ride)] })
  }
})

test('two concurrent cash amounts and subsequent retries credit the recorded change exactly once', async () => {
  const f = fixture()
  const { id, fare } = await complete(f, (await f.create()).id)
  const version = f.version()
  const attempts = [1, 777].map(extra => ({ ...collect(id), cashReceivedCents: fare.totalCents + extra }))
  const [first, second] = await Promise.all(attempts.map(request => f.ok(request)))
  assert.ok(f.conflicts() > 0)
  assert.deepEqual(first, second)
  const { cashReceivedCents, walletCreditCents } = first.ride.fare
  assert.ok([1, 777].includes(walletCreditCents))
  assert.equal(walletCreditCents, cashReceivedCents - fare.totalCents)
  f.advance(hour)
  for (const request of [...attempts, collect(id), collect(id, 'transfer')]) {
    assert.deepEqual(await f.ok(request), first)
  }
  assert.equal(f.version(), version + 1)
  assert.deepEqual(await f.ok(riderHistory(rider)), {
    rides: [riderCopy(first.ride)], walletBalanceCents: walletCreditCents,
  })
})

const wallet = token => ({ action:'wallet', token })
const funds = (walletBalanceCents, walletReservedCents = 0) => ({ walletBalanceCents, walletReservedCents })
const book = (historyToken, options = {}) => ({ action:'create', plan, token:token(), historyToken, ...options })

// Seed a genuine cash credit so wallet tests exercise both sides of the ledger.
async function fundedWallet(change) {
  const f = fixture()
  const profile = token()
  const { ride } = await f.ok(book(profile))
  const original = await complete(f,ride.id)
  const total = original.fare.totalCents
  const amount = change(total)
  await f.ok({ ...collect(ride.id), cashReceivedCents:total + amount })
  f.advance(1000)
  return {f, profile, amount, total, original}
}

test('wallet lookup is private and read-only, and booking cannot forge or spend someone else’s balance', async () => {
  const {f, profile, amount} = await fundedWallet(total => total + 123)
  const version = f.version()
  assert.deepEqual(await f.ok(wallet(profile)), funds(amount))
  await f.denied(wallet('invalid'), 401)
  for (const stranger of [token(), driver.token, otherDriver.token]) {
    assert.deepEqual(await f.ok({ ...wallet(stranger), historyToken:profile }), funds(0))
    await f.denied(book(stranger,{useWallet:true, walletBalanceCents:amount}), 409)
  }
  for (const expectedWalletCents of [-1, 0.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    await f.denied(book(profile,{useWallet:true, expectedWalletCents}))
  }
  await f.denied(book(profile,{useWallet:'true'}))
  assert.equal(f.version(), version)
  const { ride } = await f.ok(book(token(),{walletReservedCents:amount, walletPaidCents:amount}))
  assert.equal(ride.walletReservedCents, undefined)
  const finished = await complete(f,ride.id)
  assert.equal(finished.fare.walletPaidCents, undefined)
  assert.equal(finished.fare.paidAt, undefined)
  assert.deepEqual(await f.ok(wallet(profile)), funds(amount))
})

test('a wallet covering the entire fare stays untouched unless the rider selects wallet payment', async () => {
  const {f, profile, amount, total} = await fundedWallet(total => total + 50)
  for (const options of [{}, {useWallet:false, expectedWalletCents:0}]) {
    const {ride} = await f.ok(book(profile,options))
    assert.equal(ride.walletReservedCents, undefined)
    const result = await complete(f,ride.id)
    assert.equal(result.fare.walletPaidCents, undefined)
    assert.equal(result.fare.paidAt, undefined)
    const { ride:paid } = await f.ok(collect(ride.id,'transfer'))
    assert.equal(paid.fare.totalCents, total)
    assert.deepEqual(await f.ok(wallet(profile)), funds(amount))
  }
})

test('equal and larger balances reserve just the fare, auto-pay once at completion and preserve taxes and earnings', async () => {
  for (const remaining of [0, 321]) {
    const {f,profile,total,original} = await fundedWallet(total => total + remaining)
    const request = book(profile,{useWallet:true, expectedWalletCents:total})
    const {ride} = await f.ok(request)
    assert.equal(ride.walletReservedCents,total)
    assert.equal(ride.quoteCents,total)
    assert.deepEqual(await f.ok(request),{ride})
    assert.deepEqual(await f.ok(wallet(profile)),funds(remaining,total))
    const history = await f.ok(riderHistory(profile))
    assert.equal(history.walletBalanceCents ?? 0,remaining)
    assert.equal(history.walletReservedCents,total)
    assert.equal(history.rides.length,1)
    assert.equal((await f.list()).rides[0].walletReservedCents,undefined)
    await f.ok(accept(ride.id))
    assert.equal((await f.list()).ride.walletReservedCents,total)
    assert.equal((await f.ok({action:'status', token:request.token})).ride.walletReservedCents,total)
    for (const action of ['arrive','start']) await f.ok({action, ...driver, id:ride.id})
    await f.denied({action:'finish', ...driver, id:ride.id})
    assert.deepEqual(await f.ok(wallet(profile)),funds(remaining,total))
    const finish = await f.authorizeFinish(ride.id)
    const [first, second] = await Promise.all([f.ok(finish), f.ok(finish)])
    assert.deepEqual(first, second)
    const paid = first.ride
    assert.equal(paid.walletReservedCents, undefined)
    assert.equal(paid.fare.walletPaidCents,total)
    assert.equal(paid.fare.method,'wallet')
    assert.equal(paid.fare.paidAt,f.clock())
    for (const [field,value] of Object.entries(original.fare)) assert.equal(paid.fare[field],value,field)
    assert.deepEqual(paid.earnings,original.earnings)
    const version = f.version()
    f.advance(hour)
    assert.deepEqual(await f.ok(finish),first)
    assert.deepEqual(await f.ok({...collect(ride.id),cashReceivedCents:total + 100}),first)
    assert.equal(f.version(),version)
    assert.deepEqual(await f.ok(wallet(profile)),funds(remaining))
    const activity = await f.ok({...riderHistory(profile),walletOnly:true})
    assert.deepEqual(activity.rides.map(r=>r.id),[ride.id,original.id])
    assert.deepEqual(activity.rides[0],riderCopy(paid))
    assert.deepEqual((await f.ok(driverHistory())).rides[0],paid)
  }
})

test('smaller balances debit first, require only the cash remainder, and can credit change on the same receipt', async () => {
  for (const [cashDue, extra] of [[1,0],[432,37]]) {
    const {f,profile,amount,total,original} = await fundedWallet(total=>total-cashDue)
    await f.denied(book(profile,{useWallet:true, expectedWalletCents:total}),409)
    const {ride} = await f.ok(book(profile,{expectedWalletCents:amount}))
    assert.equal(ride.walletReservedCents,amount)
    assert.deepEqual(await f.ok(wallet(profile)),funds(0,amount))
    const due = await complete(f,ride.id)
    assert.equal(due.walletReservedCents,undefined)
    assert.equal(due.fare.walletPaidCents,amount)
    assert.equal(due.fare.totalCents,total)
    assert.equal(due.fare.paidAt,undefined)
    assert.deepEqual(due.earnings,original.earnings)
    assert.deepEqual(await f.ok(wallet(profile)),funds(0))
    const activity = {...riderHistory(profile),walletOnly:true}
    assert.deepEqual((await f.ok(activity)).rides.map(r=>r.id),[ride.id,original.id])
    await f.denied(collect(ride.id,'transfer'))
    await f.denied(collect(ride.id,'wallet'))
    await f.denied({...collect(ride.id),cashReceivedCents:cashDue-1})
    await f.denied({...collect(ride.id,'cash',otherDriver),cashReceivedCents:cashDue},403)
    const payment = extra ? {...collect(ride.id),cashReceivedCents:cashDue+extra} : collect(ride.id)
    const {ride:paid} = await f.ok(payment)
    assert.equal(paid.fare.walletPaidCents,amount)
    assert.equal(paid.fare.totalCents,total)
    assert.equal(paid.fare.paidAt,f.clock())
    assert.equal(paid.fare.method,'cash')
    assert.equal(paid.fare.walletCreditCents ?? 0,extra)
    if (extra) assert.equal(paid.fare.cashReceivedCents,cashDue+extra)
    assert.deepEqual(paid.earnings,original.earnings)
    assert.deepEqual(await f.ok({...payment,cashReceivedCents:total+500}),{ride:paid})
    assert.deepEqual((await f.ok(activity)).rides.map(r=>r.id),[ride.id,original.id])
    assert.deepEqual(await fixture(f.snapshot()).ok(wallet(profile)),funds(extra))
  }
})

test('repeated offers keep one reservation and one fare until a free rider cancellation', async () => {
  const {f,profile,amount} = await fundedWallet(()=>257)
  const request=book(profile,{promoCode:'ROAM10',requirePin:true,pickupNote:'Lobby door'})
  const {ride}=await f.ok(request)
  const status=async ()=>(await f.ok({action:'status',token:request.token})).ride
  const history=async ()=>(await f.ok(riderHistory(profile))).rides
  const n=f.snapshot().length
  for (let round=0;round<9;round++) {
    const [offer]=(await f.list()).rides
    assert.equal(offer.id,ride.id)
    assert.equal(offer.offerRound ?? 0,round)
    assert.equal(offer.acceptBy,f.clock()+30_000)
    assert.equal(offer.quoteCents,ride.quoteCents)
    assert.equal(offer.pickupNote,undefined)
    assert.equal(offer.walletReservedCents,undefined)
    f.advance(30_000)
    await f.denied({...accept(ride.id),offerRound:round},409)
    assert.deepEqual(await status(),ride)
    assert.deepEqual(await f.ok(wallet(profile)),funds(0,amount))
    assert.equal((await history()).length,1)
    assert.equal(f.snapshot().length,n)
  }
  f.advance(24*hour)
  const [last]=(await f.list()).rides
  assert.equal(last.offerRound,9+24*hour/30_000)
  assert.deepEqual((await f.ok(request)).ride,ride)
  assert.deepEqual(await f.ok(wallet(profile)),funds(0,amount))
  const {cancellation}=await f.ok({action:'cancelQuote',token:request.token})
  assert.equal(cancellation.chargeCents,0)
  assert.equal(cancellation.releasedCents,amount)
  await f.ok({action:'cancel',token:request.token})
  await f.denied({...accept(ride.id),offerRound:last.offerRound},409)
  f.advance(30_000)
  assert.deepEqual((await f.list()).rides,[])
  assert.deepEqual(await f.ok(wallet(profile)),funds(amount))
  assert.deepEqual((await history()).filter(r=>r.id===ride.id).map(r=>r.status),['cancelled'])
})

test('cancellation and expiry release wallet holds without debiting or refunding twice', async () => {
  const {f,profile,amount} = await fundedWallet(()=>257)
  for (const event of ['cancel search','search timeout','cancel','cancelDriver','assigned timeout','legacy riding timeout']) {
    const request = book(profile)
    const {ride} = await f.ok(request)
    if (event === 'search timeout') f.legacySearch(ride.id)
    assert.deepEqual(await f.ok(wallet(profile)),funds(0,amount))
    if (!event.includes('search')) await f.ok(accept(ride.id))
    if (event === 'cancel' || event === 'cancel search') await f.ok({action:'cancel',token:request.token})
    else if (event === 'cancelDriver') {
      await f.ok({action:event,...driver,id:ride.id})
      assert.deepEqual(await f.ok(wallet(profile)),funds(0,amount))
      assert.equal((await f.ok({action:'status',token:request.token})).ride.status,'searching')
      await f.ok({action:'cancel',token:request.token})
    }
    else {
      if (event === 'legacy riding timeout') {
        for (const action of ['arrive','start']) await f.ok({action,...driver,id:ride.id})
        f.legacyDeadline(ride.id)
      }
      f.advance(11*hour)
    }
    assert.deepEqual(await f.ok(wallet(profile)),funds(amount),event)
    const {ride:closed} = await f.ok({action:'status',token:request.token})
    assert.equal(closed.status,event.includes('timeout') ? 'expired' : 'cancelled')
    assert.equal(closed.walletReservedCents,undefined)
    assert.equal(closed.fare,undefined)
    assert.equal((await f.ok({...riderHistory(profile),walletOnly:true})).rides.length,1)
  }
})

test('a confirmed arrival cancellation racing ride start can commit only one wallet outcome',async()=>{
  for (const cancelFirst of [false,true]) {
    const {f,profile,total}=await fundedWallet(total=>total)
    const request=book(profile,{useWallet:true,expectedWalletCents:total})
    const {ride:{id}}=await f.ok(request)
    await f.ok(accept(id))
    await f.ok({action:'arrive',...driver,id})
    const {cancellation}=await f.ok({action:'cancelQuote',token:request.token})
    const fee=Math.round(total/10)
    assert.equal(cancellation.walletPaidCents,fee)
    const cancel={action:'cancel',token:request.token,expectedChargeCents:fee,expectedWalletPaidCents:fee}
    const start={action:'start',...driver,id}
    const before=f.version()
    const commands=cancelFirst ? [cancel,start] : [start,cancel]
    const results=await Promise.all(commands.map(f.send))
    assert.deepEqual(results.map(r=>r.status),[200,409])
    assert.ok(f.conflicts()>0)
    assert.equal(f.version(),before+1)
    const current=(await f.ok({action:'status',token:request.token})).ride
    if (cancelFirst) {
      assert.equal(current.status,'cancelled')
      assert.deepEqual(current.cancellation,cancellation)
      assert.deepEqual(await f.ok(cancel),{ride:current})
      assert.deepEqual(await f.ok(wallet(profile)),funds(total-fee))
    } else {
      assert.equal(current.status,'riding')
      assert.deepEqual(await f.ok(wallet(profile)),funds(0,total))
      const paid=await f.ok(await f.authorizeFinish(id))
      assert.equal(paid.ride.fare.walletPaidCents,total)
      assert.deepEqual(await f.ok(wallet(profile)),funds(0))
    }
  }
})

test('competing bookings cannot reserve the same wallet funds or silently change a quoted cash remainder', async () => {
  for (const full of [false,true]) {
    const {f,profile,amount} = await fundedWallet(total=>full ? total : 42)
    const options = {useWallet:full,expectedWalletCents:amount}
    await f.denied(book(profile,{...options,expectedWalletCents:amount-1}),409)
    if (!full) await f.denied(book(profile,{expectedWalletCents:0}),409)
    const requests = [book(profile,options),book(profile,options)]
    const results = await Promise.all(requests.map(f.send))
    assert.ok(f.conflicts()>0)
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
    assert.deepEqual(await f.ok(wallet(profile)),funds(0,amount))
    assert.equal(f.snapshot().filter(r=>r.status==='searching').length,1)
    const winner = results.findIndex(r=>r.status===200)
    const {ride} = await f.ok(requests[winner])
    assert.equal(ride.walletReservedCents,amount)
    await f.ok({action:'cancel',token:requests[winner].token})
    assert.deepEqual(await f.ok(wallet(profile)),funds(amount))
    await f.ok(requests[1-winner])
    assert.deepEqual(await f.ok(wallet(profile)),funds(0,amount))
  }
})

test('rider and driver histories require their own credentials and never include active trips', async () => {
  const f = fixture()
  const profile = token()
  const stranger = token()
  const { ride: request } = await f.ok({ action: 'create', token: rider, historyToken: profile, plan, riderName: 'Casey' })
  const { id } = request
  const empty = async query => assert.deepEqual(await f.ok(query), { rides: [] })
  await empty(riderHistory(profile))
  for (const action of ['accept', 'arrive', 'start']) {
    await f.ok({ action, ...driver, id, driver: car })
    await empty(riderHistory(profile))
    await empty(driverHistory())
  }
  const { ride: first } = await f.ok(await f.authorizeFinish(id))
  const { ride: second } = await f.ok({ action: 'create', token: secondRider, historyToken: stranger, plan })
  const separate = await complete(f, second.id, otherDriver)
  await f.denied({ action: 'driverHistory', token: driver.token }, 403)
  await f.denied(driverHistory({ key: token(), token: driver.token }), 403)
  await f.denied({ action: 'status', token: profile, id }, 404)
  await empty(driverHistory({ key, token: profile }))
  await empty(riderHistory(driver.token))
  await empty(riderHistory(rider))
  await empty(riderHistory(token()))
  assert.deepEqual((await f.ok(riderHistory(profile))).rides, [riderCopy(first)])
  assert.deepEqual((await f.ok(driverHistory())).rides, [first])
  assert.deepEqual((await f.ok(riderHistory(stranger))).rides, [riderCopy(separate)])
  assert.deepEqual((await f.ok(driverHistory(otherDriver))).rides, [separate])
})

test('one rider profile groups finished, cancelled and expired requests newest first, excluding open requests', async () => {
  const f = fixture()
  const historyToken = token()
  const book = async person => (await f.ok({ action: 'create', token: person, historyToken, plan })).ride
  const completed = await complete(f, (await book(rider)).id)
  f.advance(100)
  const assigned = await book(secondRider)
  await f.ok(accept(assigned.id))
  const cancelled = (await f.ok({ action: 'cancelDriver', ...driver, id: assigned.id })).ride
  assert.deepEqual((await f.ok(riderHistory(historyToken))).rides.map(r=>r.id),[completed.id])
  await f.ok({action:'cancel',token:secondRider})
  f.advance(100)
  const unanswered = await book(token())
  f.legacySearch(unanswered.id)
  f.advance(3 * 60_000)
  const anonymous = token()
  await book(anonymous)
  const withdrawn = (await f.ok({ action: 'cancel', token: anonymous })).ride
  await book(token())
  const history = (await f.ok(riderHistory(historyToken))).rides
  assert.deepEqual(history.map(r => r.id), [withdrawn.id, unanswered.id, cancelled.id, completed.id])
  assert.deepEqual(history.map(r => r.status), ['cancelled', 'expired', 'cancelled', 'completed'])
  assert.deepEqual((await f.ok(driverHistory())).rides, [cancelled, completed])
})

test('old unpaid rides remain collectible and rateable after new writes and the former 30-day limit', async () => {
  const f = fixture()
  const profile = token()
  const { ride } = await f.ok({ action: 'create', token: rider, historyToken: profile, plan })
  f.advance(60_000)
  assert.equal((await f.list()).rides[0].id,ride.id)
  const unpaid = await complete(f, ride.id)
  f.advance(month + hour)
  await f.create(secondRider)
  assert.deepEqual(await f.ok(driverHistory()), { rides: [unpaid] })
  assert.deepEqual(await f.ok(riderHistory(profile)), { rides: [riderCopy(unpaid)] })
  await f.denied(collect(ride.id, 'cash', otherDriver), 403)
  await f.denied(rate(secondRider, ride.id, 1))
  const { ride: paid } = await f.ok(collect(ride.id, 'transfer'))
  assert.deepEqual(paid, { ...unpaid, fare: { ...unpaid.fare, method: 'transfer', paidAt: f.clock() } })
  const rated = { ...riderCopy(paid), rating: 5 }
  assert.deepEqual((await f.ok(rate(profile, ride.id, 5))).ride, rated)
  f.advance(month * 24)
  await f.create(token())
  assert.deepEqual(await f.status(), rated)
  assert.deepEqual((await f.ok(collect(ride.id))).ride, paid)
  assert.deepEqual(await f.ok(riderHistory(profile)), { rides: [rated] })
  assert.deepEqual(await f.ok(driverHistory()), { rides: [paid], ratingSummary: { count: 1, average: 5 } })
})

async function closedTrips(profile, count) {
  const seed = fixture()
  const { ride } = await seed.ok({ action: 'create', token: rider, historyToken: profile, plan })
  await complete(seed, ride.id)
  const [row] = seed.snapshot()
  return Array.from({ length: count }, (_, i) => {
    const trip = token()
    // Equal closing times across boundaries exercise stable pagination.
    const expiresAt = seed.clock() - 2 * month + Math.floor(i / 2) * hour
    return { ...row, id: hash('trip:' + trip).slice(0, 24), owner: hash('rider:' + trip),
      createdAt: expiresAt - 60_000, expiresAt }
  })
}

test('wallet balance covers every history page and excludes credits for other riders served by the same driver', async () => {
  const profile = token()
  const own = await closedTrips(profile, 51)
  const [outside] = await closedTrips(secondRider, 1)
  const f = fixture([...own, outside])
  for (const [trip, extra] of [[own[0], 133], [own.at(-1), 1], [outside, 900]]) {
    await f.ok({ ...collect(trip.id), cashReceivedCents: trip.fare.totalCents + extra })
  }
  const first = await f.ok(riderHistory(profile))
  assert.equal(first.rides.length, 50)
  const last = await f.ok({ ...riderHistory(profile), cursor: first.nextCursor })
  assert.equal(last.rides.length, 1)
  assert.equal(first.rides[0].fare.walletCreditCents, 1)
  assert.equal(last.rides[0].fare.walletCreditCents, 133)
  assert.equal(first.walletBalanceCents, 134)
  assert.equal(last.walletBalanceCents, 134)
  assert.equal((await f.ok(riderHistory(secondRider))).walletBalanceCents, 900)
  const { earningsSummary } = await f.ok(driverHistory())
  assert.equal(earningsSummary.grossCents, own[0].fare.totalCents * 3)
  assert.equal(earningsSummary.netCents, own[0].earnings.netCents * 3)
})

test('wallet-only history pages just the rider’s credits by payment time, including late collections', async () => {
  const profile = token()
  const own = await closedTrips(profile, 54)
  const [outside] = await closedTrips(secondRider, 1)
  const credits = own.slice(0, 51)
  const now = Date.now()
  // The oldest trip was paid last. Three more recent trips have no credit.
  for (const [i, record] of [...credits, outside].entries()) {
    const extra = i + 1
    record.fare = {
      ...record.fare, method: 'cash', paidAt: now - i * 1000,
      cashReceivedCents: record.fare.totalCents + extra, walletCreditCents: extra,
    }
  }
  own[51].fare = { ...own[51].fare, method: 'cash', paidAt: now }
  own[52].fare = { ...own[52].fare, method: 'transfer', paidAt: now }
  const f = fixture([...own, outside])
  const query = { ...riderHistory(profile), walletOnly: true }
  const first = await f.ok(query)
  assert.equal(first.nextCursor, credits[49].id)
  const last = await f.ok({ ...query, cursor: first.nextCursor })
  assert.equal(last.nextCursor, undefined)
  assert.deepEqual([...first.rides, ...last.rides].map(r => r.id), credits.map(r => r.id))
  const balance = credits.reduce((sum, r) => sum + r.fare.walletCreditCents, 0)
  for (const page of [first, last]) assert.equal(page.walletBalanceCents, balance)
  assert.deepEqual(await f.ok({ ...query, token: token() }), { rides: [] })
  for (const record of [outside, own[51], own[52], own[53]]) {
    await f.denied({ ...query, cursor: record.id }, 400)
  }
  await f.denied({ ...query, token: secondRider, cursor: first.nextCursor }, 400)
  assert.deepEqual(await f.ok({ ...driverHistory(), walletOnly: true }), await f.ok(driverHistory()))
  assert.equal(f.version(), 0)
})

test('both histories page past 100 rides and keep all-time summaries private across fleet writes beyond 2,000 rides', async () => {
  const profile = token()
  const own = await closedTrips(profile, 105)
  const oldest = own[0]
  oldest.fare = { ...legacyFare, method: 'cash', paidAt: oldest.expiresAt }
  delete oldest.earnings
  oldest.rating = 5
  oldest.riderRating = 4
  own[1].fare = { ...gstOnlyFare, method: 'cash', paidAt: own[1].expiresAt }
  own[1].earnings = gstOnlyEarnings
  const newest = own.at(-1)
  // Keep all three historic pricing versions in the original currency.
  newest.fare = { ...gstOnlyFare, price: '$20–$26', insurancePercent: 12, insuranceCents: 219, totalCents: 2279,
    method: 'transfer', paidAt: newest.expiresAt }
  newest.earnings = { ...gstOnlyEarnings, insurancePercent: 12, insuranceCents: 158, netCents: 1159 }
  newest.rating = 2
  newest.riderRating = 5
  // More recent rides for a different rider and driver used to evict the entire
  // profile when the fleet wrote its next snapshot.
  const outsiders = Array.from({ length: 2001 }, (_, i) => ({
    ...newest, id: hash('outsider:' + i).slice(0, 24), owner: hash('rider:' + i),
    historyOwner: hash('history:' + secondRider), driverHash: hash('driver:' + otherDriver.token),
    createdAt: newest.expiresAt + i, expiresAt: newest.expiresAt + i + 60_000, rating: 1, riderRating: 1,
  }))
  const f = fixture([...own, ...outsiders])
  const histories = [riderHistory(profile), driverHistory()]
  const first = await Promise.all(histories.map(query => f.ok(query)))
  const requestToken=token()
  const { ride } = await f.ok({ action: 'create', token: requestToken, historyToken: profile, plan })
  await f.ok(accept(ride.id))
  await f.ok({ action: 'cancelDriver', ...driver, id: ride.id })
  await f.ok({action:'cancel',token:requestToken})
  assert.equal(f.snapshot().length, own.length + outsiders.length + 1)

  for (const [i, query] of histories.entries()) {
    const pages = [first[i]]
    for (const size of [50, 5]) {
      const { nextCursor } = pages.at(-1)
      assert.equal(typeof nextCursor, 'string')
      const page = await f.ok({ ...query, cursor: nextCursor })
      assert.equal(page.rides.length, size)
      pages.push(page)
    }
    assert.equal(pages[0].rides.length, 50)
    assert.ok(!('nextCursor' in pages[2]))
    assert.deepEqual(pages.flatMap(page => page.rides.map(r => r.id)), own.map(r => r.id).reverse())
    assert.equal((await f.ok(query)).rides[0].id, ride.id)
    if (query.action === 'driverHistory') {
      assert.equal(pages[0].rides[0].riderRating, 5)
      assert.equal(pages[2].rides.at(-1).riderRating, 4)
      for (const page of pages) {
        assert.deepEqual(page.ratingSummary, { count: 2, average: 3.5 })
        assert.deepEqual(page.earningsSummary, {
          count: 3, fareCents: 5469, grossCents: 6162, riderGstCents: 474, riderInsuranceCents: 219,
          riderAirportCents: 0, feeCents: 546, driverGstCents: 466, driverInsuranceCents: 158,
          driverAirportCents: 0, netCents: 4299,
        })
      }
    } else {
      for (const page of pages) assert.deepEqual(page.riderRatingSummary, { count: 2, average: 4.5 })
      assert.equal(pages[0].rides[0].rating, 2)
      assert.equal(pages[2].rides.at(-1).rating, 5)
    }
  }
})

test('history rejects invalid, stale and unrelated cursors and omits the cursor on a full last page', async () => {
  const profile = token()
  const rows = await closedTrips(profile, 100)
  const f = fixture(rows)
  const stale = fixture([])
  for (const [query, stranger] of [[riderHistory(profile), riderHistory(secondRider)], [driverHistory(), driverHistory(otherDriver)]]) {
    const { nextCursor } = await f.ok(query)
    assert.equal(typeof nextCursor, 'string')
    const continuation = { ...query, cursor: nextCursor }
    const page = await f.ok(continuation)
    assert.equal(page.rides.length, 50)
    assert.ok(!('nextCursor' in page))
    await stale.denied(continuation)
    await f.denied({ ...stranger, cursor: nextCursor })
    for (const cursor of ['', 'unknown', null, false, 50, {}, [nextCursor]]) {
      await f.denied({ ...query, cursor })
    }
  }
  assert.equal(f.version(), 0)
})

test('malformed history credentials are rejected before a ride is created or history is read', async () => {
  const f = fixture()
  for (const invalid of ['', 'z'.repeat(64), 'A'.repeat(64), token().slice(1), token() + '0', null, false, 1, {}, [token()]]) {
    await f.denied({ action: 'create', token: rider, plan, historyToken: invalid }, 401)
    await f.denied(riderHistory(invalid), 401)
    await f.denied(driverHistory({ token: invalid, key }), 401)
  }
  assert.equal(f.version(), 0)
  assert.deepEqual((await f.list()).rides, [])
})

test('all categories lock rider insurance on the subtotal and driver insurance after commission and GST', async () => {
  const cases = [
    // Class, subtotal, rider GST and insurance, commission % and fee, driver GST % and tax, driver insurance, net.
    [0, 40600, 5278, 4872, 15,  6090, 15,  5177, 3520, 25813], // Standard
    [1, 51562, 6703, 6187, 25, 12891, 25,  9668, 3480, 25523], // Comfort
    [2, 63742, 8286, 7649, 30, 19123, 30, 13386, 3748, 27485], // XL
    [3, 44660, 5806, 5359, 20,  8932, 20,  7146, 3430, 25152], // Electric
    [4, 22330, 2903, 2680,  5,  1117, 15,  3182, 2164, 15867], // Bike
    [5, 30450, 3959, 3654, 10,  3045, 15,  4111, 2795, 20499], // Rickshaw
  ]
  for (const [vehicle, subtotal, riderTax, riderInsurance, percent, feeCents, gstPercent, gstCents, insuranceCents, netCents] of cases) {
    const f = fixture()
    const expected = { percent, feeCents, gstPercent, gstCents, insurancePercent: 12, insuranceCents, netCents }
    const fake = { percent: 0, feeCents: 0, gstPercent: 0, gstCents: 0, insurancePercent: 0, insuranceCents: 0, netCents: 999999 }
    const spoof = { ...fake, earnings: fake, fare: {totalCents: 999999, earnings: fake} }
    const request = { action: 'create', token: rider, ...spoof, plan: { ...plan, vehicle, riders: 1, ...spoof } }
    const { ride: created } = await f.ok(request)
    const { id } = created
    checkQuote(created, subtotal, riderTax, riderInsurance)
    assert.deepEqual(f.snapshot()[0].earnings, expected)
    assert.deepEqual((await f.ok({ ...request, plan: { ...plan, riders: 1, vehicle: (vehicle + 1) % 6 } })).ride, created)
    const [offer] = (await f.list(vehicle)).rides
    checkQuote(offer, subtotal, riderTax, riderInsurance)
    assert.deepEqual(offer.earnings, expected)
    for (const action of ['accept', 'arrive', 'start', 'finish', 'collect']) {
      const command = { action, ...driver, id, ...spoof, driver: { ...car, vehicle, ...spoof }, method: 'cash' }
      if (action === 'finish') command.otp = (await f.authorizeFinish(id)).otp
      const { ride } = await f.ok(command)
      assert.deepEqual(ride.earnings, expected)
      assert.equal(ride.earnings.feeCents + ride.earnings.gstCents + ride.earnings.insuranceCents + ride.earnings.netCents, subtotal)
      assert.deepEqual((await f.ok(command)).ride, ride)
      assert.deepEqual(await f.status(), riderCopy(ride))
      if (ride.status === 'completed') {
        noQuote(ride)
        assert.equal(ride.fare.currency, 'PKR')
        assert.equal(ride.fare.km, 6.8)
        assert.equal(ride.fare.subtotalCents, subtotal)
        assert.equal(ride.fare.gstPercent, 13)
        assert.equal(ride.fare.gstCents, riderTax)
        assert.equal(ride.fare.insurancePercent, 12)
        assert.equal(ride.fare.insuranceCents, riderInsurance)
        assert.equal(ride.fare.airportPercent, undefined)
        assert.equal(ride.fare.airportCents, undefined)
        assert.equal(ride.fare.totalCents, subtotal + riderTax + riderInsurance)
        assert.equal(!!ride.fare.paidAt, action === 'collect')
        assert.deepEqual((await f.ok(driverHistory())).rides, [ride])
        assert.deepEqual((await f.ok(driverHistory(otherDriver))).rides, [])
        assert.deepEqual((await f.ok(riderHistory(rider))).rides, [riderCopy(ride)])
      } else {
        checkQuote(ride, subtotal, riderTax, riderInsurance)
        assert.deepEqual((await f.list(vehicle)).ride, ride)
      }
    }
  }
})

const airportPickup = { ...plan.pickup, name: 'Example International Airport' }
const airportDropoff = { ...plan.dropoff, name: 'Regional Airport' }
const terminalAddress = { ...plan.pickup, name: 'Terminal B', address: 'Allama Iqbal International Airport, Lahore' }
const terminalKind = { ...plan.dropoff, name: 'Terminal A', kind: 'airport' }
// A renamed pin at Lahore airport must still qualify on coordinates alone.
const lhePin = { lat: 31.5216, lon: 74.4036, name: 'Meeting point', address: '', airport: false, isAirport: false }
const denyAirport = {
  airport: false, isAirport: false, airportCents: 0, airportPercent: 0,
  quoteAirportCents: 0, quoteAirportPercent: 0, fare: { totalCents: 1, airportCents: 0 },
  earnings: { netCents: 99999, airportCents: 0 },
}

test('Bike and Rickshaw cannot enter the airport queue via a renamed pin, false flags or a fake price', async () => {
  for (const vehicle of [4, 5]) {
    const f = fixture()
    for (const route of [
      { pickup: airportPickup }, { dropoff: airportDropoff },
      { pickup: terminalAddress }, { dropoff: terminalKind },
      { pickup: lhePin }, { dropoff: lhePin }, { pickup: airportPickup, dropoff: airportDropoff },
    ]) {
      await f.denied({
        action: 'create', token: rider, ...denyAirport,
        plan: { ...plan, ...route, vehicle, riders: 1, ...denyAirport },
      }, 400)
    }
    assert.equal(f.version(), 0)
    assert.deepEqual((await f.list(vehicle)).rides, [])
    const normal = await f.create(rider, {
      vehicle, riders: 1, pickup: { ...plan.pickup, name: 'Airport Hotel', address: '100 Airport Blvd' },
    })
    assert.equal(normal.status, 'searching')
    assert.equal(normal.quoteAirportCents, undefined)
  }
})

test('cancelled airport requests leave no fees or receipts behind', async () => {
  const f = fixture()
  const { id } = await f.create(rider, { dropoff: lhePin })
  for (const vehicle of [4, 5]) {
    assert.deepEqual((await f.list(vehicle)).rides, [])
    await f.denied(accept(id, driver, { ...car, vehicle }))
  }
  await f.ok(accept(id))
  const { ride } = await f.ok({ action: 'cancel', token: rider })
  noQuote(ride)
  assert.equal(ride.fare, undefined)
  const { cancellation, ...driverRecord } = ride
  assert.equal(cancellation.chargeCents, 0)
  assert.deepEqual(await f.ok(driverHistory()), { rides: [driverRecord] })
  assert.deepEqual(await f.ok(riderHistory(rider)), { rides: [ride] })
  await f.denied(collect(id), 409)
})

test('airport rides charge once per trip on the rider subtotal and on driver earnings after insurance', async () => {
  const cases = [
    // Class, endpoints, subtotal, rider GST, insurance, airport fee, driver airport fee, final net.
    [0, { pickup: airportPickup }, 40600, 5278, 4872, 4060, 1291, 24522],
    [1, { dropoff: airportDropoff }, 51562, 6703, 6187, 5156, 1276, 24247],
    [2, { pickup: airportPickup, dropoff: airportDropoff }, 63742, 8286, 7649, 6374, 1374, 26111],
    [0, { pickup: terminalAddress }, 40600, 5278, 4872, 4060, 1291, 24522],
    [0, { dropoff: terminalKind }, 40600, 5278, 4872, 4060, 1291, 24522],
    [3, { pickup: lhePin }, 70840, 9209, 8501, 7084, 1995, 37902],
    [0, { dropoff: lhePin }, 44200, 5746, 5304, 4420, 1405, 26697],
  ]
  for (const [vehicle, route, subtotal, tax, insurance, riderFee, driverFee, net] of cases) {
    const f = fixture()
    const { ride: request } = await f.ok({
      action: 'create', token: rider, ...denyAirport, plan: { ...plan, ...route, vehicle, ...denyAirport },
    })
    const { id } = request
    checkQuote(request, subtotal, tax, insurance, riderFee)
    const [offer] = (await f.list(vehicle)).rides
    checkQuote(offer, subtotal, tax, insurance, riderFee)
    assert.equal(offer.earnings.airportPercent, 5)
    assert.equal(offer.earnings.airportCents, driverFee)
    assert.equal(offer.earnings.netCents, net)
    const { feeCents, gstCents, insuranceCents } = offer.earnings
    assert.equal(feeCents + gstCents + insuranceCents + driverFee + net, subtotal)
    for (const action of ['accept', 'arrive', 'start']) {
      const { ride } = await f.ok({ action, id, ...driver, driver: { ...car, vehicle }, ...denyAirport })
      checkQuote(ride, subtotal, tax, insurance, riderFee)
      assert.deepEqual(ride.earnings, offer.earnings)
      assert.deepEqual(await f.status(), riderCopy(ride))
    }
    const { ride: closed } = await f.ok({ ...await f.authorizeFinish(id), ...denyAirport })
    noQuote(closed)
    assert.equal(closed.fare.airportPercent, 10)
    assert.equal(closed.fare.airportCents, riderFee)
    assert.equal(closed.fare.totalCents, request.quoteCents)
    assert.deepEqual(closed.earnings, offer.earnings)
    const { ride: paid } = await f.ok({ ...collect(id), ...denyAirport })
    assert.deepEqual(paid, { ...closed, fare: { ...closed.fare, method: 'cash', paidAt: f.clock() } })
    assert.deepEqual((await f.ok(collect(id, 'transfer'))).ride, paid)
    assert.deepEqual(await f.ok(riderHistory(rider)), { rides: [riderCopy(paid)] })
    assert.deepEqual(await f.ok(driverHistory()), { rides: [paid] })
  }
})

test('pre-existing airport bookings retain their stored fares and payouts in mixed paid summaries', async () => {
  const seed = fixture()
  const { id } = await seed.create()
  const [old] = seed.snapshot()
  // The old fare was fixed before airport fees existed, for the same route.
  old.plan.pickup = airportPickup
  const f = fixture([old, ...await closedTrips(token(), 50)])
  checkQuote(await f.status(), 40600, 5278, 4872)
  const original = await complete(f, id)
  assert.deepEqual(original.fare, old.fare)
  assert.deepEqual(original.earnings, old.earnings)
  const { ride: paid } = await f.ok(collect(id))
  assert.deepEqual(paid.fare, { ...old.fare, method: 'cash', paidAt: f.clock() })
  assert.deepEqual(paid.earnings, old.earnings)
  f.advance(1000)
  const current = await f.create(secondRider, { pickup: airportPickup })
  checkQuote(current, 40600, 5278, 4872, 4060)
  await complete(f, current.id)
  const unpaidSummary = (await f.ok(driverHistory())).earningsSummary
  assert.equal(unpaidSummary.riderAirportCents, 0)
  assert.equal(unpaidSummary.driverAirportCents, 0)
  await f.ok(collect(current.id))
  assert.deepEqual((await f.ok(driverHistory())).earningsSummary, {
    count: 2, fareCents: 81200, grossCents: 105560, riderGstCents: 10556, riderInsuranceCents: 9744,
    riderAirportCents: 4060, feeCents: 12180, driverGstCents: 10354, driverInsuranceCents: 7040,
    driverAirportCents: 1291, netCents: 50335,
  })
  assert.deepEqual((await f.ok(collect(id, 'transfer'))).ride, paid)
  assert.deepEqual(await f.ok(riderHistory(rider)), { rides: [riderCopy(paid)] })
})

test('a half-paisa commission rounds up before computing driver GST on the remainder', async () => {
  const f = fixture()
  const request = await f.create(rider, { dropoff: { ...plan.dropoff, lat: 31.505432, lon: plan.pickup.lon } })
  checkQuote(request, 18650, 2425, 2238)
  assert.deepEqual((await f.list()).rides[0].earnings, {
    percent: 15, feeCents: 2798, gstPercent: 15, gstCents: 2378, insurancePercent: 12, insuranceCents: 1617, netCents: 11857,
  })
})

test('a stored commission is honored even when it differs from today’s rate', async () => {
  const prior = fixture()
  const { id } = await prior.create()
  const [record] = prior.snapshot()
  const original = { percent: 10, feeCents: 182, netCents: 1641 }
  const f = fixture([{ ...record, fare: legacyFare, earnings: original }])
  assert.deepEqual((await f.list()).rides[0].earnings, original)
  assert.deepEqual((await complete(f, id)).earnings, original)
  assert.deepEqual((await f.ok(collect(id))).ride.earnings, original)
  assert.deepEqual((await f.ok(driverHistory())).rides[0].earnings, original)
})

test('pre-commission requests, active assignments and old receipts are never charged retroactively', async () => {
  const prior = fixture()
  const { id } = await prior.create()
  const snapshotWithoutCommission = () => prior.snapshot().map(row => ({ ...riderCopy(row), fare: legacyFare }))
  const legacy = fixture(snapshotWithoutCommission())
  assert.equal((await legacy.list()).rides[0].earnings, undefined)
  assert.equal((await complete(legacy, id)).earnings, undefined)
  assert.equal((await legacy.ok(collect(id))).ride.earnings, undefined)

  await prior.ok(accept(id))
  const active = fixture(snapshotWithoutCommission().map(({ fare, ...row }) => row))
  assert.equal((await active.list()).ride.earnings, undefined)
  for (const action of ['arrive','start','finish']) {
    const command = action === 'finish' ? await active.authorizeFinish(id) : {action, id, ...driver}
    assert.equal((await active.ok(command)).ride.earnings, undefined)
  }
  const completed = fixture(active.snapshot())
  const receipt = (await completed.ok(collect(id, 'transfer'))).ride
  assert.equal(receipt.earnings, undefined)
  assert.deepEqual(receipt.fare, { ...legacyFare, method: 'transfer', paidAt: completed.clock() })
  const settled = fixture(completed.snapshot())
  assert.deepEqual((await settled.ok(collect(id))).ride, receipt)
  assert.deepEqual((await settled.ok(driverHistory())).rides, [receipt])
  assert.deepEqual(await settled.status(), receipt)
  assert.equal(settled.version(), 0)
})

test('legacy receipts preserve the original untaxed fare and earnings on both sides of a new booking', async () => {
  const prior = fixture()
  await complete(prior, (await prior.create()).id)
  const [row] = prior.snapshot()
  const fare = { ...legacyFare, method: 'cash', paidAt: row.expiresAt }
  const earnings = { percent: 15, feeCents: 273, netCents: 1550 }
  const f = fixture([{ ...row, fare, earnings }])
  f.advance(month * 6)
  const booking = await f.create(secondRider)
  checkQuote(booking, 40600, 5278, 4872)
  const { ride } = await f.ok(collect(row.id, 'transfer'))
  assert.deepEqual(ride.fare, fare)
  assert.deepEqual(ride.earnings, earnings)
  assert.deepEqual(await f.status(), riderCopy(ride))
  assert.deepEqual(await f.ok(riderHistory(rider)), { rides: [riderCopy(ride)] })
  assert.deepEqual(await f.ok(driverHistory()), { rides: [ride] })
  assert.deepEqual(f.snapshot()[0], { ...row, fare, earnings })
})

test('GST-only bookings keep the original quote, receipt and payout without retroactive insurance', async () => {
  const seed = fixture()
  const { id } = await seed.create()
  const [row] = seed.snapshot()
  const f = fixture([{ ...row, fare: gstOnlyFare, earnings: gstOnlyEarnings }])
  const checkOriginal = ride => {
    assert.equal(ride.quoteCents, 2060)
    assert.equal(ride.quoteSubtotalCents, 1823)
    assert.equal(ride.quoteGstCents, 237)
    assert.equal(ride.quoteGstPercent, 13)
    assert.ok(!('quoteInsuranceCents' in ride))
    assert.ok(!('quoteInsurancePercent' in ride))
  }
  checkOriginal(await f.status())
  const [offer] = (await f.list()).rides
  checkOriginal(offer)
  assert.deepEqual(offer.earnings, gstOnlyEarnings)
  for (const action of ['accept', 'arrive', 'start']) {
    const { ride } = await f.ok({ action, ...driver, id, driver: car })
    checkOriginal(ride)
    assert.deepEqual(ride.earnings, gstOnlyEarnings)
  }
  const { ride: unpaid } = await f.ok(await f.authorizeFinish(id))
  assert.deepEqual(unpaid.fare, gstOnlyFare)
  assert.deepEqual(unpaid.earnings, gstOnlyEarnings)
  f.advance(month * 2)
  const { ride: paid } = await f.ok(collect(id))
  assert.deepEqual(paid, { ...unpaid, fare: { ...gstOnlyFare, paidAt: f.clock(), method: 'cash' } })

  const restored = fixture(f.snapshot())
  checkQuote(await restored.create(secondRider), 40600, 5278, 4872)
  assert.deepEqual((await restored.ok(collect(id, 'transfer'))).ride, paid)
  assert.deepEqual(await restored.status(), riderCopy(paid))
  assert.deepEqual(await restored.ok(riderHistory(rider)), { rides: [riderCopy(paid)] })
  assert.deepEqual(await restored.ok(driverHistory()), { rides: [paid] })
  assert.deepEqual(restored.snapshot()[0], f.snapshot()[0])
})

test('only the rider history owner can rate a completed ride with an integer from one to five', async () => {
  const f = fixture()
  const profile = token()
  const { ride: { id } } = await f.ok({ action: 'create', token: rider, historyToken: profile, plan, rating: 5 })
  await f.denied(rate(profile, id, 4), 409)
  for (const action of ['accept', 'arrive', 'start']) {
    await f.ok({ action, id, ...driver, driver: car })
    await f.denied(rate(profile, id, 4), 409)
  }
  const {ride} = await f.ok({ ...await f.authorizeFinish(id), rating: 5 })
  const writes = f.version()
  for (const secret of [rider, secondRider, driver.token, token()]) {
    await f.denied({ ...rate(secret, id, 5), historyToken: profile, key })
  }
  await f.denied(rate(profile, 'missing', 4))
  for (const value of [undefined, null, false, true, '3', 0, -1, 6, 2.5, [3], {}]) {
    await f.denied(rate(profile, id, value), 400)
  }
  assert.equal(f.version(), writes)
  assert.equal((await f.status()).rating, undefined)
  assert.deepEqual(await f.ok(driverHistory()), { rides: [ride] })

  const first = await f.ok({ ...rate(profile, id, 1), earnings: {}, fare: { totalCents: 1, paidAt: 1 } })
  assert.deepEqual(first.ride, { ...riderCopy(ride), rating: 1 })
  assert.deepEqual(await f.ok(rate(profile, id, 1)), first)
  assert.equal(f.version(), writes + 1)
  assert.deepEqual((await f.ok(driverHistory())).ratingSummary, { count: 1, average: 1 })
  const update = await f.ok(rate(profile, id, 5))
  assert.deepEqual(update.ride, { ...first.ride, rating: 5 })
  assert.deepEqual(await f.status(), update.ride)
  assert.deepEqual(await f.ok(riderHistory(profile)), { rides: [update.ride] })
  assert.deepEqual(await f.ok(driverHistory()), { rides: [ride], ratingSummary: { count: 1, average: 5 } })
  assert.deepEqual((await f.ok({ action: 'finish', id, ...driver })).ride, ride)
})

test('cancelled and expired rides persist without ratings, and old completed ratings can be edited', async () => {
  const f = fixture()
  const profile = token()
  const book = async (person=token()) => (await f.ok({ action: 'create', token: person, historyToken: profile, plan })).ride
  const cancelled = await book(rider)
  await f.ok(accept(cancelled.id))
  await f.ok({ action: 'cancelDriver', id: cancelled.id, ...driver })
  await f.denied(rate(profile, cancelled.id, 1), 409)
  await f.ok({action:'cancel',token:rider})
  const expired = await book()
  f.legacySearch(expired.id)
  f.advance(3 * 60_000)
  await f.denied(rate(profile, expired.id, 4), 409)
  assert.equal((await f.ok(driverHistory())).ratingSummary, undefined)
  const { id } = await complete(f, (await book()).id)
  f.advance(month - 1)
  await f.ok(rate(profile, id, 5))
  assert.deepEqual((await f.ok(driverHistory())).ratingSummary, { count: 1, average: 5 })
  f.advance(month)
  await f.ok(rate(profile, id, 2))
  await f.denied(rate(profile, cancelled.id, 5), 409)
  await f.denied(rate(profile, expired.id, 5), 409)
  const history = await f.ok(driverHistory())
  assert.deepEqual(history.ratingSummary, { count: 1, average: 2 })
  assert.deepEqual(history.rides.map(r => r.id), [id, cancelled.id])
  assert.deepEqual((await f.ok(riderHistory(profile))).rides.map(r => r.id), [id, expired.id, cancelled.id])
})

test('driver rating summaries isolate assignments and omit unrated rides, with edits counted once', async () => {
  const f = fixture()
  const profile = token()
  const book = async who => {
    const { ride } = await f.ok({ action: 'create', token: token(), historyToken: profile, plan })
    return complete(f, ride.id, who)
  }
  const first = await book(driver)
  await book(driver)
  assert.equal((await f.ok(driverHistory())).ratingSummary, undefined)
  await f.ok(rate(profile, first.id, 5))
  await f.ok(rate(profile, (await book(driver)).id, 4))
  await f.ok(rate(profile, (await book(driver)).id, 4))
  await f.ok(rate(profile, (await book(otherDriver)).id, 1))
  assert.deepEqual((await f.ok(driverHistory())).ratingSummary, { count: 3, average: 4.3 })
  await f.ok(rate(profile, first.id, 3))
  assert.deepEqual((await f.ok(driverHistory())).ratingSummary, { count: 3, average: 3.7 })
  assert.deepEqual((await f.ok(driverHistory(otherDriver))).ratingSummary, { count: 1, average: 1 })
  assert.deepEqual(await f.ok(driverHistory({ key, token: token() })), { rides: [] })
  await f.denied(driverHistory({ key: token(), token: driver.token }), 403)
})

test('only the assigned driver can review their rider, only after completion, with one editable score', async () => {
  const f = fixture()
  const profile = token()
  const { ride: { id } } = await f.ok({ action:'create', token:rider, historyToken:profile, plan, riderRating:5 })
  await f.denied(rateRider(id, 5))
  for (const step of [accept(id), {action:'arrive', ...driver, id}, {action:'start', ...driver, id}]) {
    await f.ok(step)
    await f.denied(rateRider(id, 5), 409)
  }
  const {ride} = await f.ok({...await f.authorizeFinish(id), riderRating:5})
  assert.equal(ride.riderRating, undefined)
  assert.equal((await f.ok(riderHistory(profile))).riderRatingSummary, undefined)
  const writes = f.version()
  for (const who of [otherDriver, { ...driver, key:token() }, { token:rider, key }, { token:profile, key }, { token:driver.token }]) {
    await f.denied(rateRider(id, 5, who))
  }
  await f.denied(rateRider('missing', 3))
  for (const score of [undefined, null, false, true, '4', 0, -1, 6, 3.5, [4], {}]) {
    await f.denied(rateRider(id, score), 400)
  }
  assert.equal(f.version(), writes)
  const first = await f.ok({ ...rateRider(id, 1), fare:{paidAt:1}, earnings:{netCents:1}, riderRating:5 })
  assert.deepEqual(first.ride, {...ride, riderRating:1})
  assert.deepEqual(await f.ok(rateRider(id, 1)), first)
  assert.equal(f.version(), writes+1)
  assert.deepEqual((await f.ok(riderHistory(profile))).riderRatingSummary, { count:1, average:1 })
  f.advance(month*2)
  const {ride:updated} = await f.ok(rateRider(id, 5))
  assert.deepEqual(updated, {...ride, riderRating:5})
  assert.deepEqual(await f.status(), riderCopy(ride))
  assert.deepEqual(await f.ok(riderHistory(profile)), {rides:[riderCopy(ride)], riderRatingSummary:{count:1, average:5}})
  assert.deepEqual(await f.ok(driverHistory()), {rides:[updated]})
  assert.deepEqual(await f.ok(driverHistory(otherDriver)), {rides:[]})
  assert.deepEqual(await f.ok(riderHistory(secondRider)), {rides:[]})
})

test('cancelled and expired matches are never eligible for driver reviews', async () => {
  for (const end of ['cancel','cancelDriver','timeout']) {
    const f = fixture()
    const {id} = await f.create()
    await f.ok(accept(id))
    if (end === 'timeout') f.advance(6*hour)
    else if (end === 'cancel') await f.ok({action:'cancel',token:rider})
    else await f.ok({action:'cancelDriver', ...driver,id})
    await f.denied(rateRider(id,5),end==='cancelDriver'?403:409)
    assert.equal((await f.ok(riderHistory(rider))).riderRatingSummary, undefined)
    assert.equal((await f.ok(driverHistory())).rides[0].riderRating, undefined)
  }
})

test('two reviews and a collection survive simultaneous writes without exposing either individual review', async () => {
  const f = fixture()
  const profile = token()
  const { ride: { id } } = await f.ok({action:'create',token:rider,historyToken:profile,plan})
  const trip = await complete(f,id)
  const writes = f.version()
  await Promise.all([rateRider(id,4), rate(profile,id,2), collect(id,'transfer')].map(action=>f.ok(action)))
  assert.ok(f.conflicts() >= 2)
  assert.equal(f.version(),writes+3)
  const paid = {...trip, fare:{...trip.fare,paidAt:f.clock(),method:'transfer'}}
  const forRider = {...riderCopy(paid),rating:2}
  const forDriver = {...paid,riderRating:4}
  assert.deepEqual(await f.status(),forRider)
  assert.deepEqual(await f.ok(riderHistory(profile)), {rides:[forRider],riderRatingSummary:{count:1,average:4}})
  assert.deepEqual(await f.ok(driverHistory()), {rides:[forDriver],ratingSummary:{count:1,average:2}})
  assert.deepEqual((await f.ok(collect(id))).ride,forDriver)
  assert.deepEqual((await f.ok(rateRider(id,4))).ride,forDriver)
  assert.deepEqual((await f.ok(rate(profile,id,2))).ride,forRider)
  assert.equal(f.version(),writes+3)
})

test('rider and driver scores follow their separate identities, round to one decimal and update even after matching', async () => {
  const f = fixture()
  const profile = token()
  const stranger = token()
  const forged = { count:88, average:5 }
  const book = async (historyToken, secret=token()) => (await f.ok({
    action:'create', token:secret, historyToken, plan, riderName:'Casey',
    riderScore:forged, driverScore:forged,
  })).ride
  const first = await book(profile)
  assert.equal((await f.list()).rides[0].riderScore,undefined)
  for (const [trip,fromDriver,fromRider] of [
    [first,4,5], [await book(profile),4,3], [await book(profile),5,3],
  ]) {
    await complete(f,trip.id)
    await f.ok(rateRider(trip.id,fromDriver))
    await f.ok(rate(profile,trip.id,fromRider))
  }
  await complete(f,(await book(profile)).id) // no review on this trip
  const other = await complete(f,(await book(stranger)).id,otherDriver)
  await f.ok(rateRider(other.id,1,otherDriver))
  await f.ok(rate(stranger,other.id,2))
  const riderScore = {count:3,average:4.3}
  const driverScore = {count:3,average:3.7}
  assert.deepEqual((await f.ok(riderHistory(profile))).riderRatingSummary,riderScore)
  assert.deepEqual((await f.ok(driverHistory())).ratingSummary,driverScore)
  const next = await book(profile,rider)
  const different = await book(stranger)
  const offers = (await f.list()).rides
  assert.deepEqual(offers.find(r=>r.id===different.id).riderScore,{count:1,average:1})
  const offer = offers.find(r=>r.id===next.id)
  assert.deepEqual(offer.riderScore,riderScore)
  assert.equal(offer.riderName,undefined)
  assert.equal(offer.driverScore,undefined)
  assert.equal(offer.riderRating,undefined)
  // An existing offer changes when the rider is reviewed, even before matching.
  await f.ok(rateRider(first.id,5))
  await f.ok(rate(profile,first.id,4))
  const latestRider={count:3,average:4.7}
  const refreshed=(await f.list()).rides
  assert.deepEqual(refreshed.find(r=>r.id===next.id).riderScore,latestRider)
  assert.deepEqual(refreshed.find(r=>r.id===different.id).riderScore,{count:1,average:1})
  const {ride} = await f.ok({...accept(next.id),driverScore:forged,riderScore:forged})
  assert.deepEqual(ride.riderScore,latestRider)
  const matchedScore = {count:3,average:3.3}
  assert.deepEqual((await f.status()).driverScore,matchedScore)
  await f.ok(rate(profile,first.id,1))
  assert.deepEqual((await f.list()).ride.riderScore,latestRider)
  assert.deepEqual((await f.status()).driverScore,{count:3,average:2.3})
  await f.ok({action:'cancel',token:rider})
  const later = await book(profile,secondRider)
  assert.deepEqual((await f.list()).rides.find(r=>r.id===later.id).riderScore,{count:3,average:4.7})
  await f.ok(accept(later.id))
  const restored = fixture(f.snapshot())
  assert.deepEqual((await restored.ok({action:'status',token:secondRider})).ride.driverScore,{count:3,average:2.3})
  assert.deepEqual((await restored.list()).ride.riderScore,{count:3,average:4.7})
})

test('concurrent first ratings refresh an already accepted scheduled trip without altering its fare or state',async()=>{
  const f=fixture()
  const profile=token()
  const {id}=await complete(f,(await f.ok(book(profile))).ride.id)
  const {ride:next}=await f.ok(book(profile,{token:rider,plan:{...plan,when:f.clock()+30*60000}}))
  const accepted=(await f.ok(accept(next.id))).ride
  const riderBefore=await f.status()
  assert.equal(accepted.riderScore,undefined)
  assert.equal(riderBefore.driverScore,undefined)
  await Promise.all([f.ok(rateRider(id,4)),f.ok(rate(profile,id,2))])
  const riderScore={count:1,average:4},driverScore={count:1,average:2}
  assert.deepEqual((await f.list()).ride,{...accepted,riderScore,driverScore})
  assert.deepEqual(await f.status(),{...riderBefore,riderScore,driverScore})
  assert.deepEqual((await f.ok(driverHistory())).ratingSummary,driverScore)
  assert.deepEqual((await f.ok(riderHistory(profile))).riderRatingSummary,riderScore)
  const legacy=f.snapshot()
  const stale=legacy.find(ride=>ride.id===next.id)
  delete stale.riderScore
  stale.driverScore={count:1,average:5}
  const resumed=fixture(legacy)
  assert.deepEqual((await resumed.ok({action:'list',...driver,vehicle:0,includeScore:true})).ride.riderScore,riderScore)
  assert.deepEqual((await resumed.ok({action:'status',token:rider,includeScore:true})).ride.driverScore,driverScore)
})

test('only participants can see current counterpart averages on a completed receipt', async () => {
  const f = fixture()
  const profile = token()
  const stranger = token()
  const book = async historyToken => (await f.ok({ action:'create', token:token(), historyToken, plan })).ride
  const details = async (query, detailsId) => (await f.ok({ ...query, detailsId })).counterpartScore
  const riderQuery = riderHistory(profile)
  const driverQuery = driverHistory()
  const shared = await complete(f, (await book(profile)).id)
  for (const query of [riderQuery, driverQuery]) assert.equal(await details(query,shared.id),undefined)
  await f.ok(rate(profile,shared.id,2))
  await f.ok(rateRider(shared.id,5))

  // Each participant has a newer rating from someone else.
  const anotherRider = await complete(f, (await book(stranger)).id)
  const anotherDriver = await complete(f, (await book(profile)).id, otherDriver)
  await f.ok(rate(stranger,anotherRider.id,4))
  await f.ok(rateRider(anotherDriver.id,4,otherDriver))
  assert.deepEqual(await details(riderQuery,shared.id),{count:2, average:3})
  assert.deepEqual(await details(driverQuery,shared.id),{count:2, average:4.5})
  await f.ok(rate(stranger,anotherRider.id,5))
  await f.ok(rateRider(anotherDriver.id,1,otherDriver))
  assert.deepEqual(await details(riderQuery,shared.id),{count:2, average:3.5})
  assert.deepEqual(await details(driverQuery,shared.id),{count:2, average:3})

  const unfinished = await book(profile)
  await f.ok(accept(unfinished.id))
  for (const query of [riderQuery,driverQuery]) assert.equal(await details(query,unfinished.id),undefined)
  await f.ok({action:'cancelDriver', ...driver, id:unfinished.id})
  for (const query of [riderQuery,driverQuery]) {
    assert.equal(await details(query,unfinished.id),undefined)
    assert.equal(await details(query,'missing'),undefined)
  }
  assert.equal(await details(riderQuery,anotherRider.id),undefined)
  assert.equal(await details(driverQuery,anotherDriver.id),undefined)
  assert.equal(await details(riderHistory(stranger),shared.id),undefined)
  assert.equal(await details(driverHistory(otherDriver),shared.id),undefined)
  await f.denied({...driverQuery,key:token(),detailsId:shared.id},403)
})

test('includeScore refreshes completed receipts and both live trip scores after edits', async () => {
  const f = fixture()
  const profile = token()
  const receipt = async body => (await f.ok({...body, includeScore:true})).ride
  const {ride:{id}} = await f.ok(book(profile, {token:rider}))
  await complete(f,id)
  const driverScore = {count:1, average:2}
  const riderScore = {count:1, average:4}
  const byRider = await receipt(rate(profile,id,2))
  const byDriver = await receipt(rateRider(id,4))
  assert.equal(byRider.rating,2)
  assert.deepEqual(byRider.driverScore,driverScore)
  assert.equal(byDriver.riderRating,4)
  assert.deepEqual(byDriver.riderScore,riderScore)
  assert.equal((await f.status()).driverScore,undefined)
  assert.deepEqual((await receipt({action:'status',token:rider})).driverScore,driverScore)
  const paid = await receipt(collect(id,'transfer'))
  assert.deepEqual(paid.riderScore,riderScore)

  const {ride:next} = await f.ok(book(profile,{token:secondRider}))
  const status = {action:'status',token:secondRider}
  assert.deepEqual((await f.list()).rides[0].riderScore,riderScore)
  assert.deepEqual((await f.ok(accept(next.id))).ride.riderScore,riderScore)
  assert.deepEqual((await receipt(status)).driverScore,driverScore)

  const editedDriver = {count:1, average:5}
  const editedRider = {count:1, average:3}
  assert.deepEqual((await receipt(rate(profile,id,5))).driverScore,editedDriver)
  assert.deepEqual((await receipt(rateRider(id,3))).riderScore,editedRider)
  const version = f.version()
  assert.deepEqual((await receipt(rate(profile,id,5))).driverScore,editedDriver)
  assert.deepEqual((await receipt(rateRider(id,3))).riderScore,editedRider)
  const retry = await receipt(collect(id))
  assert.deepEqual(retry.fare,paid.fare)
  assert.deepEqual(retry.riderScore,editedRider)
  assert.equal(f.version(),version)
  assert.deepEqual((await receipt(status)).driverScore,editedDriver)
  assert.deepEqual((await f.list()).ride.riderScore,editedRider)
  const resumed=fixture(f.snapshot())
  assert.deepEqual((await resumed.ok(status)).ride.driverScore,editedDriver)
  assert.deepEqual((await resumed.list()).ride.riderScore,editedRider)

  await f.ok({action:'arrive',...driver,id:next.id})
  await f.ok({action:'start',...driver,id:next.id})
  const finished = await receipt(await f.authorizeFinish(next.id))
  assert.deepEqual(finished.riderScore,editedRider)
  assert.deepEqual((await receipt(status)).driverScore,editedDriver)
  const previous = {action:'list',...driver,vehicle:0,previousId:next.id,includeScore:true}
  assert.deepEqual((await f.ok(previous)).completedRide.riderScore,editedRider)
  assert.equal((await f.ok({...previous,...otherDriver})).completedRide,undefined)
})

test('scoresOnly includes only the caller’s own submitted stars on their selected completed receipt', async () => {
  const f = fixture()
  const profile = token()
  const stranger = token()
  const scores = (query,detailsId) => f.ok({...query,scoresOnly:true,detailsId})
  const riderQuery = riderHistory(profile)
  const driverQuery = driverHistory()
  const {id} = await complete(f,(await f.ok(book(profile))).ride.id)
  for (const query of [riderQuery,driverQuery]) assert.deepEqual(await scores(query,id),{})
  await f.ok(rate(profile,id,2))
  await f.ok(rateRider(id,5))
  const anotherRider = await complete(f,(await f.ok(book(stranger))).ride.id)
  const anotherDriver = await complete(f,(await f.ok(book(profile))).ride.id,otherDriver)
  await f.ok(rate(stranger,anotherRider.id,4))
  await f.ok(rateRider(anotherDriver.id,4,otherDriver))
  const {ride:active} = await f.ok(book(profile))
  await f.ok(accept(active.id))
  const ratingSummary = {count:2,average:3}
  const riderRatingSummary = {count:2,average:4.5}
  assert.deepEqual(await scores(riderQuery,id),{riderRatingSummary,counterpartScore:ratingSummary,submittedRating:2})
  assert.deepEqual(await scores(driverQuery,id),{ratingSummary,counterpartScore:riderRatingSummary,submittedRating:5})
  for (const detailsId of [undefined,active.id,anotherRider.id]) {
    assert.deepEqual(await scores(riderQuery,detailsId),{riderRatingSummary})
  }
  for (const detailsId of [undefined,active.id,anotherDriver.id]) {
    assert.deepEqual(await scores(driverQuery,detailsId),{ratingSummary})
  }
  const driverEdit = await f.ok({...rate(profile,id,3),includeScore:true})
  const riderEdit = await f.ok({...rateRider(id,2),includeScore:true})
  const newDriverScore = {count:2,average:3.5}
  const newRiderScore = {count:2,average:3}
  assert.deepEqual(driverEdit.ride.driverScore,newDriverScore)
  assert.deepEqual(riderEdit.ride.riderScore,newRiderScore)
  assert.deepEqual(await scores(riderQuery,id),{riderRatingSummary:newRiderScore,counterpartScore:newDriverScore,submittedRating:3})
  assert.deepEqual(await scores(driverQuery,id),{ratingSummary:newDriverScore,counterpartScore:newRiderScore,submittedRating:2})
  await f.denied({...driverQuery,key:token(),scoresOnly:true,detailsId:id},403)
})

test('simultaneous payment and rating both survive a conflicting write in either order', async () => {
  for (const ratingFirst of [true, false]) {
    const f = fixture()
    const profile = token()
    const { ride } = await f.ok({ action: 'create', token: rider, historyToken: profile, plan })
    const closed = await complete(f, ride.id)
    const paid = { ...closed, fare: { ...closed.fare, paidAt: f.clock(), method: 'transfer' } }
    const rated = { ...riderCopy(paid), rating: 3 }
    const payment = { ...collect(ride.id, 'transfer'), rating: 5 }
    const review = rate(profile, ride.id, 3)
    const writes = f.version()
    const actions = ratingFirst ? [review, payment] : [payment, review]
    await Promise.all(actions.map(action => f.ok(action)))
    assert.ok(f.conflicts() > 0)
    assert.equal(f.version(), writes + 2)
    assert.deepEqual(await f.status(), rated)
    assert.deepEqual(await f.ok(riderHistory(profile)), { rides: [rated] })
    assert.deepEqual(await f.ok(driverHistory()), { rides: [paid], ratingSummary: { count: 1, average: 3 } })
    assert.deepEqual((await f.ok(payment)).ride, paid)
    assert.deepEqual((await f.ok(review)).ride, rated)
    assert.equal(f.version(), writes + 2)
  }
})

const pickupNote = 'Meet by the east gate'
const protectedRide = { action: 'create', token: rider, plan, pickupNote, requirePin: true }
const riderMessage = (id, text = 'I am at the gate') =>
  ({ action: 'messageRider', token: rider, id, messageId: token(), text })
const driverMessage = (id, text = 'On my way') =>
  ({ action: 'messageDriver', ...driver, id, messageId: token(), text })

function noPickupDetails(result) {
  const serialized = JSON.stringify(result)
  assert.doesNotMatch(serialized, /"(pickupNote|pinRequired|requirePin|startPin|messages)"\s*:/)
  assert.ok(!serialized.includes(pickupNote))
}

test('pickup options are validated, trimmed and optional, even on unprotected rides', async () => {
  const f = fixture()
  for (const invalid of [
    { pickupNote: 'x'.repeat(201) }, { pickupNote: 33 }, { pickupNote: 'Gate\u0000B' },
    { requirePin: 'true' }, { requirePin: 0 },
  ]) await f.denied({ ...protectedRide, ...invalid }, 400)
  assert.equal(f.version(), 0)
  const note = 'N'.repeat(200)
  const { ride } = await f.ok({ ...protectedRide, pickupNote: ' ' + note + ' ', requirePin: false })
  assert.equal(ride.pickupNote, note)
  assert.equal(ride.pinRequired, undefined)
  await f.ok(accept(ride.id))
  assert.equal((await f.status()).startPin, undefined)
  await f.ok({ action: 'arrive', id: ride.id, ...driver })
  noPickupDetails(await f.ok({ action: 'start', id: ride.id, ...driver }))
  noPickupDetails(await f.ok({ action: 'create', token: secondRider, plan, pickupNote: '   ' }))
})

test('pickup note is private until assignment and the four-digit PIN stays with the rider until start', async () => {
  const f = fixture()
  const { ride } = await f.ok(protectedRide)
  const { id } = ride
  assert.equal(ride.pickupNote, pickupNote)
  assert.equal(ride.pinRequired, true)
  assert.equal(ride.startPin, undefined)
  assert.deepEqual(await f.status(), ride)
  const [offer] = (await f.list()).rides
  assert.equal(offer.id, id)
  noPickupDetails(offer)

  const accepted = (await f.ok(accept(id))).ride
  assert.equal(accepted.pinRequired, true)
  assert.equal(accepted.pickupNote, pickupNote)
  assert.deepEqual((await f.list()).ride, accepted)
  const owner = await f.status()
  const pin = owner.startPin
  assert.match(pin, /^\d{4}$/)
  assert.equal(f.snapshot()[0].startPin, undefined)
  assert.deepEqual(owner, { ...riderCopy(accepted), startPin: pin })
  assert.deepEqual((await f.ok({ ...protectedRide, requirePin: false, pickupNote: 'Changed' })).ride, owner)
  assert.deepEqual((await f.ok(accept(id))).ride, accepted)
  await f.denied({ action: 'start', ...driver, id, pin }, 409)
  const arrived = (await f.ok({ action: 'arrive', ...driver, id })).ride
  assert.equal(arrived.pickupNote, pickupNote)
  assert.equal(arrived.pinRequired, true)
  assert.deepEqual(await f.status(), { ...riderCopy(arrived), startPin: pin })
  const start = { action: 'start', ...driver, id, pin }
  await f.denied({ ...start, ...otherDriver }, 403)
  for (const invalid of [undefined, Number(pin), '123', '12345', 'abcd']) {
    await f.denied({ ...start, pin: invalid, requirePin: false }, 400)
  }
  const writes = f.version()
  const starts = await Promise.all([f.ok(start), f.ok(start)])
  assert.deepEqual(starts[0], starts[1])
  assert.equal(starts[0].ride.status, 'riding')
  noPickupDetails(starts[0])
  noPickupDetails(await f.status())
  noPickupDetails(await f.list())
  assert.deepEqual(await f.ok({ ...start, pin: undefined }), starts[0])
  assert.equal(f.version(), writes + 1)
})

test('five concurrent incorrect PINs lock the ride for exactly one minute including correct attempts', async () => {
  const f = fixture()
  const { ride: { id } } = await f.ok(protectedRide)
  await f.ok(accept(id))
  await f.ok({ action: 'arrive', ...driver, id })
  const pin = (await f.status()).startPin
  const start = { action: 'start', ...driver, id, pin }
  const wrong = { ...start, pin: pin === '0000' ? '1111' : '0000' }
  await f.denied({ ...wrong, ...otherDriver }, 403)
  const writes = f.version()
  await Promise.all(Array.from({ length: 5 }, () => f.denied(wrong, 403)))
  assert.ok(f.conflicts() > 0)
  assert.equal(f.version(), writes + 5)
  assert.equal((await f.status()).status, 'arrived')
  assert.equal((await f.status()).startPin, pin)
  await f.denied(wrong, 429)
  f.advance(59_999)
  await f.denied(start, 429)
  assert.equal(f.version(), writes + 5)
  f.advance(1)
  assert.equal((await f.ok(start)).ride.status, 'riding')
})

test('chat is restricted to the active ride token and the assigned driver with a valid fleet key', async () => {
  const f = fixture()
  const profile = token()
  const { ride: { id } } = await f.ok({ ...protectedRide, historyToken: profile })
  const passenger = riderMessage(id)
  const chauffeur = driverMessage(id)
  await f.denied(passenger, 409)
  await f.denied(chauffeur, 403)
  const other = await f.create(secondRider)
  await f.ok(accept(id))
  await f.ok(accept(other.id, otherDriver))
  const writes = f.version()
  for (const invalid of [
    { token: profile }, { token: driver.token }, { token: secondRider }, { id: other.id }, { id: undefined },
  ]) await f.denied({ ...passenger, ...invalid }, 404)
  for (const invalid of [
    { key: undefined }, { key: token() }, { token: rider }, otherDriver, { id: other.id },
  ]) await f.denied({ ...chauffeur, ...invalid }, 403)
  for (const send of [passenger, chauffeur]) {
    for (const messageId of [undefined, send.token, '0'.repeat(63), '0'.repeat(65), 'z'.repeat(64)]) {
      await f.denied({ ...send, messageId }, 400)
    }
    for (const text of [undefined, '', '   ', {}, 'x'.repeat(301), 'a\u0000b']) {
      await f.denied({ ...send, text }, 400)
    }
  }
  assert.equal(f.version(), writes)
  const sent = await f.ok(passenger)
  assert.equal(sent.ride.startPin, (await f.status()).startPin)
  assert.equal(sent.ride.messages.length, 1)
  noPickupDetails(await f.ok({ action: 'status', token: secondRider }))
  noPickupDetails(await f.ok({ action: 'list', ...otherDriver, vehicle: 0 }))
})

test('messages use the authenticated author and server clock, with idempotent retries and separate one-second limits', async () => {
  const f = fixture()
  const { id } = await f.create()
  await f.ok(accept(id))
  const passenger = { ...riderMessage(id, '  A  '), from: 'driver', at: -1 }
  const reply = { ...driverMessage(id, 'b'.repeat(300)), from: 'rider', at: 100 }
  const writes = f.version()
  const sent = await Promise.all([f.ok(passenger), f.ok(passenger)])
  assert.deepEqual(sent[0], sent[1])
  assert.ok(f.conflicts() > 0)
  const expected = [
    { id: passenger.messageId, from: 'rider', text: 'A', at: f.clock() },
    { id: reply.messageId, from: 'driver', text: reply.text, at: f.clock() },
  ]
  assert.deepEqual((await f.ok(reply)).ride.messages, expected)
  for (const request of [passenger, reply]) {
    assert.deepEqual((await f.ok({ ...request, text: 'Replaced' })).ride.messages, expected)
  }
  f.advance(999)
  await f.denied(riderMessage(id), 429)
  await f.denied(driverMessage(id), 429)
  assert.equal(f.version(), writes + 2)
  f.advance(1)
  const [first, second] = await Promise.all([f.send(riderMessage(id)), f.send(riderMessage(id))])
  assert.deepEqual([first.status, second.status].sort(), [200, 429])
  await f.ok(driverMessage(id))
  assert.equal(f.version(), writes + 4)
  const { messages } = await f.status()
  assert.equal(messages.length, 4)
  assert.deepEqual(messages.slice(0, 2), expected)
  assert.deepEqual((await f.list()).ride.messages, messages)
})

test('chat survives pickup, keeps only the newest 40 messages and disappears from all views after completion', async () => {
  const f = fixture()
  const { ride: { id } } = await f.ok(protectedRide)
  await f.ok(accept(id))
  const expected = []
  for (let i = 0; i < 42; i++) {
    if (i === 1) await f.ok({ action: 'arrive', id, ...driver })
    if (i === 2) {
      const pin = (await f.status()).startPin
      const { ride } = await f.ok({ action: 'start', id, ...driver, pin })
      assert.deepEqual(ride.messages, expected)
      assert.equal(ride.pickupNote, undefined)
      assert.equal(ride.pinRequired, undefined)
    }
    const request = (i % 2 ? driverMessage : riderMessage)(id, 'Message ' + i)
    expected.push({ id: request.messageId, text: request.text, from: i % 2 ? 'driver' : 'rider', at: f.clock() })
    const { ride } = await f.ok(request)
    assert.deepEqual(ride.messages, expected.slice(-40))
    if (i >= 2) assert.equal(ride.startPin, undefined)
    f.advance(1000)
  }
  assert.deepEqual((await f.status()).messages, expected.slice(-40))
  assert.deepEqual((await f.list()).ride.messages, expected.slice(-40))
  const finish = await f.authorizeFinish(id)
  noPickupDetails(await f.ok(finish))
  noPickupDetails(await f.ok(finish))
  noPickupDetails(await f.ok(collect(id)))
  noPickupDetails(await f.ok(rate(rider, id, 5)))
  noPickupDetails(await f.status())
  noPickupDetails(await f.ok(riderHistory(rider)))
  noPickupDetails(await f.ok(driverHistory()))
  noPickupDetails(f.snapshot())
  await f.denied(riderMessage(id), 409)
  await f.denied(driverMessage(id), 409)
})

test('rematching preserves pickup instructions but clears messages, and closed rides hide notes and PINs', async () => {
  for (const action of ['cancel', 'cancelDriver', 'timeout', 'searchTimeout']) {
    const f = fixture()
    const { ride: { id } } = await f.ok(protectedRide)
    const earlier = riderMessage(id)
    if (action === 'searchTimeout') {
      f.legacySearch(id)
      f.advance(180_000)
    }
    else {
      await f.ok(accept(id))
      await f.ok(earlier)
      if (action !== 'cancel') await f.ok({ action: 'arrive', id, ...driver })
      await f.ok(driverMessage(id))
      if (action === 'timeout') f.advance(6 * hour)
      else {
        const who = action === 'cancel' ? { token: rider } : driver
        noPickupDetails(await f.ok({ action, id, ...who }))
        if (action==='cancelDriver') {
          const search=await f.status()
          assert.equal(search.pickupNote,pickupNote)
          assert.equal(search.pinRequired,true)
          assert.equal(search.startPin,undefined)
          assert.equal(search.messages,undefined)
          noPickupDetails(await f.ok(driverHistory()))
          noPickupDetails(await f.ok({action:'list',...otherDriver,vehicle:0}))
          await f.ok({action:'cancel',token:rider})
        }
        noPickupDetails(f.snapshot())
      }
      await f.denied(driverMessage(id), action==='cancelDriver'?403:409)
    }
    const closed = await f.status()
    assert.equal(closed.status, action.startsWith('cancel') ? 'cancelled' : 'expired')
    noPickupDetails(closed)
    noPickupDetails(await f.ok(protectedRide))
    noPickupDetails(await f.ok(riderHistory(rider)))
    noPickupDetails(await f.ok(driverHistory()))
    await f.denied(earlier, 409)
  }
})

// Synthetic audio descriptions use documentation-only addresses. Each peer's
// distinct ICE credentials make leaks into unrelated views easy to detect.
function audioSdp(answer = false) {
  const suffix = answer ? '2' : '1'
  return [
    'v=0', 'o=- 54219063823814793' + suffix + ' 2 IN IP4 127.0.0.1', 's=-', 't=0 0',
    'a=group:BUNDLE 0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'c=IN IP4 0.0.0.0',
    'a=candidate:128644 1 udp 2122194687 192.0.2.' + suffix + ' 51234 typ host',
    'a=ice-ufrag:Roam' + suffix, 'a=ice-pwd:ExampleVoicePassword00000' + suffix,
    'a=fingerprint:sha-256 ' + Array(32).fill('A' + suffix).join(':'),
    'a=setup:' + (answer ? 'active' : 'actpass'), 'a=mid:0', 'a=sendrecv',
    'a=rtcp-mux', 'a=rtpmap:111 opus/48000/2', '',
  ].join('\r\n')
}

const callOffer = audioSdp()
const callAnswer = audioSdp(true)
const callFrom = (role, id, callId, op) => ({
  ...(role === 'rider' ? { action: 'callRider', token: rider } : { action: 'callDriver', ...driver }),
  id, callId, op,
  ...(op === 'offer' ? { sdp: callOffer } : op === 'answer' ? { sdp: callAnswer } : {}),
})

function noVoiceData(result) {
  assert.doesNotMatch(JSON.stringify(result), /"(call|sdp)"\s*:|ExampleVoicePassword|a=candidate:/)
}

test('calls require the active ride token or the assigned driver and fleet key', async () => {
  const f = fixture()
  const profile = token()
  const { ride: { id } } = await f.ok({ ...protectedRide, historyToken: profile })
  const callId = token()
  const offer = callFrom('rider', id, callId, 'offer')
  const answer = callFrom('driver', id, callId, 'answer')
  await f.denied(offer, 409)
  await f.denied(callFrom('driver', id, callId, 'offer'), 403)
  noVoiceData(await f.list())
  const other = await f.create(secondRider)
  await f.ok(accept(id))
  await f.ok(accept(other.id, otherDriver))
  await f.ok(offer)
  const writes = f.version()
  for (const invalid of [
    { token: profile }, { token: secondRider }, { token: driver.token }, { id: other.id }, { id: undefined },
  ]) await f.denied({ ...offer, ...invalid }, 404)
  for (const invalid of [
    { key: undefined }, { key: token() }, { token: rider }, otherDriver, { id: other.id },
  ]) await f.denied({ ...answer, ...invalid }, 403)
  await f.denied({ ...callFrom('rider', id, callId, 'end'), token: secondRider }, 404)
  await f.denied({ ...callFrom('driver', id, callId, 'keep'), ...otherDriver }, 403)
  assert.equal(f.version(), writes)
  noVoiceData(await f.ok({ action: 'status', token: secondRider }))
  noVoiceData(await f.ok({ action: 'list', ...otherDriver, vehicle: 0 }))
  noVoiceData(await f.ok(riderHistory(profile)))
  noVoiceData(await f.ok(driverHistory()))
  assert.equal((await f.list()).ride.call.sdp, callOffer)
})

test('signaling validates IDs and a single audio stream without relaxing ordinary request limits', async () => {
  const f = fixture()
  const { id } = await f.create()
  await f.ok(accept(id))
  const callId = token()
  const offer = callFrom('driver', id, callId, 'offer')
  const writes = f.version()
  for (const bad of [undefined, driver.token, key, 'a'.repeat(63), 'a'.repeat(65), 'Z'.repeat(64)]) {
    await f.denied({ ...offer, callId: bad }, 400)
  }
  await f.denied({ ...offer, op: 'unknown' }, 400)
  const invalid = [
    undefined, {}, '', 'not SDP', callOffer.replace('m=audio', 'm=video'),
    callOffer + 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n',
    callOffer + 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n',
    callOffer.replace('s=-', 's=a\u0000b'), callOffer.replace('a=ice-pwd:', 'a=unknown:'),
    callOffer + 'a=extra:' + 'x'.repeat(16_384),
  ]
  for (const sdp of invalid) await f.denied({ ...offer, sdp })
  const large = callOffer + 'a=extmap:1 urn:ietf:params:rtp-hdrext:ssrc-audio-level\r\n'.repeat(110)
  await f.denied({ ...driverMessage(id), sdp: large }, 413)
  assert.equal(f.version(), writes)
  await f.ok({ ...offer, sdp: large })
  const answer = callFrom('rider', id, callId, 'answer')
  for (const sdp of invalid) await f.denied({ ...answer, sdp })
  await f.denied({ ...answer, op: 'end' }, 400)
  await f.denied({ ...answer, op: 'keep' }, 400)
  assert.equal(f.version(), writes + 1)
  assert.equal((await f.status()).call.sdp, large)
})

test('either peer can call, answer and hang up, with only the remote description visible during setup', async () => {
  for (const from of ['rider', 'driver']) {
    const f = fixture()
    const { ride: { id } } = await f.ok(protectedRide)
    await f.ok(accept(id))
    const pin = (await f.status()).startPin
    const callId = token()
    const to = from === 'rider' ? 'driver' : 'rider'
    const view = async role => role === 'rider' ? f.status() : (await f.list()).ride
    const caller = op => callFrom(from, id, callId, op)
    const callee = op => callFrom(to, id, callId, op)
    const ring = { id: callId, from, answered: false, expiresAt: f.clock() + 45_000 }
    assert.deepEqual(await f.ok({ ...caller('offer'), from: to, expiresAt: 1 }), { call: ring })
    assert.deepEqual((await view(from)).call, ring)
    assert.deepEqual((await view(to)).call, { ...ring, sdp: callOffer })
    await f.denied(caller('answer'), 409)
    await f.denied(callee('keep'), 409)
    await f.ok({ action: 'arrive', id, ...driver })
    f.advance(3_000)
    const connected = { ...ring, answered: true, expiresAt: f.clock() + 90_000 }
    const reply = await f.ok(callee('answer'))
    assert.deepEqual(reply, { call: { ...connected, sdp: callOffer } })
    assert.deepEqual((await view(from)).call, { ...connected, sdp: callAnswer })
    assert.deepEqual((await view(to)).call, reply.call)
    const message = await f.ok(riderMessage(id))
    assert.equal(message.ride.startPin, pin)
    await f.ok({ action: 'start', ...driver, id, pin })
    assert.equal((await f.status()).call.id, callId)
    f.advance(30_000)
    const active = { ...connected, expiresAt: f.clock() + 90_000 }
    assert.deepEqual(await f.ok(caller('keep')), { call: active })
    assert.deepEqual((await view(to)).call, active)
    assert.doesNotMatch(JSON.stringify(f.snapshot()), /ExampleVoicePassword|a=candidate:/)
    assert.deepEqual(await f.ok(callee('end')), {})
    assert.deepEqual(await f.ok(caller('end')), {})
    noVoiceData(await f.status())
    noVoiceData(await f.list())
    assert.deepEqual((await f.status()).messages, message.ride.messages)
    const callback = token()
    await f.ok(callFrom(to, id, callback, 'offer'))
    assert.equal((await view(from)).call.sdp, callOffer)
    await f.denied(caller('end'), 409)
    assert.equal((await view(from)).call.id, callback)
    await f.ok(callFrom(to, id, callback, 'end'))
  }
})

test('simultaneous offers cannot replace each other and retrying a signal cannot extend a ring', async () => {
  const f = fixture()
  const { id } = await f.create()
  await f.ok(accept(id))
  const calls = ['driver', 'rider'].map(role => callFrom(role, id, token(), 'offer'))
  const before = f.version()
  const results = await Promise.all(calls.map(f.send))
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
  assert.ok(f.conflicts() > 0)
  const winner = results.findIndex(r => r.status === 200)
  const offer = calls[winner]
  const answer = callFrom(winner === 0 ? 'rider' : 'driver', id, offer.callId, 'answer')
  f.advance(1_000)
  assert.deepEqual(await f.ok(offer), results[winner].data)
  await f.denied({ ...answer, callId: token() }, 409)
  const answered = await f.ok(answer)
  f.advance(1_000)
  assert.deepEqual(await f.ok(answer), answered)
  assert.equal(f.version(), before + 2)
  await f.ok({ ...offer, op: 'end', sdp: undefined })
  await f.denied({ ...offer, callId: token() }, 429)
  await f.ok(calls[1 - winner])
  await f.denied(answer, 409)
  assert.equal((await f.status()).call.id, calls[1 - winner].callId)
})

test('unanswered and disconnected calls expire at their deadlines and late signals cannot reopen them', async () => {
  for (const answered of [false, true]) {
    const f = fixture()
    const { id } = await f.create()
    await f.ok(accept(id))
    const callId = token()
    const offer = callFrom('rider', id, callId, 'offer')
    const answer = callFrom('driver', id, callId, 'answer')
    await f.ok(offer)
    if (answered) await f.ok(answer)
    f.advance((answered ? 90_000 : 45_000) - 1)
    assert.equal((await f.status()).call.id, callId)
    f.advance(1)
    noVoiceData(await f.status())
    noVoiceData(await f.list())
    await f.denied(answer, 409)
    await f.denied(callFrom('rider', id, callId, 'keep'), 409)
    await f.ok(driverMessage(id))
    noVoiceData(f.snapshot())
    await f.denied(offer, 409)
    await f.ok({ ...offer, callId: token() })
  }
})

test('completion, cancellation and assignment timeout remove call data from storage, both histories and receipts', async () => {
  for (const action of ['finish', 'cancel', 'cancelDriver', 'timeout']) {
    const f = fixture()
    const { id } = await f.create()
    await f.ok(accept(id))
    if (action === 'finish') {
      await f.ok({ action: 'arrive', ...driver, id })
      await f.ok({ action: 'start', ...driver, id })
    }
    if (action === 'timeout') f.advance(6 * hour - 1_000)
    const callId = token()
    const offer = callFrom('driver', id, callId, 'offer')
    const answer = callFrom('rider', id, callId, 'answer')
    await f.ok(offer)
    await f.ok(answer)
    if (action === 'timeout') {
      assert.equal((await f.status()).call.expiresAt, f.clock() + 1_000)
      f.advance(1_000)
      await f.create(secondRider) // Commit the expired ride in the next queue write.
    } else if (action === 'finish') {
      noVoiceData(await f.ok(await f.authorizeFinish(id)))
    } else {
      noVoiceData(await f.ok(action === 'cancel' ? { action, token: rider } : { action, ...driver, id }))
    }
    if (action === 'finish') noVoiceData(await f.ok(collect(id)))
    noVoiceData(await f.status())
    noVoiceData(await f.ok(riderHistory(rider)))
    noVoiceData(await f.ok(driverHistory()))
    noVoiceData(f.snapshot())
    assert.equal(f.snapshot()[0].callAttempts, undefined)
    await f.denied({ ...offer, callId: token() }, action==='cancelDriver'?403:409)
    await f.denied(answer, 409)
  }
})

const sharedPhones = { rider: '+14155550101', driver: '4155550102' }
const contactRider = id => ({ action: 'contactRider', token: rider, id, phone: sharedPhones.rider })
const contactDriver = id => ({ action: 'contactDriver', ...driver, id, phone: sharedPhones.driver })

function noPhones(value) {
  const data = JSON.stringify(value)
  assert.doesNotMatch(data, /"phones?"\s*:/)
  for (const number of Object.values(sharedPhones)) assert.ok(!data.includes(number))
}

test('only explicit contact actions by the assigned pair can share phone numbers', async () => {
  const f = fixture()
  const profile = token()
  const { ride } = await f.ok({ ...protectedRide, historyToken: profile, phones: sharedPhones, phone: sharedPhones.rider })
  const { id } = ride
  noPhones(ride)
  await f.denied(contactRider(id), 409)
  await f.denied(contactDriver(id), 403)
  noPhones(await f.list())
  noPhones(await f.ok({ ...accept(id), driver: { ...car, phone: sharedPhones.driver }, phones: sharedPhones }))
  noPhones(await f.status())
  noPhones(f.snapshot())
  const other = await f.create(secondRider)
  await f.ok(accept(other.id, otherDriver))
  await f.ok(contactRider(id))
  await f.ok(contactDriver(id))
  const writes = f.version()
  for (const change of [{ token: profile }, { token: secondRider }, { token: driver.token }, { id: other.id }, { id: undefined }]) {
    await f.denied({ ...contactRider(id), ...change, phone: null }, 404)
  }
  for (const change of [{ key: undefined }, { key: token() }, otherDriver, { token: rider }, { id: other.id }]) {
    await f.denied({ ...contactDriver(id), ...change, phone: '5550100' }, 403)
  }
  assert.equal(f.version(), writes)
  assert.deepEqual((await f.status()).phones, sharedPhones)
  noPhones(await f.ok({ action: 'status', token: secondRider }))
  noPhones(await f.ok({ action: 'list', ...otherDriver, vehicle: 0 }))
  noPhones(await f.ok(riderHistory(profile)))
  noPhones(await f.ok(driverHistory()))
})

test('shared numbers accept 7 to 15 digits and an optional leading plus, never dialer commands or URI parameters', async () => {
  const f = fixture()
  const { id } = await f.create()
  await f.ok(accept(id))
  const writes = f.version()
  for (const request of [contactDriver(id), contactRider(id)]) {
    for (const phone of [
      undefined, '', 5550100, ['5550100'], {}, '123456', '+1234567890123456', '555 0100', ' 5550100', '5550100\n',
      '++15550100', '555+0100', '555-0100', 'tel:5550100', '*215550100#', '5550100,123', '5550100;ext=123',
      '5550100%23', '5550100#', '5550100p123', '5550100w123', '5550100\u0000',
    ]) await f.denied({ ...request, phone }, 400)
  }
  assert.equal(f.version(), writes)
  noPhones(await f.status())
  for (const phone of ['5550100', '+123456789012345']) {
    assert.deepEqual(await f.ok({ ...contactRider(id), phone }), { phones: { rider: phone } })
  }
})

test('guest and callback mobiles use +92 for both sides after acceptance', async () => {
  const f = fixture()
  const request = {action:'create',token:rider,plan,guest:{name:'Amina',phone:'03001234567'}}
  await f.denied({...request,guest:{...request.guest,phone:'0300123456'}},400)
  const { ride: { id } } = await f.ok(request)
  noPhones(await f.list())
  assert.equal((await f.ok(accept(id))).ride.guest.phone,'+923001234567')
  await f.ok({...contactRider(id),phone:'03121234567'})
  await f.ok({...contactDriver(id),phone:'00923331234567'})
  const phones = {rider:'+923121234567',driver:'+923331234567'}
  assert.deepEqual((await f.status()).phones,phones)
  assert.deepEqual((await f.list()).ride.phones,phones)
})

test('simultaneous sharing and individual revocation preserve the other number, chat and PIN', async () => {
  const f = fixture()
  const { ride: { id } } = await f.ok(protectedRide)
  await f.ok(accept(id))
  const pin = (await f.status()).startPin
  const sent = await f.ok(riderMessage(id))
  const [r, d] = await Promise.all([f.ok(contactRider(id)), f.ok(contactDriver(id))])
  assert.ok(f.conflicts() > 0)
  for (const response of [r, d]) assert.deepEqual(Object.keys(response), ['phones'])
  assert.deepEqual((await f.status()).phones, sharedPhones)
  assert.deepEqual((await f.list()).ride.phones, sharedPhones)
  const arrived = await f.ok({ action: 'arrive', ...driver, id })
  assert.deepEqual(arrived.ride.phones, sharedPhones)
  const started = await f.ok({ action: 'start', ...driver, id, pin })
  assert.deepEqual(started.ride.phones, sharedPhones)
  const revoke = { ...contactRider(id), phone: null, role: 'driver', phones: { driver: '5550100' } }
  assert.deepEqual(await f.ok(revoke), { phones: { driver: sharedPhones.driver } })
  assert.deepEqual((await f.list()).ride.phones, { driver: sharedPhones.driver })
  assert.deepEqual(await f.ok({ ...contactDriver(id), phone: null }), {})
  noPhones(await f.status())
  noPhones(await f.list())
  noPhones(f.snapshot())
  assert.deepEqual((await f.status()).messages, sent.ride.messages)
})

test('shared phones disappear on cancellation, expiry or completion, including from receipts and history', async () => {
  for (const action of ['finish', 'cancel', 'cancelDriver', 'timeout']) {
    const f = fixture()
    const { id } = await f.create()
    await f.ok(accept(id))
    if (action === 'finish') {
      await f.ok({ action: 'arrive', ...driver, id })
      await f.ok({ action: 'start', ...driver, id })
    }
    await f.ok(contactRider(id))
    assert.deepEqual(await f.ok(contactDriver(id)), { phones: sharedPhones })
    if (action === 'timeout') {
      f.advance(6 * hour)
      noPhones(await f.status())
      await f.create(secondRider)
    } else if (action === 'finish') {
      noPhones(await f.ok(await f.authorizeFinish(id)))
    } else {
      noPhones(await f.ok(action === 'cancel' ? { action, token: rider } : { action, ...driver, id }))
    }
    if (action === 'finish') noPhones(await f.ok(collect(id)))
    noPhones(await f.status())
    noPhones(await f.ok(riderHistory(rider)))
    noPhones(await f.ok(driverHistory()))
    noPhones(f.snapshot())
    await f.denied(contactRider(id), 409)
    await f.denied(contactDriver(id), action==='cancelDriver'?403:409)
  }
})

test('standard trips keep their wallet hold and require an end OTP beyond ten hours, including live upgrades',async()=>{
  for(const legacy of [false,true]){
    const {f,profile,total}=await fundedWallet(v=>v)
    const request=book(profile,{useWallet:true,expectedWalletCents:total})
    const {ride:{id}}=await f.ok(request)
    await f.ok(accept(id))
    for(const action of ['arrive','start'])await f.ok({action,...driver,id})
    if(legacy)f.legacyDeadline(id)
    const status=async()=>(await f.ok({action:'status',token:request.token})).ride
    assert.equal((await status()).expiresAt,undefined)
    f.advance(11*hour)
    assert.equal((await status()).status,'riding')
    assert.equal((await f.list()).ride.id,id)
    assert.deepEqual(await f.ok(wallet(profile)),funds(0,total))
    await f.denied({action:'finish',...driver,id})
    const finish=await f.authorizeFinish(id)
    const {ride}=await f.ok(finish)
    assert.equal(ride.status,'completed')
    assert.equal(ride.fare.walletPaidCents,total)
    await f.ok(finish)
    assert.deepEqual(await f.ok(wallet(profile)),funds(0))
  }
})

test('unrelated searches never prevent booking and remain available after a day',async()=>{
  const seed=fixture()
  await seed.create()
  const [sample]=seed.snapshot()
  const waiting=Array.from({length:501},()=>({...sample,id:token().slice(0,24),owner:token(),historyOwner:token()}))
  const f=fixture(waiting)
  f.advance(24*hour)
  const booking=await f.create(secondRider)
  assert.equal(booking.status,'searching')
  assert.equal(f.snapshot().filter(r=>r.status==='searching').length,502)
  await f.ok(accept(booking.id))
  assert.equal((await f.list()).ride.id,booking.id)
})
