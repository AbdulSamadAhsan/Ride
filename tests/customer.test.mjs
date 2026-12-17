import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { makeDispatch } from './dispatch-fixture.mjs'
import { calculateFare, earningsFor } from '../shared/fare.mjs'

const token = () => randomBytes(32).toString('hex')
const driver = { key:token(), token:token() }
const car = { name:'Ali', car:'Silver Sedan', plate:'TEST123', vehicle:0 }
const guest = {name:'Amina'}
const plan = {
  pickup:{name:'F-7 Markaz', lat:33.7214, lon:73.0558},
  dropoff:{name:'Centaurus Mall', lat:33.70778, lon:73.04964},
  when:null, riders:2, vehicle:0,
}
const airport = {...plan,dropoff:{name:'Islamabad International Airport',lat:33.549,lon:72.8257}}

// This Islamabad route is 2.1 km and 5 minutes. All cash and wallet amounts
// below are in paisa, including each independently rounded tax or fee.
const subtotal = 19_350
const total = 24_188
const regularDiscount = 2_419
const discounted = 21_769
const discountedFee = 2_177
const regularFee = 2_419

// Drive the real dispatch actions with an isolated clock and conditional writes.
// All wallet credit comes from a completed ride with cash change.
function fixture() {
  let now = Date.UTC(2026,11,14,12)
  let version = 0
  let rides = []
  const profile = token()
  const post = makeDispatch({
    keyHash:createHash('sha256').update(driver.key).digest('hex'),
    now:()=>now,
    read:async()=>({rides:structuredClone(rides),version}),
    write:async(next,expected)=>{
      if (expected !== version) return false
      rides = structuredClone(next)
      version++
      return true
    },
  })
  async function send(body) {
    const response = await post(new Request('https://dispatch.invalid/api/dispatch',{
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    }))
    return {status:response.status, result:await response.json()}
  }
  async function ok(body) {
    const {status,result} = await send(body)
    assert.equal(status,200,body.action+' '+(result.error ?? ''))
    return result
  }
  async function denied(body,expected) {
    const {status,result} = await send(body)
    if (expected) assert.equal(status,expected,body.action)
    else assert.ok(status >= 400 && status < 500,body.action)
    assert.deepEqual(Object.keys(result),['error'])
  }
  const booking = (options={}) => ({ action:'create', plan, token:token(), historyToken:profile, ...options })
  async function book(options) {
    const request = booking(options)
    const {ride} = await ok(request)
    return {...ride,token:request.token}
  }
  const accept = ({id}) => ok({action:'accept',id,...driver,driver:car})
  async function complete(trip) {
    await accept(trip)
    for (const action of ['arrive','start']) await ok({action,id:trip.id,...driver})
    const {otp} = await ok({action:'endOtp',id:trip.id,token:trip.token})
    return (await ok({action:'finish',id:trip.id,...driver,otp})).ride
  }
  async function fund(change) {
    const {id,fare} = await complete(await book())
    await ok({action:'collect',id,...driver,method:'cash',cashReceivedCents:fare.totalCents+change})
    now += 1000
  }
  return {
    ok,send,denied,booking,book,accept,complete,fund,profile,
    wallet:()=>ok({action:'wallet',token:profile}),
    quote:async({token})=>(await ok({action:'cancelQuote',token})).cancellation,
    status:async({token})=>(await ok({action:'status',token})).ride,
    advance:ms=>{now+=ms}, now:()=>now, snapshot:()=>structuredClone(rides),
  }
}

const cancel = (trip,quote) => ({
  action:'cancel',token:trip.token,
  expectedChargeCents:quote.chargeCents,expectedWalletPaidCents:quote.walletPaidCents,
})

