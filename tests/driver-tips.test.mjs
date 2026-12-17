import assert from 'node:assert/strict'
import {test} from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {withTips} from '../shared/totals.mjs'
import {financeRows,historyCSV,spending} from '../src/ride-tools.mjs'

const now=Date.UTC(2026,1,9,10)
const riderId='a'.repeat(64),profile='b'.repeat(64),driverHash='c'.repeat(64)
const rider={token:riderId,riderId,riderKey:'rider-secret'}
const driver={token:'d'.repeat(64),key:'driver-secret'}
const previous='e'.repeat(64)
const id='7'.repeat(24)
const paid={id,owner:'f'.repeat(64),historyOwner:profile,driverHash,
  plan:{vehicle:0,pickup:{name:'Gulberg'},dropoff:{name:'Model Town'}},createdAt:now-5000,
  expiresAt:now-1500,status:'completed',rating:4,riderRating:5,
  driver:{name:'Driver',car:'Car',plate:'XYZ-90',vehicle:0},
  previousDrivers:[{driverHash:previous,expiresAt:now-4500}],
  fare:{method:'cash',paidAt:now-1000,subtotalCents:16000,totalCents:20000,insuranceCents:1920,gstCents:2080},
  earnings:{netCents:11000,percent:15,feeCents:2400,gstCents:1500,insuranceCents:1100}}
const hold={id:'8'.repeat(24),status:'searching',searchStartedAt:now-300_000,
  historyOwner:profile,walletReservedCents:4000}

