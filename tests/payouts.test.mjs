import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {makeDispatch} from './dispatch-fixture.mjs'
import {adminGateway} from '../admin/api/admin.mjs'
import {bankReferenceUsed} from '../shared/top-ups.mjs'

const hash=s=>createHash('sha256').update(s).digest('hex')
const secret=()=>randomBytes(32).toString('hex')
const nonce=()=>randomBytes(16).toString('hex')
const now=Date.UTC(2026,9,21)
const request=(url,body)=>new Request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})

function setup() {
  const a={key:secret(),token:secret()},b={key:a.key,token:secret()},admin={key:secret()}
  const makeRide=({token})=>({id:secret().slice(0,24),createdAt:now-1000,expiresAt:now-100,status:'completed',
    plan:{vehicle:0,pickup:{name:'Lahore'},dropoff:{name:'Gulberg'}},
    driverHash:hash('driver:'+token),driver:{plate:'TEST',name:'Example',car:'Sedan'},
    fare:{totalCents:12500,subtotalCents:10000,method:'wallet',paidAt:now-10,walletPaidCents:12500},
    earnings:{netCents:6700}})
  const archive=[makeRide(a)]
  const hot=[makeRide(b)]
  let office={cases:[],payments:[],topUps:[{method:'bank',reference:'BANK-123',status:'confirmed'}]}
  let version=0, onWrite
  const post=makeDispatch({
    keyHash:hash(a.key),officeHash:hash(admin.key),now:()=>now,
    async read(writing,{action}){
      const rides=action==='driverHistory'||action==='adminOverview' ? [...archive,...hot] : hot
      return {rides:structuredClone(rides),archives:[{}],office:structuredClone(office),version,writing}
    },
    async write(rides,expected,snapshot){
      assert.ok(snapshot.writing)
      assert.deepEqual(rides.slice(0,1),hot.slice(0,1))
      if (onWrite) {onWrite();onWrite=undefined}
      if (version!==expected) return false
      version++
      office=structuredClone(snapshot.office)
      return true
    },
  })
  const gateway=adminGateway((url,options)=>post(new Request(url,options)))
  async function send(body,asAdmin=false){
    const response=asAdmin ? await gateway(request('https://admin.example/api/admin',body)) :
      await post(request('https://app.example/api/dispatch',body))
    const data=await response.json()
    assert.doesNotMatch(JSON.stringify(data),/"(?:driverHash|requestId|token|key|bankDetails|accountNumber)"\s*:/)
    return {status:response.status,data}
  }
  return {a,b,admin,send,
    funds:async (who=a)=>(await send({action:'driverFunds',...who})).data,
    overview:async ()=>(await send({action:'adminOverview',...admin},true)).data,
    payout:(who=a,fields={})=>send({action:'requestPayout',...who,requestId:nonce(),amountCents:5000,...fields}),
    review:(id,fields={})=>send({action:'reviewPayout',...admin,id,amountCents:5000,decision:'confirmed',verified:true,transferReference:'OUT-1234',...fields},true),
    compete:()=>{onWrite=()=>{
      const cash=makeRide(a)
      cash.fare={...cash.fare,method:'cash',walletPaidCents:0}
      hot.push(cash)
      version++
    }},
    office:()=>structuredClone(office),
  }
}

