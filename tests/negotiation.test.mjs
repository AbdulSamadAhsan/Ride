import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {memoryAccounts,makeAccounts} from '../shared/accounts.mjs'
import {calculateFare,earningsFor} from '../shared/fare.mjs'
import {counterEarnings,bidFare,validBid} from '../shared/bids.mjs'
import {customerFare,offerFor,withBookingTip} from '../shared/customer.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'

const secret=()=>randomBytes(32).toString('hex')
const start=Date.UTC(2026,11,19,10)
const plan={pickup:{name:'Park',lat:31.55,lon:74.35,address:'Private pickup'},
  dropoff:{name:'Library',lat:31.59,lon:74.34},riders:1,when:null,vehicle:0}
const rules={tipLimitCents:10000,driverTipPercent:70,driverBonusCents:1500}
const protectedKeys=/"(?:owner|driverHash|sessionHash|historyOwner|passwordHash|offerDeadlines|counters|previousDrivers|riderKey|riderId)":/
async function send(dispatch,body,status=200) {
  const response=await dispatch(new Request('https://roam.invalid/api/dispatch',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}))
  const raw=await response.text()
  assert.doesNotMatch(raw,protectedKeys)
  const result=JSON.parse(raw)
  assert.equal(response.status,status,body.action+' '+(result.error??''))
  return result
}

async function credentials() {
  const storage=memoryAccounts()
  const now=()=>start
  const accounts=makeAccounts({storage,now})
  const dispatch=makeDispatch({accounts,now,read:async()=>({rides:[]})})
  const rider=await send(dispatch,{action:'registerRider',name:'Sam',email:'sam@example.test',password:secret()})
  const drivers=[]
  for(const name of ['Ahmed','Sara']) {
    const driver={name,plate:'TEST-'+name.toUpperCase(),vehicle:0,car:'Green Alto'}
    const {key,token}=await send(dispatch,{action:'registerDriver',cnic:'12345-1234567-1',driver,email:name+'@example.test',password:secret()})
    drivers.push({key,token,plate:driver.plate,onlineInstance:secret().slice(0,32)})
  }
  return {data:(await storage.read()).data,rider,drivers}
}
const registrations=credentials()

async function fixture(balance=0) {
  const {data,rider,drivers}=await registrations
  const storage=memoryAccounts()
  await storage.write(structuredClone(data),0)
  let time=start,beforeWrite
  const now=()=>time
  const accounts=makeAccounts({storage,now})
  const topUps=[{profile:data.riders[0].profile,status:'confirmed',amountCents:balance}]
  let queue={rides:[],version:0,office:{topUps,cases:[],payments:[]},catalog:{...defaultCatalog,rules}}
  const dispatch=makeDispatch({accounts,now,read:async()=>structuredClone(queue),
    write:async(rides,version,snapshot)=>{
      if(beforeWrite) {
        const other=beforeWrite
        beforeWrite=undefined
        await other()
      }
      if(version!==queue.version)return false
      queue=structuredClone({...snapshot,rides,version:version+1})
      return true
    }})
  const customer={token:secret(),riderId:rider.token,riderKey:rider.key}
  const book=(extra={},status)=>send(dispatch,{action:'create',plan,...customer,historyToken:rider.token,
    bidPercent:90,pickupNote:'Meet at the green gate',...extra},status)
  const status=async()=>(await send(dispatch,{action:'status',...customer})).ride
  const drive=({key,token},action,extra={},status)=>send(dispatch,{action,key,token,...extra},status)
  const list=async d=>(await drive(d,'list',{expectedPlate:d.plate,onlineInstance:d.onlineInstance})).rides[0]
  const counter=(d,r,percent=105,extra={},status)=>drive(d,'counterFare',{id:r.id,
    matchRound:r.matchRound??0,offerRound:r.offerRound??0,expectedPlate:d.plate,bidPercent:percent,
    expectedNetCents:counterEarnings(r,percent).netCents,...extra},status)
  const decide=(r,c,action='takeCounter',extra={},status)=>send(dispatch,{action,...customer,id:r.id,
    counterId:c.id,expectedTotalCents:c.totalCents,matchRound:r.matchRound??0,...extra},status)
  const changeDriver=async fields=>{
    const {data,version}=await storage.read()
    Object.assign(data.users[0],fields)
    assert.equal(await storage.write(data,version),true)
  }
  return {drivers,book,status,drive,list,counter,decide,changeDriver,customer,
    post:(body,status)=>send(dispatch,body,status),advance:ms=>time+=ms,queue:()=>queue,
    before:callback=>beforeWrite=callback,data}
}

