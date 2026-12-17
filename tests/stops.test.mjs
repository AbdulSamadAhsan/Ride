import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { makeDispatch } from './dispatch-fixture.mjs'
import { airportRestricted, isAirportTrip } from '../shared/airport.mjs'
import { calculateFare, calculateLegacyFare, earningsFor, estimateTrip } from '../shared/fare.mjs'
import { swapStops } from '../src/stop-order.mjs'

const token = () => randomBytes(32).toString('hex')
const driver = {token:token(),key:token()}
const car = {name:'Ali',plate:'TEST123',car:'Blue Sedan',vehicle:0}
const plan = {
  pickup:{name:'F-7 Markaz',address:'',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',address:'',lat:33.70778,lon:73.04964},
  vehicle:0,riders:1,when:null,
}
const office = {name:'I-9 Markaz',address:'Suite A, Islamabad',lat:33.6584,lon:73.0607}
const mall = {name:'Shop 7, Giga Mall',address:'DHA Phase II, Islamabad',lat:33.520921,lon:73.158004}
const school = {name:'NUST Gate 1',address:'H-12, Islamabad',lat:33.647923,lon:72.992486}
const airport = {name:'Meeting point',address:'',lat:33.549,lon:72.8257}

function fixture() {
  let rides = []
  const historyToken = token()
  const post = makeDispatch({
    keyHash:createHash('sha256').update(driver.key).digest('hex'),
    read:async()=>({rides:structuredClone(rides)}),
    write:async next=>{rides=structuredClone(next); return true},
  })
  async function send(body, status=200) {
    const response = await post(new Request('https://dispatch.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const result = await response.json()
    assert.equal(response.status,status,body.action+' '+(result.error ?? ''))
    return result
  }
  const sessions = new Map()
  async function create(route,options={},status=200) {
    const request = {action:'create',token:token(),plan:route,historyToken,...options}
    const result = await send(request,status)
    if (result.ride) sessions.set(result.ride.id,request.token)
    return result
  }
  const list = async()=> (await send({action:'list',...driver,vehicle:0})).rides
  async function authorizeFinish(id) {
    const {otp} = await send({action:'endOtp',id,token:sessions.get(id)})
    return (await send({action:'finish',...driver,id,otp})).ride
  }
  async function finish(id) {
    for (const action of ['accept','arrive','start']) await send({action,...driver,id,driver:car})
    return authorizeFinish(id)
  }
  return {create,list,send,finish,authorizeFinish,historyToken}
}

test('empty stop lists keep the original two-point price and legacy fare',async()=>{
  const f = fixture()
  const empty = {...plan,stops:[]}
  assert.deepEqual(calculateFare(empty),calculateFare(plan))
  assert.deepEqual(calculateLegacyFare(empty),calculateLegacyFare(plan))
  assert.equal(calculateLegacyFare(empty).totalCents,865)
  assert.equal(calculateFare(empty).price,'Rs 220–274')
  for (const route of [plan,empty]) {
    const {ride} = await f.create(route)
    assert.equal(ride.quoteCents,24_188)
    const {fare}=await f.finish(ride.id)
    assert.equal(fare.baseCents,10_000)
    assert.equal(fare.currency,'PKR')
    assert.equal(fare.km,2.1)
  }
})

test('ordered stops produce one base fare, one minimum and a single capped promotion across all legs',async()=>{
  const f = fixture()
  const route = {...plan,stops:[office,mall,school]}
  const fake = {totalCents:1,baseCents:1,minutes:1,km:1,miles:1,currency:'USD',discountCents:9999}
  const forged = {...route,...fake,stops:route.stops.map(stop=>({...stop,...fake,fare:fake}))}
  const {ride} = await f.create(forged,{...fake,fare:fake,promoCode:'ROAM10',stops:[]})
  assert.deepEqual(ride.plan,route)
  assert.equal(ride.quoteSubtotalCents,288_950)
  assert.equal(ride.quoteDiscountCents,15_000)
  assert.equal(ride.quoteCents,346_188)
  const {fare,earnings} = await f.finish(ride.id)
  assert.equal(fare.km,66.9)
  assert.equal(fare.miles,undefined)
  assert.equal(fare.currency,'PKR')
  assert.equal(fare.minutes,112)
  assert.equal(fare.baseCents,10_000)
  assert.equal(fare.totalCents,346_188)
  assert.deepEqual(earnings,earningsFor(0,288_950))
  assert.equal((await f.create({...plan,stops:[mall,office,school]})).ride.quoteCents,376_688)
  const tiny = [1,2,3,4].map(n=>({...office,lat:plan.pickup.lat+n/100000,lon:plan.pickup.lon}))
  assert.equal(calculateFare({...plan,stops:tiny.slice(0,3),dropoff:tiny[3]}).subtotalCents,18_000)
})

test('dispatch rejects malformed, excessive and consecutive duplicate stops, while allowing round trips',async()=>{
  const f = fixture()
  const malformed = [null,'invalid',office,[null],[{}],[{...office,name:' '}],
    [{...office,lat:'33'}],[{...office,lon:181}],[{...office,lat:-91}],
    [office,mall,school,airport],[{...plan.pickup,name:'Same pickup'}],
    [office,{...office,name:'Another label'}],[mall,plan.dropoff]]
  for (const stops of malformed) await f.create({...plan,stops},{},400)
  await f.create({...plan,dropoff:plan.pickup},{},400)
  assert.equal((await f.list()).length,0)
  const route = {...plan,stops:[office,mall],dropoff:plan.pickup}
  const {ride} = await f.create(route)
  const {fare} = await f.finish(ride.id)
  const expected = estimateTrip([plan.pickup,office,mall,plan.pickup])
  assert.equal(fare.km,expected.km)
  assert.equal(fare.minutes,expected.minutes)
})

test('the 483 km limit applies to the entire road-adjusted path, including detours',async()=>{
  const f = fixture()
  const detour = lat=>({...plan,stops:[{name:'Punjab stop',lat,lon:73.05}]})
  // Both routes have short direct endpoints and each leg is under 250 km.
  const over = detour(31.84)
  assert.equal(estimateTrip([plan.pickup,...over.stops,plan.dropoff]).km,485.7)
  await f.create(over,{},400)
  const {ride} = await f.create(detour(31.86))
  assert.equal((await f.finish(ride.id)).fare.km,480.5)
})

test('an intermediate airport disallows Bike and Rickshaw, and multiple airports charge each side only once',async()=>{
  const f = fixture()
  const marked = {...mall,kind:'airport'}
  const named = {...office,name:'Regional Airport'}
  for (const stop of [airport,marked,named]) {
    for (const vehicle of [4,5]) {
      const route = {...plan,vehicle,stops:[school,stop]}
      assert.ok(isAirportTrip(route))
      assert.ok(airportRestricted(route))
      assert.throws(()=>calculateFare(route),RangeError)
      await f.create({...route,airport:false},{airportCents:0},400)
    }
  }
  const {ride} = await f.create({...plan,stops:[airport,marked]},{airport:false,quoteAirportCents:0})
  assert.equal(ride.quoteSubtotalCents,408_500)
  assert.equal(ride.quoteAirportCents,40_850)
  assert.equal(ride.quoteCents,551_475)
  const {fare,earnings} = await f.finish(ride.id)
  assert.equal(fare.airportCents,40_850)
  assert.deepEqual(earnings,earningsFor(0,408_500,true))
})

test('swapping outer stops invalidates the old quote, keeps offers private and preserves the new route in both histories',async()=>{
  const f = fixture()
  const original = {...plan,stops:[school,mall,office]}
  const before = structuredClone(original)
  const route = {...original,stops:swapStops(original.stops,0,2)}
  assert.deepEqual(original,before)
  assert.deepEqual(route,{...plan,stops:[office,mall,school]})
  const stale = calculateFare(original).totalCents
  const current = calculateFare(route).totalCents
  assert.notEqual(current,stale)
  const rider = token()
  await f.create(route,{token:rider,expectedTotalCents:stale},409)
  assert.deepEqual(await f.list(),[])
  const {ride:{id,quoteCents}} = await f.create(route,{token:rider,expectedTotalCents:current})
  assert.equal(quoteCents,current)
  const [offer] = await f.list()
  assert.equal(offer.plan.stops.length,3)
  const raw = JSON.stringify(offer)
  for (const stop of route.stops) {
    for (const field of ['name','address','lat','lon']) assert.ok(!raw.includes(String(stop[field])))
  }
  const accepted = await f.send({action:'accept',id,...driver,driver:car})
  assert.deepEqual(accepted.ride.plan,route)
  assert.deepEqual((await f.send({action:'status',token:rider})).ride.plan,route)
  // A retry with different stops must preserve the original booking.
  assert.deepEqual((await f.create(plan,{token:rider})).ride.plan,route)
  for (const action of ['arrive','start']) await f.send({action,id,...driver})
  const completed = await f.authorizeFinish(id)
  assert.deepEqual(completed.plan,route)
  assert.equal(completed.fare.totalCents,current)
  for (const body of [{action:'riderHistory',token:f.historyToken},{action:'driverHistory',...driver}]) {
    const [receipt] = (await f.send(body)).rides
    assert.deepEqual(receipt.plan,route)
    assert.equal(receipt.fare.totalCents,361_188)
  }
  assert.deepEqual(original,before)
})

test('only the assigned driver may mark stops in order during the ride, and completion stays optional for each stop',async()=>{
  const f = fixture()
  const rider = token()
  const {ride:{id,quoteCents}} = await f.create({...plan,stops:[office,mall,school]},{token:rider})
  const mark = stopNumber=>({action:'stopReached',id,...driver,stopNumber})
  const status = async()=> (await f.send({action:'status',token:rider})).ride
  await f.send({action:'accept',id,...driver,driver:car})
  await f.send(mark(1),409)
  await f.send({action:'arrive',id,...driver})
  await f.send(mark(1),409)
  await f.send({action:'start',id,...driver})
  await f.send({...mark(1),token:token()},403)
  await f.send({action:'stopReached',id,token:rider,stopNumber:1},403)
  for (const invalid of [undefined,'1',0,1.5,4]) await f.send(mark(invalid),400)
  await f.send(mark(2),409)
  assert.equal((await status()).reachedStops ?? 0,0)
  for (const number of [1,2]) {
    const first = await f.send(mark(number))
    assert.equal(first.ride.reachedStops,number)
    assert.deepEqual(await f.send(mark(number)),first)
    assert.equal((await status()).reachedStops,number)
    assert.equal((await f.send({action:'list',...driver,vehicle:0})).ride.reachedStops,number)
  }
  // An older retry cannot roll back the second stop. The third may be skipped.
  assert.equal((await f.send(mark(1))).ride.reachedStops,2)
  const ride = await f.authorizeFinish(id)
  assert.equal(ride.status,'completed')
  assert.equal(ride.fare.totalCents,quoteCents)
  assert.equal((await status()).fare.totalCents,quoteCents)
  await f.send(mark(3),409)
})
