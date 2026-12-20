import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {defaultCatalog,saveCategory} from '../shared/catalog.mjs'
import {earningsFor} from '../shared/fare.mjs'

const secret=()=>randomBytes(32).toString('hex')
const admin={email:'pricing@example.test',password:secret()}
const adminRecord=passwordRecord(admin.password)
const driver={name:'Hamza',car:'Silver Alto',plate:'ISB-815'}
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:null,riders:1,vehicle:0,
}
const terminal={name:'Islamabad International Airport',lat:33.549,lon:72.8257}
const standard=defaultCatalog.categories[0]
const custom={
  ...defaultCatalog.categories[1],id:defaultCatalog.categories.length,title:'City Plus',seats:2,
  baseCents:20_000,perKmCents:5_000,perMinuteCents:600,minimumCents:25_000,cancelPercent:12,
}
const rates={
  riderCommissionPercent:4.25,riderGstPercent:8.15,riderInsurancePercent:7.75,
  driverCommissionPercent:9.45,driverGstPercent:14.95,driverInsurancePercent:4.44,
}
const allRates={...rates,riderAirportPercent:7.35,driverAirportPercent:8.25}
const uniformRates=percent=>Object.fromEntries(Object.keys(allRates).map(field=>[field,percent]))
const auth=({key,token})=>({key,token})

