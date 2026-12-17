import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {calculateFare,earningsFor} from '../shared/fare.mjs'

const secret=()=>randomBytes(32).toString('hex')
const account=()=>({key:secret(),token:secret()})
const driver=account(),second=account()
const plan={pickup:{name:'Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Mall',lat:33.70778,lon:73.04964},riders:1,when:null,vehicle:0}
const standard=defaultCatalog.categories[0]
const fare=calculateFare(plan,standard)
const base=earningsFor(0,fare.subtotalCents,false,standard)
// 75% of 10002 paisa rounds to 7502. Roam keeps the other 2500.
const tip=10002,share=7502,total=fare.totalCents+tip
const discount=Math.round(fare.totalCents/10) // ROAM10

function fixture({balance=0,anonymous=false,percent=75,limit=30000,category=standard,pass,bonus=0}={}) {
  let now=Date.UTC(2026,11,16,10)
  const token=secret(),profile=secret(),historyToken=secret()
  const rider=anonymous ? {token:historyToken} : {token:historyToken,riderId:historyToken,riderKey:secret()}
  let state={version:0,rides:[],archives:[],
    catalog:{revision:0,categories:[category,...defaultCatalog.categories.slice(1)],
      rules:{tipLimitCents:limit,driverTipPercent:percent,driverBonusCents:bonus}},
    office:{cases:[],payments:[],topUps:balance ? [{id:secret().slice(0,32),method:'admin',profile,
      status:'confirmed',reference:'TEST',amountCents:balance,createdAt:now-1}] : []}}
  if(pass!==undefined)state.office.driverPasses=[{driverHash:driver.token,status:'confirmed',
    percent:pass,reviewedAt:now-1,expiresAt:now+86400000}]
  const dispatch=makeDispatch({
    now:()=>now,read:async()=>structuredClone(state),
    write:async(rides,version,snapshot)=>{
      if(version!==state.version)return false
      state=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
    accounts:{async authorize(role,body){
      if(role==='rider' && body.token===historyToken && body.key===rider.riderKey)return {owner:profile,profile}
      const index=[driver,second].findIndex(d=>d.token===body.token && d.key===body.key)
      if(role==='driver' && index>=0)return {owner:body.token,driver:{name:'Ali',plate:'TEST-'+index,car:'Silver',vehicle:0}}
      return Response.json({error:'Denied'},{status:403})
    }},
  })
  async function send(actor,action,fields={},expected=200){
    const response=await dispatch(new Request('https://roam.invalid/api/dispatch',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({...actor,action,...fields})}))
    const body=await response.json()
    assert.equal(response.status,expected,action+' '+(body.error??''))
    return body
  }
  const book=(fields={},status)=>send(rider,'create',{plan,token,historyToken,catalogRevision:0,
    tipCents:tip,expectedDriverTipPercent:percent,expectedTotalCents:total,expectedWalletCents:0,...fields},status)
  const trip=(action,fields)=>send(rider,action,{token,...fields})
  const wallet=()=>send(rider,'wallet')
  async function finish(id,who=driver,waitMs=0){
    await send(who,'accept',{id})
    await send(who,'arrive',{id})
    now+=waitMs
    await send(who,'start',{id})
    const {otp}=await trip('endOtp',{id})
    return (await send(who,'finish',{id,otp})).ride
  }
  function disableTips(){
    state.catalog={...state.catalog,revision:1,rules:{tipLimitCents:0,driverTipPercent:100}}
    state.version++
  }
  return {rider,book,trip,send,wallet,finish,disableTips}
}

