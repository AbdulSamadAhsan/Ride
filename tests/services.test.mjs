import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomBytes} from 'node:crypto'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {calculateFare,earningsFor} from '../shared/fare.mjs'
import {minimumRentalHours,normalizeService,serviceError,serviceFare,serviceView} from '../shared/services.mjs'

const plan={pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.7078,lon:73.0496},vehicle:0,riders:1,when:null}
const farther={name:'I-9 Markaz',lat:33.6584,lon:73.0607}
const distant={name:'Gujranwala',lat:32.1877,lon:74.1945}
const rental={type:'rental',hours:2}
const parcel={type:'parcel',size:'bag',description:'School books',recipient:'Aleeza',phone:'0300 1234567',confirmed:true}
const category=defaultCatalog.categories[0]
const id=()=>randomBytes(32).toString('hex')

test('rental replaces estimated time once while preserving fractional rates, minimums and airport rules',()=>{
  const rates={...category,baseCents:10003,perKmCents:2743,perMinuteCents:351,riderCommissionPercent:2.15}
  const route={...plan,dropoff:{name:'Islamabad International Airport',lat:33.549,lon:72.8257}}
  const ordinary=calculateFare(route,rates)
  const fare=serviceFare(route,rates,rental)
  assert.equal(fare.minutes,120)
  assert.equal(fare.baseCents,10003)
  assert.equal(fare.distanceCents,ordinary.distanceCents)
  assert.equal(fare.timeCents,120*351)
  assert.equal(fare.subtotalCents,10003+ordinary.distanceCents+120*351)
  assert.equal(fare.commissionCents,Math.round(fare.subtotalCents*215/10000))
  assert.equal(fare.airportCents,Math.round(fare.subtotalCents/10))
  assert.equal(fare.totalCents,fare.subtotalCents+fare.commissionCents+fare.gstCents+fare.insuranceCents+fare.airportCents)
  assert.equal(serviceFare(route,{...rates,minimumCents:999999},rental).subtotalCents,999999)
  assert.throws(()=>serviceFare({...route,vehicle:4},undefined,rental),RangeError)
  assert.deepEqual(serviceFare(route,rates,parcel),ordinary)
  assert.deepEqual(serviceFare(route,rates,undefined),ordinary)
})

test('the fare adjustment is rounded on the minimum-adjusted subtotal before taxes',()=>{
  const custom={...category,minimumCents:40001}
  for(const farePercent of [80,91,100,120]) {
    const fare=calculateFare(plan,custom,{farePercent})
    assert.equal(fare.bidPercent,farePercent)
    assert.equal(fare.subtotalCents,Math.round(40001*farePercent/100))
    assert.equal(fare.adjustmentCents,fare.subtotalCents-40001)
    assert.equal(fare.gstCents,Math.round(fare.subtotalCents*13/100))
  }
  for(const farePercent of [null,'80',79,80.5,121])assert.throws(()=>calculateFare(plan,custom,{farePercent}),RangeError)
  assert.throws(()=>calculateFare(plan,custom,{farePercent:100,bookedMinutes:60}),RangeError)
})

test('only validated rental terms and parcel details can reach dispatch',()=>{
  const longer={...plan,dropoff:distant}
  assert.ok(minimumRentalHours(longer)>1)
  assert.equal(serviceError(undefined,plan),undefined)
  assert.equal(normalizeService(undefined,plan),undefined)
  assert.deepEqual(normalizeService({...rental,startedAt:1,phone:'345',fare:0},plan),rental)
  for(const hours of [0,-1,10,1.5,'1',Number.NaN])assert.throws(()=>normalizeService({...rental,hours},plan),RangeError)
  assert.throws(()=>normalizeService({type:'rental',hours:1},longer),RangeError)
  assert.throws(()=>normalizeService(parcel,{...plan,riders:2}),RangeError)
  for(const invalid of [null,{},false,{type:'private'},{...parcel,size:'constructor'},{...parcel,description:'x'.repeat(101)},
    {...parcel,recipient:'  '},{...parcel,recipient:'Sam\nira'},{...parcel,phone:'03XX1234567'},
    {...parcel,confirmed:1},{...parcel,confirmed:false}])assert.throws(()=>normalizeService(invalid,plan),RangeError)
  const service=normalizeService({...parcel,recipient:' Aleeza ',phone:'۰۳۰۰-۱۲۳۴۵۶۷',key:id()},plan)
  assert.deepEqual(service,{...parcel,phone:'+923001234567'})
  for(const status of ['searching','accepted','arrived','riding','cancelled','completed','expired']) {
    const ride={status,service,driver:{name:'Sam'}}
    const assigned=['accepted','arrived','riding'].includes(status)
    assert.equal(!!serviceView(ride,'driver').recipient,assigned)
    assert.equal(!!serviceView(ride,'rider').phone,assigned || status==='searching')
    for(const role of ['offer','admin','followTrip'])assert.deepEqual(serviceView(ride,role),{type:'parcel',size:'bag'})
  }
})

