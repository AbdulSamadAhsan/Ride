import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomBytes} from 'node:crypto'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminOverview} from '../shared/admin.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {calculateFare,earningsFor} from '../shared/fare.mjs'
import {outboundRoute,roundTripRoute,returnWindow} from '../shared/round-trip.mjs'
import {nextProgress} from '../src/trip-sync.mjs'
import {minimumRentalHours,normalizeService,serviceError,serviceFare,serviceView} from '../shared/services.mjs'

const plan={pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.7078,lon:73.0496},vehicle:0,riders:1,when:null}
const farther={name:'I-9 Markaz',lat:33.6584,lon:73.0607}
const distant={name:'Gujranwala',lat:32.1877,lon:74.1945}
const rental={type:'rental',hours:2}
const metered={...rental,overtime:true}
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
  assert.deepEqual(normalizeService({...rental,startedAt:1,phone:'345',fare:0,overtime:false},plan),metered)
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

test('rental overtime uses the booked rate and approved route after an edit',async()=>{
  const f=fixture()
  const quote=serviceFare(plan,category,rental)
  await f.rider('create',{plan,service:rental,expectedTotalCents:quote.totalCents-1},409)
  const {ride}=await f.rider('create',{plan,service:{...rental,startedAt:1},expectedTotalCents:quote.totalCents})
  assert.deepEqual(ride.service,metered)
  const listing=await f.driver('list')
  assert.deepEqual(listing.rides[0].service,metered)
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
  assert.deepEqual(completed.ride.service,metered)
  const paid=await f.driver('collect',{method:'cash'})
  const actual=calculateFare({...plan,dropoff:farther},category,{bookedMinutes:150})
  assert.equal(paid.ride.fare.totalCents,actual.totalCents)
  assert.equal(paid.ride.fare.minutes,150)
  assert.equal(paid.ride.fare.timeCents,quote.timeCents+30*category.perMinuteCents)
  assert.deepEqual(paid.ride.fare.rentalAdjustment,{reservedMinutes:120,extraMinutes:30,
    extraCents:actual.totalCents-fare.totalCents,savingsCents:0,walletReleasedCents:0})
})

test('early rental bills the actual minutes on the approved route once and keeps the booked tip',async()=>{
  const f=fixture()
  const minute=60_000
  f.state().catalog={...defaultCatalog,rules:{tipLimitCents:30000,driverTipPercent:75}}
  const tip=10000
  const original=serviceFare(plan,category,rental)
  await f.rider('create',{service:rental,plan,tipCents:tip,expectedDriverTipPercent:75,
    expectedTotalCents:original.totalCents+tip,expectedWalletCents:0})
  await f.driver('accept')
  await f.driver('arrive')
  f.advance(5*minute)
  await f.driver('start',{startedAt:f.now()-minute})
  f.advance(25*minute)
  const next={dropoff:farther,stops:[],routeVersion:0,matchRound:0}
  const {proposal}=await f.rider('quoteRoute',next)
  const pending=await f.rider('requestRoute',{...next,quoteId:proposal.id})
  await f.driver('decideRoute',{decision:'accepted',proposalId:pending.ride.routeChange.id})
  const route={...plan,dropoff:farther}
  const quote=serviceFare(route,category,rental)
  assert.equal(proposal.totalCents,quote.totalCents+tip)
  f.advance(19*minute)
  const {otp}=await f.rider('endOtp')
  await f.driver('finish',{otp:otp==='111111'?'222222':'111111',routeVersion:1},403)
  const current=(await f.rider('status')).ride
  assert.equal(current.status,'riding')
  assert.equal(current.quoteCents,proposal.totalCents)
  f.advance(1)
  const finish=()=>f.driver('finish',{otp,routeVersion:1,startedAt:f.now(),minutes:1,
    rentalAdjustment:{savingsCents:quote.totalCents}})
  const [{ride:{fare,earnings}},retry]=await Promise.all([finish(),finish()])
  assert.deepEqual(retry.ride.fare,fare)
  const billed=calculateFare(route,category,{bookedMinutes:45})
  assert.equal(fare.minutes,45)
  assert.equal(fare.baseCents,quote.baseCents)
  assert.equal(fare.distanceCents,quote.distanceCents)
  assert.equal(fare.totalCents,billed.totalCents+tip)
  assert.equal(fare.driverTipCents,7500)
  assert.equal(earnings.netCents,earningsFor(0,billed.subtotalCents).netCents+7500)
  assert.deepEqual(fare.rentalAdjustment,{reservedMinutes:120,savingsCents:quote.totalCents-billed.totalCents,walletReleasedCents:0})
  f.advance(90*minute)
  assert.deepEqual((await finish()).ride.fare,fare)
  const paid=await f.driver('collect',{method:'cash',cashReceivedCents:fare.totalCents})
  assert.equal(paid.ride.fare.totalCents,fare.totalCents)
})

