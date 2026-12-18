import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminGateway} from '../admin/api/admin.mjs'
import {driverPassRate} from '../shared/passes.mjs'
import {bankReferenceUsed,cashReferenceUsed} from '../shared/top-ups.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'

const token=()=>randomBytes(32).toString('hex')
const first={key:token(),token:token()},second={key:token(),token:token()}
const admin={key:token()}
const user={token:token()}
const plan={pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},when:null,riders:1,vehicle:0}
const day=86400000
const feeCents=75000
function fixture() {
  const owners=[token(),token()]
  let now=Date.UTC(2026,4,8,7),suspended=false
  let saved={version:0,rides:[],archives:[]}
  const dispatch=makeDispatch({
    now:()=>now,read:async()=>structuredClone(saved),
    write:async(rides,version,snapshot)=>{
      if(version!==saved.version)return false
      saved=structuredClone({...snapshot,version:version+1,rides})
      return true
    },
    accounts:{async authorize(role,{key,token}) {
      if(role==='admin'&&key===admin.key)return {}
      const index=[first,second].findIndex(d=>d.key===key&&d.token===token)
      if(role==='driver'&&index>=0)return {owner:owners[index],suspended,driver:{name:'Driver '+index,plate:'CAR-'+index,car:'Silver',vehicle:0}}
      return Response.json({error:'Denied'},{status:403})
    }},
  })
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  async function send(action,who,fields={},expected=200,viaAdmin=who===admin) {
    const route=viaAdmin?gateway:dispatch
    const response=await route(new Request('https://example.invalid/api/test',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action,...who,...fields})}))
    const raw=await response.text()
    assert.equal(response.status,expected,action+' '+(response.ok?'':raw))
    assert.doesNotMatch(raw,/"(?:driverHash|owner|requestId|priorTerms|historyOwner|key|token)":/)
    for(const owner of owners)assert.equal(raw.includes(owner),false)
    return JSON.parse(raw)
  }
  function setup(percent=0,fee=feeCents) {
    return send('saveRules',admin,{revision:saved.catalog?.revision??defaultCatalog.revision,
      rules:{driverPassCents:fee,driverPassPercent:percent}})
  }
  const request=(extra={})=>({method:'transfer',reference:'PAY-007',feeCents,percent:0,requestId:token().slice(0,32),...extra})
  const decision=(id,extra={})=>({id,decision:'confirmed',verified:true,feeCents,percent:0,...extra})
  const rate=(who=0)=>driverPassRate(saved.office,owners[who],now)
  return {send,setup,request,decision,rate,advance:ms=>{now+=ms},suspend:value=>{suspended=value},state:()=>saved}
}

test('driver passes are off by default, protected against stale prices, suspended accounts and repeated submissions',async()=>{
  const f=fixture()
  const request=f.request()
  assert.equal((await f.send('driverFunds',first)).driverPass,undefined)
  await f.send('requestDriverPass',first,request,409)
  await f.setup()
  await f.send('requestDriverPass',first,{...request,feeCents:1},409)
  await f.send('requestDriverPass',first,{...request,percent:5},409)
  await f.send('requestDriverPass',first,{...request,reference:'03001234567'},400)
  f.suspend(true)
  await f.send('requestDriverPass',first,request,403)
  f.suspend(false)
  const submit=()=>f.send('requestDriverPass',first,request)
  const [a,b]=await Promise.all([submit(),submit()])
  assert.equal(a.driverPass.entries.length,1)
  assert.deepEqual(a.driverPass.entries,b.driverPass.entries)
  assert.equal(a.balanceCents,0)
  assert.equal(f.rate(),null)
  assert.equal((await f.send('driverFunds',second)).driverPass.entries.length,0)
  await f.send('requestDriverPass',first,f.request(),409)
  await f.send('requestDriverPass',first,{...request,reference:'other'},409)
  const {driverPasses:[entry]}=await f.send('adminOverview',admin)
  assert.equal(entry.plate,'CAR-0')
  await f.send('reviewDriverPass',second,f.decision(entry.id),403)
  await f.send('reviewDriverPass',admin,f.decision(entry.id,{verified:false}),400)
  await f.send('reviewDriverPass',admin,f.decision(entry.id,{feeCents:1}),409)
  await f.send('reviewDriverPass',admin,f.decision(entry.id,{decision:'rejected'}))
  assert.equal(f.rate(),null)
  assert.equal((await f.send('driverFunds',first)).driverPass.entries[0].status,'rejected')
})