test('cash tips are included in the offer and collection, outside discounts, taxes and driver deductions',async()=>{
  const f=fixture()
  const due=total-discount
  const {ride}=await f.book({promoCode:'ROAM10',expectedTotalCents:due})
  const {id}=ride
  assert.equal(ride.quoteDiscountCents,discount)
  assert.equal(ride.quoteTipCents,tip)
  assert.equal(ride.quoteDriverTipCents,share)
  assert.equal(ride.quoteDriverTipPercent,75)
  assert.equal(ride.quoteCents,due)
  const [offer]=(await f.send(driver,'list')).rides
  assert.equal(offer.quoteTipCents,tip)
  assert.equal(offer.quoteDriverTipCents,share)
  assert.equal(offer.quoteDriverTipPercent,75)
  assert.equal(offer.earnings.tipCents,share)
  assert.equal(offer.earnings.netCents,base.netCents+share)
  const completed=await f.finish(id)
  assert.equal(completed.fare.paidAt,undefined)
  assert.equal(completed.fare.totalCents,due)
  assert.equal(completed.fare.bookingTipCents,tip)
  assert.equal(completed.fare.driverTipPercent,75)
  assert.equal(completed.fare.driverTipCents,share)
  for(const field of ['subtotalCents','gstCents','insuranceCents'])assert.equal(completed.fare[field],fare[field])
  for(const field of ['feeCents','gstCents','insuranceCents'])assert.equal(completed.earnings[field],base[field])
  assert.equal((await f.send(driver,'driverFunds')).netCents,0)
  await f.send(driver,'collect',{id,method:'cash',cashReceivedCents:due-tip},400)
  const payment={id,method:'cash',cashReceivedCents:due}
  const {ride:paid}=await f.send(driver,'collect',payment)
  await f.send(driver,'collect',payment)
  const funds=await f.send(driver,'driverFunds')
  assert.equal(funds.heldCents,due)
  assert.equal(funds.balanceCents,due-base.netCents-share)
  assert.equal(funds.weeks[0].tipCents,share)
  assert.equal(funds.months[0].tipCents,share)
  assert.deepEqual((await f.send(f.rider,'riderHistory')).rides[0].fare,paid.fare)
  assert.deepEqual((await f.send(driver,'driverHistory')).rides[0].fare,paid.fare)
  assert.equal((await f.wallet()).walletBalanceCents,0)
})

test('a wallet tip is reserved and paid once to the completing driver at the original share after rematching',async()=>{
  const f=fixture({balance:total+50000})
  const fields={useWallet:true,expectedWalletCents:total}
  const {ride:{id}}=await f.book(fields)
  assert.equal((await f.book(fields)).ride.id,id)
  await f.send(driver,'accept',{id})
  f.disableTips()
  await f.send(driver,'cancelDriver',{id})
  const wallet=await f.wallet()
  assert.equal(wallet.walletReservedCents,total)
  assert.equal(wallet.walletBalanceCents,50000)
  const [offer]=(await f.send(second,'list')).rides
  assert.equal(offer.id,id)
  assert.equal(offer.earnings.tipCents,share)
  const paid=await f.finish(id,second)
  assert.equal(paid.fare.method,'wallet')
  assert.equal(paid.fare.walletPaidCents,total)
  assert.equal(paid.earnings.tipCents,share)
  assert.equal((await f.wallet()).walletReservedCents,0)
  assert.equal((await f.wallet()).walletBalanceCents,50000)
  assert.equal((await f.send(driver,'driverFunds')).netCents,0)
  const net=base.netCents+share
  const funds=await f.send(second,'driverFunds')
  assert.equal(funds.netCents,net)
  assert.equal(funds.payoutAvailableCents,net)
  const requestId=secret().slice(0,32)
  await f.send(second,'requestPayout',{requestId,amountCents:net+1},409)
  const pending=await f.send(second,'requestPayout',{requestId,amountCents:net})
  assert.equal(pending.pendingPayoutCents,net)
})

test('a driver pass, bonus and waiting charge preserve the tip split and original wallet hold',async()=>{
  const category={...standard,waitFreeMinutes:1,waitPerMinuteCents:371}
  const pass=8,bonus=550
  const f=fixture({category,balance:total,pass,bonus})
  const {ride:{id}}=await f.book({useWallet:true,expectedWalletCents:total})
  const [offer]=(await f.send(driver,'list')).rides
  const passNet=earningsFor(0,fare.subtotalCents,false,{...category,driverCommissionPercent:pass}).netCents
  assert.equal(offer.earnings.netCents,passNet+bonus+share)
  const completed=await f.finish(id,driver,120001)
  const waiting=2*category.waitPerMinuteCents
  assert.equal(completed.fare.walletPaidCents,total)
  assert.equal(completed.fare.waitingCents,waiting)
  assert.equal(completed.fare.totalCents,total+waiting)
  assert.equal(completed.earnings.tipCents,share)
  assert.equal(completed.earnings.netCents,passNet+bonus+share+waiting)
  await f.send(driver,'collect',{id,method:'cash',cashReceivedCents:waiting})
  const funds=await f.send(driver,'driverFunds')
  assert.equal(funds.netCents,passNet+bonus+share+waiting)
  assert.equal(funds.payoutAvailableCents,passNet+bonus+share)
})

