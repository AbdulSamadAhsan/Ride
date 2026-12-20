import {test} from 'node:test'
import assert from 'node:assert/strict'
import {financeRows,historyCSV,monthKey,monthlyReceipts,savedTools,spending,splitFare,toolsScope} from '../src/ride-tools.mjs'
import {translate} from '../src/language.mjs'
import {refundRide,transferView} from '../shared/top-ups.mjs'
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
  const tags=[id.slice(0,16)]
  assert.deepEqual(spending(rows,tags,'2026-01'),{rides:3000,fees:200,business:3000,gross:3200,refunds:0,total:3200,wallet:3200,due:0})
  assert.deepEqual(spending(rows,tags,'2026-02'),{rides:13501,fees:300,business:12501,gross:13801,refunds:0,total:13801,wallet:1300,due:14000})
  assert.deepEqual(spending(rows,tags),{rides:16501,fees:500,business:15501,gross:17001,refunds:0,total:17001,wallet:4500,due:14000})
  for (const month of ['2026-01','2026-02']) {
    const receipts=monthlyReceipts(rows,month).filter(r=>r.ref===tags[0])
    assert.equal(receipts.length,1)
    assert.equal(receipts[0].earlier,500)
    assert.equal(receipts[0].total,15501)
    assert.equal(receipts[0].monthTotal,month==='2026-01' ? 3000 : 12501)
  }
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
  const rows=[...source.map(row=>({...row,identity:'private'})), {...source[0],ref:'=FORMULA'}, {...source[0],kind:'+Bad'}]
  const stored=savedTools({savedAt:at,tags:[tagged,tagged,token],rows})
  assert.deepEqual(stored,{tags:[tagged],savedAt:at,rows:source})
  const csv=historyCSV(rows,[tagged])
  assert.match(csv,/2026-01-31 23:59,Roam-AB493761,Ride,Business,Paid,30.00,30.00,0.00,0.00,0.00/)
  assert.match(csv,/2026-02-01 00:00,Roam-AB493761,Ride,Business,Paid,125.01,0.00,125.01,0.00,0.00/)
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
    const tips=rows.filter(row=>row.kind==='Tip')
    const tipWallet=Math.max(0,walletPaidCents-13001)
    assert.equal(tips.reduce((sum,row)=>sum+row.wallet,0),tipWallet)
    assert.equal(spending(tips,[],'2026-01').total,tipWallet)
    assert.equal(spending(tips,[],'2026-02').total,2500-tipWallet)
    assert.equal(historyCSV(rows,[]).match(/,Tip,,Paid,/g).length,tips.length)
  }
})

test('private passenger debit is counted once while refunds, unrelated credits and private fields stay out of CSV',()=>{
  const entry={method:'split',id:'a'.repeat(32),status:'confirmed',amountCents:-12100,createdAt:at,
    reference:'Ride #AB493761 · 2',rideId:id,profile:'private-wallet',inviteCode:'private-code'}
  const rows=financeRows([],[entry,entry,{...entry,id:'b'.repeat(32),method:'splitRefund',amountCents:12100},
    {...entry,id:'c'.repeat(32),method:'riderPass'},{...entry,id:'d'.repeat(32),status:'pending'}])
  assert.equal(rows.length,2)
  assert.equal(rows[0].split,true)
  assert.equal(rows[1].kind,'Refund')
  const tags=[rows[0].ref]
  assert.deepEqual(spending(rows,tags,'2026-02'),{rides:12100,fees:0,business:12100,gross:12100,refunds:12100,total:0,wallet:12100,due:0})
  const csv=historyCSV(rows,tags)
  assert.doesNotMatch(csv,/Refund/)
  assert.match(csv,/Roam-AB493761,Ride,Business,Paid,121.00,121.00,0.00,0.00,0.00/)
  const copy=savedTools({rows,tags,savedAt:at})
  assert.deepEqual(copy.rows,rows)
  assert.doesNotMatch(csv+JSON.stringify(copy),/private|43f17d8c|aaaaaaaaaaaaaaaa|inviteCode|profile|rideId/)
})