// Exercise the real authorization and optimistic dispatch paths on synthetic
// rides, including the status, offer, trip-link and history projections.
function fixture() {
  const token=id()
  const driver={key:id(),token:id()}
  let time=Date.UTC(2026,11,15,10)
  let state={version:0,rides:[],archives:[]}
  const dispatch=makeDispatch({
    now:()=>time,read:async()=>structuredClone(state),
    write:async(rides,version,snapshot)=>{
      if(state.version!==version)return false
      state=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
    accounts:{authorize:async(role,body)=>role==='driver' && body.key===driver.key && body.token===driver.token ?
      {owner:driver.token,driver:{name:'Saeed',vehicle:0,plate:'TEST-123',car:'Blue car'}} :
      Response.json({error:'Please sign in.'},{status:401})},
  })
  async function send(data,expected) {
    const response=await dispatch(new Request('https://roam.invalid/api/dispatch',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(data)}))
    const body=await response.json()
    assert.equal(response.status,expected,data.action+' '+(body.error??''))
    return body
  }
  return {
    rider:(action,fields={},expected=200)=>send({action,token,id:state.rides[0]?.id,...fields},expected),
    driver:(action,fields={},expected=200)=>send({action,...driver,id:state.rides[0]?.id,...fields},expected),
    state:()=>state,advance:ms=>{time+=ms},now:()=>time,
  }
}

test('parcel delivery keeps contact details private, requires the end OTP and clears details after collection',async()=>{
  const f=fixture()
  for(const extra of [{guest:{name:'Aisha'}},{pool:true},{splitFare:true},{repeat:{}},{bidPercent:95},{service:{...parcel,confirmed:false}}])
    await f.rider('create',{plan,service:parcel,...extra},400)
  const {ride}=await f.rider('create',{plan,service:parcel})
  assert.equal(ride.service.recipient,parcel.recipient)
  assert.equal(ride.quoteCents,calculateFare(plan).totalCents)
  const publicService={type:'parcel',size:'bag'}
  const listing=await f.driver('list')
  assert.deepEqual(listing.rides[0].service,publicService)
  const accepted=await f.driver('accept')
  assert.equal(accepted.ride.service.phone,'+923001234567')
  const {tripShare}=await f.rider('shareTrip',{op:'start',version:0})
  const follow=await f.rider('followTrip',{token:tripShare.code})
  assert.doesNotMatch(JSON.stringify(follow),/Aleeza|School books|3001234567/)
  await f.rider('quoteRoute',{dropoff:farther,stops:[],routeVersion:0,matchRound:0},409)
  await f.driver('arrive')
  await f.driver('start')
  await f.driver('finish',{},400)
  const {otp}=await f.rider('endOtp')
  const done=await f.driver('finish',{otp})
  assert.equal(done.ride.status,'completed')
  assert.deepEqual(done.ride.service,publicService)
  assert.deepEqual(f.state().rides[0].service,publicService)
  const cashReceivedCents=ride.quoteCents+1000
  await f.driver('collect',{method:'cash',cashReceivedCents},400)
  const paid=await f.driver('collect',{method:'cash',cashReceivedCents,
    passengerChange:{amountCents:1000,method:'jazzcash',confirmed:true}})
  assert.equal(paid.ride.fare.walletCreditCents,undefined)
  assert.deepEqual(paid.ride.fare.passengerChange,{amountCents:1000,method:'jazzcash'})
  assert.equal(paid.ride.fare.totalCents,ride.quoteCents)
  assert.ok(paid.ride.fare.paidAt)
  for(const data of [await f.driver('driverHistory'),await f.rider('riderHistory')]) {
    assert.deepEqual(data.rides[0].service,publicService)
    assert.doesNotMatch(JSON.stringify(data),/Aleeza|School books|3001234567/)
  }
})

