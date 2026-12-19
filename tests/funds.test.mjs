import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { makeDispatch } from './dispatch-fixture.mjs'
import { driverFunds } from '../shared/funds.mjs'
import { earningsFor } from '../shared/fare.mjs'
import { paidTotals } from '../shared/totals.mjs'

const monday = Date.parse('2026-03-02T00:00:00+05:00')
const now = monday + 1234
const cash = (paidAt=now,fields={})=>({
  status:'completed',fare:{totalCents:12500,subtotalCents:10000,gstCents:1300,insuranceCents:1200,method:'cash',paidAt,...fields},
  earnings:earningsFor(0,10000),riderName:'Private name',
})

test('an empty dashboard changes periods at midnight PKT even when it is still December in UTC',()=>{
  const result = driverFunds([],[],Date.UTC(2025,11,31,19))
  assert.deepEqual(result.weeks,[{start:Date.parse('2025-12-29T00:00:00+05:00'),...paidTotals([])}])
  assert.deepEqual(result.months,[{start:Date.parse('2026-01-01T00:00:00+05:00'),...paidTotals([])}])
  assert.equal(result.balanceCents,0)
  assert.equal(result.availableCents,0)
})

test('periods use paid time across Sunday, month boundaries in PKT and all history pages',()=>{
  const lastMonth = Array.from({length:137},()=>cash(Date.parse('2026-02-28T23:59:59.999+05:00')))
  const sunday = cash(monday-1)
  const thisWeek = cash(monday)
  const future = cash(now+1)
  const unpaid = cash()
  delete unpaid.fare.paidAt
  const cancelled = {...cash(),status:'cancelled'}
  const result = driverFunds([unpaid,cancelled,sunday,thisWeek,future,...lastMonth],[],now)
  assert.deepEqual(result.weeks,[
    {start:monday,...paidTotals([thisWeek])},
    {start:Date.parse('2026-02-23T00:00:00+05:00'),...paidTotals([...lastMonth,sunday])},
  ])
  assert.deepEqual(result.months,[
    {start:Date.parse('2026-03-01T00:00:00+05:00'),...paidTotals([sunday,thisWeek])},
    {start:Date.parse('2026-02-01T00:00:00+05:00'),...paidTotals(lastMonth)},
  ])
  assert.equal(result.netCents,139*thisWeek.earnings.netCents)
  assert.equal(result.heldCents,139*12500)
})

test('company debt reconciles rider charges, commissions, GST, insurance, airport fees and promo funding',()=>{
  const airport = cash(now,{method:'transfer',totalCents:13500,airportCents:1000})
  airport.earnings=earningsFor(3,10000,true)
  const promo = cash(now,{discountCents:1000,totalCents:11500})
  const result=driverFunds([airport,promo],[],now)
  const {feeCents,driverGstCents,driverInsuranceCents,driverAirportCents,netCents} = result.weeks[0]
  assert.equal(netCents,20000-feeCents-driverGstCents-driverInsuranceCents-driverAirportCents)
  assert.equal(result.heldCents,25000)
  assert.equal(result.balanceCents,25000-netCents)
  assert.equal(result.availableCents,result.balanceCents)
})

test('full wallet gives the driver credit, split cash and wallet change use actual cash held',()=>{
  const wallet = cash(now,{method:'wallet',walletPaidCents:12500})
  const split = cash(now,{walletPaidCents:4200,walletCreditCents:700,cashReceivedCents:9000})
  const result=driverFunds([wallet,split],[],now)
  assert.equal(result.heldCents,9000)
  assert.equal(result.balanceCents,9000-2*wallet.earnings.netCents)
  assert.ok(result.balanceCents<0)
  assert.equal(result.availableCents,0)
  const forged = cash(now,{walletPaidCents:4200,walletCreditCents:700,cashReceivedCents:9800})
  assert.equal(driverFunds([forged],[],now).heldCents,8300)
})

test('pending claims limit submissions while only confirmed payments settle debt, with private fields omitted',()=>{
  const payments = ['confirmed','rejected','pending'].map((status,i)=>({
    id:'transfer'+i,method:'transfer',reference:'Reference '+i,status,createdAt:monday+i,amountCents:(i+1)*1000,
    driverHash:'server-only',plate:'Private number',
  }))
  const result=driverFunds([cash()],payments,now)
  assert.equal(result.confirmedCents,1000)
  assert.equal(result.pendingCents,3000)
  assert.equal(result.balanceCents,12500-cash().earnings.netCents-1000)
  assert.equal(result.availableCents,result.balanceCents-3000)
  assert.deepEqual(result.payments.map(p=>p.status),['pending','rejected','confirmed'])
  assert.doesNotMatch(JSON.stringify(result),/server-only|Private/)
  assert.equal(payments[0].status,'confirmed')
  const extraClaim = {status:'pending',amountCents:10000}
  assert.equal(driverFunds([cash()],[extraClaim],now).availableCents,0)
  assert.throws(()=>driverFunds([cash()],[{status:'confirmed',amountCents:-1}],now))
})