test('the agreed percentage changes the subtotal before taxes and driver deductions, including airports and minimum fares',()=>{
  for(const percent of [79,121,99.5,'90',null,NaN])assert.equal(validBid(percent),false)
  assert.deepEqual(bidFare(plan),calculateFare(plan))
  for(const p of [plan,{...plan,dropoff:{name:'Near',lat:31.5501,lon:74.35}},
    {...plan,pickup:{name:'Allama Iqbal International Airport',lat:31.5216,lon:74.4036}}]) {
    const original=calculateFare(p)
    for(const percent of [80,91,100,107,120]) {
      const bid=bidFare(p,undefined,percent)
      const subtotal=Math.round(original.subtotalCents*percent/100)
      assert.equal(bid.subtotalCents,subtotal)
      assert.equal(bid.adjustmentCents,subtotal-original.subtotalCents)
      assert.equal(bid.gstCents,Math.round(subtotal*13/100))
      assert.equal(bid.insuranceCents,Math.round(subtotal*12/100))
      assert.equal(bid.totalCents,subtotal+bid.gstCents+bid.insuranceCents+(bid.airportCents??0))
    }
  }
})

test('only immediate, personal ride bookings can negotiate and the server validates the reviewed amount',async()=>{
  const f=await fixture()
  for(const changes of [{bidPercent:79},{bidPercent:121},{bidPercent:'98'},{bidPercent:87.5},
    {plan:{...plan,when:start+3600000}},{splitFare:true},{guest:{name:'Guest'}},{pool:{}},{service:{type:'rental',hours:1}}]) {
    await f.book(changes,400)
  }
  await f.book({expectedTotalCents:1},409)
  const {ride}=await f.book()
  assert.equal(ride.quoteCents,bidFare(plan,undefined,90).totalCents)
  const [driver]=f.drivers
  const request=await f.list(driver)
  const {ride:matched}=await f.drive(driver,'accept',{id:request.id})
  assert.equal(matched.quoteCents,ride.quoteCents)
  assert.equal(matched.bidPercent,90)
  assert.equal(matched.earnings.netCents,earningsFor(0,ride.quoteSubtotalCents).netCents+rules.driverBonusCents)
})

test('counteroffers preserve privacy and apply promo, tip, driver pass, bonus and wallet hold together',async()=>{
  const f=await fixture(200000)
  const [a,b]=f.drivers
  const quote=p=>withBookingTip(customerFare(bidFare(plan,undefined,p),offerFor('ROAM10')),2000,70)
  const initial=quote(90),revised=quote(110)
  f.queue().office.driverPasses=[{driverHash:f.data.users[0].owner,percent:3,reviewedAt:start,
    expiresAt:start+60000,status:'confirmed'}]
  await f.book({useWallet:true,promoCode:'ROAM10',tipCents:2000,expectedDriverTipPercent:70,
    expectedTotalCents:initial.totalCents,expectedWalletCents:initial.totalCents})
  const first=await f.list(a)
  assert.equal(first.plan.pickup.address,'')
  assert.equal(first.earnings.percent,3)
  assert.deepEqual(await f.counter(a,first,110),{sent:true})
  const pending=await f.status()
  const [c]=pending.counterOffers
  assert.equal(pending.status,'searching')
  assert.equal(pending.quoteCents,initial.totalCents)
  assert.equal(c.totalCents,revised.totalCents)
  assert.equal(c.walletCents,initial.totalCents)
  assert.equal(c.expiresAt,start+60000)
  assert.equal(c.name,'Ahmed')
  assert.doesNotMatch(JSON.stringify(c),/plate|owner|driverHash|netCents|phone|email/)
  const other=await f.list(b)
  assert.equal(other.myCounter,undefined)
  assert.equal(other.counterOffers,undefined)
  const own=await f.list(a)
  assert.equal(own.myCounter.bidPercent,110)
  assert.equal(own.myCounter.netCents,counterEarnings(first,110).netCents)
  await f.decide(pending,c,'takeCounter',{token:secret()},404)
  await f.decide(pending,c,'takeCounter',{expectedTotalCents:initial.totalCents},409)
  const {ride:matched}=await f.decide(pending,c)
  assert.equal(matched.status,'accepted')
  assert.equal(matched.driver.plate,a.plate)
  assert.equal(matched.walletReservedCents,initial.totalCents)
  assert.equal(matched.quoteCents,revised.totalCents)
  assert.equal(matched.quoteDiscountCents,revised.discountCents)
  assert.equal(matched.quoteTipCents,2000)
  assert.equal(matched.counterOffers,undefined)
  const after=(await f.drive(a,'list')).ride
  assert.equal(after.earnings.netCents,own.myCounter.netCents)
  assert.equal(after.earnings.tipCents,1400)
  assert.equal(after.earnings.percent,3)
  await f.decide(pending,c,'takeCounter',{},409)
  await f.drive(a,'arrive',{id:after.id})
  await f.drive(a,'start',{id:after.id})
  const {otp}=await f.post({action:'endOtp',id:after.id,...f.customer})
  const receipt=(await f.drive(a,'finish',{id:after.id,otp})).ride
  assert.equal(receipt.fare.totalCents,revised.totalCents)
  assert.equal(receipt.fare.walletPaidCents,initial.totalCents)
  assert.equal(receipt.fare.bidPercent,110)
  assert.equal(receipt.earnings.netCents,own.myCounter.netCents)
})