test('Roam funds one discount on the taxed total, with caps and the original driver earnings',async()=>{
  for (const [route,promoCode,savings] of [[plan,'ROAM10',regularDiscount],[plan,'WELCOME20',4_838],
    [airport,'ROAM10',15_000],[airport,'WELCOME20',30_000]]) {
    const f = fixture()
    const original = calculateFare(route)
    const trip = await f.book({plan:route,promoCode,discountCents:9999,totalCents:1})
    assert.equal(trip.quoteCents,original.totalCents-savings)
    assert.equal(trip.quotePromoCode,promoCode)
    assert.equal(trip.quoteDiscountCents,savings)
    const {fare,earnings} = await f.complete(trip)
    assert.equal(fare.currency,'PKR')
    assert.equal(fare.promoCode,promoCode)
    assert.equal(fare.discountCents,savings)
    assert.equal(fare.totalCents,trip.quoteCents)
    for (const field of ['subtotalCents','gstCents','airportCents','insuranceCents']) {
      assert.equal(fare[field],original[field])
    }
    assert.deepEqual(earnings,earningsFor(route.vehicle,original.subtotalCents,route===airport))
    assert.deepEqual((await f.status(trip)).fare,fare)
    assert.deepEqual((await f.ok({action:'riderHistory',token:f.profile})).rides[0].fare,fare)
  }
})

test('invalid or stacked promos are rejected and simultaneous bookings cannot both claim the welcome offer',async()=>{
  const f = fixture()
  const eligibility = async()=> (await f.ok({action:'wallet',token:f.profile,checkout:true})).welcomeEligible
  assert.equal(await eligibility(),true)
  for (const promoCode of ['UNKNOWN','ROAM10 WELCOME20',['ROAM10','WELCOME20'],123]) {
    await f.denied(f.booking({promoCode}))
  }
  const requests = [f.booking({promoCode:'WELCOME20'}),f.booking({promoCode:'WELCOME20'})]
  const results = await Promise.all(requests.map(f.send))
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  const winner = requests[results.findIndex(r=>r.status===200)]
  assert.equal(await eligibility(),false)
  await f.ok({action:'cancel',token:winner.token})
  assert.equal(await eligibility(),true)
  await f.complete(await f.book({promoCode:'WELCOME20'}))
  assert.equal(await eligibility(),false)
  await f.denied(f.booking({promoCode:'WELCOME20'}))
  await f.book({promoCode:'ROAM10'})
})

test('a discounted fare can become fully wallet eligible, with a stale total requiring fresh confirmation',async()=>{
  const f = fixture()
  await f.fund(discounted)
  const options = {promoCode:' roam10 ',useWallet:true,expectedWalletCents:discounted}
  await f.denied(f.booking({...options,expectedTotalCents:total}),409)
  assert.equal((await f.wallet()).walletReservedCents,0)
  const trip = await f.book({...options,expectedTotalCents:discounted})
  assert.equal(trip.quotePromoCode,'ROAM10')
  assert.equal(trip.walletReservedCents,discounted)
  const {fare} = await f.complete(trip)
  assert.equal(fare.method,'wallet')
  assert.equal(fare.walletPaidCents,discounted)
  assert.equal((await f.wallet()).walletBalanceCents,0)
})