test('hourly billing counts each started minute before and after the reservation, preserving missing timestamps',async()=>{
  const minute=60_000
  const quote=serviceFare(plan,category,rental)
  for(const [elapsed,minutes] of [[0,1],[minute,1],[minute+1,2],[119*minute,119],
    [120*minute,120],[120*minute+1,121],[121*minute,121],[121*minute+1,122],[null,120]]) {
    const f=fixture()
    await f.rider('create',{plan,service:rental})
    for(const step of ['accept','arrive','start'])await f.driver(step)
    if(elapsed==null)delete f.state().rides[0].service.startedAt
    else f.advance(elapsed)
    const {otp}=await f.rider('endOtp')
    const {ride:{fare}}=await f.driver('finish',{otp})
    const expected=calculateFare(plan,category,{bookedMinutes:minutes})
    assert.equal(fare.minutes,minutes)
    assert.equal(fare.totalCents,expected.totalCents)
    if(elapsed==null)assert.equal(fare.rentalAdjustment,undefined)
    else assert.deepEqual(fare.rentalAdjustment,{reservedMinutes:120,
      savingsCents:Math.max(0,quote.totalCents-expected.totalCents),walletReleasedCents:0,
      ...(minutes>120 && {extraMinutes:minutes-120,extraCents:expected.totalCents-quote.totalCents})})
  }
})

test('old capped rental bookings cannot be opted into overtime by a driver',async()=>{
  const f=fixture()
  const {ride}=await f.rider('create',{plan,service:rental})
  delete f.state().rides[0].service.overtime
  for(const step of ['accept','arrive','start'])await f.driver(step,{overtime:true})
  f.advance(151*60_000)
  assert.equal((await f.rider('status')).ride.quoteCents,ride.quoteCents)
  const {otp}=await f.rider('endOtp')
  const {ride:{fare}}=await f.driver('finish',{otp,service:metered})
  assert.equal(fare.totalCents,ride.quoteCents)
  assert.equal(fare.minutes,120)
  assert.equal(fare.rentalAdjustment.extraMinutes,undefined)
})

test('hourly previews are read-only and concurrent end OTP submissions charge the server duration once',async()=>{
  const f=fixture()
  const minute=60_000
  f.state().catalog={...defaultCatalog,rules:{tipLimitCents:30000,driverTipPercent:75}}
  const tip=10000
  const original=serviceFare(plan,category,rental)
  const {ride}=await f.rider('create',{plan,service:{...rental,overtime:false,startedAt:1},tipCents:tip,
    expectedDriverTipPercent:75,expectedTotalCents:original.totalCents+tip,expectedWalletCents:0})
  for(const step of ['accept','arrive','start'])await f.driver(step)
  f.advance(120*minute)
  assert.equal((await f.rider('status')).ride.service.extraMinutes,undefined)
  f.advance(1)
  const first=calculateFare(plan,category,{bookedMinutes:121})
  for(const view of [(await f.rider('status')).ride,(await f.driver('list')).ride,(await f.rider('status')).ride]){
    assert.equal(view.service.extraMinutes,1)
    assert.equal(view.service.extraCents,first.totalCents-original.totalCents)
    assert.equal(view.quoteCents,first.totalCents+tip)
  }
  assert.equal(f.state().rides[0].fare.totalCents,ride.quoteCents)
  assert.equal(f.state().rides[0].fare.rentalAdjustment,undefined)
  const {otp}=await f.rider('endOtp')
  await f.driver('finish',{otp:otp==='222222'?'333333':'222222'},403)
  f.advance(minute)
  const finish=()=>f.driver('finish',{otp,minutes:0,startedAt:f.now(),extraMinutes:400,extraCents:500000})
  const [{ride:{fare,earnings}},retry]=await Promise.all([finish(),finish()])
  assert.deepEqual(retry.ride.fare,fare)
  const final=calculateFare(plan,category,{bookedMinutes:122})
  assert.equal(fare.totalCents,final.totalCents+tip)
  assert.equal(fare.rentalAdjustment.extraMinutes,2)
  assert.equal(fare.rentalAdjustment.extraCents,final.totalCents-original.totalCents)
  assert.equal(earnings.netCents,earningsFor(0,final.subtotalCents).netCents+7500)
  f.advance(10*minute)
  assert.deepEqual((await finish()).ride.fare,fare)
})