test('a lower accepted counter releases reserved funds with no extra wallet debit',async()=>{
  const f=await fixture(200000)
  const [a]=f.drivers
  await f.book({useWallet:true})
  const request=await f.list(a)
  await f.counter(a,request,80)
  const pending=await f.status()
  const {ride}=await f.decide(pending,pending.counterOffers[0])
  assert.ok(ride.quoteCents<request.quoteCents)
  assert.equal(ride.walletReservedCents,ride.quoteCents)
  const wallet=await f.post({action:'wallet',...f.customer,token:f.customer.riderId})
  assert.equal(wallet.walletBalanceCents,200000-ride.quoteCents)
})

test('a rider can accept until the last millisecond of a minute across driver request renewals',async()=>{
  const f=await fixture()
  const [a]=f.drivers
  await f.book()
  const request=await f.list(a)
  assert.equal(request.acceptBy,start+30000)
  f.advance(15000)
  await f.counter(a,request)
  const pending=await f.status()
  const [offer]=pending.counterOffers
  assert.equal(offer.expiresAt,start+75000)
  f.advance(15000)
  const next=await f.list(a)
  assert.equal(next.offerRound,1)
  assert.equal(next.acceptBy,start+60000)
  assert.equal(next.myCounter.expiresAt,offer.expiresAt)
  await f.counter(a,next,110,{},409)
  f.advance(30000)
  const renewed=await f.list(a)
  assert.equal(renewed.offerRound,2)
  assert.equal(renewed.myCounter.expiresAt,offer.expiresAt)
  f.advance(14999)
  assert.deepEqual((await f.status()).counterOffers,[offer])
  const {ride}=await f.decide(pending,offer)
  assert.equal(ride.status,'accepted')
  assert.equal(ride.driver.plate,a.plate)
  assert.equal(ride.quoteCents,offer.totalCents)
})

test('short rider window expires during a longer driver offer and replacements get a fresh deadline',async()=>{
  const f=await fixture()
  const [a]=f.drivers
  f.queue().catalog.rules={...rules,driverOfferSeconds:120,riderCounterSeconds:10}
  await f.book()
  f.queue().catalog.rules={...rules,driverOfferSeconds:30,riderCounterSeconds:60}
  const request=await f.list(a)
  assert.equal(request.acceptBy,start+120000)
  assert.equal(request.riderCounterSeconds,10)
  f.advance(5000)
  await f.counter(a,request,105,{riderCounterSeconds:600})
  const pending=await f.status()
  assert.equal(pending.driverOfferSeconds,120)
  assert.equal(pending.riderCounterSeconds,10)
  const [first]=pending.counterOffers
  assert.equal(first.expiresAt,start+15000)
  f.advance(10000)
  assert.deepEqual((await f.status()).counterOffers,[])
  await f.decide(pending,first,'takeCounter',{riderCounterSeconds:600},409)
  await f.decide(pending,first,'declineCounter',{},409)
  await f.counter(a,request,110)
  const updated=await f.status()
  const [second]=updated.counterOffers
  assert.equal(second.expiresAt,start+25000)
  assert.notEqual(first.id,second.id)
  await f.decide(pending,first,'takeCounter',{},409)
  f.advance(9999)
  const {ride}=await f.decide(updated,second)
  assert.equal(ride.status,'accepted')
  assert.equal(ride.quoteCents,second.totalCents)
})