test('a guest fare can be all cash, split or fully wallet-paid after a promo, with matching receipts',async()=>{
  for (const [credit,useWallet,hold] of [
    [1_000,undefined,0], [1_000,false,0], [1_000,true,1_000], [discounted,true,discounted],
    [30_000,true,discounted], [30_000,false,0],
  ]) {
    const f = fixture()
    await f.fund(credit)
    const options = {guest,promoCode:'ROAM10',useWallet,expectedTotalCents:discounted}
    await f.denied(f.booking({...options,expectedWalletCents:hold ? hold-1 : credit}),409)
    assert.deepEqual(await f.wallet(),{walletBalanceCents:credit,walletReservedCents:0})
    const trip = await f.book({...options,expectedWalletCents:hold})
    assert.equal(trip.quoteCents,discounted)
    assert.equal(trip.walletReservedCents ?? 0,hold)
    const retry = await f.book({...options,token:trip.token,useWallet:!useWallet})
    assert.deepEqual(retry,trip)
    assert.deepEqual(await f.wallet(),{walletBalanceCents:credit-hold,walletReservedCents:hold})
    const completed = await f.complete(trip)
    assert.equal(completed.fare.walletPaidCents ?? 0,hold)
    assert.deepEqual(completed.earnings,earningsFor(0,subtotal))
    const due = discounted-hold
    if (due) {
      assert.equal(completed.fare.paidAt,undefined)
      const collect = {action:'collect',id:trip.id,...driver,method:'cash',cashReceivedCents:due}
      await f.denied({...collect,cashReceivedCents:due-1},400)
      const paid = await f.ok(collect)
      assert.deepEqual(await f.ok(collect),paid)
    }
    const [receipt] = (await f.ok({action:'riderHistory',token:f.profile})).rides
    const [driverCopy] = (await f.ok({action:'driverHistory',...driver})).rides
    assert.equal(receipt.id,trip.id)
    assert.deepEqual(receipt.guest,guest)
    assert.deepEqual(receipt.fare,driverCopy.fare)
    assert.equal(receipt.fare.method,due ? 'cash' : 'wallet')
    assert.equal(receipt.fare.totalCents,discounted)
    assert.equal(receipt.fare.walletPaidCents ?? 0,hold)
    assert.deepEqual(await f.wallet(),{walletBalanceCents:credit-hold,walletReservedCents:0})
  }
})

test('guest overpayment requires the assigned driver to confirm the exact change without recipient details',async()=>{
  const f = fixture()
  const trip = await f.book({guest})
  await f.complete(trip)
  const before = f.snapshot()
  const change = {method:'bank',amountCents:500,confirmed:true}
  const collect = {action:'collect',id:trip.id,...driver,method:'cash',cashReceivedCents:total+500,passengerChange:change}
  await f.denied({...collect,key:undefined,token:trip.token},403)
  await f.denied({...collect,token:token()},403)
  await f.denied({...collect,passengerChange:undefined},400)
  await f.denied({...collect,passengerChange:undefined,guest:null,walletCreditCents:500},400)
  for (const invalid of [
    {method:'wallet'}, {confirmed:undefined}, {confirmed:false}, {confirmed:'true'},
    {amountCents:499}, {amountCents:501}, {amountCents:'500'}, {amountCents:0},
    {phone:'example'}, {accountNumber:'example'}, {reference:'example'},
  ]) await f.denied({...collect,passengerChange:{...change,...invalid}},400)
  for (const cashReceivedCents of [undefined,total-1,total,total+500.5]) {
    await f.denied({...collect,cashReceivedCents},400)
  }
  await f.denied({...collect,method:'transfer',cashReceivedCents:undefined},400)
  assert.deepEqual(f.snapshot(),before)
  assert.equal((await f.wallet()).walletBalanceCents,0)
})

