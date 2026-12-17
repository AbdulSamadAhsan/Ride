import {test} from 'node:test'
import assert from 'node:assert/strict'
import {financeRows,historyCSV,monthKey,savedTools,spending,splitFare,toolsScope} from '../src/ride-tools.mjs'
import {translate} from '../src/language.mjs'
const at=Date.parse('2026-01-31T19:00:00Z')
const id='ab493761442fd4cd43f17d8c'
const ride={id,status:'completed',expiresAt:at-1,driver:{name:'=SUM(1+1)'},plan:{pickup:{name:'private'}},
  fare:{totalCents:15501,walletPaidCents:3000,cashReceivedCents:16001,walletCreditCents:3500,paidAt:at,method:'cash',priorFeeCents:500}}

test('split fare divides integer paisa exactly, including uneven shares',()=>{
  for(const n of [2,3,5,9,12])for(const cost of [1,101,15001,99_999_999]) {
    const shares=splitFare(cost,n)
    assert.equal(shares.length,n)
    assert.equal(shares.reduce((a,b)=>a+b),cost)
    assert.ok(Math.max(...shares)-Math.min(...shares)<=1)
  }
  for(const invalid of [0,1,13,2.5])assert.deepEqual(splitFare(500,invalid),[])
  assert.deepEqual(splitFare(-5,2),[])
})

test('PKT spending by payment date includes wallet debits once and excludes outstanding amounts and credits',()=>{
  assert.equal(monthKey(at-1),'2026-01')
  assert.equal(monthKey(at),'2026-02')
  const rows=financeRows([ride,
    {...ride,id:'b'.repeat(24),status:'cancelled',cancellation:{walletPaidCents:200,deferredCents:500}},
    {...ride,id:'c'.repeat(24),expiresAt:at+1,fare:{totalCents:15000,walletPaidCents:1000}},
    {...ride,id:'d'.repeat(24),status:'expired',cases:[{resolvedAt:at,penalty:{walletPaidCents:300,deferredCents:100}}]},
  ])
  assert.deepEqual(spending(rows,[id.slice(0,16)],'2026-02'),{rides:16501,fees:300,business:15501,total:16801,wallet:4300,due:14000})
  assert.equal(spending(rows,[],'2026-01').total,200)
  assert.equal(rows.find(r=>r.ref===id.slice(0,16)).earlier,500)
})

test('CSV and offline selection exclude personal details, spreadsheet formulas and raw session credentials',async()=>{
  const token='a'.repeat(64)
  const key=await toolsScope(token)
  assert.ok(!key.includes(token))
  assert.notEqual(key,await toolsScope('b'.repeat(64)))
  await assert.rejects(toolsScope(''))
  const source=financeRows([ride])
  const tagged=source[0].ref
  assert.deepEqual(savedTools({tags:[tagged],rows:source}),{tags:[tagged]})
  const rows=[{...source[0],identity:'private'}, {...source[0],ref:'=FORMULA'}, {...source[0],kind:'+Bad'}]
  const stored=savedTools({savedAt:at,tags:[tagged,tagged,token],rows})
  assert.deepEqual(stored,{tags:[tagged],savedAt:at,rows:source})
  const csv=historyCSV(rows,[tagged])
  assert.match(csv,/2026-02-01 00:00,Roam-AB493761,Ride,Business,Paid,155.01,30.00,125.01,0.00,0.00/)
  assert.doesNotMatch(csv+JSON.stringify(stored),/FORMULA|SUM|Bad|private|43f17d8c/)
})

test('language catalogue uses English by default and preserves unknown text',()=>{
  assert.equal(translate('Where to?'),'Where to?')
  assert.equal(translate('Where to?','ur'),'کہاں جانا ہے؟')
  assert.equal(translate('Driver documents','ur'),'ڈرائیور کی دستاویزات')
  assert.equal(translate('Emergency SOS','ur'),'ہنگامی مدد')
  for (const label of ['Phone call options','Start PIN','Show OTP','Send tip','Report driver','You’re offline.','Save offline copy']) {
    assert.match(translate(label,'ur'),/\p{Script=Arabic}/u)
    assert.equal(translate(label,'en'),label)
  }
  assert.equal(translate('Lahore','ur'),'Lahore')
  assert.equal(translate('__proto__','ur'),'__proto__')
})

test('booking tips are separated from ride spending without charging the wallet or cash twice',()=>{
  for (const walletPaidCents of [0,3000,14000,15501]) {
    const fare={...ride.fare,bookingTipCents:2500,walletPaidCents}
    const rows=financeRows([{...ride,fare}])
    const totals=spending(rows,[])
    assert.equal(totals.total,15501)
    assert.equal(totals.rides,13001)
    assert.equal(totals.tips,2500)
    assert.equal(totals.wallet,walletPaidCents)
    assert.equal(rows.find(row=>row.kind==='Tip').wallet,Math.max(0,walletPaidCents-13001))
    assert.match(historyCSV(rows,[]),/,Tip,,Paid,25.00,/)
  }
})