test('tips follow the existing cash and wallet split for unsigned, personal and guest bookings',async()=>{
  for(const [options,fields,hold] of [
    [{anonymous:true},{},0],
    [{balance:fare.totalCents},{},fare.totalCents],
    [{balance:5000},{guest:{name:'Amna'},useWallet:false},0],
    [{balance:5000},{guest:{name:'Amna'},useWallet:true},5000],
  ]){
    const f=fixture({...options,percent:100})
    const {ride}=await f.book({...fields,expectedWalletCents:hold})
    assert.equal(ride.walletReservedCents??0,hold)
    const {id}=ride
    const completed=await f.finish(id)
    assert.equal(completed.fare.walletPaidCents??0,hold)
    const cash=total-hold
    await f.send(driver,'collect',{id,method:'cash',cashReceivedCents:cash})
    const funds=await f.send(driver,'driverFunds')
    assert.equal(funds.heldCents,cash)
    assert.equal(funds.netCents,base.netCents+tip)
    assert.equal((await f.wallet()).walletBalanceCents,(options.balance??0)-hold)
  }
})

test('a late cancellation releases the tip and charges only the discounted ride',async()=>{
  const f=fixture({balance:total})
  const due=total-discount
  const {ride:{id}}=await f.book({promoCode:'ROAM10',expectedTotalCents:due,useWallet:true,expectedWalletCents:due})
  await f.send(driver,'accept',{id})
  await f.send(driver,'arrive',{id})
  const fee=Math.round((fare.totalCents-discount)*standard.cancelPercent/100)
  const {cancellation}=await f.trip('cancelQuote')
  assert.equal(cancellation.chargeCents,fee)
  assert.equal(cancellation.releasedCents,due-fee)
  await f.trip('cancel',{expectedChargeCents:fee,expectedWalletPaidCents:fee})
  const wallet=await f.wallet()
  assert.equal(wallet.walletReservedCents,0)
  assert.equal(wallet.walletBalanceCents,total-fee)
  assert.equal((await f.send(driver,'driverFunds')).netCents,0)
})

test('invalid tips and missing or stale confirmations never reserve money or create an offer',async()=>{
  const f=fixture({balance:total})
  for(const tipCents of [null,-1,1.5,'10002',Number.MAX_SAFE_INTEGER+1])await f.book({tipCents},400)
  await fixture({percent:1}).book({tipCents:1,expectedTotalCents:fare.totalCents+1},400)
  for(const fields of [{expectedDriverTipPercent:undefined},{expectedDriverTipPercent:80},
    {expectedWalletCents:undefined},{expectedWalletCents:1},{expectedTotalCents:undefined},
    {expectedTotalCents:total-tip},{catalogRevision:1}])await f.book(fields,409)
  assert.equal((await f.wallet()).walletBalanceCents,total)
  assert.deepEqual((await f.send(driver,'list')).rides,[])
  for(const limit of [0,tip-1])await fixture({limit}).book({},409)
})

test('a paid ride without a booking tip cannot be tipped after completion',async()=>{
  const f=fixture({balance:total})
  const {ride:{id}}=await f.book({tipCents:undefined,expectedDriverTipPercent:undefined,
    useWallet:true,expectedWalletCents:fare.totalCents,expectedTotalCents:fare.totalCents})
  await f.finish(id)
  await f.send(f.rider,'tipDriver',{id,amountCents:tip,expectedDriverTipPercent:75},409)
  assert.equal((await f.wallet()).walletBalanceCents,tip)
  assert.equal((await f.send(driver,'driverFunds')).netCents,base.netCents)
})