test('guest cash change is returned once to the passenger and excluded from wallet credit and driver funds',async()=>{
  for (const [method,credit,hold] of [['easypaisa',0,0],['jazzcash',1_000,1_000],['bank',1_000,0]]) {
    const f = fixture()
    if (credit) await f.fund(credit)
    const trip = await f.book({guest,promoCode:'ROAM10',useWallet:hold>0,expectedWalletCents:hold})
    const {fare,earnings} = await f.complete(trip)
    const funds = ()=>f.ok({action:'driverFunds',...driver})
    const before = await funds()
    const due = discounted-hold
    const passengerChange = {method,amountCents:535}
    const cashReceivedCents = due+passengerChange.amountCents
    const collect = {action:'collect',id:trip.id,...driver,method:'cash',cashReceivedCents,
      passengerChange:{...passengerChange,confirmed:true}}
    const [first,retry] = await Promise.all([f.ok(collect),f.ok(collect)])
    assert.deepEqual(retry,first)
    const expected = {...fare,paidAt:f.now(),method:'cash',cashReceivedCents,passengerChange}
    assert.deepEqual(first.ride.fare,expected)
    f.advance(1_000)
    assert.deepEqual((await f.ok({...collect,passengerChange:undefined,cashReceivedCents:due})).ride.fare,expected)
    assert.deepEqual((await f.status(trip)).fare,expected)
    const history = {action:'riderHistory',token:f.profile}
    for (const request of [history,{action:'driverHistory',...driver}]) {
      const [receipt] = (await f.ok(request)).rides
      assert.equal(receipt.id,trip.id)
      assert.deepEqual(receipt.fare,expected)
    }
    const activity = (await f.ok({...history,walletOnly:true})).rides
    assert.equal(activity.some(r=>r.id===trip.id),hold>0)
    assert.deepEqual(await f.wallet(),{walletBalanceCents:credit-hold,walletReservedCents:0})
    const after = await funds()
    assert.equal(after.heldCents-before.heldCents,due)
    assert.equal(after.netCents-before.netCents,earnings.netCents)
    assert.equal(after.balanceCents-before.balanceCents,due-earnings.netCents)
  }
})

test('guest exact cash and transfers need no change confirmation, personal cash change still funds the wallet',async()=>{
  const f = fixture()
  for (const method of ['cash','transfer']) {
    const {id,fare} = await f.complete(await f.book({guest}))
    const paid = await f.ok({action:'collect',...driver,id,method})
    assert.deepEqual(paid.ride.fare,{...fare,method,paidAt:f.now()})
    f.advance(1_000)
  }
  const {id} = await f.complete(await f.book())
  const collect = {action:'collect',...driver,id,method:'cash',cashReceivedCents:total+500}
  await f.denied({...collect,guest,passengerChange:{method:'bank',amountCents:500,confirmed:true}},400)
  const {ride} = await f.ok(collect)
  assert.equal(ride.fare.passengerChange,undefined)
  assert.equal(ride.fare.walletCreditCents,500)
  assert.equal((await f.wallet()).walletBalanceCents,500)
})

test('competing guest rides cannot spend the same wallet credit and a free cancellation releases it',async()=>{
  const f = fixture()
  await f.fund(1_000)
  const options = {guest,useWallet:true,expectedWalletCents:1_000}
  const requests = [f.booking(options),f.booking(options)]
  const results = await Promise.all(requests.map(f.send))
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  const winner = results.findIndex(r=>r.status===200)
  assert.deepEqual(await f.wallet(),{walletBalanceCents:0,walletReservedCents:1_000})
  await f.denied(f.booking({...options,expectedWalletCents:0}),409)
  const cancelled = await f.ok({action:'cancel',token:requests[winner].token})
  assert.equal(cancelled.ride.cancellation.releasedCents,1_000)
  assert.deepEqual(await f.wallet(),{walletBalanceCents:1_000,walletReservedCents:0})
  assert.equal((await f.ok(requests[1-winner])).ride.walletReservedCents,1_000)
})

test('only guest fares can skip a short balance, and a confirmed cancellation fee still uses available credit',async()=>{
  const f = fixture()
  await f.fund(1_000)
  await f.denied(f.booking({useWallet:false,expectedWalletCents:0}),409)
  const personal = await f.book({useWallet:false,expectedWalletCents:1_000})
  assert.equal(personal.walletReservedCents,1_000)
  await f.ok({action:'cancel',token:personal.token})
  const trip = await f.book({guest,useWallet:false,expectedWalletCents:0})
  await f.accept(trip)
  const free = await f.quote(trip)
  await f.ok({action:'arrive',...driver,id:trip.id})
  await f.denied(cancel(trip,free),409)
  assert.deepEqual(await f.wallet(),{walletBalanceCents:1_000,walletReservedCents:0})
  const fee = await f.quote(trip)
  assert.deepEqual(fee,{by:'rider',chargeCents:regularFee,walletPaidCents:1_000,
    releasedCents:0,deferredCents:regularFee-1_000})
  await f.ok(cancel(trip,fee))
  assert.deepEqual(await f.wallet(),{walletBalanceCents:0,walletReservedCents:0,pendingFeeCents:regularFee-1_000})
})