test('each category timer independently overrides its fleet setting for the lifetime of a bid',async()=>{
  for (const [overrides,driverSeconds,riderSeconds] of [
    [{riderCounterSeconds:10},45,10],
    [{driverOfferSeconds:15},15,25],
    [{driverOfferSeconds:600,riderCounterSeconds:20},600,20],
  ]) {
    const f=await fixture()
    const [a]=f.drivers
    const catalog=f.queue().catalog
    catalog.rules={...rules,driverOfferSeconds:45,riderCounterSeconds:25}
    catalog.categories=catalog.categories.map(c=>c.id===plan.vehicle?{...c,...overrides}:c)
    await f.book()
    f.queue().catalog={...defaultCatalog,revision:1,rules:{...rules,driverOfferSeconds:90,riderCounterSeconds:120}}
    const request=await f.list(a)
    assert.equal(request.acceptBy,start+driverSeconds*1000)
    assert.equal(request.riderCounterSeconds,riderSeconds)
    f.advance(2000)
    await f.counter(a,request)
    const pending=await f.status()
    assert.equal(pending.driverOfferSeconds,driverSeconds)
    assert.equal(pending.riderCounterSeconds,riderSeconds)
    const [offer]=pending.counterOffers
    assert.equal(offer.expiresAt,start+2000+riderSeconds*1000)
    f.advance(riderSeconds*1000)
    await f.decide(pending,offer,'takeCounter',{},409)
    assert.deepEqual((await f.status()).counterOffers,[])
  }
})

test('changing only the rider window preserves 30-second driver renewals throughout a long counteroffer',async()=>{
  const f=await fixture()
  const [a]=f.drivers
  f.queue().catalog.rules={...rules,riderCounterSeconds:600}
  await f.book()
  const request=await f.list(a)
  assert.equal(request.acceptBy,start+30000)
  await f.counter(a,request)
  const pending=await f.status()
  const [offer]=pending.counterOffers
  assert.equal(offer.expiresAt,start+600000)
  f.queue().catalog.rules={...rules,riderCounterSeconds:10}
  for(let round=1;round<20;round++) {
    f.advance(30000)
    const renewed=await f.list(a)
    assert.equal(renewed.offerRound,round)
    assert.equal(renewed.myCounter.expiresAt,offer.expiresAt)
  }
  f.advance(29999)
  assert.deepEqual((await f.status()).counterOffers,[offer])
  assert.equal((await f.decide(pending,offer)).ride.status,'accepted')
})

test('a stored search predating the timer fields retains its original offer durations',async()=>{
  const f=await fixture()
  const [a]=f.drivers
  await f.book()
  const [old]=f.queue().rides
  delete old.driverOfferSeconds
  delete old.riderCounterSeconds
  f.queue().catalog.rules={...rules,driverOfferSeconds:80,riderCounterSeconds:15}
  const request=await f.list(a)
  assert.equal(request.acceptBy,start+30000)
  await f.counter(a,request)
  assert.equal((await f.status()).counterOffers[0].expiresAt,start+60000)
})

test('each counteroffer expires separately at 60 seconds without resetting on refresh',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  await f.book()
  await f.counter(a,await f.list(a))
  f.advance(20000)
  await f.counter(b,await f.list(b),110)
  const pending=await f.status()
  const [first,second]=pending.counterOffers
  f.advance(10000)
  await f.list(a)
  f.advance(30000)
  assert.deepEqual((await f.status()).counterOffers,[second])
  await f.decide(pending,first,'takeCounter',{},409)
  const {ride}=await f.decide(pending,second)
  assert.equal(ride.driver.plate,b.plate)
})

test('invalid, duplicate, declined and expired offers never change the original request',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  const {ride}=await f.book()
  const request=await f.list(a)
  await f.counter(a,request,90,{},400)
  await f.counter(a,request,105,{bidPercent:121},400)
  for(const extra of [{offerRound:1},{matchRound:1},{expectedPlate:'STALE'},{expectedNetCents:1}])
    await f.counter(a,request,105,extra,409)
  await f.counter(a,request)
  await f.counter(a,request,109,{},409)
  await f.counter(b,await f.list(b),109)
  const pending=await f.status()
  const [declined,expired]=pending.counterOffers
  const {ride:after}=await f.decide(pending,declined,'declineCounter')
  assert.equal(after.counterOffers.length,1)
  assert.equal((await f.list(a)).myCounter.declined,true)
  await f.decide(pending,declined,'takeCounter',{},409)
  f.advance(30000)
  await f.list(b)
  f.advance(30000)
  await f.decide(pending,expired,'takeCounter',{},409)
  const current=await f.status()
  assert.equal(current.quoteCents,ride.quoteCents)
  assert.deepEqual(current.counterOffers,[])
  await f.counter(a,await f.list(a),92)
  assert.equal((await f.status()).counterOffers.length,1)
})