// Previous releases stored completed wallet tips separately from the immutable
// fare. Seed that precise ledger format without using the retired write path.
const legacy=(amountCents,fields={})=>({rideId:id,driverHash,profile,amountCents,createdAt:now-100,...fields})
const split=legacy(13001,{driverTipCents:9751,driverTipPercent:75})
function setup({ride=paid,archived=false,limit=15000,balance=15000,tip,held=false}={}) {
  let version=0
  let root={rides:[...(archived?[]:[ride]),...(held?[hold]:[])],archives:archived?[{ids:[id]}]:[],
    office:{payments:[],cases:[],topUps:[{method:'bank',status:'confirmed',amountCents:balance,profile}],
      ...(tip && {tips:[tip]})},
    catalog:{...defaultCatalog,rules:{tipLimitCents:limit,driverTipPercent:100}}}
  const post=makeDispatch({sourceSalt:'test',now:()=>now,
    accounts:{authorize:async(role,body)=>{
      if(role==='admin')return {owner:'admin'}
      if(role==='driver')return {owner:body.key==='previous'?previous:driverHash,driver:paid.driver}
      return {owner:riderId,profile:body.key==='other'?'2'.repeat(64):profile,suspended:body.key==='suspended'}
    }},
    read:async(_,query)=>{
      const data=structuredClone({...root,version})
      if(archived && ['riderHistory','driverHistory','adminOverview'].includes(query.action))data.rides.unshift(structuredClone(ride))
      if(archived && query.action==='cashTopUpStatus' && query.id===id)
        return {rides:[structuredClone(ride)],office:{tips:data.office.tips},version}
      return data
    },
    write:async(rides,expected,snapshot)=>{
      if(version!==expected)return false
      version++
      root=structuredClone({...snapshot,rides})
      return true
    }})
  async function send(action,fields={},expected=200) {
    const res=await post(new Request('https://dispatch.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...rider,action,...fields})}))
    const body=await res.text()
    for (const secret of [profile,driverHash,previous])assert.ok(!body.includes(secret))
    assert.equal(res.status,expected,action+' '+body)
    return JSON.parse(body)
  }
  return {send,data:()=>root,version:()=>version}
}

test('retired post-ride tip action cannot add, replay or replace a wallet transfer',async()=>{
  for(const tip of [undefined,legacy(100),split]) {
    const f=setup({tip})
    const before=structuredClone(f.data())
    const request={id,amountCents:100,expectedDriverTipPercent:100}
    await f.send('tipDriver',{...request,riderId:undefined,riderKey:undefined},403)
    await Promise.all([f.send('tipDriver',request,409),f.send('tipDriver',{...request,amountCents:500},409)])
    assert.equal(f.version(),0)
    assert.deepEqual(f.data(),before)
    assert.equal((await f.send('wallet')).walletBalanceCents,15000-(tip?.amountCents??0))
  }
})

test('legacy full tip survives rate changes, preserving fare, ratings, taxes and spending history',async()=>{
  const tip=legacy(10001)
  const f=setup({tip})
  f.data().catalog.rules.driverTipPercent=40
  assert.equal((await f.send('wallet')).walletBalanceCents,4999)
  const history=await f.send('riderHistory',{walletOnly:true})
  const receipt=history.rides[0]
  assert.equal(history.walletBalanceCents,4999)
  assert.equal(receipt.rating,4)
  assert.equal(receipt.earnings,undefined)
  assert.deepEqual(receipt.fare,{...paid.fare,tipCents:10001,tippedAt:tip.createdAt})
  const rows=financeRows([receipt])
  assert.equal(spending(rows,[]).total,30001)
  assert.equal(spending(rows,[]).tips,10001)
  assert.match(historyCSV(rows,[]),/,Tip,,Paid,100.01,100.01,/)
  const driverReceipt=(await f.send('driverHistory',driver)).rides[0]
  assert.equal(driverReceipt.riderRating,5)
  assert.deepEqual(driverReceipt.earnings,{...paid.earnings,tipCents:10001,netCents:21001})
  const prior=(await f.send('driverHistory',{...driver,key:'previous'})).rides[0]
  assert.equal(prior.status,'cancelled')
  assert.equal(prior.fare,undefined)
  assert.equal(prior.earnings,undefined)
  const projected=withTips(f.data().rides,f.data().office)
  assert.deepEqual(withTips(projected,f.data().office),projected)
  assert.deepEqual(f.data().rides,[paid])
  assert.equal(f.version(),0)
})

test('legacy transfer joins only its original paid personal assignment',async()=>{
  for(const ride of [{...paid,driverHash:previous},{...paid,historyOwner:previous},{...paid,guest:{name:'Guest'}},
    {...paid,status:'riding'},{...paid,fare:{totalCents:20000}}]) {
    assert.deepEqual(withTips([ride],{tips:[split]}),[ride])
  }
  const f=setup({tip:split,archived:true})
  const history=await f.send('riderHistory',{riderKey:'other'})
  assert.deepEqual(history.rides,[])
  assert.equal((await f.send('wallet',{riderKey:'other'})).walletBalanceCents,0)
})

test('legacy tip remains a single debit alongside a current wallet hold when tipping is disabled',async()=>{
  const f=setup({held:true,tip:legacy(11000),limit:0,archived:true})
  for(let n=0;n<2;n++) {
    const wallet=await f.send('wallet')
    assert.equal(wallet.walletReservedCents,4000)
    assert.equal(wallet.walletBalanceCents,0)
  }
  assert.deepEqual(f.data().rides,[hold])
  assert.equal(f.version(),0)
})

test('archived split tip keeps its original gross debit and only the recorded driver share is withdrawable',async()=>{
  const f=setup({archived:true,tip:split})
  const receipt={tipCents:13001,tippedAt:split.createdAt,driverTipCents:9751,driverTipPercent:75}
  const ledger=await f.send('riderHistory',{walletOnly:true})
  assert.equal(ledger.walletBalanceCents,1999)
  assert.deepEqual(ledger.rides[0].fare,{...paid.fare,...receipt})
  assert.equal(spending(financeRows(ledger.rides),[]).tips,13001)
  const driverReceipt=(await f.send('driverHistory',driver)).rides[0]
  assert.deepEqual(driverReceipt.earnings,{...paid.earnings,tipCents:9751,driverTipPercent:75,netCents:20751})
  const projected=withTips([paid],f.data().office)
  assert.deepEqual(withTips(projected,f.data().office),projected)
  const funds=await f.send('driverFunds',driver)
  assert.equal(funds.netCents,20751)
  assert.equal(funds.payoutAvailableCents,751)
  assert.equal(funds.weeks[0].tipCents,9751)
  assert.equal(funds.months[0].tipCents,9751)
  const request={...driver,requestId:'3'.repeat(32)}
  await f.send('requestPayout',{...request,amountCents:752},409)
  assert.equal((await f.send('requestPayout',{...request,amountCents:751})).pendingPayoutCents,751)
  const overview=await f.send('adminOverview',{riderId:undefined,riderKey:undefined})
  assert.equal(overview.drivers[0].netCents,20751)
  assert.deepEqual(f.data().office.tips,[split])
  assert.equal((await f.send('wallet')).walletBalanceCents,1999)
})

test('archived full tip is credited once to driver funds and payout after the ride leaves the live queue',async()=>{
  const f=setup({archived:true,tip:legacy(10500)})
  assert.deepEqual(f.data().rides,[])
  assert.equal((await f.send('wallet')).walletBalanceCents,4500)
  const funds=await f.send('driverFunds',driver)
  assert.equal(funds.balanceCents,-1500)
  assert.equal(funds.heldCents,20000)
  assert.equal(funds.netCents,21500)
  assert.equal(funds.payoutAvailableCents,1500)
  for(const period of [funds.weeks[0],funds.months[0]]) {
    assert.equal(period.tipCents,10500)
    assert.equal(period.netCents,21500)
    assert.equal(period.grossCents,20000)
    assert.equal(period.feeCents,2400)
    assert.equal(period.driverGstCents,1500)
  }
  const result=await f.send('requestPayout',{...driver,amountCents:1500,requestId:'5'.repeat(32)})
  assert.equal(result.pendingPayoutCents,1500)
  assert.equal(result.payoutAvailableCents,0)
  const overview=await f.send('adminOverview',{riderId:undefined,riderKey:undefined})
  assert.equal(overview.drivers[0].dueCents,-1500)
  assert.equal(overview.drivers[0].netCents,21500)
})

test('historical cash, mixed and wallet receipts retain their tip during a cash deposit status check',async()=>{
  for(const [method,walletPaidCents] of [['cash',0],['cash',5000],['wallet',20000]]) {
    const ride={...paid,fare:{...paid.fare,method,walletPaidCents},
      cashTopUp:{status:'pending',amountCents:3000,createdAt:now,collector:'company'}}
    for(const archived of [false,true]) {
      const tip=legacy(5000)
      const f=setup({ride,balance:40000,tip,archived})
      const refresh=await f.send('cashTopUpStatus',{id})
      assert.deepEqual(refresh.ride.fare,{...ride.fare,tipCents:5000,tippedAt:tip.createdAt})
      assert.equal(refresh.ride.cashTopUp.status,'pending')
      assert.equal((await f.send('wallet')).walletBalanceCents,35000-walletPaidCents)
      assert.equal((await f.send('driverFunds',driver)).netCents,16000)
      assert.equal(f.version(),0)
    }
  }
})