test('the free window begins at acceptance and a stale free quote cannot trigger a charge',async()=>{
  const f = fixture()
  const trip = await f.book({promoCode:'ROAM10'})
  f.advance(150_000)
  assert.equal((await f.quote(trip)).chargeCents,0)
  const [lateOffer]=(await f.ok({action:'list',...driver,vehicle:car.vehicle})).rides
  assert.equal(lateOffer.acceptBy,f.now()+30_000)
  await f.accept(trip)
  f.advance(119_999)
  const free = await f.quote(trip)
  assert.equal(free.chargeCents,0)
  f.advance(1)
  await f.denied(cancel(trip,free),409)
  await f.denied({action:'cancel',token:trip.token},409)
  const quote = await f.quote(trip)
  assert.deepEqual(quote,{by:'rider',chargeCents:discountedFee,walletPaidCents:0,releasedCents:0,deferredCents:discountedFee})
  assert.equal((await f.status(trip)).status,'accepted')
  assert.equal((await f.wallet()).pendingFeeCents ?? 0,0)
  await f.ok({action:'arrive',...driver,id:trip.id})
  const arrived = await f.quote(trip)
  assert.deepEqual(arrived,quote)
  const closed = await f.ok(cancel(trip,arrived))
  assert.equal(closed.ride.status,'cancelled')
  assert.equal((await f.wallet()).pendingFeeCents,discountedFee)
})

for (const arrival of [false,true]) test('cancellation '+(arrival?'at arrival':'after grace')+' charges the wallet once and releases unused funds',async()=>{
  for (const [credit,useWallet,hold] of [[1_000,false,1_000],[5_000,false,5_000],[30_000,true,discounted],[30_000,false,0]]) {
    const f = fixture()
    await f.fund(credit)
    const trip = await f.book({promoCode:'ROAM10',useWallet,expectedWalletCents:hold})
    await f.accept(trip)
    const free = await f.quote(trip)
    assert.equal(free.chargeCents,0)
    const before = await f.wallet()
    if (arrival) await f.ok({action:'arrive',...driver,id:trip.id})
    else f.advance(121_000)
    await f.denied(cancel(trip,free),409)
    assert.deepEqual(await f.wallet(),before)
    const quote = await f.quote(trip)
    const paid = Math.min(discountedFee,credit)
    assert.deepEqual(quote,{by:'rider',chargeCents:discountedFee,walletPaidCents:paid,
      releasedCents:Math.max(0,hold-paid),deferredCents:discountedFee-paid})
    await f.denied({...cancel(trip,quote),expectedWalletPaidCents:paid-1},409)
    assert.deepEqual(await f.wallet(),before)
    const request = cancel(trip,quote)
    const [first,second] = await Promise.all([f.ok(request),f.ok(request)])
    assert.deepEqual(first,second)
    assert.deepEqual(first.ride.cancellation,quote)
    assert.equal(first.ride.status,'cancelled')
    assert.equal(first.ride.fare,undefined)
    const wallet = await f.wallet()
    assert.equal(wallet.walletBalanceCents,credit-paid)
    assert.equal(wallet.walletReservedCents,0)
    assert.equal(wallet.pendingFeeCents ?? 0,discountedFee-paid)
    const activity = await f.ok({action:'riderHistory',token:f.profile,walletOnly:true})
    assert.deepEqual(activity.rides[0].cancellation,quote)
    const history = await f.ok({action:'driverHistory',...driver})
    assert.equal(history.rides[0].cancellation,undefined)
    assert.equal(history.rides[0].earnings,undefined)
  }
})