test('service controls show matching handover instructions and protect recipient details on offers',async()=>{
  const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true},logLevel:'silent'})
  try {
    const {BookingServices,ServiceDetails}=await server.ssrLoadModule('/src/BookingServices.jsx')
    const {RiderEndOtp,FinishRide}=await server.ssrLoadModule('/src/EndRide.jsx')
    const render=(view,props)=>renderToStaticMarkup(createElement(view,props))
    assert.equal(render(BookingServices,{plan}),'')
    assert.match(render(BookingServices,{value:rental,plan}),/Rental hours.*2 hours.*per hour.*Finish early.*per started minute.*end OTP confirmation.*extra minutes/)
    assert.match(render(ServiceDetails,{ride:{service:rental,status:'searching'},driver:true}),/earnings adjust.*120 minutes/)
    assert.match(render(BookingServices,{value:parcel,plan}),/Parcel contents.*Recipient’s phone.*prohibited items/)
    assert.equal(render(ServiceDetails,{ride:{plan}}),'')
    assert.doesNotMatch(render(ServiceDetails,{ride:{service:parcel,status:'searching'},driver:true}),/Aleeza|School books|3001234567/)
    assert.match(render(ServiceDetails,{ride:{service:parcel,status:'accepted'},driver:true}),/Call recipient/)
    assert.match(render(RiderEndOtp,{recipient:parcel.recipient,id:'test'}),/confirms they have the parcel.*Share end OTP/)
    assert.match(render(FinishRide,{parcel:true}),/Confirm delivery/)
  } finally {await server.close()}
})

test('round trips validate a PKT return time against the whole route, accept scheduled guests and reject mixed services',async()=>{
  const f=fixture()
  const when=f.now()+24*3600000
  const outbound={...plan,when,stops:[farther]}
  const loop=roundTripRoute(outbound)
  assert.deepEqual(outboundRoute(loop),outbound)
  assert.deepEqual(loop.stops,[farther,plan.dropoff])
  assert.deepEqual(loop.dropoff,plan.pickup)
  const {earliest,latest}=returnWindow(outbound,f.now())
  const service={type:'roundTrip',returnAt:earliest+30*60000}
  for(const returnAt of [null,undefined,0,when,earliest-60000,latest+60000,earliest+1,String(earliest)])
    await f.rider('create',{plan:outbound,service:{...service,returnAt}},400)
  for(const extra of [{repeat:{}},{splitFare:true},{bidPercent:110},{pool:true},
    {plan:{...outbound,stops:[farther,plan.dropoff,farther]}},{plan:{...outbound,dropoff:plan.pickup}},
    {plan:{...outbound,dropoff:{name:'Lahore',lat:31.52,lon:74.35}}}])
    await f.rider('create',{plan:outbound,service,...extra},400)
  await f.rider('create',{plan:outbound,service,expectedTotalCents:calculateFare(outbound).totalCents},409)
  await f.rider('create',{plan:outbound,service,expectedWaitMinutes:29},409)
  const {ride}=await f.rider('create',{plan:outbound,expectedWaitMinutes:30,
    service:{...service,startedAt:1,reservedWaitMinutes:0,waitingSince:1,returnStartedAt:2,returnWaitCents:10},
    expectedTotalCents:calculateFare(loop).totalCents,guest:{name:'Aisha'},autoDispatch:true})
  assert.deepEqual(ride.service,{...service,reservedWaitMinutes:30})
  assert.equal(ride.plan.when,when)
  assert.equal(ride.guest.name,'Aisha')
  assert.equal(ride.dispatchAt,when-15*60000)
  assert.equal(ride.quoteCents,calculateFare(loop).totalCents)
  assert.equal(ride.plan.pickup.name,ride.plan.dropoff.name)
  assert.deepEqual(ride.plan.stops.map(stop=>stop.name),[farther.name,plan.dropoff.name])
  f.advance(service.returnAt-f.now())
  assert.equal((await f.driver('list')).rides.length,0)
  assert.equal((await f.rider('status')).ride.status,'expired')
})