test('legacy receipts retain their own earnings when deductions were never recorded',()=>{
  const old = {status:'completed',fare:{method:'cash',paidAt:monday,totalCents:987}}
  const {netCents,balanceCents,weeks} = driverFunds([old],[],now)
  assert.equal(netCents,987)
  assert.equal(balanceCents,0)
  assert.equal(weeks[0].driverGstCents,0)
})

// Isolate the real dispatch handler from Vercel. An old archived receipt
// must contribute to the balance even if the only hot ride is someone else's.
function ledger() {
  const hash = s=>createHash('sha256').update(s).digest('hex')
  const secret = ()=>randomBytes(32).toString('hex')
  const driver = {key:secret(),token:secret()}
  const office = {key:secret()}
  const archived = {...cash(),driverHash:hash('driver:'+driver.token),createdAt:monday,driver:{plate:'TEST'}}
  const other = {...cash(),driverHash:hash('driver:'+secret())}
  let version = 0
  let stored
  const handler = makeDispatch({
    keyHash:hash(driver.key),officeHash:hash(office.key),now:()=>now,
    async read(_,query) {
      return {rides:query.action==='driverHistory' ? [archived,other] : [other],
        version,office:structuredClone(stored),archives:[{}]}
    },
    async write(_,expected,snapshot) {
      if (expected!==version) return false
      version++
      stored=structuredClone(snapshot.office)
      return true
    },
  })
  async function send(body) {
    const res = await handler(new Request('https://dispatch.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const result = await res.json()
    assert.ok(!JSON.stringify(result).includes(archived.driverHash))
    return {status:res.status,result}
  }
  const funds = async()=> (await send({...driver,action:'driverFunds'})).result
  const pay = params=>send({...driver,action:'payCompany',reference:'Cash 01',method:'cash',amountCents:2050,...params})
  const review = (id,decision)=>send({...office,action:'reviewPayment',id,decision})
  return {driver,office,send,funds,pay,review,secret}
}

test('company receipts are private to the driver and require separate fleet confirmation',async()=>{
  const {driver,office,send,pay,funds,review,secret} = ledger()
  const initial = await funds()
  assert.equal(initial.weeks[0].count,1)
  assert.equal(initial.availableCents,12500-cash().earnings.netCents)
  assert.equal((await send({action:'driverFunds',token:driver.token})).status,403)
  assert.equal((await pay({key:office.key})).status,403)
  for (const params of [{amountCents:-1},{amountCents:0},{amountCents:2.5},{amountCents:'100'},{amountCents:initial.availableCents+1},
    {method:'wallet'},{reference:'  '},{reference:'too\nlong'}]) {
    assert.ok((await pay(params)).status>=400)
  }
  const {result} = await pay({status:'confirmed',confirmedCents:2050})
  const [{id,status}] = result.payments
  assert.equal(status,'pending')
  assert.equal(result.balanceCents,initial.balanceCents)
  assert.equal(result.availableCents,initial.availableCents-2050)
  const stranger = await send({...driver,action:'driverFunds',token:secret()})
  assert.deepEqual(stranger.result.payments,[])
  assert.equal(stranger.result.balanceCents,0)
  assert.equal((await pay({reference:'  cASH 01 '})).status,409)
  assert.equal((await send({...driver,action:'reviewPayment',decision:'confirmed',id})).status,403)
  assert.equal((await review(id,'confirmed')).status,200)
  assert.equal((await review(id,'rejected')).status,409)
  const final = await funds()
  assert.equal(final.balanceCents,initial.balanceCents-2050)
  assert.equal(final.pendingCents,0)
  assert.equal(final.confirmedCents,2050)
})

test('simultaneous remittances cannot overpay, and a rejection restores the available amount',async()=>{
  const {funds,pay,review} = ledger()
  const {availableCents:amountCents} = await funds()
  const pair = await Promise.all([pay({amountCents}),pay({amountCents,reference:'Bank 02',method:'transfer'})])
  assert.deepEqual(pair.map(p=>p.status).sort(),[200,409])
  const held = await funds()
  assert.equal(held.payments.length,1)
  assert.equal(held.availableCents,0)
  assert.equal((await review(held.payments[0].id,'rejected')).status,200)
  assert.equal((await funds()).availableCents,amountCents)
  assert.equal((await pay({amountCents,reference:'Transfer 03',method:'transfer'})).status,200)
  const pending = (await funds()).payments.find(p=>p.status==='pending')
  const retry = await Promise.all([review(pending.id,'confirmed'),review(pending.id,'confirmed')])
  assert.deepEqual(retry.map(p=>p.status).sort(),[200,409])
  assert.equal((await funds()).balanceCents,0)
})

test('one receipt reserves funds once, even when retyped or corrected after rejection',async()=>{
  for (const method of ['cash','transfer']) {
    const {pay,review,funds}=ledger()
    const initial=await funds()
    const submit=(reference,amountCents=2000)=>pay({method,amountCents,reference})
    assert.equal((await submit(' .-/ ')).status,400)
    // Both submissions fit the available balance, so the reference check
    // must hold after a concurrent queue write is retried.
    assert.ok(initial.availableCents>=4000)
    const responses=await Promise.all([submit('Bank-123456'),submit('BANK 123456')])
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,409])
    const pending=await funds()
    assert.equal(pending.pendingCents,2000)
    assert.equal(pending.availableCents,initial.availableCents-2000)
    // Copying a Pakistani receipt can introduce Urdu numerals, a
    // nonbreaking dash or a nonbreaking space instead of ASCII.
    assert.equal((await submit('Bank\u2011۱۲۳۴۵۶')).status,409)
    assert.equal((await submit('Bank\u00a0123456')).status,409)
    const [original]=pending.payments
    assert.equal((await review(original.id,'rejected')).status,200)
    const corrected=await submit(original.reference,2200)
    assert.equal(corrected.status,200)
    assert.equal(corrected.result.pendingCents,2200)
    const replacement=corrected.result.payments.find(p=>p.status==='pending')
    assert.notEqual(replacement.id,original.id)
    assert.equal((await review(replacement.id,'confirmed')).status,200)
    assert.equal((await submit('bank_123.456')).status,409)
    assert.equal((await submit('Bank ١٢٣٤٥٦')).status,409)
    const final=await funds()
    assert.equal(final.balanceCents,initial.balanceCents-2200)
    assert.equal(final.payments.length,2)
    assert.equal(final.payments.find(p=>p.id===original.id).status,'rejected')
  }
})