test('rental preserves booked hours across a reviewed route change, completion, and payment',async()=>{
  const f=fixture()
  const quote=serviceFare(plan,category,rental)
  await f.rider('create',{plan,service:rental,expectedTotalCents:quote.totalCents-1},409)
  const {ride}=await f.rider('create',{plan,service:{...rental,startedAt:1},expectedTotalCents:quote.totalCents})
  assert.deepEqual(ride.service,rental)
  const listing=await f.driver('list')
  assert.deepEqual(listing.rides[0].service,rental)
  assert.deepEqual(listing.rides[0].earnings,earningsFor(plan.vehicle,quote.subtotalCents))
  await f.driver('accept')
  await f.driver('arrive')
  f.advance(40000)
  const start=await f.driver('start')
  assert.equal(start.ride.service.startedAt,f.now())
  f.advance(1800000)
  const next={dropoff:farther,stops:[],routeVersion:0,matchRound:0}
  await f.rider('quoteRoute',{...next,dropoff:distant},400)
  const {proposal}=await f.rider('quoteRoute',next)
  const fare=serviceFare({...plan,dropoff:farther},category,rental)
  assert.equal(proposal.totalCents,fare.totalCents)
  const pending=await f.rider('requestRoute',{...next,quoteId:proposal.id})
  const updated=await f.driver('decideRoute',{decision:'accepted',proposalId:pending.ride.routeChange.id})
  assert.equal(updated.ride.service.startedAt,start.ride.service.startedAt)
  assert.equal(updated.ride.service.serverNow,f.now())
  f.advance(2*3600000)
  const {otp}=await f.rider('endOtp')
  const completed=await f.driver('finish',{otp,routeVersion:1})
  assert.deepEqual(completed.ride.service,rental)
  const paid=await f.driver('collect',{method:'cash'})
  assert.equal(paid.ride.fare.totalCents,fare.totalCents)
  assert.equal(paid.ride.fare.minutes,120)
  assert.equal(paid.ride.fare.timeCents,quote.timeCents)
})

test('service controls show matching handover instructions and protect recipient details on offers',async()=>{
  const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true},logLevel:'silent'})
  try {
    const {BookingServices,ServiceDetails}=await server.ssrLoadModule('/src/BookingServices.jsx')
    const {RiderEndOtp,FinishRide}=await server.ssrLoadModule('/src/EndRide.jsx')
    const render=(view,props)=>renderToStaticMarkup(createElement(view,props))
    assert.equal(render(BookingServices,{plan}),'')
    assert.match(render(BookingServices,{value:rental,plan}),/Rental hours.*2 hours.*per hour/)
    assert.match(render(BookingServices,{value:parcel,plan}),/Parcel contents.*Recipient’s phone.*prohibited items/)
    assert.equal(render(ServiceDetails,{ride:{plan}}),'')
    assert.doesNotMatch(render(ServiceDetails,{ride:{service:parcel,status:'searching'},driver:true}),/Aleeza|School books|3001234567/)
    assert.match(render(ServiceDetails,{ride:{service:parcel,status:'accepted'},driver:true}),/Call recipient/)
    assert.match(render(RiderEndOtp,{recipient:parcel.recipient,id:'test'}),/confirms they have the parcel.*Share end OTP/)
    assert.match(render(FinishRide,{parcel:true}),/Confirm delivery/)
  } finally {await server.close()}
})