test('expired round-trip searches keep their original return deadline in history and admin, including old records',async()=>{
  const f=fixture()
  const service={type:'roundTrip',returnAt:f.now()+60*60000}
  await f.rider('create',{plan,service})
  f.advance(59*60000)
  assert.equal((await f.rider('status')).ride.status,'searching')
  f.advance(24*3600000)
  const check=async()=>{
    const ride=(await f.rider('riderHistory')).rides[0]
    assert.equal(ride.status,'expired')
    assert.equal(ride.expiresAt,service.returnAt)
    assert.equal(ride.cancellation.chargeCents,0)
    assert.equal(adminOverview(f.state(),f.now()).rides[0].expiresAt,service.returnAt)
  }
  await check()
  // A previously expired search had no searchStartedAt or expiresAt.
  const legacy=f.state().rides[0]
  legacy.status='expired'
  delete legacy.searchStartedAt
  legacy.cancellation={by:'expiry',chargeCents:0}
  await check()
  // A normal dispatch write persists the recovered date for archiving.
  await f.rider('create',{token:id(),plan})
  assert.equal(f.state().rides[0].expiresAt,service.returnAt)
  f.state().rides[0].expiresAt=service.returnAt+60000
  assert.equal((await f.rider('riderHistory')).rides[0].expiresAt,service.returnAt+60000)
})

test('the driver waits once at the last stop and the return leg unlocks completion for the same ride',async()=>{
  const f=fixture()
  const service={type:'roundTrip',returnAt:f.now()+90*60000}
  const {ride:booking}=await f.rider('create',{service,plan:{...plan,stops:[farther]},promoCode:'ROAM10',requirePin:true})
  const {rides:[offer]}=await f.driver('list')
  const {earliest}=returnWindow({...plan,stops:[farther]},f.now())
  assert.deepEqual(offer.service,{...service,reservedWaitMinutes:(service.returnAt-earliest)/60000})
  assert.ok(booking.quoteDiscountCents)
  assert.equal(offer.quoteCents,booking.quoteCents)
  await f.driver('accept')
  await f.rider('quoteRoute',{stops:[],dropoff:distant,routeVersion:0,matchRound:0},409)
  await f.driver('arrive')
  const {ride:{startPin}}=await f.rider('status')
  await f.driver('start',{},400)
  const {ride:outbound}=await f.driver('start',{pin:startPin})
  assert.equal(nextProgress(outbound),1)
  await f.rider('endOtp',{},409)
  await f.driver('finish',{otp:'123456'},409)
  await f.driver('stopReached',{stopNumber:2},409)
  const {ride:stop}=await f.driver('stopReached',{stopNumber:1})
  assert.equal(stop.service.waitingSince,undefined)
  assert.equal(nextProgress(stop),undefined)
  await f.driver('startReturn',{},409)
  await f.driver('stopReached',{stopNumber:2,syncTrip:true,routeVersion:0,matchRound:0},409)
  f.advance(30*60000)
  const arrived=f.now()
  const {ride:turnaround}=await f.driver('stopReached',{stopNumber:2,waitingSince:1})
  assert.equal(turnaround.service.waitingSince,arrived)
  f.advance(60001)
  const {ride:duplicate}=await f.driver('stopReached',{stopNumber:2})
  assert.equal(duplicate.service.waitingSince,arrived)
  await f.rider('endOtp',{},409)
  await f.driver('startReturn',{syncTrip:true},409)
  const [{ride:back},{ride:retry}]=await Promise.all([f.driver('startReturn',{returnWaitCents:1,returnStartedAt:1}),f.driver('startReturn')])
  const cost=2*category.perMinuteCents
  assert.equal(back.service.returnStartedAt,f.now())
  assert.equal(back.quoteCents,booking.quoteCents+cost)
  assert.equal(back.earnings.netCents,offer.earnings.netCents+cost)
  assert.equal(retry.quoteCents,back.quoteCents)
  assert.equal(back.quoteGstCents,booking.quoteGstCents)
  f.advance(15*60000)
  assert.equal((await f.driver('startReturn')).ride.service.returnStartedAt,back.service.returnStartedAt)
  await f.driver('finish',{},400)
  const {otp}=await f.rider('endOtp')
  const {ride:done}=await f.driver('finish',{otp})
  assert.equal(done.id,booking.id)
  assert.equal(done.fare.returnWaitMinutes,2)
  assert.equal(done.fare.returnWaitCents,cost)
  assert.equal(done.fare.discountCents,booking.quoteDiscountCents)
  await f.driver('collect',{method:'cash'})
  for (const history of [await f.driver('driverHistory'),await f.rider('riderHistory')]) {
    assert.equal(history.rides.length,1)
    assert.equal(history.rides[0].fare.totalCents,back.quoteCents)
    assert.equal(history.rides[0].service.returnAt,service.returnAt)
  }
})

