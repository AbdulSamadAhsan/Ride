import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import test from 'node:test'
import {makeDispatch} from './dispatch-fixture.mjs'
import {paidTotals} from '../shared/totals.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {customerFare,offerFor} from '../shared/customer.mjs'
import {calculateFare,earningsFor} from '../shared/fare.mjs'
import {roundTripRoute,returnWindow} from '../shared/round-trip.mjs'

const minute=60_000
const secret=()=>randomBytes(32).toString('hex')
const hash=value=>createHash('sha256').update(value).digest('hex')
const route={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:null,riders:1,vehicle:0,
}
const rules={waitFreeMinutes:3,waitPerMinuteCents:1_225}

// All amounts are in paisa. Exercise the real category, booking, clock,
// collection and reporting actions against one isolated versioned queue.
function fixture() {
  const driver={key:secret(),token:secret()},admin=secret(),historyToken=secret()
  let now=Date.UTC(2026,11,14,12),version=0,rides=[],catalog=defaultCatalog
  const post=makeDispatch({
    keyHash:hash(driver.key),officeHash:hash(admin),now:()=>now,
    read:async()=>structuredClone({version,rides,catalog,archives:[]}),
    write:async(next,expected,snapshot)=>{
      if (expected!==version) return false
      rides=structuredClone(next)
      catalog=structuredClone(snapshot.catalog)
      version++
      return true
    },
  })
  async function send(body,expected=200) {
    const response=await post(new Request('https://rides.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const data=await response.json()
    assert.equal(response.status,expected,body.action+' '+(data.error??''))
    return data
  }
  const company=(action,fields={},expected)=>send({action,key:admin,...fields},expected)
  const configure=(updates=rules,id=0)=>company('saveCategory',{
    revision:catalog.revision,category:{...catalog.categories[id],...updates},
  })
  const customer=action=>send({action,token:historyToken})
  async function book(options={}) {
    const token=secret()
    const {ride}=await send({action:'create',token,historyToken,plan:route,catalogRevision:catalog.revision,...options})
    const {id,plan:{vehicle}}=ride
    const car={name:'Ali',car:'Silver Alto',plate:'TEST-123',vehicle}
    const drive=(action,fields={},expected)=>send({action,id,...driver,driver:car,vehicle,...fields},expected)
    const rider=(action,fields={})=>send({action,id,token,...fields})
    const status=async()=>(await rider('status')).ride
    const finish=async()=>drive('finish',{otp:(await rider('endOtp')).otp})
    return {id,ride,drive,rider,status,finish}
  }
  return {configure,book,customer,company,now:()=>now,advance:ms=>{now+=ms}}
}

test('waiting starts after arrival plus free time and counts each started minute exactly once',async()=>{
  for (const [elapsed,minutes] of [[0,0],[3*minute,0],[3*minute+1,1],[4*minute,1],[4*minute+1,2]]) {
    const f=fixture()
    await f.configure()
    const r=await f.book()
    const {ride:accepted}=await r.drive('accept')
    assert.equal(accepted.arrivedAt,undefined)
    f.advance(10*minute)
    await r.drive('arrive',{token:secret()},403)
    const {ride:arrived}=await r.drive('arrive',{arrivedAt:f.now()-5*minute})
    assert.equal(arrived.arrivedAt,f.now())
    f.advance(elapsed)
    const {ride:retry}=await r.drive('arrive')
    assert.equal(retry.arrivedAt,arrived.arrivedAt)
    for (const update of [await r.status(),(await r.drive('list')).ride]) {
      assert.equal(update.arrivedAt,arrived.arrivedAt)
      assert.equal(update.serverNow,f.now())
    }
    const {ride:started}=await r.drive('start',{waitingMinutes:500,waitingCents:1,arrivedAt:f.now()})
    const charge=minutes*rules.waitPerMinuteCents
    assert.equal(started.waitingMinutes ?? 0,minutes)
    assert.equal(started.waitingCents ?? 0,charge)
    assert.equal(started.quoteCents,r.ride.quoteCents+charge)
    assert.equal(started.earnings.netCents,accepted.earnings.netCents+charge)
    f.advance(15*minute)
    assert.equal((await r.drive('start')).ride.quoteCents,started.quoteCents)
    const {ride:{fare}}=await r.finish()
    assert.equal(fare.totalCents,started.quoteCents)
    assert.equal(fare.waitingCents ?? 0,charge)
    assert.equal(fare.waitingMinutes ?? 0,minutes)
  }
})

test('scheduled pickups only count time after the later of actual arrival or scheduled pickup',async()=>{
  for (const [arrival,start,minutes] of [[1,8,0],[1,13,0],[1,14,1],[12,15,0],[12,16,1]]) {
    const f=fixture()
    await f.configure()
    const r=await f.book({plan:{...route,when:f.now()+10*minute}})
    await r.drive('accept')
    f.advance(arrival*minute)
    const {ride}=await r.drive('arrive')
    assert.equal(ride.arrivedAt,f.now())
    f.advance((start-arrival)*minute)
    const {ride:started}=await r.drive('start')
    assert.equal(started.quoteCents,r.ride.quoteCents+minutes*rules.waitPerMinuteCents)
  }
})

test('booked rates survive edits, failed PIN attempts and simultaneous starts without taxing or discounting wait pay',async()=>{
  const f=fixture()
  await f.configure({...rules,riderCommissionPercent:3})
  const plan={...route,dropoff:{name:'Islamabad International Airport',lat:33.549,lon:72.8257}}
  const r=await f.book({plan,requirePin:true,promoCode:'ROAM10',waitPerMinuteCents:0})
  const quote=r.ride
  await f.configure({waitFreeMinutes:0,waitPerMinuteCents:50_000})
  const [offer]=(await r.drive('list')).rides
  assert.equal(offer.category.waitPerMinuteCents,rules.waitPerMinuteCents)
  await r.drive('accept')
  await r.drive('arrive')
  const {startPin:pin}=await r.status()
  f.advance(4*minute)
  await r.drive('start',{pin:pin==='0000'?'1111':'0000'},403)
  assert.equal((await r.status()).status,'arrived')
  f.advance(1)
  const charge=2*rules.waitPerMinuteCents
  const starts=await Promise.all([r.drive('start',{pin}),r.drive('start',{pin})])
  for (const {ride} of starts) assert.equal(ride.quoteCents,quote.quoteCents+charge)
  const active=await r.status()
  assert.equal(active.waitingCents,charge)
  assert.equal(active.waitingMinutes,2)
  assert.equal(active.quoteCents,quote.quoteCents+charge)
  f.advance(30*minute)
  const {ride:{fare,earnings}}=await r.finish()
  assert.equal(fare.totalCents,quote.quoteCents+charge)
  for (const field of ['Subtotal','Gst','Insurance','Airport','Commission','Discount']) {
    assert.equal(fare[field.toLowerCase()+'Cents'],quote['quote'+field+'Cents'],field)
  }
  for (const field of ['gstCents','insuranceCents','feeCents','airportCents']) {
    assert.equal(earnings[field],offer.earnings[field],field)
  }
  assert.equal(earnings.netCents,offer.earnings.netCents+charge)
  const {ride:paid}=await r.drive('collect',{method:'cash',cashReceivedCents:fare.totalCents})
  const funds=await r.drive('driverFunds')
  assert.equal(funds.balanceCents,quote.quoteCents-offer.earnings.netCents)
  assert.equal(funds.weeks[0].netCents,earnings.netCents)
  assert.equal(funds.months[0].netCents,earnings.netCents)
  assert.deepEqual((await f.customer('riderHistory')).rides[0].fare,paid.fare)
  assert.deepEqual((await r.drive('driverHistory')).rides[0].fare,paid.fare)
})

test('a different or disabled category cannot inherit another category’s waiting charge',async()=>{
  const f=fixture()
  await f.configure()
  for (const rate of [0,351]) {
    await f.configure({waitFreeMinutes:0,waitPerMinuteCents:rate},1)
    const r=await f.book({plan:{...route,vehicle:1}})
    await r.drive('accept')
    await r.drive('arrive')
    f.advance(1)
    const {ride}=await r.drive('start')
    assert.equal(ride.quoteCents,r.ride.quoteCents+rate)
    await r.finish()
  }
})

test('an expired pickup never charges waiting and enabling waiting cannot change an earlier booking',async()=>{
  const f=fixture()
  const earlier=await f.book()
  await f.configure()
  await earlier.drive('accept')
  await earlier.drive('arrive')
  f.advance(10*minute)
  await earlier.drive('start')
  const {ride}=await earlier.finish()
  assert.equal(ride.fare.totalCents,earlier.ride.quoteCents)
  const expiring=await f.book()
  await expiring.drive('accept')
  await expiring.drive('arrive')
  f.advance(6*60*minute)
  const expired=await expiring.status()
  assert.equal(expired.status,'expired')
  assert.equal(expired.cancellation.chargeCents,0)
  assert.equal((await f.customer('wallet')).pendingFeeCents ?? 0,0)
})

test('late cancellation never includes pickup waiting, and a driver cancellation remains free',async()=>{
  for (const driverCancels of [true,false]) {
    const f=fixture()
    await f.configure()
    const r=await f.book()
    await r.drive('accept')
    await r.drive('arrive')
    f.advance(12*minute)
    const fee=Math.round(r.ride.quoteCents/10)
    assert.equal((await r.rider('cancelQuote')).cancellation.chargeCents,fee)
    if (driverCancels) {
      await r.drive('cancelDriver')
      const search=await r.status()
      assert.equal(search.status,'searching')
      assert.equal(search.arrivedAt,undefined)
      assert.equal(search.waitingCents,undefined)
      assert.equal(search.quoteCents,r.ride.quoteCents)
      assert.equal((await r.rider('cancelQuote')).cancellation.chargeCents,0)
      await r.rider('cancel')
    }
    else await r.rider('cancel',{expectedChargeCents:fee,expectedWalletPaidCents:0})
    assert.equal((await r.status()).cancellation.chargeCents,driverCancels?0:fee)
    assert.equal((await f.customer('wallet')).pendingFeeCents ?? 0,driverCancels?0:fee)
    assert.equal((await r.drive('driverFunds')).netCents,0)
  }
})

test('full and partial wallet holds stay fixed and admin completion leaves only the unpaid fare and waiting in cash',async()=>{
  for (const full of [true,false]) {
    const f=fixture()
    const seed=await f.book()
    await seed.drive('accept')
    await seed.drive('arrive')
    await seed.drive('start')
    await seed.finish()
    const total=seed.ride.quoteCents
    const credit=full ? total+5_000 : 2_000
    const hold=Math.min(total,credit)
    await seed.drive('collect',{method:'cash',cashReceivedCents:total+credit})
    await f.configure()
    const r=await f.book({useWallet:full,expectedWalletCents:hold})
    await r.drive('accept')
    await r.drive('arrive')
    f.advance(4*minute)
    const {ride}=await r.drive('start')
    assert.equal(ride.walletReservedCents,hold)
    f.advance(40*minute)
    const {otp}=await f.company('adminEndOtp',{id:r.id})
    await f.company('adminFinish',{id:r.id,otp})
    const {fare}=await r.status()
    assert.equal(fare.waitingCents,rules.waitPerMinuteCents)
    assert.equal(fare.totalCents,total+rules.waitPerMinuteCents)
    assert.equal(fare.walletPaidCents,hold)
    assert.equal(fare.paidAt,undefined)
    const due=total-hold+rules.waitPerMinuteCents
    await r.drive('collect',{method:'cash',cashReceivedCents:due-1},400)
    await r.drive('collect',{method:'cash',cashReceivedCents:due})
    const paid=(await r.status()).fare
    assert.equal(paid.method,'cash')
    assert.equal(paid.walletCreditCents,undefined)
    const wallet=await f.customer('wallet')
    assert.equal(wallet.walletBalanceCents,credit-hold)
    assert.equal(wallet.walletReservedCents,0)
    const record=(await f.company('adminOverview')).rides.find(item=>item.id===r.id)
    assert.equal(record.totalCents,fare.totalCents)
    assert.equal(record.netCents,ride.earnings.netCents)
  }
})

test('admin completion respects the return leg, rate snapshot, upper waiting limit and original wallet hold',async()=>{
  const f=fixture()
  const seed=await f.book()
  for(const action of ['accept','arrive','start'])await seed.drive(action)
  await seed.finish()
  const credit=200000
  await seed.drive('collect',{method:'cash',cashReceivedCents:seed.ride.quoteCents+credit})
  await f.configure({...rules,perMinuteCents:415})
  const service={type:'roundTrip',returnAt:f.now()+60*minute}
  const canceled=await f.book({service,useWallet:true})
  const {cancellation}=await canceled.rider('cancelQuote')
  await canceled.rider('cancel',{expectedChargeCents:cancellation.chargeCents,expectedWalletPaidCents:cancellation.walletPaidCents})
  assert.equal((await f.customer('wallet')).walletBalanceCents,credit)
  const r=await f.book({service,useWallet:true})
  const hold=r.ride.quoteCents
  assert.equal(r.ride.walletReservedCents,hold)
  await f.configure({...rules,perMinuteCents:1000})
  await r.drive('accept')
  await r.drive('arrive')
  f.advance(4*minute)
  const {ride:outbound}=await r.drive('start')
  assert.equal(outbound.waitingCents,rules.waitPerMinuteCents)
  await f.company('adminEndOtp',{id:r.id},409)
  f.advance(51*minute)
  await r.drive('stopReached',{stopNumber:1})
  await f.company('adminEndOtp',{id:r.id},409)
  f.advance(45*minute)
  const {ride}=await r.drive('startReturn')
  assert.equal(ride.returnWaitMinutes,5)
  assert.equal(ride.returnWaitCents,5*415)
  assert.equal(ride.earnings.netCents,outbound.earnings.netCents+5*415)
  const {otp}=await f.company('adminEndOtp',{id:r.id})
  await f.company('adminFinish',{id:r.id,otp})
  const {fare}=await r.status()
  const extra=rules.waitPerMinuteCents+5*415
  assert.equal(fare.walletPaidCents,hold)
  assert.equal(fare.totalCents,hold+extra)
  assert.equal(fare.paidAt,undefined)
  await r.drive('collect',{method:'cash',cashReceivedCents:extra})
  assert.equal((await f.customer('wallet')).walletBalanceCents,credit-hold)
  const {rides}=await r.drive('driverHistory')
  assert.equal(paidTotals(rides).returnWaitCents,5*415)
})

test('shorter round trips release excess wallet holds, keep both waits in cash and preserve the booked minimum',async()=>{
  const terms={...rules,perMinuteCents:415,riderCommissionPercent:3,driverCommissionPercent:12,minimumCents:26990}
  const category={...defaultCatalog.categories[0],...terms}
  const loop=roundTripRoute(route)
  const original=calculateFare(loop,category)
  const adjusted=calculateFare(loop,category,{bookedMinutes:4})
  assert.ok(adjusted.minimumCents>0 && original.minimumCents===0)
  const travel=adjusted.totalCents
  // Cover a full reservation, a partial hold above the final fare, and
  // a partial hold that still leaves some travel payable in cash.
  for(const [credit,admin] of [[original.totalCents+5000,true],[travel+100,false],[2000,false]]) {
    const f=fixture()
    const seed=await f.book()
    for(const action of ['accept','arrive','start'])await seed.drive(action)
    await seed.finish()
    await seed.drive('collect',{method:'cash',cashReceivedCents:seed.ride.quoteCents+credit})
    await f.configure(terms)
    const service={type:'roundTrip',returnAt:returnWindow(route,f.now()).earliest+15*minute}
    const hold=Math.min(credit,original.totalCents)
    const r=await f.book({service,useWallet:credit>=original.totalCents,expectedWalletCents:hold})
    assert.equal(r.ride.walletReservedCents,hold)
    await f.configure({perMinuteCents:900,driverCommissionPercent:60,riderCommissionPercent:7,minimumCents:100})
    await r.drive('accept')
    await r.drive('arrive')
    if(admin)f.advance(4*minute)
    await r.drive('start')
    f.advance(2*minute)
    await r.drive('stopReached',{stopNumber:1})
    if(admin)f.advance(2*minute)
    await r.drive('startReturn')
    f.advance(2*minute)
    assert.equal((await f.customer('wallet')).walletReservedCents,hold)
    if(admin) {
      const {otp}=await f.company('adminEndOtp',{id:r.id})
      await f.company('adminFinish',{id:r.id,otp})
    } else await r.finish()
    const {fare}=await r.status()
    const wallet=Math.min(hold,travel)
    const waiting=admin?rules.waitPerMinuteCents+2*terms.perMinuteCents:0
    const cash=travel-wallet+waiting
    assert.equal(fare.minutes,4)
    assert.equal(fare.minimumCents,adjusted.minimumCents)
    assert.equal(fare.commissionCents,adjusted.commissionCents)
    assert.equal(fare.walletPaidCents,wallet)
    assert.equal(fare.returnWaitMinutes,admin?2:0)
    assert.equal(fare.totalCents,travel+waiting)
    assert.equal(fare.roundTripAdjustment.walletReleasedCents,hold-wallet)
    assert.equal(fare.roundTripAdjustment.travelSavingsCents,original.totalCents-travel)
    assert.equal(fare.roundTripAdjustment.waitSavingsCents,(admin?13:15)*terms.perMinuteCents)
    const balance=await f.customer('wallet')
    assert.equal(balance.walletReservedCents,0)
    assert.equal(balance.walletBalanceCents,credit-wallet)
    if(cash) {
      assert.equal(fare.paidAt,undefined)
      await r.drive('collect',{method:'cash',cashReceivedCents:cash-1},400)
      await r.drive('collect',{method:'cash',cashReceivedCents:cash})
    } else {
      assert.ok(fare.paidAt)
      assert.equal(fare.method,'wallet')
    }
    assert.equal((await f.customer('wallet')).walletBalanceCents,credit-wallet)
    const record=(await f.company('adminOverview')).rides.find(item=>item.id===r.id)
    assert.equal(record.totalCents,fare.totalCents)
    assert.equal(record.netCents,earningsFor(0,adjusted.subtotalCents,false,category).netCents+waiting)
  }
})

test('shorter hourly rentals settle the discounted minutes against the wallet and keep pickup waiting in cash',async()=>{
  const terms={...rules,perMinuteCents:415,riderCommissionPercent:3,driverCommissionPercent:12,minimumCents:26990}
  const category={...defaultCatalog.categories[0],...terms}
  const quote=bookedMinutes=>customerFare(calculateFare(route,category,{bookedMinutes}),offerFor('ROAM10'))
  const original=quote(120)
  assert.ok(original.minimumCents===0 && quote(10).minimumCents>0 && quote(54).minimumCents===0)
  for(const {credit,minutes,admin,wait} of [
    {credit:original.totalCents+5000,minutes:10,admin:true,wait:true},
    {credit:quote(54).totalCents+100,minutes:54},
    {credit:2000,minutes:54,wait:true},
  ]) {
    const f=fixture()
    const seed=await f.book()
    for(const action of ['accept','arrive','start'])await seed.drive(action)
    await seed.finish()
    await seed.drive('collect',{method:'cash',cashReceivedCents:seed.ride.quoteCents+credit})
    await f.configure(terms)
    const hold=Math.min(credit,original.totalCents)
    const r=await f.book({service:{type:'rental',hours:2},promoCode:'ROAM10',
      useWallet:credit>=original.totalCents,expectedWalletCents:hold,expectedTotalCents:original.totalCents})
    await f.configure({perMinuteCents:900,driverCommissionPercent:60,riderCommissionPercent:7,minimumCents:100,waitPerMinuteCents:0})
    await r.drive('accept')
    await r.drive('arrive')
    if(wait)f.advance(4*minute)
    await r.drive('start')
    f.advance((minutes-1)*minute+1)
    assert.equal((await f.customer('wallet')).walletReservedCents,hold)
    if(admin) {
      const {otp}=await f.company('adminEndOtp',{id:r.id})
      await f.company('adminFinish',{id:r.id,otp})
    } else await r.finish()
    const {fare}=await r.status()
    const adjusted=quote(minutes)
    const wallet=Math.min(hold,adjusted.totalCents)
    const waiting=wait?rules.waitPerMinuteCents:0
    const cash=adjusted.totalCents+waiting-wallet
    for(const field of ['minutes','minimumCents','gstCents','insuranceCents','commissionCents','discountCents'])
      assert.equal(fare[field],adjusted[field],field)
    assert.equal(fare.waitingCents??0,waiting)
    assert.equal(fare.totalCents,adjusted.totalCents+waiting)
    assert.equal(fare.walletPaidCents,wallet)
    assert.deepEqual(fare.rentalAdjustment,{reservedMinutes:120,
      savingsCents:original.totalCents-adjusted.totalCents,walletReleasedCents:hold-wallet})
    const balance=await f.customer('wallet')
    assert.equal(balance.walletReservedCents,0)
    assert.equal(balance.walletBalanceCents,credit-wallet)
    if(cash) {
      assert.equal(fare.paidAt,undefined)
      await r.drive('collect',{method:'cash',cashReceivedCents:cash-1},400)
      await r.drive('collect',{method:'cash',cashReceivedCents:cash})
    } else assert.equal(fare.method,'wallet')
    assert.equal((await f.customer('wallet')).walletBalanceCents,credit-wallet)
    for(const {rides} of [await f.customer('riderHistory'),await r.drive('driverHistory')]) {
      const receipt=rides.find(item=>item.id===r.id).fare
      assert.ok(receipt.paidAt)
      assert.deepEqual(receipt.rentalAdjustment,fare.rentalAdjustment)
      assert.equal(receipt.totalCents,fare.totalCents)
    }
    const record=(await f.company('adminOverview')).rides.find(item=>item.id===r.id)
    assert.equal(record.totalCents,fare.totalCents)
    assert.equal(record.netCents,earningsFor(0,adjusted.subtotalCents,false,category).netCents+waiting)
  }
})

test('rental overtime keeps the booked rates and wallet hold, including admin completion, discounts and pickup waiting',async()=>{
  const terms={...rules,perMinuteCents:415,riderCommissionPercent:3,driverCommissionPercent:12}
  const category={...defaultCatalog.categories[0],...terms}
  const quote=bookedMinutes=>customerFare(calculateFare(route,category,{bookedMinutes}),offerFor('ROAM10'))
  const original=quote(60)
  const adjusted=quote(76)
  const extraCents=adjusted.totalCents-original.totalCents
  assert.ok(extraCents>0)
  for(const admin of [false,true]) {
    const f=fixture()
    const credit=admin?adjusted.totalCents+5000:2000
    const seed=await f.book()
    for(const action of ['accept','arrive','start'])await seed.drive(action)
    await seed.finish()
    await seed.drive('collect',{method:'cash',cashReceivedCents:seed.ride.quoteCents+credit})
    await f.configure(terms)
    const hold=Math.min(credit,original.totalCents)
    const r=await f.book({service:{type:'rental',hours:1},promoCode:'ROAM10',
      useWallet:credit>=original.totalCents,expectedWalletCents:hold,expectedTotalCents:original.totalCents})
    await f.configure({perMinuteCents:1200,driverCommissionPercent:60,riderCommissionPercent:7,waitPerMinuteCents:0})
    await r.drive('accept')
    await r.drive('arrive')
    f.advance(4*minute)
    await r.drive('start')
    f.advance(75*minute+1000)
    const total=adjusted.totalCents+terms.waitPerMinuteCents
    const net=earningsFor(0,adjusted.subtotalCents,false,category).netCents+terms.waitPerMinuteCents
    const live=await r.status()
    const driver=(await r.drive('list')).ride
    assert.equal(live.service.extraNetCents,undefined)
    assert.equal(driver.earnings.netCents,net)
    for(const preview of [live,driver]) {
      assert.equal(preview.service.extraMinutes,16)
      assert.equal(preview.service.extraCents,extraCents)
      assert.equal(preview.quoteCents,total)
      assert.equal(preview.walletReservedCents,hold)
    }
    if(admin) {
      const {otp}=await f.company('adminEndOtp',{id:r.id})
      await f.company('adminFinish',{id:r.id,otp})
    } else await r.finish()
    const {fare}=await r.status()
    for(const field of ['minutes','timeCents','gstCents','insuranceCents','commissionCents','discountCents'])
      assert.equal(fare[field],adjusted[field],field)
    assert.equal(fare.totalCents,total)
    assert.equal(fare.walletPaidCents,hold)
    assert.equal(fare.waitingCents,terms.waitPerMinuteCents)
    assert.equal(fare.paidAt,undefined)
    assert.deepEqual(fare.rentalAdjustment,{reservedMinutes:60,savingsCents:0,walletReleasedCents:0,extraMinutes:16,extraCents})
    await r.drive('collect',{method:'cash',cashReceivedCents:total-hold-1},400)
    await r.drive('collect',{method:'cash',cashReceivedCents:total-hold})
    const wallet=await f.customer('wallet')
    assert.equal(wallet.walletReservedCents,0)
    assert.equal(wallet.walletBalanceCents,credit-hold)
    const record=(await f.company('adminOverview')).rides.find(item=>item.id===r.id)
    assert.deepEqual(record.rentalAdjustment,fare.rentalAdjustment)
    assert.equal(record.totalCents,total)
    assert.equal(record.netCents,net)
    for(const {rides} of [await f.customer('riderHistory'),await r.drive('driverHistory')]){
      const receipt=rides.find(item=>item.id===r.id).fare
      assert.deepEqual(receipt.rentalAdjustment,fare.rentalAdjustment)
      assert.ok(receipt.paidAt)
    }
  }
})

test('hourly trips preserve the wallet hold through ten hours and settle once via either end OTP',async()=>{
  for(const admin of [false,true]){
    const f=fixture()
    const hold=15000
    const seed=await f.book()
    for(const action of ['accept','arrive','start'])await seed.drive(action)
    await seed.finish()
    await seed.drive('collect',{method:'cash',cashReceivedCents:seed.ride.quoteCents+hold})
    const r=await f.book({service:{type:'rental',hours:9},expectedWalletCents:hold})
    for(const action of ['accept','arrive','start'])await r.drive(action)
    f.advance(599*minute)
    const {otp,expiresAt}=admin ? await f.company('adminEndOtp',{id:r.id}) : await r.rider('endOtp')
    assert.equal(expiresAt,f.now()+5*minute)
    f.advance(minute+1)
    const total=calculateFare(route,defaultCatalog.categories[0],{bookedMinutes:601}).totalCents
    assert.equal((await f.customer('wallet')).walletReservedCents,hold)
    const live=(await f.company('adminOverview')).rides.find(row=>row.id===r.id)
    assert.equal(live.status,'riding')
    assert.equal(live.walletReservedCents,hold)
    for(const ride of [await r.status(),(await r.drive('list')).ride]){
      assert.equal(ride.status,'riding')
      assert.equal(ride.service.extraMinutes,61)
      assert.equal(ride.quoteCents,total)
    }
    if(admin)await f.company('adminFinish',{id:r.id,otp})
    else await r.drive('finish',{otp})
    const finished=await r.status()
    assert.equal(finished.status,'completed')
    assert.equal(finished.fare.minutes,601)
    assert.equal(finished.fare.walletPaidCents,hold)
    assert.equal(finished.fare.totalCents,total)
    assert.equal(finished.fare.rentalAdjustment.extraMinutes,61)
    f.advance(30*minute)
    await r.drive('collect',{method:'cash',cashReceivedCents:total-hold})
    const paid=await r.status()
    assert.equal(paid.fare.totalCents,total)
    assert.ok(paid.fare.paidAt)
    assert.equal((await f.customer('wallet')).walletBalanceCents,0)
    assert.equal((await f.customer('wallet')).walletReservedCents,0)
  }
})

test('delayed round trips retain their original capped fare and hold across ten hours for both end codes',async()=>{
  for(const admin of [false,true]) {
    const f=fixture()
    const hold=15000
    const seed=await f.book()
    for(const action of ['accept','arrive','start'])await seed.drive(action)
    await seed.finish()
    await seed.drive('collect',{method:'cash',cashReceivedCents:seed.ride.quoteCents+hold})
    const {latest:returnAt}=returnWindow(route,f.now())
    const r=await f.book({service:{type:'roundTrip',returnAt},expectedWalletCents:hold})
    for(const action of ['accept','arrive','start'])await r.drive(action)
    const start=f.now()
    f.advance(10*minute)
    await r.drive('stopReached',{stopNumber:1})
    f.advance(returnAt-f.now())
    const {ride:back}=await r.drive('startReturn')
    assert.ok(back.returnWaitCents>0)
    f.advance(start+599*minute-f.now())
    const {otp,expiresAt}=admin ? await f.company('adminEndOtp',{id:r.id}) : await r.rider('endOtp')
    assert.equal(expiresAt,f.now()+5*minute)
    f.advance(2*minute)
    assert.equal((await r.status()).status,'riding')
    assert.equal((await f.customer('wallet')).walletReservedCents,hold)
    if(admin)await f.company('adminFinish',{id:r.id,otp})
    else await r.drive('finish',{otp})
    const {fare,status}=await r.status()
    assert.equal(status,'completed')
    assert.equal(fare.totalCents,back.quoteCents)
    assert.equal(fare.returnWaitCents,back.returnWaitCents)
    assert.equal(fare.walletPaidCents,hold)
    await r.drive('collect',{method:'cash',cashReceivedCents:fare.totalCents-hold})
    assert.equal((await f.customer('wallet')).walletBalanceCents,0)
  }
})