test('a confirmed driver pass lasts exactly 30 days, survives rule changes and keeps payments separate',async()=>{
  const f=fixture()
  await f.setup()
  const pending=await f.send('requestDriverPass',first,f.request())
  const approve=f.decision(pending.driverPass.entries[0].id)
  f.advance(day)
  await f.send('reviewDriverPass',admin,approve)
  await f.send('reviewDriverPass',admin,approve,409)
  assert.equal(f.rate(),0)
  assert.equal(f.rate(1),null)
  assert.ok(bankReferenceUsed(f.state().office,'pay 007'))
  await f.send('requestDriverPass',second,f.request({reference:'pay.007'}),409)
  const funds=await f.send('driverFunds',first)
  assert.equal(funds.balanceCents,0)
  assert.equal(funds.payments.length,0)
  const entry=funds.driverPass.entries[0]
  assert.equal(entry.expiresAt-entry.reviewedAt,30*day)
  await f.setup(5)
  await f.send('requestDriverPass',first,f.request({percent:5,reference:'NEW88'}),409)
  f.advance(30*day-1)
  assert.equal(f.rate(),0)
  f.advance(1)
  assert.equal(f.rate(),null)
  const renewal=await f.send('requestDriverPass',first,f.request({percent:5,method:'cash',reference:'CASH-34'}))
  await f.send('reviewDriverPass',admin,f.decision(renewal.driverPass.entries[0].id,{percent:5}))
  assert.equal(f.rate(),5)
  assert.ok(cashReferenceUsed(f.state().office,'cash34'))
})

test('active cap applies to quotes and acceptance while rematching restores the category rate',async()=>{
  const f=fixture()
  await f.setup()
  const pending=await f.send('requestDriverPass',first,f.request())
  await f.send('reviewDriverPass',admin,f.decision(pending.driverPass.entries[0].id))
  const {ride:{id}}=await f.send('create',user,{plan,catalogRevision:f.state().catalog.revision})
  const list=async(driver)=>(await f.send('list',driver,{vehicle:0})).rides[0].earnings
  const original=await list(second)
  assert.ok(original.percent>0)
  assert.equal((await list(first)).percent,0)
  assert.equal((await f.send('accept',first,{id})).ride.earnings.feeCents,0)
  await f.send('cancelDriver',first,{id})
  assert.deepEqual(await list(second),original)
  assert.deepEqual((await f.send('accept',second,{id})).ride.earnings,original)
})

test('two concurrent reviews cannot apply the same receipt to different drivers',async()=>{
  const f=fixture()
  await f.setup()
  const a=await f.send('requestDriverPass',first,f.request())
  const b=await f.send('requestDriverPass',second,f.request({reference:'pay.007'}))
  const id=index=>index.driverPass.entries[0].id
  await Promise.all([
    f.send('reviewDriverPass',admin,f.decision(id(a))),
    f.send('reviewDriverPass',admin,f.decision(id(b)),409),
  ])
  assert.equal(f.rate(),0)
  assert.equal(f.rate(1),null)
  assert.equal(f.state().office.driverPasses.filter(p=>p.status==='confirmed').length,1)
})

test('a high cap never increases an existing lower category commission',async()=>{
  const f=fixture()
  await f.setup(30)
  const pending=await f.send('requestDriverPass',first,f.request({percent:30}))
  await f.send('reviewDriverPass',admin,f.decision(pending.driverPass.entries[0].id,{percent:30}))
  const {ride:{id}}=await f.send('create',user,{plan,catalogRevision:f.state().catalog.revision})
  const normal=(await f.send('list',second,{vehicle:0})).rides[0].earnings
  assert.ok(normal.percent<30)
  const quote=(await f.send('list',first,{vehicle:0})).rides[0]
  assert.deepEqual(quote.earnings,normal)
  assert.deepEqual((await f.send('accept',first,{id})).ride.earnings,normal)
})

test('a commission pass expiring mid-offer requires a fresh earnings review before acceptance',async()=>{
  const f=fixture()
  await f.setup()
  const pending=await f.send('requestDriverPass',first,f.request())
  await f.send('reviewDriverPass',admin,f.decision(pending.driverPass.entries[0].id))
  f.advance(30*day-500)
  const {ride:{id}}=await f.send('create',user,{plan,catalogRevision:f.state().catalog.revision})
  const request=async()=>(await f.send('list',first,{vehicle:0})).rides[0]
  const accept=(offer,status)=>f.send('accept',first,{id,offerRound:offer.offerRound,expectedNetCents:offer.earnings.netCents},status)
  const previous=await request()
  f.advance(550)
  const error=await accept(previous,409)
  assert.match(error.error,/earnings changed/i)
  const updated=await request()
  assert.equal(updated.acceptBy,previous.acceptBy)
  assert.ok(updated.earnings.netCents<previous.earnings.netCents)
  assert.equal((await accept(updated)).ride.earnings.netCents,updated.earnings.netCents)
})

test('older clients can accept again after the first window with an expired commission pass',async()=>{
  const f=fixture()
  await f.setup()
  const pending=await f.send('requestDriverPass',first,f.request())
  await f.send('reviewDriverPass',admin,f.decision(pending.driverPass.entries[0].id))
  f.advance(30*day-500)
  const {ride:{id}}=await f.send('create',user,{plan,catalogRevision:f.state().catalog.revision})
  const request=async()=>(await f.send('list',first,{vehicle:0})).rides[0]
  const original=await request()
  f.advance(550)
  const {error}=await f.send('accept',first,{id,offerRound:original.offerRound},409)
  assert.match(error,/pass expired/)
  f.advance(30000)
  const fresh=await request()
  assert.equal(fresh.offerRound,1)
  const accepted=await f.send('accept',first,{id,offerRound:fresh.offerRound})
  assert.equal(accepted.ride.earnings.netCents,fresh.earnings.netCents)
})