test('archived commissions can be paid independently without over-reserving or paying other dues twice',async()=>{
  const {driver,send,pay,funds,review,secret}=ledger()
  const commission=(amountCents,reference)=>pay({amountCents,reference,commissionOnly:true})
  const initial=await funds()
  assert.equal(initial.commissionWallet.balanceCents,-1500)
  assert.ok(initial.availableCents>3000)
  assert.doesNotMatch(JSON.stringify(initial.commissionWallet),/Private name|TEST/)
  const stranger=await send({...driver,action:'driverFunds',token:secret()})
  assert.equal(stranger.result.commissionWallet.balanceCents,0)
  assert.deepEqual(stranger.result.commissionWallet.activity,[])

  assert.equal((await commission(1501,'Over-001')).status,409)
  assert.equal((await commission(1499.5,'Fraction-001')).status,409)
  const attempts=await Promise.all([commission(1499,'Cash-101'),commission(1499,'Cash-102')])
  assert.deepEqual(attempts.map(a=>a.status).sort(),[200,409])
  const pending=await funds()
  assert.equal(pending.commissionWallet.balanceCents,-1500)
  assert.equal(pending.commissionWallet.pendingCents,1499)
  assert.equal(pending.commissionWallet.payableCents,1)
  assert.equal(pending.availableCents,initial.availableCents-1499)
  assert.equal((await commission(2,'Cash-103')).status,409)
  const [entry]=pending.payments
  assert.equal((await review(entry.id,'rejected')).status,200)
  assert.equal((await funds()).commissionWallet.payableCents,1500)

  const retry=await commission(1499,entry.reference)
  assert.equal(retry.status,200)
  const replacement=retry.result.payments.find(p=>p.status==='pending')
  assert.equal((await review(replacement.id,'confirmed')).status,200)
  assert.equal((await review(replacement.id,'confirmed')).status,409)
  assert.equal((await funds()).commissionWallet.balanceCents,-1)
  const last=await commission(1,'Cash-104')
  assert.equal(last.status,200)
  assert.equal((await review(last.result.payments.find(p=>p.status==='pending').id,'confirmed')).status,200)
  const final=await funds()
  assert.equal(final.commissionWallet.balanceCents,0)
  assert.equal(final.commissionWallet.settledCents,1500)
  assert.equal(final.balanceCents,initial.balanceCents-1500)
  assert.equal(final.netCents,initial.netCents)
  assert.equal((await commission(1,'Cash-105')).status,409)
  assert.equal((await pay({amountCents:final.availableCents,reference:'Cash-106'})).status,200)
})