test('payouts use authenticated driver balances including archives and settle only on explicit transfer verification',async()=>{
  const f=setup()
  const before=await f.funds()
  assert.equal(before.balanceCents,-6700)
  assert.equal(before.payoutAvailableCents,6700)
  for (const amountCents of [0,-1,6701,9.5,'5000',null]) assert.ok((await f.payout(f.a,{amountCents})).status>=400)
  assert.equal((await f.payout(f.a,{key:f.admin.key})).status,403)
  const result=await f.payout(f.a,{driverHash:hash('driver:'+f.b.token),bankDetails:'ignored',status:'confirmed'})
  assert.equal(result.status,200)
  const [p]=result.data.payouts
  assert.equal(p.status,'pending')
  assert.equal(result.data.pendingPayoutCents,5000)
  assert.equal(result.data.payoutAvailableCents,0)
  assert.equal(result.data.balanceCents,-6700)
  assert.deepEqual((await f.funds(f.b)).payouts,[])
  assert.equal(f.office().payouts[0].bankDetails,undefined)
  const overview=await f.overview()
  assert.equal(overview.payouts[0].id,p.id)
  const driverId=overview.payouts[0].driverId
  assert.ok(overview.drivers.some(d=>d.id===driverId && d.dueCents===-6700))
  assert.equal((await f.review(p.id,{key:f.a.key})).status,403)
  for (const change of [{amountCents:300},{verified:false},{decision:'open'},{transferReference:''},
    {transferReference:'03001234567'},{transferReference:'PK36SCBL0000001123456702'},{transferReference:'bank/123'}]) {
    assert.ok((await f.review(p.id,change)).status>=400)
  }
  const replies=await Promise.all([f.review(p.id),f.review(p.id)])
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409])
  const after=await f.funds()
  assert.equal(after.balanceCents,-1700)
  assert.equal(after.payoutAvailableCents,1700)
  assert.equal(after.pendingPayoutCents,0)
  assert.equal(after.confirmedPayoutCents,5000)
  assert.equal(after.payouts[0].reference,'OUT-1234')
  assert.deepEqual(after.weeks,before.weeks)
  assert.deepEqual(after.months,before.months)
  assert.ok(bankReferenceUsed(f.office(),'out.12_34'))
  assert.equal((await f.overview()).drivers.find(d=>d.id===driverId).dueCents,-1700)
  const second=(await f.payout(f.b)).data.payouts[0]
  assert.equal((await f.review(second.id,{transferReference:'out/1234'})).status,409)
  assert.equal((await f.funds(f.b)).pendingPayoutCents,5000)
})

test('simultaneous requests, lost responses, stale amounts and rejected payouts cannot pay a driver twice',async()=>{
  const f=setup(), requestId=nonce()
  const retry=()=>f.payout(f.a,{requestId})
  const [one,two]=await Promise.all([retry(),retry()])
  assert.deepEqual(one,two)
  assert.equal(one.status,200)
  assert.equal(f.office().payouts.length,1)
  assert.equal((await f.payout(f.a,{requestId,amountCents:2500})).status,409)
  const [original]=one.data.payouts
  assert.equal((await f.review(original.id,{decision:'rejected'})).status,200)
  assert.equal((await f.review(original.id)).status,409)
  assert.equal((await retry()).data.payoutAvailableCents,6700)
  assert.equal(f.office().payouts.length,1)
  const races=await Promise.all([f.payout(),f.payout()])
  assert.deepEqual(races.map(r=>r.status).sort(),[200,409])
  const [latest]=(await f.funds()).payouts
  assert.notEqual(latest.id,original.id)
  assert.equal((await f.review(latest.id)).status,200)
  const full=await f.payout(f.a,{amountCents:1700})
  assert.equal((await f.review(full.data.payouts[0].id,{amountCents:1700,transferReference:'M-5678'})).status,200)
  assert.equal((await f.funds()).balanceCents,0)
  assert.equal((await f.payout(f.a,{amountCents:1})).status,409)
})

test('a concurrent cash collection reduces the payout limit both on request and on review',async()=>{
  const first=setup()
  first.compete()
  assert.equal((await first.payout()).status,409)
  assert.equal(first.office().payouts,undefined)
  const f=setup()
  const [p]=(await f.payout()).data.payouts
  f.compete()
  assert.equal((await f.review(p.id)).status,409)
  const latest=await f.funds()
  assert.equal(latest.balanceCents,-900)
  assert.equal(latest.pendingPayoutCents,5000)
  assert.equal(latest.confirmedPayoutCents,0)
  assert.equal((await f.review(p.id,{decision:'rejected'})).status,200)
  assert.equal((await f.funds()).payoutAvailableCents,900)
})

test('admin gateway passes only payout review fields and never creates driver requests',async()=>{
  let forwarded
  const gateway=adminGateway(async (url,options)=>{
    forwarded=JSON.parse(options.body)
    return Response.json({ok:true})
  })
  const body={key:secret(),action:'reviewPayout',id:nonce(),decision:'confirmed',amountCents:125,verified:true,transferReference:'PAY-4422'}
  await gateway(request('https://admin.example/api/admin',{...body,bankDetails:'private',driverHash:'spoofed',accountNumber:321}))
  assert.deepEqual(forwarded,body)
  assert.equal((await gateway(request('https://admin.example/api/admin',{...body,action:'requestPayout'}))).status,400)
})
