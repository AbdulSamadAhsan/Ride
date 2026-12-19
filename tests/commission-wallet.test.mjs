import { test } from 'node:test'
import assert from 'node:assert/strict'
import { driverFunds } from '../shared/funds.mjs'
import { earningsFor } from '../shared/fare.mjs'

const now=Date.parse('2026-12-20T12:00:00+05:00')
const ride=(at=now-500,fare={})=>({
  id:at.toString(16).padStart(24,'0'),status:'completed',
  fare:{paidAt:at,method:'cash',subtotalCents:10000,totalCents:12500,gstCents:1300,insuranceCents:1200,...fare},
  earnings:earningsFor(0,10000),owner:'private-rider',driverHash:'private-driver',
})
const payment=(amountCents,reviewedAt,status='confirmed')=>({
  id:'payment-'+reviewedAt,status,amountCents,createdAt:now-400,method:'transfer',
  ...(status!=='pending'&&{reviewedAt}),driverHash:'private-driver',reference:'private-reference',
})
const wallet=(rides,receipts=[],payouts=[])=>driverFunds(rides,receipts,now,payouts).commissionWallet

test('the company commission breakdown only uses the stored platform fee for collected cash',()=>{
  const cash=ride()
  cash.cashTopUp={status:'confirmed',collector:'driver',amountCents:2000,reviewedAt:now-200}
  Object.assign(cash.fare,{cashReceivedCents:13000,walletCreditCents:500})
  const airport=ride(now-300,{totalCents:13500,airportCents:1000})
  airport.earnings=earningsFor(3,10000,true)
  const rides=[airport,cash]
  const original=structuredClone(rides)
  const {heldCents,netCents,balanceCents,availableCents,commissionWallet:w}=driverFunds(rides,[],now)
  assert.equal(heldCents,13000+2000+13500)
  assert.equal(netCents,airport.earnings.netCents+cash.earnings.netCents)
  assert.equal(balanceCents,heldCents-netCents)
  assert.equal(availableCents,balanceCents)
  assert.equal(w.chargedCents,1500+2000)
  assert.equal(w.settledCents,0)
  assert.equal(w.balanceCents,-3500)
  assert.equal(w.payableCents,3500)
  assert.deepEqual(rides,original)
})

test('empty, cancelled, future, unpaid, wallet-only, transfer and legacy receipts cannot create a debit',()=>{
  for (const rows of [
    [],[{...ride(),status:'cancelled'}],[ride(now+1)],[ride(now-1,{paidAt:undefined})],
    [ride(now-1,{method:'wallet',walletPaidCents:12500})],[ride(now-1,{method:'transfer'})],
    [ride(now-1,{method:'cash',walletPaidCents:12500})],[{...ride(),earnings:undefined}],
  ]) {
    const w=wallet(rows)
    assert.equal(w.balanceCents,0)
    assert.equal(w.chargedCents,0)
    assert.equal(w.payableCents,0)
  }
})

test('wallet portions of mixed and shared cash rides cover commission before any other charge',()=>{
  for (const credit of [1,700,1499,1500,2000]) {
    const mixed=ride(now-200,{walletPaidCents:credit,splitCashCents:12500-credit,passengerWalletCents:credit})
    const {balanceCents,commissionWallet:w}=driverFunds([mixed],[],now)
    assert.equal(balanceCents,12500-credit-mixed.earnings.netCents)
    assert.equal(w.balanceCents,Math.min(0,credit-1500))
    assert.equal(w.payableCents,Math.max(0,1500-credit))
    assert.equal(w.chargedCents-w.settledCents,w.payableCents)
  }
})

test('only confirmed company payments settle commission, pending receipts reserve at most the unpaid share',()=>{
  const mixed=ride(now-500,{walletPaidCents:400})
  const entries=[payment(200,now-300),payment(700,now-200,'rejected'),payment(300,now-100,'pending')]
  const w=wallet([mixed],entries)
  assert.equal(w.balanceCents,-900)
  assert.equal(w.pendingCents,300)
  assert.equal(w.payableCents,600)
  assert.equal(w.chargedCents-w.settledCents,900)
  assert.doesNotMatch(JSON.stringify(w),/private-/)
  const reserved=wallet([mixed],[payment(2000,now-50,'pending')])
  assert.equal(reserved.balanceCents,-1100)
  assert.equal(reserved.pendingCents,1100)
  assert.equal(reserved.payableCents,0)
  const confirmed=driverFunds([mixed],[payment(2000,now-50)],now)
  assert.equal(confirmed.commissionWallet.balanceCents,0)
  assert.equal(confirmed.balanceCents,12500-400-mixed.earnings.netCents-2000)
  assert.ok(confirmed.availableCents>0)
})

test('settlement uses confirmation time and does not apply a payment already used for other dues to later rides',()=>{
  const first=ride(now-600),second=ride(now-200)
  const before=payment(2500,now-300)
  const after=payment(500,now-100)
  const w=wallet([second,first],[after,before])
  assert.equal(w.balanceCents,-1000)
  assert.equal(w.chargedCents,3000)
  assert.equal(w.settledCents,2000)
  assert.deepEqual(w.activity.map(a=>[a.at,a.kind,a.changeCents,a.balanceCents]),[
    [now-100,'payment',500,-1000],
    [now-200,'ride',-1500,-1500],
    [now-300,'payment',1500,0],
    [now-600,'ride',-1500,-1500],
  ])
  assert.equal(w.activity[1].rideId,second.id)
  assert.deepEqual(wallet([first,second],[before,after]),w)
  assert.equal(wallet([second,first],[payment(2500,now-100)]).balanceCents,-500)
})

test('Roam credit offsets cash commission until paid out, and later settlement cannot recreate that commission',()=>{
  const walletOnly=ride(now-900,{method:'wallet',walletPaidCents:12500})
  const cash=ride(now-400)
  const amount=walletOnly.earnings.netCents
  assert.equal(wallet([cash,walletOnly]).balanceCents,0)
  const payout={...payment(amount,now-600),createdAt:now-700}
  assert.equal(wallet([cash,walletOnly],[],[payout]).balanceCents,-1500)
  assert.equal(wallet([cash,walletOnly],[],[{...payout,status:'pending'}]).balanceCents,0)
  const next=ride(now-200,{method:'wallet',walletPaidCents:12500})
  assert.equal(wallet([next,cash]).balanceCents,0)
})

test('commission history is bounded while the balance still reconciles every receipt',()=>{
  const rides=Array.from({length:300},(_,i)=>ride(now-1000+i))
  const w=wallet(rides)
  assert.equal(w.balanceCents,-300*1500)
  assert.ok(w.activity.length>0&&w.activity.length<rides.length)
  assert.equal(w.activity[0].rideId,rides.at(-1).id)
  assert.equal(w.activity[0].balanceCents,w.balanceCents)
})