test('a new wallet credit after arrival requires the rider to confirm the updated cancellation split',async()=>{
  const f = fixture()
  const old = await f.complete(await f.book())
  const trip = await f.book()
  await f.accept(trip)
  await f.ok({action:'arrive',...driver,id:trip.id})
  const quote = await f.quote(trip)
  assert.equal(quote.deferredCents,regularFee)
  await f.ok({action:'collect',id:old.id,...driver,method:'cash',cashReceivedCents:old.fare.totalCents+1_000})
  await f.denied(cancel(trip,quote),409)
  assert.equal((await f.wallet()).walletBalanceCents,1_000)
  const refreshed = await f.quote(trip)
  assert.equal(refreshed.walletPaidCents,1_000)
  assert.equal(refreshed.deferredCents,regularFee-1_000)
  await f.ok(cancel(trip,refreshed))
  assert.equal((await f.wallet()).pendingFeeCents,regularFee-1_000)
})

test('a direct-payment cancellation can use legacy credit from the profile’s original ride token',async()=>{
  const f = fixture()
  const previous = await f.complete(await f.book({token:f.profile,historyToken:undefined}))
  await f.ok({action:'collect',id:previous.id,...driver,method:'cash',cashReceivedCents:previous.fare.totalCents+30_000})
  const trip = await f.book({useWallet:false,expectedWalletCents:0})
  await f.accept(trip)
  f.advance(120_000)
  assert.equal((await f.wallet()).walletBalanceCents,30_000)
  const quote = await f.quote(trip)
  assert.equal(quote.walletPaidCents,regularFee)
  assert.equal(quote.deferredCents,0)
  await f.ok(cancel(trip,quote))
  assert.equal((await f.wallet()).walletBalanceCents,30_000-regularFee)
})

test('unpaid arrival fees survive retries, exclude prior fees from new charges and settle only on completion',async()=>{
  const f = fixture()
  await f.fund(1_000)
  const carried = discountedFee-1_000
  const first = await f.book({promoCode:'ROAM10'})
  await f.accept(first)
  await f.ok({action:'arrive',...driver,id:first.id})
  const request=cancel(first,await f.quote(first))
  const closed=await f.ok(request)
  assert.deepEqual(await f.ok(request),closed)
  assert.equal((await f.wallet()).pendingFeeCents,carried)
  await f.denied(f.booking(),409)
  await f.denied(f.booking({expectedPriorFeeCents:carried-1}),409)
  const options = {promoCode:'ROAM10',expectedPriorFeeCents:carried}
  const retry = await f.book(options)
  assert.equal(retry.quotePriorFeeCents,carried)
  assert.equal(retry.quoteDiscountCents,regularDiscount)
  assert.equal(retry.quoteCents,discounted+carried)
  assert.equal((await f.wallet()).pendingFeeCents ?? 0,0)
  await f.denied(f.booking(options),409)
  await f.accept(retry)
  await f.ok({action:'arrive',...driver,id:retry.id})
  const quote = await f.quote(retry)
  assert.equal(quote.chargeCents,discountedFee)
  await f.ok(cancel(retry,quote))
  const combined = carried+discountedFee
  assert.equal((await f.wallet()).pendingFeeCents,combined)
  const next = {expectedPriorFeeCents:combined}
  const longSearch=await f.book(next)
  f.advance(181_000)
  assert.equal((await f.wallet()).pendingFeeCents ?? 0,0)
  await f.denied(f.booking(next),409)
  await f.ok(cancel(longSearch,await f.quote(longSearch)))
  assert.equal((await f.wallet()).pendingFeeCents,combined)
  const trip = await f.book(next)
  const {fare,earnings} = await f.complete(trip)
  assert.equal(fare.totalCents,total+combined)
  assert.equal(fare.priorFeeCents,combined)
  assert.deepEqual(earnings,earningsFor(0,subtotal))
  assert.deepEqual(await f.ok(request),closed)
  assert.equal((await f.wallet()).pendingFeeCents ?? 0,0)
  assert.equal((await f.book()).quoteCents,total)
})

