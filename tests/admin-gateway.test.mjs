import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {adminGateway} from '../admin/api/admin.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {makeDispatch} from './dispatch-fixture.mjs'
import {day,dayStart,rideActivity,ridersFor} from '../admin/src/model.js'

const secret=()=>randomBytes(32).toString('hex')
const hash=value=>createHash('sha256').update(value).digest('hex')
const call=(body,options={})=>new Request('https://admin.example/api/admin',{
  method:'POST',body:JSON.stringify(body),
  headers:{'Content-Type':'application/json',...options},
})
test('the admin gateway forwards only permitted actions, to a fixed HTTPS endpoint',async()=>{
  let sent=0
  const service=adminGateway(async(url,init)=>{
    sent++
    assert.equal(url,'https://roam-city-rides.vercel.app/api/dispatch')
    assert.equal(init.redirect,'error')
    assert.equal(init.cache,'no-store')
    assert.deepEqual(Object.keys(JSON.parse(init.body)),['action','key'])
    return Response.json({now:7})
  })
  const body={action:'adminOverview',key:secret(),url:'https://ignored.invalid',token:secret()}
  for(const action of ['list','create','callRider','office','start','driverHistory','payCompany']) {
    assert.equal((await service(call({...body,action}))).status,400)
  }
  assert.equal((await service(call(body,{'sec-fetch-site':'cross-site'}))).status,403)
  assert.equal((await service(call(body,{'content-type':'text/plain'}))).status,415)
  assert.equal((await service(call({...body,description:'z'.repeat(6000)}))).status,413)
  assert.equal(sent,0)
  const response=await service(call(body))
  assert.equal(sent,1)
  assert.match(response.headers.get('cache-control'),/no-store/)
  assert.deepEqual(await response.json(),{now:7})
})

test('the category gateway forwards explicit zero airport rates without inventing omitted ones',async()=>{
  const body={action:'saveCategory',key:secret(),revision:3}
  const category={...defaultCatalog.categories[0],riderAirportPercent:0,driverAirportPercent:4.65}
  let forwarded
  const service=adminGateway(async(url,init)=>{
    forwarded=JSON.parse(init.body)
    return Response.json({ok:true})
  })
  for(const edit of [category,{...category,riderAirportPercent:6.35,driverAirportPercent:0}]) {
    const result=await service(call({...body,category:{...edit,airportCents:1,netCents:100}}))
    assert.equal(result.status,200)
    assert.deepEqual(forwarded,{...body,category:edit})
  }
  delete category.riderAirportPercent
  delete category.driverAirportPercent
  assert.equal((await service(call({...body,category}))).status,200)
  assert.deepEqual(forwarded,{...body,category})
})

test('the separate admin gateway reads the real dispatch format and confirms a synthetic submission once',async()=>{
  const key=secret(),driver=secret(),id=secret(),now=Date.now()
  let office={cases:[],payments:[{id,driverHash:secret(),plate:'ABC-123',reference:'RECEIPT-TEST',status:'pending',method:'cash',amountCents:67000,createdAt:now-1000}]}
  let writes=0
  const dispatch=makeDispatch({
    keyHash:hash(driver),officeHash:hash(key),now:()=>now,
    read:async()=>({rides:[],office:structuredClone(office),archives:[],version:1}),
    write:async(_,__,state)=>{office=state.office;writes++;return true},
  })
  const service=adminGateway((url,init)=>dispatch(new Request(url,init)))
  assert.equal((await service(call({action:'adminOverview',key:driver}))).status,403)
  const request=()=>service(call({action:'adminOverview',key}))
  const current=await (await request()).json()
  assert.equal(current.payments[0].status,'pending')
  assert.equal(current.payments[0].driverHash,undefined)
  const confirm=()=>service(call({action:'reviewPayment',key,id,decision:'confirmed'}))
  assert.equal((await confirm()).status,200)
  assert.equal((await confirm()).status,409)
  assert.equal((await (await request()).json()).payments[0].status,'confirmed')
  assert.equal(writes,1)
})

test('reporting uses Pakistan midnight, collection dates and independent rider histories',()=>{
  const start=Date.UTC(2026,9,10,19)
  assert.equal(dayStart(start-1),start-day)
  assert.equal(dayStart(start),start)
  const item={rider:'Umair',riderId:'a',createdAt:start-1,paidAt:start,status:'completed',totalCents:11500,commissionCents:1000}
  const rides=[item,{...item,riderId:'b',status:'expired',paidAt:undefined},{...item,createdAt:start,status:'riding',paidAt:undefined}]
  const days=rideActivity({rides,now:start+10},2)
  assert.deepEqual(days.map(d=>[d.count,d.completed,d.paid,d.fees]),[[2,1,0,0],[1,0,11500,1000]])
  const adjusted=rides.map(ride=>({...ride,riderCommissionCents:130}))
  assert.equal(rideActivity({rides:adjusted,now:start+10},2)[1].fees,1130)
  assert.deepEqual(ridersFor(rides).map(r=>[r.requests,r.amount,r.active]),[[2,11500,true],[1,0,false]])
})