test('later covered cash leaves the booking tip on the booker’s own share',()=>{
  const rows=financeRows([{id,status:'completed',expiresAt:at-1,
    fare:{totalCents:13000,bookingTipCents:1000,paidAt:at,method:'cash'},
    split:{shares:[{amountCents:7000,walletCents:6800,cashCents:200,cashAt:at-1},
      {amountCents:6000,walletCents:2000,cashCents:4000,covered:true,cashAt:at}]}}])
  assert.deepEqual(spending(rows,[],'2026-01'),{rides:6000,tips:1000,fees:0,business:0,gross:7000,refunds:0,total:7000,wallet:6800,due:0})
  assert.deepEqual(spending(rows,[],'2026-02'),{rides:4000,fees:0,business:0,gross:4000,refunds:0,total:4000,wallet:0,due:0})
  assert.equal(monthlyReceipts(rows,'2026-01')[0].total,10000)
})

test('ride refund credits reduce net spending in the posted month and stay private in the offline copy and CSV',()=>{
  const historyOwner='a'.repeat(64)
  const trip={...ride,historyOwner,expiresAt:at-2,fare:{totalCents:100000,paidAt:at-1,method:'cash'}}
  for (const refunded of [100000,12345]) {
    const book={}
    assert.equal(refundRide(book,trip,refunded,'private refund reason',at).ok,true)
    const [refund]=transferView(book,historyOwner,at).topUps
    const rows=financeRows([trip],[refund,refund,
      {...refund,id:'1'.repeat(32),status:'pending'},
      {...refund,id:'2'.repeat(32),status:'rejected'},
      {...refund,id:'3'.repeat(32),method:'admin'},
      {...refund,id:'4'.repeat(32),method:'busRefund'}])
    assert.equal(rows.length,2)
    assert.equal(spending(rows,[],'2026-01').total,100000)
    const feb=spending(rows,[],'2026-02')
    assert.equal(feb.gross,0)
    assert.equal(feb.refunds,refunded)
    assert.equal(feb.total,-refunded)
    assert.equal(spending(rows,[]).total,100000-refunded)
    assert.equal(monthlyReceipts(rows,'2026-01')[0].refunded,refunded)
    assert.equal(monthlyReceipts(rows,'2026-02').length,0)
    const copy=savedTools({rows,savedAt:at})
    assert.deepEqual(copy.rows,rows)
    const csv=historyCSV(copy.rows,[],true)
    assert.equal(csv.match(/,Refund,/g).length,1)
    assert.ok(csv.includes('2026-02-01 00:00,Roam-AB493761,Refund,,Credited,-'+(refunded/100).toFixed(2)+',-'))
    assert.doesNotMatch(csv+JSON.stringify(copy),/private|reason|43f17d8c|profile|rideId|historyOwner/)
  }
})

test('split refund is credited exactly once to each payer, never the full refund plus the passenger allocation',()=>{
  const historyOwner='a'.repeat(64),passenger='b'.repeat(64)
  const trip={...ride,historyOwner,expiresAt:at,fare:{totalCents:100000,walletPaidCents:40000,
    passengerWalletCents:40000,paidAt:at,method:'cash'},split:{shares:[
      {amountCents:50000,walletCents:0,cashCents:50000,cashAt:at},
      {amountCents:50000,walletCents:40000,cashCents:10000,covered:true,cashAt:at}]}}
  const book={topUps:[{method:'split',id:'c'.repeat(32),profile:passenger,rideId:id,number:2,status:'confirmed',
    createdAt:at,reference:'Ride #AB493761 · 2',amountCents:-40000}]}
  assert.equal(refundRide(book,trip,33333,'private reason',at+5,true).ok,true)
  const totals=(profile,trips)=>{
    const {topUps}=transferView(book,profile,at+5)
    return spending(financeRows(trips,[...topUps,...topUps]),[],'2026-02')
  }
  const booker=totals(historyOwner,[trip]),other=totals(passenger,[])
  assert.equal(booker.gross,60000)
  assert.equal(booker.refunds,20000)
  assert.equal(other.gross,40000)
  assert.equal(other.refunds,13333)
  assert.equal(booker.total+other.total,66667)
})