test('rematching retains the hold until cancellation, and assigned ride expiry still releases it',async()=>{
  const f = fixture()
  await f.fund(5_000)
  for (const event of ['endSearch','longSearch','assignmentExpiry']) {
    const trip = await f.book()
    await f.accept(trip)
    f.advance(121_000)
    await f.ok({action:'arrive',...driver,id:trip.id})
    const quote = await f.quote(trip)
    assert.equal(quote.chargeCents,regularFee)
    if (event==='assignmentExpiry') f.advance(7*3_600_000)
    else {
      await f.ok({action:'cancelDriver',...driver,id:trip.id})
      assert.equal((await f.status(trip)).status,'searching')
      assert.equal((await f.wallet()).walletReservedCents,5_000)
      assert.equal((await f.wallet()).walletBalanceCents,0)
      await f.denied(cancel(trip,quote),409)
      const updated=await f.quote(trip)
      assert.equal(updated.chargeCents,0)
      if (event==='longSearch') {
        f.advance(86_400_000)
        assert.equal((await f.status(trip)).status,'searching')
        assert.equal((await f.wallet()).walletReservedCents,5_000)
      }
      await f.ok(cancel(trip,updated))
    }
    const status = await f.status(trip)
    assert.deepEqual(status.cancellation,{by:event==='assignmentExpiry'?'expiry':'rider',chargeCents:0,walletPaidCents:0,releasedCents:5_000,deferredCents:0})
    const wallet = await f.wallet()
    assert.equal(wallet.walletBalanceCents,5_000)
    assert.equal(wallet.walletReservedCents,0)
    assert.equal(wallet.pendingFeeCents ?? 0,0)
  }
})

test('only the assigned driver can update pickup ETA, and no driver coordinates enter storage or history',async()=>{
  const f = fixture()
  const trip = await f.book()
  const location = {action:'location',...driver,id:trip.id}
  const fix = {...location,lat:33.706621,lon:73.077123,accuracy:8}
  await f.denied(fix)
  await f.accept(trip)
  await f.denied({...fix,token:token()},403)
  await f.denied({...fix,key:'wrong'},403)
  await f.denied({...fix,lat:100})
  assert.equal((await f.status(trip)).arrival,undefined)
  assert.deepEqual(await f.ok(fix),{updated:true})
  const {arrival} = await f.status(trip)
  assert.deepEqual(Object.keys(arrival).sort(),['at','updatedAt'])
  assert.equal(arrival.updatedAt,f.now())
  assert.ok(arrival.at>f.now())
  const raw = JSON.stringify(f.snapshot())
  for (const coord of [fix.lat,fix.lon]) assert.ok(!raw.includes(String(coord)))
  f.advance(20_000)
  await f.ok({...location,stop:true})
  assert.equal((await f.status(trip)).arrival,undefined)
  await f.ok({...location,minutes:3})
  assert.deepEqual((await f.status(trip)).arrival,{manual:true,updatedAt:f.now(),at:f.now()+180_000})
  await f.ok({action:'arrive',...driver,id:trip.id})
  assert.equal((await f.status(trip)).arrival,undefined)
  await f.denied(fix,409)
  await f.ok({action:'cancelDriver',...driver,id:trip.id})
  assert.equal((await f.status(trip)).arrival,undefined)
  await f.denied(fix,403)
  await f.ok({action:'cancel',token:trip.token})
  for (const history of [{action:'riderHistory',token:f.profile},{action:'driverHistory',...driver}]) {
    assert.equal((await f.ok(history)).rides[0].arrival,undefined)
  }
})
