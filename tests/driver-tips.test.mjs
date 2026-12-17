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
function setup({ride=paid,archived=false,limit=15000,balance=15000,holdFirst=false,changeShare}={}) {
  let version=0
  let root={rides:archived?[]:[ride],archives:archived?[{ids:[id]}]:[],
    office:{payments:[],cases:[],topUps:[{method:'bank',status:'confirmed',amountCents:balance,profile}]},
    catalog:{...defaultCatalog,rules:{tipLimitCents:limit}}}
  const post=makeDispatch({sourceSalt:'test',now:()=>now,
    accounts:{authorize:async(role,body)=>{
      if(role==='admin')return {owner:'admin'}
      if(role==='driver')return {owner:body.key==='previous'?previous:driverHash,driver:paid.driver}
      return {owner:riderId,profile:body.key==='other'?'2'.repeat(64):profile,suspended:body.key==='suspended'}
    }},
    read:async(_,query)=>{
      const data=structuredClone({...root,version})
      if(archived && ['riderHistory','driverHistory','adminOverview'].includes(query.action))data.rides.unshift(structuredClone(ride))
      return data
    },
    write:async(rides,expected,snapshot)=>{
      if(version!==expected)return false
      if(changeShare && !version){
        root.catalog.rules.driverTipPercent=changeShare
        version++
        return false
      }
      if(holdFirst && !version) {
        root.rides.push(hold)
        version++
        return false
      }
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
  const tip=(amountCents,expected,fields={})=>send('tipDriver',{id,amountCents,...fields},expected)
  return {send,tip,data:()=>root,version:()=>version}
}

test('tip requires enabled policy, signed-in active owner and a paid personal receipt',async()=>{
  const f=setup()
  await f.tip(100,403,{riderId:undefined,riderKey:undefined})
  await f.tip(100,403,{riderKey:'suspended'})
  await f.tip(100,403,{token:'1'.repeat(64)})
  await f.tip(100,404,{riderKey:'other'})
  await f.tip(100,404,{id:'3'.repeat(24)})
  for(const amount of [undefined,0,-10,1.5,'200',1e20])await f.tip(amount,400)
  await f.tip(15001,409)
  assert.equal(f.version(),0)
  for(const options of [{limit:0},{balance:99},{ride:{...paid,guest:{name:'Someone else'}}},
    {ride:{...paid,status:'riding'}},{ride:{...paid,fare:{totalCents:20000}}},{ride:{...paid,driverHash:null}}]) {
    const g=setup(options)
    await g.tip(100,409)
    assert.equal(g.version(),0)
  }
})

test('the original fare, ratings and deductions survive a final tip with simultaneous retries',async()=>{
  const f=setup()
  const tips=await Promise.all([f.tip(10001),f.tip(10001)])
  assert.deepEqual(tips,[{tipCents:10001,tippedAt:now},{tipCents:10001,tippedAt:now}])
  await f.tip(10000,409)
  assert.equal(f.version(),1)
  assert.equal(f.data().office.tips.length,1)
  assert.deepEqual(f.data().rides,[paid])
  assert.equal((await f.send('wallet')).walletBalanceCents,4999)
  const history=await f.send('riderHistory',{walletOnly:true})
  const receipt=history.rides[0]
  assert.equal(history.walletBalanceCents,4999)
  assert.equal(receipt.rating,4)
  assert.equal(receipt.earnings,undefined)
  assert.deepEqual(receipt.fare,{...paid.fare,tipCents:10001,tippedAt:now})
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
})

test('concurrent live booking with a wallet hold prevents overspending and keeps the hold intact',async()=>{
  const f=setup({holdFirst:true})
  await f.tip(11001,409)
  assert.equal(f.data().office.tips,undefined)
  await f.tip(11000)
  const wallet=await f.send('wallet')
  assert.equal(wallet.walletReservedCents,4000)
  assert.equal(wallet.walletBalanceCents,0)
})

test('rider must review the current tip share, even after a concurrent rate edit',async()=>{
  const f=setup({changeShare:75})
  await f.tip(10001,409)
  for (const expectedDriverTipPercent of [undefined,null,0,100,'75',74,101]) {
    await f.tip(10001,409,{expectedDriverTipPercent})
  }
  assert.equal(f.data().office.tips,undefined)
  assert.equal((await f.send('wallet')).walletBalanceCents,15000)
  f.data().catalog.rules.driverTipPercent=25
  await f.tip(1,400,{expectedDriverTipPercent:25})
  const receipt=await f.tip(2,200,{expectedDriverTipPercent:25})
  assert.equal(receipt.driverTipCents,1)
  assert.equal(receipt.tipCents,2)
})

test('a split tip records one gross debit and only the approved driver share, including after archiving',async()=>{
  const f=setup({archived:true})
  f.data().catalog.rules.driverTipPercent=75
  const submit=()=>f.tip(13001,200,{expectedDriverTipPercent:75,driverTipCents:13001,driverTipPercent:100})
  const receipt={tipCents:13001,tippedAt:now,driverTipCents:9751,driverTipPercent:75}
  assert.deepEqual(await Promise.all([submit(),submit()]),[receipt,receipt])
  f.data().catalog.rules.driverTipPercent=100
  assert.deepEqual(await submit(),receipt)
  await f.tip(13001,409)
  assert.equal(f.data().office.tips.length,1)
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
})

test('a new split never reduces historical full tips',async()=>{
  const f=setup()
  await f.tip(5000)
  f.data().catalog.rules.driverTipPercent=40
  assert.deepEqual(await f.tip(5000),{tipCents:5000,tippedAt:now})
  assert.equal((await f.send('driverFunds',driver)).netCents,16000)
  assert.equal((await f.send('wallet')).walletBalanceCents,10000)
})

test('archived tip is credited once to driver funds and payout even after the ride leaves the live queue',async()=>{
  const f=setup({archived:true})
  assert.equal((await f.send('driverFunds',driver)).balanceCents,9000)
  await f.tip(10500)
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