test('early completion reprices combined driving time once, with the original promotion and driver tip',async()=>{
  const f=fixture()
  const minute=60_000
  f.state().catalog={...defaultCatalog,rules:{tipLimitCents:30000,driverTipPercent:75}}
  const service={type:'roundTrip',returnAt:returnWindow(plan,f.now()).earliest+30*minute}
  const route=roundTripRoute(plan)
  const original=calculateFare(route,category)
  const tip=10002,share=7502
  const quoted=original.totalCents-Math.round(original.totalCents/10)+tip
  const {ride}=await f.rider('create',{service,plan,promoCode:'ROAM10',tipCents:tip,
    expectedDriverTipPercent:75,expectedTotalCents:quoted,expectedWalletCents:0})
  assert.equal(ride.quoteCents,quoted)
  await f.driver('accept')
  const {ride:arrived}=await f.driver('arrive')
  assert.equal(nextProgress(arrived),undefined)
  await f.driver('start',{syncTrip:true,matchRound:0,routeVersion:0},409)
  f.advance(7*minute)
  const {ride:started}=await f.driver('start',{startedAt:1})
  assert.equal(started.service.startedAt,f.now())
  // Round both legs together. Rounding each leg would bill four minutes.
  f.advance(62000)
  await f.driver('stopReached',{stopNumber:1})
  f.advance(2*minute+1)
  await f.driver('startReturn')
  f.advance(64000)
  const {otp}=await f.rider('endOtp')
  await f.driver('finish',{otp:otp==='111111'?'222222':'111111'},403)
  assert.equal((await f.rider('status')).ride.status,'riding')
  const finish=()=>f.driver('finish',{otp,minutes:0,returnWaitCents:0,roundTripAdjustment:{travelSavingsCents:quoted}})
  const [{ride:{fare,earnings}},retry]=await Promise.all([finish(),finish()])
  assert.deepEqual(retry.ride.fare,fare)
  const expected=calculateFare(route,category,{bookedMinutes:3})
  const discount=Math.round(expected.totalCents/10)
  const travel=expected.totalCents-discount+tip
  const wait=3*category.perMinuteCents
  assert.ok(travel<quoted)
  assert.equal(fare.minutes,3)
  assert.equal(fare.baseCents,original.baseCents)
  assert.equal(fare.distanceCents,original.distanceCents)
  for(const field of ['timeCents','subtotalCents','gstCents','insuranceCents'])assert.equal(fare[field],expected[field],field)
  assert.equal(fare.returnWaitMinutes,3)
  assert.equal(fare.returnWaitCents,wait)
  assert.equal(fare.discountCents,discount)
  assert.equal(fare.bookingTipCents,tip)
  assert.equal(fare.driverTipCents,share)
  assert.equal(fare.totalCents,travel+wait)
  assert.deepEqual(fare.roundTripAdjustment,{estimatedMinutes:original.minutes,reservedWaitMinutes:30,
    travelSavingsCents:quoted-travel,waitSavingsCents:27*category.perMinuteCents,walletReleasedCents:0})
  assert.equal(earnings.netCents,earningsFor(0,expected.subtotalCents).netCents+share+wait)
  f.advance(90*minute)
  assert.deepEqual((await finish()).ride.fare,fare)
  const {ride:paid}=await f.driver('collect',{method:'cash',cashReceivedCents:fare.totalCents})
  for (const history of [await f.driver('driverHistory'),await f.rider('riderHistory')]) {
    assert.deepEqual(history.rides[0].fare,paid.fare)
  }
})