test('a background driver stays available through the rider deadline unless they go offline or sign out',async()=>{
  for(const action of ['background','setDriverAvailability','logoutDriver']) {
    const f=await fixture()
    const [a]=f.drivers
    await f.book()
    const [request]=(await f.drive(a,'list',{sessionAvailability:true,expectedPlate:a.plate})).rides
    await f.counter(a,request)
    const pending=await f.status()
    f.advance(59000)
    if(action==='background') {
      const result=await f.decide(pending,pending.counterOffers[0])
      assert.equal(result.ride.driver.plate,a.plate)
    } else {
      await f.drive(a,action,{online:false,sessionAvailability:true})
      assert.deepEqual((await f.status()).counterOffers,[])
      await f.decide(pending,pending.counterOffers[0],'takeCounter',{},409)
    }
  }
})

test('counter acceptance rechecks driver session, vehicle, suspension, block and availability',async()=>{
  for(const mode of ['logout','offline','vehicle','suspended','block','reject']) {
    const f=await fixture()
    const [a]=f.drivers
    await f.book()
    const request=await f.list(a)
    await f.counter(a,request)
    const pending=await f.status()
    if(mode==='logout')await f.drive(a,'logoutDriver')
    if(mode==='offline') {
      await f.drive(a,'driverOffline',{onlineInstance:a.onlineInstance})
      await f.list(a)
      assert.deepEqual((await f.status()).counterOffers,[])
    }
    if(mode==='vehicle')await f.changeDriver({driver:{...f.data.users[0].driver,plate:'NEW-7'}})
    if(mode==='suspended')await f.changeDriver({suspended:true})
    if(mode==='block')f.queue().office.driverBlocks=[{profile:f.data.riders[0].profile,driverHash:f.data.users[0].owner}]
    if(mode==='reject')await f.drive(a,'reject',{id:request.id})
    await f.decide(pending,pending.counterOffers[0],'takeCounter',{},409)
    const refreshed=await f.status()
    assert.equal(refreshed.status,'searching')
    assert.deepEqual(refreshed.counterOffers,[],mode)
  }
})

test('normal acceptance racing a counteroffer wins exactly once with its original fare',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  const {ride}=await f.book()
  await f.counter(a,await f.list(a))
  const pending=await f.status()
  f.before(()=>f.drive(b,'accept',{id:ride.id}))
  await f.decide(pending,pending.counterOffers[0],'takeCounter',{},409)
  const final=await f.status()
  assert.equal(final.driver.plate,b.plate)
  assert.equal(final.quoteCents,ride.quoteCents)
  assert.equal(f.queue().rides[0].counters,undefined)
})

test('a rematch preserves the agreed fare and protects new counteroffers from stale responses',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  const {ride}=await f.book()
  await f.counter(a,await f.list(a),115)
  await f.counter(b,await f.list(b),110)
  const pending=await f.status()
  const [selected,stale]=pending.counterOffers
  const {ride:agreed}=await f.decide(pending,selected)
  await f.post({action:'quoteRoute',...f.customer,id:ride.id,matchRound:0,routeVersion:0,
    stops:[],dropoff:{name:'Other stop',lat:31.54,lon:74.33}},409)
  await f.drive(a,'cancelDriver',{id:ride.id})
  const fresh=await f.list(b)
  assert.equal(fresh.bidPercent,115)
  assert.equal(fresh.quoteCents,agreed.quoteCents)
  assert.equal(fresh.matchRound,1)
  assert.equal(fresh.myCounter,undefined)
  await f.counter(b,fresh,112)
  await f.decide(pending,stale,'takeCounter',{},409)
  const review=await f.status()
  assert.equal(review.counterOffers.length,1)
  const {ride:confirmed}=await f.decide(review,review.counterOffers[0])
  assert.equal(confirmed.driver.plate,b.plate)
  assert.equal(confirmed.quoteCents,bidFare(plan,undefined,112).totalCents)
})

test('an expired driver pass never binds a driver to lower than reviewed net earnings',async()=>{
  const f=await fixture()
  const [a]=f.drivers
  f.queue().office.driverPasses=[{driverHash:f.data.users[0].owner,percent:3,reviewedAt:start,
    expiresAt:start+20000,status:'confirmed'}]
  const {ride}=await f.book()
  await f.counter(a,await f.list(a),102)
  const request=await f.status()
  f.advance(20001)
  await f.decide(request,request.counterOffers[0],'takeCounter',{},409)
  const fresh=await f.status()
  assert.equal(fresh.status,'searching')
  assert.deepEqual(fresh.counterOffers,[])
  assert.equal(fresh.quoteCents,ride.quoteCents)
})