// Both HTTP handlers share isolated accounts and a versioned queue. A catalog
// write competes with ride changes in the same queue, as it does in production.
async function fixture() {
  const storage=memoryAccounts()
  const adminPassword=await adminRecord
  let time=Date.UTC(2026,10,1),version=0,rides=[],office,catalog,post
  const now=()=>time
  function restart() {
    post=makeDispatch({
      accounts:makeAccounts({storage,adminEmail:admin.email,adminPassword,now}),now,
      read:async()=>structuredClone({rides,office,catalog,version,archives:[]}),
      write:async(next,expected,snapshot)=>{
        if(version!==expected) return false
        rides=structuredClone(next)
        office=structuredClone(snapshot.office)
        catalog=structuredClone(snapshot.catalog)
        version++
        return true
      },
    })
  }
  restart()
  const gateway=adminGateway((url,init)=>post(new Request(url,init)))
  async function send(body,expected=200,handler=post) {
    const response=await handler(new Request('https://rides.example.test/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const result=await response.json()
    assert.match(response.headers.get('cache-control'),/no-store/)
    if(expected==='race') return response.status
    if(expected==='denied') assert.ok(response.status>=400 && response.status<500,body.action)
    else assert.equal(response.status,expected,body.action+' '+(result.error??''))
    if(!response.ok) {
      const stale=body.action==='create' && response.status===409 && result.catalog
      assert.deepEqual(Object.keys(result).sort(),stale ? ['catalog','error'] : ['error'])
    }
    return result
  }
  const {key}=await send({action:'loginAdmin',...admin},200,gateway)
  const overview=()=>send({action:'adminOverview',key},200,gateway)
  const save=(category,revision,expected,sessionKey=key)=>send({action:'saveCategory',key:sessionKey,category,revision},expected,gateway)
  const register=(vehicle,expected)=>send({action:'registerDriver',cnic:'12345-1234567-1',email:'driver@example.test',
    password:secret(),driver:{...driver,vehicle}},expected)
  const book=(vehicle,catalogRevision,fields={},expected)=>send({
    action:'create',token:secret(),plan:{...plan,vehicle},catalogRevision,...fields,
  },expected)
  return {send,save,overview,book,register,restart,advance:ms=>{time+=ms}}
}

test('the public catalog is minimal, while only an authenticated admin can save valid, current revisions',async()=>{
  const f=await fixture()
  assert.deepEqual(await f.send({action:'catalog'}),{catalog:defaultCatalog})
  assert.deepEqual((await f.overview()).catalog,defaultCatalog)
  const d=await f.register(0)
  const r=await f.send({action:'registerRider',email:'rider@example.test',password:secret()})
  for(const key of [undefined,d.key,r.key]) {
    await f.send({action:'saveCategory',key,category:custom,revision:0},'denied')
  }
  for(const bad of [{id:custom.id+1},{baseCents:-1},{seats:0},{cancelPercent:101},{perMinuteCents:1.5},
    {cancelFlatCents:100},{title:' STANDARD '}]) {
    await f.save({...custom,...bad},0,'denied')
  }
  await f.save({...standard,template:4},0,'denied')
  const expected=saveCategory(defaultCatalog,custom)
  assert.deepEqual(await f.save({...custom,owner:'private',commission:99},0),{catalog:expected})
  await f.save({...standard,baseCents:16_000},0,409)
  await f.save({...custom,template:2},1,'denied')
  f.restart()
  assert.deepEqual((await f.overview()).catalog,expected)
  assert.deepEqual(await f.send({action:'catalog'}),{catalog:expected})
})

test('simultaneous admin changes cannot overwrite each other or an existing guest request',async()=>{
  const f=await fixture()
  const token=secret()
  const {ride}=await f.book(0,undefined,{token})
  assert.equal(ride.quoteCents,24_188)
  const changes=[{...standard,baseCents:15_000},{...standard,baseCents:17_000}]
  const statuses=await Promise.all(changes.map(c=>f.save(c,0,'race')))
  assert.deepEqual([...statuses].sort(),[200,409])
  const winner=changes[statuses.indexOf(200)]
  const current=saveCategory(defaultCatalog,winner)
  assert.deepEqual((await f.overview()).catalog,current)
  assert.equal((await f.send({action:'status',token})).ride.quoteCents,24_188)
  assert.equal((await f.book(0,0,{token})).ride.id,ride.id)
  for(const revision of [undefined,0,2]) {
    assert.deepEqual((await f.book(0,revision,{},409)).catalog,current)
  }
  await f.book(0,1,{expectedTotalCents:24_188},409)
  assert.ok((await f.book(0,1)).ride.quoteCents>24_188)
})

test('a new category uses its own prices and template deductions, with immutable receipts and driver funds',async()=>{
  const f=await fixture()
  const vehicle=custom.id
  await f.register(vehicle,'denied')
  await f.save(custom,0)
  const d=auth(await f.register(vehicle))
  const token=secret(),historyToken=secret()
  await f.book(vehicle,1,{plan:{...plan,vehicle,riders:3}},400)
  // This 2.1 km, 5 min route costs Rs 200 + 105 + 30. Add rider GST and
  // insurance independently. The Comfort template sets only deductions.
  const {ride}=await f.book(vehicle,1,{token,historyToken,plan:{...plan,vehicle,riders:2},
    category:{...custom,baseCents:1},fare:{totalCents:1},earnings:{netCents:1}})
  assert.deepEqual(ride.category,custom)
  assert.equal(ride.quoteSubtotalCents,33_500)
  assert.equal(ride.quoteGstCents,4_355)
  assert.equal(ride.quoteInsuranceCents,4_020)
  assert.equal(ride.quoteCents,41_875)
  assert.equal(ride.earnings,undefined)
  const drive=(action,fields={})=>f.send({action,...d,id:ride.id,...fields})
  const updated={...custom,title:'City Premium',baseCents:25_000,minimumCents:50_000}
  await f.save(updated,1)
  f.restart()
  const [offer]=(await drive('list')).rides
  assert.equal(offer.id,ride.id)
  assert.deepEqual(offer.category,custom)
  assert.equal(offer.earnings.netCents,16_583)
  for(const action of ['accept','arrive','start']) await drive(action)
  const {otp}=await f.send({action:'endOtp',id:ride.id,token})
  await drive('finish',{otp})
  await drive('collect',{method:'cash',cashReceivedCents:41_875})
  const [past]=(await drive('driverHistory')).rides
  const [receipt]=(await f.send({action:'riderHistory',token:historyToken})).rides
  for(const record of [past,receipt]) {
    assert.deepEqual(record.category,custom)
    assert.equal(record.fare.totalCents,41_875)
    assert.equal(record.fare.baseCents,20_000)
    assert.equal(record.fare.distanceCents,10_500)
    assert.equal(record.fare.timeCents,3_000)
  }
  assert.deepEqual(past.earnings,earningsFor(1,33_500))
  assert.equal(receipt.earnings,undefined)
  const funds=await drive('driverFunds')
  assert.equal(funds.netCents,16_583)
  assert.equal(funds.weeks[0].netCents,16_583)
  assert.equal(funds.months[0].netCents,16_583)
  assert.equal(funds.balanceCents,41_875-16_583)
  const overview=await f.overview()
  assert.equal(overview.rides[0].categoryTitle,custom.title)
  assert.equal(overview.drivers[0].netCents,16_583)
  const next=await f.book(vehicle,2,{historyToken})
  assert.deepEqual(next.ride.category,updated)
  assert.equal(next.ride.quoteSubtotalCents,50_000)
  assert.equal(next.ride.quoteCents,62_500)
  assert.deepEqual(await f.send({action:'catalog'}),{catalog:(await f.overview()).catalog})
})

test('the booked percentage, fixed PKR fee or free policy applies at arrival or after two minutes',async()=>{
  const f=await fixture()
  const policies=[custom,{...custom,cancelPercent:0,cancelFlatCents:3_000},{...custom,cancelPercent:0}]
  await f.save(custom,0)
  const d=auth(await f.register(custom.id))
  const fees=[5_025,3_000,0]
  for(const [index,amount] of [...fees,...fees].entries()) {
    const token=secret(),historyToken=secret()
    const {ride}=await f.book(custom.id,index+1,{token,historyToken})
    await f.send({action:'accept',...d,id:ride.id})
    // The next policy takes effect while this ride is waiting for pickup.
    await f.save(policies[(index+1)%policies.length],index+1)
    const quote=async()=>(await f.send({action:'cancelQuote',token})).cancellation
    const earlyArrival=index>=fees.length
    f.advance(earlyArrival ? 1_000 : 119_999)
    assert.equal((await quote()).chargeCents,0)
    if(earlyArrival) await f.send({action:'arrive',...d,id:ride.id})
    else f.advance(1)
    const late=await quote()
    assert.equal(late.chargeCents,amount)
    assert.equal(late.deferredCents,amount)
    const closed=await f.send({action:'cancel',token,expectedChargeCents:amount,expectedWalletPaidCents:0})
    assert.deepEqual(closed.ride.cancellation,late)
    assert.equal((await f.send({action:'wallet',token:historyToken})).pendingFeeCents??0,amount)
  }
})

test('new categories default to the airport policy of their vehicle type',async()=>{
  const f=await fixture()
  let revision=0
  for(const template of [4,5]) {
    const vehicle=custom.id+revision
    await f.save({...defaultCatalog.categories[template],id:vehicle,title:template===4?'City Bike':'City Rickshaw'},revision++)
    for(const fields of [{pickup:terminal},{dropoff:terminal},{stops:[terminal]}]) {
      await f.book(vehicle,revision,{plan:{...plan,vehicle,...fields}},400)
    }
    assert.equal((await f.book(vehicle,revision)).ride.status,'searching')
  }
  const vehicle=custom.id+revision
  await f.save({...custom,id:vehicle},revision++)
  const d=auth(await f.register(vehicle))
  const {ride}=await f.book(vehicle,revision,{plan:{...plan,vehicle,dropoff:terminal}})
  assert.equal(ride.quoteAirportCents,Math.round(ride.quoteSubtotalCents*0.1))
  const {rides}=await f.send({action:'list',...d})
  assert.deepEqual(rides.map(r=>r.id),[ride.id])
  const {ride:accepted}=await f.send({action:'accept',...d,id:ride.id})
  assert.deepEqual(accepted.earnings,earningsFor(1,ride.quoteSubtotalCents,true))
})

test('disabling airport service blocks new airport routes and stale quotes while city trips remain bookable',async()=>{
  const f=await fixture()
  const disabled={...standard,airportEligible:false}
  for(const value of [null,0,1,'false','true',{},[]]) {
    await f.save({...standard,airportEligible:value},0,400)
  }
  const d=auth(await f.register(0))
  await f.save(disabled,0,'denied',d.key)
  const {catalog}=await f.save(disabled,0)
  assert.deepEqual(catalog.categories[0],disabled)
  const stale=await f.book(0,0,{plan:{...plan,dropoff:terminal}},409)
  assert.deepEqual(stale.catalog,catalog)
  const olderForm={...standard,title:'Standard City'}
  delete olderForm.airportEligible
  await f.save(olderForm,1)
  f.restart()
  assert.equal((await f.overview()).catalog.categories[0].airportEligible,false)
  assert.equal((await f.send({action:'catalog'})).catalog.categories[0].airportEligible,false)
  for(const route of [{pickup:terminal},{dropoff:terminal},{stops:[terminal]}]) {
    // A client cannot override the stored decision on the plan or the request.
    await f.book(0,2,{plan:{...plan,...route,airportEligible:true},category:standard,airportEligible:true},400)
  }
  const {ride}=await f.book(0,2)
  assert.equal(ride.quoteCents,24_188)
  assert.equal(ride.quoteAirportCents,undefined)
  const {rides}=await f.send({action:'list',...d})
  assert.deepEqual(rides.map(r=>r.id),[ride.id])
  assert.equal(rides[0].earnings.airportCents,undefined)
  await f.send({action:'accept',...d,id:ride.id})
})

test('a custom Bike airport booking keeps its eligibility and charges if the admin switches it off before acceptance',async()=>{
  const f=await fixture()
  const vehicle=custom.id
  const bike={...defaultCatalog.categories[4],id:vehicle,title:'Airport Bike'}
  await f.save(bike,0)
  const route={...plan,vehicle,pickup:{name:'Access Road',lat:33.548,lon:72.845},dropoff:terminal}
  await f.book(vehicle,1,{plan:route},400)
  const eligible={...bike,airportEligible:true}
  await f.save(eligible,1)
  const d=auth(await f.register(vehicle))
  const token=secret()
  const {ride}=await f.book(vehicle,2,{plan:route,token})
  assert.deepEqual(ride.category,eligible)
  // The 2.4 km trip has a Rs 114.40 Bike subtotal and one 10% airport charge.
  assert.equal(ride.quoteSubtotalCents,11_440)
  assert.equal(ride.quoteAirportCents,1_144)
  assert.equal(ride.quoteCents,15_444)
  await f.save({...bike,airportEligible:false},2)
  f.restart()
  await f.book(vehicle,3,{plan:route},400)
  assert.equal((await f.book(vehicle,2,{plan:route,token})).ride.id,ride.id)
  const drive=(action,fields={})=>f.send({action,...d,id:ride.id,...fields})
  const [offer]=(await drive('list')).rides
  assert.equal(offer.id,ride.id)
  assert.deepEqual(offer.earnings,{
    percent:5,feeCents:572,gstPercent:15,gstCents:1_630,insurancePercent:12,insuranceCents:1_109,
    airportPercent:5,airportCents:406,netCents:7_723,
  })
  for(const action of ['accept','arrive','start']) await drive(action)
  const {otp}=await f.send({action:'endOtp',id:ride.id,token})
  await drive('finish',{otp})
  const {ride:paid}=await drive('collect',{method:'cash',cashReceivedCents:15_444})
  assert.deepEqual(paid.category,eligible)
  assert.deepEqual(paid.earnings,offer.earnings)
  assert.equal(paid.fare.airportCents,1_144)
  assert.equal(paid.fare.totalCents,15_444)
})

test('a discounted airport offer keeps its quoted rate and driver net through repricing and cash collection',async()=>{
  const f=await fixture()
  await f.save(custom,0)
  const d=auth(await f.register(custom.id))
  const token=secret()
  const {ride:{id}}=await f.book(custom.id,1,{token,promoCode:'ROAM10',
    plan:{...plan,vehicle:custom.id,dropoff:terminal}})
  const drive=(action,fields={})=>f.send({action,...d,id,...fields})
  const [offer]=(await drive('list')).rides
  // Rs 2,179 before rider charges. The Rs 150 promo lowers the cash due,
  // while the driver's deductions start from the full trip subtotal.
  assert.equal(offer.id,id)
  assert.equal(offer.quoteSubtotalCents,217_900)
  assert.equal(offer.quoteCents,279_165)
  assert.equal(offer.earnings.percent,25)
  assert.equal(offer.earnings.airportCents,5_393)
  assert.equal(offer.earnings.netCents,102_468)
  await f.save({...custom,perKmCents:8_000,perMinuteCents:900},1)
  for(const action of ['accept','arrive','start']) await drive(action)
  const {otp}=await f.send({action:'endOtp',id,token})
  await drive('finish',{otp})
  await drive('collect',{method:'cash',cashReceivedCents:offer.quoteCents})
  const [paid]=(await drive('driverHistory')).rides
  assert.equal(paid.fare.discountCents,15_000)
  assert.equal(paid.fare.totalCents,offer.quoteCents)
  assert.equal(paid.fare.subtotalCents,offer.quoteSubtotalCents)
  assert.deepEqual(paid.category,offer.category)
  assert.deepEqual(paid.earnings,offer.earnings)
})

test('airport rates can change independently while accepted quotes keep both booked percentages',async()=>{
  const f=await fixture()
  const vehicle=custom.id, token=secret()
  const route={...plan,vehicle,dropoff:terminal}
  const first={...custom,riderAirportPercent:0,driverAirportPercent:8.25}
  await f.save(first,0)
  const d=auth(await f.register(vehicle))
  const {ride}=await f.book(vehicle,1,{plan:route,token,riderAirportPercent:100,driverAirportPercent:0})
  assert.equal(ride.quoteAirportPercent,0)
  assert.equal(ride.quoteAirportCents,0)
  assert.equal(ride.quoteCents,272_375)
  const second={...first,riderAirportPercent:7.35,driverAirportPercent:0}
  const {catalog}=await f.save(second,1)
  assert.deepEqual(catalog.categories[vehicle],second)
  await f.save(first,1,409)
  const stale=await f.book(vehicle,1,{plan:route},409)
  assert.deepEqual(stale.catalog,catalog)
  f.restart()
  const drive=(action,fields={})=>f.send({action,...d,id:ride.id,...fields})
  const [offer]=(await drive('list')).rides
  assert.deepEqual(offer.category,first)
  // The driver's 8.25% applies to Rs 1,078.61 remaining after insurance,
  // even though this airport ride has a zero rider surcharge.
  assert.equal(offer.earnings.airportPercent,8.25)
  assert.equal(offer.earnings.airportCents,8_899)
  assert.equal(offer.earnings.netCents,98_962)
  for(const action of ['accept','arrive','start']) await drive(action)
  const {otp}=await f.send({action:'endOtp',id:ride.id,token})
  await drive('finish',{otp})
  const {ride:paid}=await drive('collect',{method:'cash',cashReceivedCents:272_375})
  assert.equal(paid.fare.airportPercent,0)
  assert.equal(paid.fare.airportCents,0)
  assert.deepEqual(paid.earnings,offer.earnings)
  const {ride:next}=await f.book(vehicle,2,{plan:route})
  assert.equal(next.quoteAirportPercent,7.35)
  assert.equal(next.quoteAirportCents,16_016)
  assert.equal(next.quoteCents,288_391)
  const [fresh]=(await drive('list')).rides
  assert.equal(fresh.id,next.id)
  assert.equal(fresh.earnings.airportPercent,0)
  assert.equal(fresh.earnings.airportCents,0)
  assert.equal(fresh.earnings.netCents,107_861)
})

test('only admins can change category percentages, with at most two decimals and inclusive bounds',async()=>{
  const f=await fixture()
  const d=await f.register(0)
  const r=await f.send({action:'registerRider',email:'rider@example.test',password:secret()})
  const category={...standard,...allRates}
  for(const key of ['',d.key,r.key]) await f.save(category,0,'denied',key)
  for(const field of Object.keys(allRates)) {
    for(const invalid of [-0.01,100.01,5.555,'5',null]) {
      await f.save({...category,[field]:invalid},0,400)
    }
  }
  assert.deepEqual((await f.overview()).catalog,defaultCatalog)
  for(const [revision,values] of [allRates,uniformRates(100),uniformRates(0)].entries()) {
    const edit={...standard,...values}
    const {catalog}=await f.save(edit,revision)
    assert.equal(catalog.revision,revision+1)
    assert.deepEqual(catalog.categories[0],edit)
    assert.deepEqual(catalog.categories.slice(1),defaultCatalog.categories.slice(1))
    assert.deepEqual((await f.overview()).catalog,catalog)
  }
  // A still-open admin page from before percentage controls may edit the title.
  const olderForm={...standard,title:'City Standard'}
  for(const field of Object.keys(allRates)) delete olderForm[field]
  const {catalog}=await f.save(olderForm,3)
  assert.deepEqual(catalog.categories[0],{...olderForm,...uniformRates(0)})
})

test('booked percentage charges and net pay survive another edit, an airport promo and a split wallet payment',async()=>{
  const f=await fixture()
  const d=auth(await f.register(0)),historyToken=secret()
  const wallet=()=>f.send({action:'wallet',token:historyToken})
  async function finish(id,token,cashReceivedCents) {
    const drive=(action,fields={})=>f.send({action,...d,id,...fields})
    for(const action of ['accept','arrive','start']) await drive(action)
    const {otp}=await f.send({action:'endOtp',id,token})
    await drive('finish',{otp})
    return (await drive('collect',{method:'cash',cashReceivedCents})).ride
  }

  // Create real change from a paid default-rate trip before the admin edit.
  const first=secret()
  const {ride:original}=await f.book(0,0,{token:first,historyToken})
  const prior=await finish(original.id,first,original.quoteCents+4_321)
  assert.equal(prior.fare.commissionCents??0,0)
  assert.equal((await wallet()).walletBalanceCents,4_321)
  f.advance(1_000)
  const category={...standard,...rates}
  await f.save(category,0)
  const token=secret()
  const airport={...plan,pickup:{name:'Access Road',lat:33.548,lon:72.845},dropoff:terminal}
  const {ride}=await f.book(0,1,{token,historyToken,plan:airport,promoCode:'ROAM10',
    expectedWalletCents:4_321,expectedTotalCents:24_364,category:standard,commissionPercent:0})
  // Rs 208 plus four independently rounded charges gives Rs 270.71.
  // ROAM10 applies to that complete amount before using the wallet.
  const charges={commissionPercent:4.25,commissionCents:884,gstPercent:8.15,gstCents:1_695,
    insurancePercent:7.75,insuranceCents:1_612,airportPercent:10,airportCents:2_080,subtotalCents:20_800}
  const earnings={percent:9.45,feeCents:1_966,gstPercent:14.95,gstCents:2_816,
    insurancePercent:4.44,insuranceCents:711,airportPercent:5,airportCents:765,netCents:14_542}
  assert.equal(ride.quoteDiscountCents,2_707)
  assert.equal(ride.walletReservedCents,4_321)
  await f.save({...standard,...uniformRates(0)},1)
  f.restart()
  const {ride:status}=await f.send({action:'status',token})
  const [offer]=(await f.send({action:'list',...d})).rides
  for(const view of [ride,status,offer]) {
    assert.equal(view.quoteCents,24_364)
    assert.deepEqual(view.category,category)
    for(const [field,value] of Object.entries(charges)) {
      assert.equal(view['quote'+field[0].toUpperCase()+field.slice(1)],value,field)
    }
  }
  assert.deepEqual(offer.earnings,earnings)
  const paid=await finish(ride.id,token,20_043)
  const driverHistory=await f.send({action:'driverHistory',...d})
  const riderHistory=await f.send({action:'riderHistory',token:historyToken})
  assert.doesNotMatch(JSON.stringify([ride,status,riderHistory]),/"(?:earnings|netCents|driverNetCents)":/)
  assert.deepEqual(driverHistory.rides[1],prior)
  assert.deepEqual(driverHistory.rides[0],paid)
  assert.deepEqual(paid.earnings,earnings)
  assert.deepEqual(riderHistory.rides[0].fare,paid.fare)
  for(const [field,value] of Object.entries(charges)) assert.equal(paid.fare[field],value,field)
  assert.equal(paid.fare.totalCents,24_364)
  assert.equal(paid.fare.discountCents,2_707)
  assert.equal(paid.fare.walletPaidCents,4_321)
  const officeRide=(await f.overview()).rides.find(r=>r.id===ride.id)
  assert.equal(officeRide.riderCommissionCents,884)
  assert.equal(officeRide.commissionCents,1_966)
  assert.deepEqual(await wallet(),{walletBalanceCents:0,walletReservedCents:0})
  const funds=await f.send({action:'driverFunds',...d})
  assert.equal(funds.netCents,prior.earnings.netCents+14_542)
  const {ride:next}=await f.book(0,2,{historyToken})
  assert.equal(next.quoteCents,19_350)
  const [fresh]=(await f.send({action:'list',...d})).rides
  assert.equal(fresh.earnings.netCents,19_350)
})

const longTrip={...plan,intercity:true,
  pickup:{name:'Mazar-e-Quaid',lat:24.8745,lon:67.0404},
  dropoff:{name:'Lahore',lat:31.588,lon:74.31}}
const cityRates={...standard,intercityEligible:true,intercityFares:{'Karachi|Lahore':2_000_000,'Islamabad|Karachi':3_000_000}}

test('fixed city pair survives catalog changes, driver handoff and a trip longer than ten hours',async()=>{
  const f=await fixture()
  await f.save(cityRates,0)
  const d=auth(await f.register(0))
  const token=secret(),historyToken=secret()
  const {ride}=await f.book(0,1,{plan:longTrip,token,historyToken})
  assert.equal(ride.quoteSubtotalCents,2_000_000)
  assert.equal(ride.quoteCents,2_500_000)
  assert.deepEqual(ride.category.intercityFares,{'Karachi|Lahore':2_000_000})
  const drive=(action,fields={})=>f.send({action,...d,id:ride.id,...fields})
  await f.save({...standard,intercityFares:{}},1)
  f.restart()
  await f.book(0,2,{plan:longTrip},400)
  const [offer]=(await drive('list')).rides
  assert.equal(offer.intercity.from,'Karachi')
  assert.equal(offer.intercity.to,'Lahore')
  assert.ok(offer.intercity.km>483)
  assert.equal(offer.earnings.netCents,earningsFor(0,2_000_000).netCents)
  for(const action of ['accept','arrive','start'])await drive(action)
  await f.send({action:'quoteRoute',token,id:ride.id,stops:[],dropoff:plan.dropoff,matchRound:0,routeVersion:0},409)
  f.advance(16*3600_000)
  const {otp}=await f.send({action:'endOtp',id:ride.id,token})
  await drive('finish',{otp})
  await drive('collect',{method:'cash',cashReceivedCents:ride.quoteCents})
  const [past]=(await drive('driverHistory')).rides
  const [receipt]=(await f.send({action:'riderHistory',token:historyToken})).rides
  for(const record of [past,receipt]) {
    assert.equal(record.plan.intercity,true)
    assert.equal(record.fare.totalCents,ride.quoteCents)
    assert.equal(record.fare.timeCents,0)
    assert.equal(record.fare.distanceCents,0)
    assert.equal(record.fare.intercity,true)
  }
})

test('city fares require an enabled priced car category, distinct cities and a direct trip in either direction',async()=>{
  const f=await fixture()
  for(const intercityFares of [null,[],{'Lahore|Karachi':10},{'Karachi|Karachi':10},{'Invalid|Lahore':1},{'Karachi|Lahore':0}])
    await f.save({...standard,intercityFares},0,'denied')
  for(const c of defaultCatalog.categories.slice(4))await f.save({...c,intercityFares:cityRates.intercityFares},0,'denied')
  await f.book(0,0,{plan:longTrip},400)
  await f.save(cityRates,0)
  for(const changes of [{intercity:false},{vehicle:1},{vehicle:4},{stops:[plan.pickup]},{pickupOnly:true},{dropoff:longTrip.pickup},{...plan}])
    await f.book(0,1,{plan:{...longTrip,...changes}},400)
  for(const option of [{bidPercent:90},{service:{type:'rental',hours:4}},{pool:true},{splitFare:true}])
    await f.book(0,1,{plan:longTrip,...option},400)
  const reverse={...longTrip,pickup:longTrip.dropoff,dropoff:longTrip.pickup}
  const {ride}=await f.book(0,1,{plan:reverse})
  assert.equal(ride.quoteCents,2_500_000)
  assert.equal((await f.book(0,1)).ride.quoteCents,24_188)
  await f.save({...standard,intercityEligible:false},1)
  await f.book(0,2,{plan:longTrip},400)
  await f.save({...standard,intercityEligible:true},2)
  assert.equal((await f.book(0,3,{plan:longTrip})).ride.quoteCents,ride.quoteCents)
})

test('all selectable city pairs have domestic non-airport defaults and use category fares for scheduled rebooking',async()=>{
  const {cityNames,cityLandmarks,cityPair}=await import('../shared/landmarks.mjs')
  const {cityFor,validRoute,calculateFare}=await import('../shared/fare.mjs')
  const {isPakistanPoint}=await import('../shared/region.mjs')
  const {isAirport}=await import('../shared/airport.mjs')
  const {receiptBooking}=await import('../src/booking-retry.mjs')
  const intercityFares={}
  for(const [i,from] of cityNames.entries()) {
    const pickup=cityLandmarks[from]
    assert.ok(isPakistanPoint(pickup),from)
    assert.equal(isAirport(pickup),false,from)
    assert.equal(cityFor(pickup),from)
    for(const to of cityNames.slice(i+1)) {
      const route={...longTrip,pickup,dropoff:cityLandmarks[to]}
      assert.ok(validRoute(route),from+' to '+to)
      intercityFares[cityPair(from,to)]=1_200_000
    }
  }
  const f=await fixture()
  await f.save({...custom,intercityFares},0)
  const route={...longTrip,vehicle:custom.id,when:Date.UTC(2026,10,2)}
  const {ride}=await f.book(custom.id,1,{plan:route,guest:{name:'Guest'}})
  assert.equal(ride.quoteSubtotalCents,1_200_000)
  assert.deepEqual(receiptBooking(ride).booking,{kind:'intercity'})
  assert.equal(receiptBooking(ride).plan.when,null)
  assert.equal(receiptBooking(ride).plan.intercity,true)
  const airport={...longTrip,pickup:{name:'Jinnah International Airport',lat:24.9011,lon:67.1679}}
  assert.equal(calculateFare(airport,cityRates).airportCents,200_000)
  assert.throws(()=>calculateFare(airport,{...cityRates,airportEligible:false}),RangeError)
})