test('return waiting cannot exceed the reserved duration even on early arrival, and longer travel stays capped',async()=>{
  const minute=60_000
  const original=calculateFare(roundTripRoute(plan))
  for (const [reserved,wait,charged,late] of [[0,2,0,false],[2,5,2,false],[30,10,1,true]]) {
    const f=fixture()
    const service={type:'roundTrip',returnAt:returnWindow(plan,f.now()).earliest+reserved*minute}
    const arrival=late ? service.returnAt-minute : f.now()+minute
    await f.rider('create',{plan,service})
    for(const action of ['accept','arrive','start'])await f.driver(action)
    f.advance(arrival-f.now())
    await f.driver('stopReached',{stopNumber:1})
    f.advance(wait*minute)
    const {ride}=await f.driver('startReturn')
    assert.equal(ride.returnWaitMinutes,charged)
    const cost=charged*category.perMinuteCents
    assert.equal(ride.quoteCents,original.totalCents+cost)
    f.advance(20*minute)
    const {otp}=await f.rider('endOtp')
    const {ride:{fare}}=await f.driver('finish',{otp})
    assert.equal(fare.minutes,original.minutes)
    assert.equal(fare.totalCents,original.totalCents+cost)
    assert.equal(fare.roundTripAdjustment.travelSavingsCents,0)
    assert.equal(fare.roundTripAdjustment.waitSavingsCents,(reserved-charged)*category.perMinuteCents)
  }
})

test('time at the destination after waiting stops is excluded from both travel legs',async()=>{
  const f=fixture()
  const service={type:'roundTrip',returnAt:returnWindow(plan,f.now()).earliest}
  await f.rider('create',{plan,service})
  for(const action of ['accept','arrive','start'])await f.driver(action)
  f.advance(20000)
  await f.driver('stopReached',{stopNumber:1})
  f.advance(30*60000)
  await f.driver('startReturn')
  f.advance(40000)
  const {otp}=await f.rider('endOtp')
  const {ride:{fare}}=await f.driver('finish',{otp})
  assert.equal(fare.minutes,1)
  assert.equal(fare.returnWaitMinutes,0)
  assert.equal(fare.totalCents,calculateFare(roundTripRoute(plan),category,{bookedMinutes:1}).totalCents)
})

test('in-progress round trips without a recorded start keep their travel quote on completion',async()=>{
  const f=fixture()
  const service={type:'roundTrip',returnAt:f.now()+60*60000}
  const {ride}=await f.rider('create',{plan,service})
  for(const action of ['accept','arrive','start'])await f.driver(action)
  const stored=f.state().rides[0]
  delete stored.service.startedAt
  delete stored.service.reservedWaitMinutes
  f.advance(60000)
  await f.driver('stopReached',{stopNumber:1})
  f.advance(60000)
  await f.driver('startReturn')
  f.advance(60000)
  const {otp}=await f.rider('endOtp')
  const {ride:{fare}}=await f.driver('finish',{otp})
  assert.equal(fare.totalCents,ride.quoteCents+category.perMinuteCents)
  assert.equal(fare.minutes,calculateFare(roundTripRoute(plan)).minutes)
  assert.equal(fare.roundTripAdjustment,undefined)
})

test('live rental upgrades remove only active deadlines and never revive a closed or elapsed trip',async()=>{
  for(const mode of ['live','expired','closed']) {
    const f=fixture()
    await f.rider('create',{plan,service:rental})
    for(const step of ['accept','arrive','start'])await f.driver(step)
    const stored=f.state().rides[0]
    stored.expiresAt=f.now()+10*3600000
    if(mode==='closed')stored.status='cancelled'
    if(mode==='expired')f.advance(10*3600000)
    const expected=mode==='live'?'riding':mode==='expired'?'expired':'cancelled'
    assert.equal((await f.rider('status')).ride.status,expected)
    f.advance(11*3600000)
    assert.equal((await f.rider('status')).ride.status,expected)
    if(mode==='live') {
      assert.equal(f.state().rides[0].expiresAt,undefined)
      const {otp}=await f.rider('endOtp')
      const {ride}=await f.driver('finish',{otp})
      assert.equal(ride.fare.minutes,660)
      assert.equal(ride.expiresAt,f.now())
    }
  }
})

test('matching a day early cannot trigger pickup, a rental clock or an immediate cancellation charge',async()=>{
  const f=fixture()
  const when=f.now()+24*3600000
  await f.rider('create',{plan:{...plan,when},service:rental,autoDispatch:false})
  await f.driver('list')
  const {ride}=await f.driver('accept')
  assert.equal(ride.serverNow,f.now())
  const sync={syncTrip:true,matchRound:0,routeVersion:0}
  for(const payload of [sync,{}])assert.match((await f.driver('arrive',payload,409)).error,/15 minutes/)
  assert.equal((await f.rider('cancelQuote')).cancellation.chargeCents,0)
  assert.equal((await f.rider('status')).ride.status,'accepted')
  f.advance(when-15*60000-1-f.now())
  await f.driver('arrive',{},409)
  f.advance(1)
  await f.driver('arrive',sync)
  const {ride:started}=await f.driver('start')
  assert.equal(started.service.startedAt,when-15*60000)
})

test('an already-arrived scheduled booking cannot start early, including through offline replay',async()=>{
  const f=fixture()
  const when=f.now()+3600000
  await f.rider('create',{plan:{...plan,when}})
  await f.driver('accept')
  // An arrival saved before this rule must not allow an early start.
  Object.assign(f.state().rides[0],{status:'arrived',arrivedAt:f.now()})
  const sync={syncTrip:true,matchRound:0,routeVersion:0}
  for(const payload of [sync,{}])assert.match((await f.driver('start',payload,409)).error,/15 minutes/)
  assert.equal((await f.rider('status')).ride.status,'arrived')
  f.advance(45*60000)
  assert.equal((await f.driver('start',sync)).ride.status,'riding')
})

test('the rider can retry a cancelled parcel with its package size and driver preferences but no old contact or consent',async()=>{
  const f=fixture()
  await f.rider('create',{plan,service:parcel,priority:'nearby',womenOnly:true})
  const {ride}=await f.rider('cancel')
  assert.deepEqual(ride.service,{type:'parcel',size:parcel.size})
  assert.equal(ride.womenOnly,true)
  assert.equal(ride.priority,'nearby')
  assert.doesNotMatch(JSON.stringify(ride),/0300|Aleeza|School books|confirmed/)
})

test('only the rider can recover the completed booking’s driver preferences for Book again',async()=>{
  const f=fixture()
  await f.driver('presence',{women:true,nearby:false})
  await f.rider('create',{plan,service:rental,priority:'nearby',womenOnly:true})
  for(const action of ['accept','arrive','start'])await f.driver(action)
  const {otp}=await f.rider('endOtp')
  await f.driver('finish',{otp})
  const [receipt]=(await f.rider('riderHistory')).rides
  assert.equal(receipt.womenOnly,true)
  assert.equal(receipt.priority,'nearby')
  assert.equal(receipt.service.hours,rental.hours)
  const [driverReceipt]=(await f.driver('driverHistory')).rides
  assert.equal(driverReceipt.womenOnly,undefined)
  assert.equal(driverReceipt.priority,undefined)
})
