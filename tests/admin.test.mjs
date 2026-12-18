import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import test from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'
import {makeDispatch} from './dispatch-fixture.mjs'
import {makeStore} from '../shared/store.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'

const key = ()=>randomBytes(32).toString('hex')
const digest = value=>createHash('sha256').update(value).digest('hex')
const now = Date.UTC(2026,10,10)
const root = 'dispatch/pk/active-v1.json'
const page = 'dispatch/pk/archive-v1/example.json'
const hash = key()
const car = {name:'Sana',plate:'STD-124',car:'Blue sedan',vehicle:0}
const privateValue = 'sensitive test data'
function ride(changes={}) {
  return {
    id:key().slice(0,24),createdAt:now-9000,expiresAt:now+20000,status:'riding',
    driverHash:hash,driver:car,riderName:'Ali Khan',riderRating:3,
    plan:{vehicle:0,pickup:{name:'Park',address:privateValue,lat:31.41,lon:74.01},
      dropoff:{name:'City Hall',address:privateValue},stops:[{name:'Mall',address:privateValue}]},
    fare:{totalCents:12500,subtotalCents:10000,km:2.3},earnings:{netCents:6400,feeCents:1500},
    owner:key(),historyOwner:key(),guest:{name:privateValue,phone:privateValue},pickupNote:privateValue,
    endChallenge:{salt:privateValue},phones:{rider:privateValue},messages:[{text:privateValue}],
    alerts:{driver:{deviceHash:key(),subscription:{endpoint:privateValue}}},call:{offer:privateValue},
    tripShare:{position:{lat:31.41,lon:74.01}},...changes,
  }
}

function fixture({rides=[],archived=[],office,access='normal'}={}) {
  const reads=[]
  const fleetKey=key(), driverKey=key()
  const files=new Map([[root,{rides,archives:archived.length?[{path:page,ids:archived.map(r=>r.id)}]:[],office}],
    [page,{rides:archived}]])
  const store=makeStore({
    async get(path) {
      reads.push(path)
      assert.ok(files.has(path))
      return {stream:new Response(JSON.stringify(files.get(path))).body}
    },
    async head(){assert.fail('no writable snapshots')},
    async put(){assert.fail('no writes')},
  })
  const post=makeDispatch({
    ...store,now:()=>now,keyHash:digest(driverKey),
    officeHash:access==='missing'?undefined:access==='same'?digest(driverKey):digest(fleetKey),
  })
  async function send(body={},expected=200) {
    const response=await post(new Request('https://example.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'adminOverview',key:fleetKey,...body}),
    }))
    assert.equal(response.status,expected)
    assert.match(response.headers.get('Cache-Control'),/no-store/)
    if (response.ok) assert.match(response.headers.get('Cache-Control'),/private/)
    const data=await response.json()
    const raw=JSON.stringify(data)
    assert.doesNotMatch(raw,/"(?:driverHash|token|key|owner|historyOwner|lat|lon|address|messages|alerts|deviceHash|tripShare|phones|pin|guest|call|endChallenge)":/)
    for (const value of [fleetKey,driverKey,hash,privateValue]) assert.ok(!raw.includes(value))
    return data
  }
  return {send,reads,driverKey,store}
}

test('admin login requires the distinct office key before reading any private records',async()=>{
  const f=fixture()
  for (const value of [undefined,null,[],key(),f.driverKey]) {
    const result=await f.send({key:value,token:key()},403)
    assert.deepEqual(Object.keys(result),['error'])
  }
  assert.deepEqual(f.reads,[])
  for (const access of ['missing','same']) {
    const other=fixture({access})
    await other.send(access==='same'?{key:other.driverKey}:{},403)
    assert.deepEqual(other.reads,[])
  }
  assert.deepEqual(await f.send(),{now,catalog:defaultCatalog,rides:[],drivers:[],payments:[],cases:[]})
  assert.deepEqual(f.reads,[root])
})

test('overview uses read-only archives, links the latest vehicle and reconciles each driver independently',async()=>{
  const old=ride({status:'completed',createdAt:now-90000,expiresAt:now-85000,driver:{...car,plate:'OLD-10'},
    rating:5,fare:{totalCents:12500,subtotalCents:10000,paidAt:now-84000,method:'cash',walletPaidCents:2000,
      cashReceivedCents:10800,walletCreditCents:300}})
  const other=ride({status:'completed',createdAt:now-80000,expiresAt:now-75000,driverHash:key(),
    driver:{...car,name:'Tariq'},fare:{totalCents:12500,paidAt:now-74000,method:'wallet',walletPaidCents:12500}})
  const unpaid=ride({status:'completed',createdAt:now-70000,expiresAt:now-65000})
  const live=ride()
  const payments=['confirmed','pending','rejected'].map((status,i)=>({
    id:key().slice(0,32),amountCents:100*(i+1),reference:'TEST '+i,createdAt:now-50000,method:'cash',status,
    driverHash:hash,plate:car.plate,internal:privateValue,
  }))
  const f=fixture({rides:[unpaid,live],archived:[other,old],office:{payments,cases:[]}})
  const result=await f.send()
  assert.deepEqual(f.reads,[root,page])
  assert.equal(result.drivers.length,2)
  const [driver,second]=['Sana','Tariq'].map(name=>result.drivers.find(d=>d.name===name))
  assert.match(driver.id,/^[0-9a-f]{16}$/)
  assert.notEqual(driver.id,second.id)
  assert.deepEqual(driver,{...car,id:driver.id,netCents:6400,dueCents:4300,pendingCents:200})
  assert.equal(second.dueCents,-6400)
  assert.equal(second.pendingCents,0)
  assert.deepEqual(result.rides.map(r=>r.id),[live.id,unpaid.id,other.id,old.id])
  assert.deepEqual(result.rides.map(r=>r.driverId),[driver.id,driver.id,second.id,driver.id])
  assert.deepEqual(result.rides[0],{
    id:live.id,createdAt:live.createdAt,expiresAt:live.expiresAt,status:'riding',vehicle:0,categoryTitle:'Standard',
    pickup:'Park',dropoff:'City Hall',stops:['Mall'],driverId:driver.id,rider:'Ali',riderId:digest('roam:admin:rider:'+live.historyOwner).slice(0,16),
    assignedDriver:{name:car.name,plate:car.plate},
    km:2.3,totalCents:12500,netCents:6400,commissionCents:1500,
  })
  assert.equal(result.rides[3].rating,5)
  assert.deepEqual(result.rides[3].assignedDriver,{name:car.name,plate:'OLD-10'})
  assert.equal(result.rides[3].paidAt,old.fare.paidAt)
  assert.equal(result.payments[1].reference,payments[1].reference)
  assert.deepEqual(await f.send(),result)
  const snapshot=await f.store.read(false,{action:'adminOverview'})
  assert.equal(await f.store.write(snapshot.rides,snapshot.version,snapshot),false)
  await assert.rejects(f.store.read(true,{action:'adminOverview'}),/read-only/)
})

test('admin lists and details use the assignment recorded on each ride after a vehicle change',async()=>{
  const first=ride({createdAt:now-90000,expiresAt:now-85000,status:'completed',
    driver:{...car,name:'Sam',plate:'OLD-10',phone:privateValue,email:privateValue}})
  const second=ride()
  const data=await fixture({rides:[second],archived:[first]}).send()
  const drivers=new Map(data.drivers.map(d=>[d.id,d]))
  const item=data.rides.find(r=>r.id===first.id)
  assert.equal(drivers.get(item.driverId).plate,car.plate)
  assert.deepEqual(item.assignedDriver,{name:'Sam',plate:'OLD-10'})
  const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true},logLevel:'silent'})
  try {
    const {RideList,Details}=await server.ssrLoadModule('/admin/src/Records.jsx')
    for(const rendered of [createElement(RideList,{rides:[item],drivers}),
        createElement(Details,{selection:{kind:'ride',item},drivers,data})]) {
      const html=renderToStaticMarkup(rendered)
      assert.match(html,/Sam/)
      assert.match(html,/OLD-10/)
      assert.doesNotMatch(html,/STD-124/)
    }
  } finally {await server.close()}
})

test('paid airport records show the original rider and driver charges including a waived fee',async()=>{
  const paid=ride({status:'completed',expiresAt:now-1,
    fare:{totalCents:12500,subtotalCents:10000,paidAt:now,method:'cash',airportPercent:0,airportCents:0},
    earnings:{feeCents:1500,netCents:6032,airportPercent:5.75,airportCents:368}})
  const {rides:[record]}=await fixture({archived:[paid]}).send()
  assert.equal(record.riderAirportPercent,0)
  assert.equal(record.riderAirportCents,0)
  assert.equal(record.driverAirportPercent,5.75)
  assert.equal(record.driverAirportCents,368)
})

test('admin sees one continuing search without any driver timers or private data',async()=>{
  const search=ride({status:'searching',createdAt:now-86_400_000,searchStartedAt:now-86_400_000,
    expiresAt:undefined,driverHash:undefined,driver:undefined,offerDeadlines:{[hash]:now-85_970_000}})
  const result=await fixture({rides:[search]}).send()
  assert.deepEqual(result.rides.map(r=>[r.id,r.status]),[[search.id,'searching']])
  assert.deepEqual(result.drivers,[])
  assert.doesNotMatch(JSON.stringify(result),/offerDeadlines|offerRound|acceptBy/)
})

test('closed statuses stay final and expired active rides do not expose session data',async()=>{
  const statuses=['accepted','riding','searching','arrived','completed','cancelled','expired']
  const rides=statuses.map(status=>ride({
    status,expiresAt:now,riderName:'03 123 456 789',driverHash:undefined,driver:undefined,
    plan:{vehicle:2,pickup:{name:'31.409, 74.01'},dropoff:{name:'user@example.com'}},
  }))
  const f=fixture({rides})
  const result=await f.send()
  assert.deepEqual(result.drivers,[])
  assert.deepEqual(result.rides.map(r=>r.status),['expired','expired','expired','expired','completed','cancelled','expired'])
  assert.equal(result.rides[0].pickup,'Pickup')
  assert.equal(result.rides[0].dropoff,'Drop-off')
  assert.equal(result.rides[0].rider,'Rider')
})

test('the expanded admin view includes consented lost items without changing the office review queue',async()=>{
  const id=key().slice(0,32)
  const item={id,rideId:key().slice(0,24),driverHash:hash,plate:car.plate,type:'lost',topic:'item',createdAt:now,
    description:'Black backpack',status:'open',fareCents:12500,
    driverReply:{answer:'found',note:'Under the seat',at:now,extra:privateValue},
    assessment:{source:'records',verdict:'uncertain',reason:'Please check.',extra:privateValue}}
  const f=fixture({office:{cases:[item],payments:[]}})
  const {cases}=await f.send()
  assert.equal(cases[0].id,id)
  assert.equal(cases[0].driverReply.note,'Under the seat')
  assert.deepEqual((await f.send({action:'office'})).cases,[])
})

test('rider group references match across archive pages and distinguish riders of the same name',async()=>{
  const shared=key()
  const f=fixture({rides:[ride({historyOwner:shared}),ride()],archived:[ride({historyOwner:shared})]})
  const {rides}=await f.send()
  assert.equal(new Set(rides.map(r=>r.riderId)).size,2)
  assert.ok(!JSON.stringify(rides).includes(shared))
})

test('round-trip admin records distinguish the booked fare from both waits and expose only return times',async()=>{
  const schedule={returnAt:now+1000,waitingSince:now-65000,returnStartedAt:now-2000}
  const current=ride({
    service:{type:'roundTrip',...schedule,notes:privateValue},
    fare:{totalCents:14300,waitingCents:1000,waitingMinutes:4,returnWaitCents:800,returnWaitMinutes:2},
  })
  const {rides:[view]}=await fixture({rides:[current]}).send()
  assert.deepEqual(view.roundTrip,schedule)
  assert.equal(view.returnWaitMinutes,2)
  assert.equal(view.totalCents-view.returnWaitCents-view.waitingCents,12500)
})

test('admin reports the saved round-trip fare, zero waiting and released credit without repricing older receipts',async()=>{
  const service={type:'roundTrip',returnAt:now+600000,startedAt:now-600000,reservedWaitMinutes:10,
    waitingSince:now-300000,returnStartedAt:now-300000}
  const adjustment={estimatedMinutes:15,reservedWaitMinutes:10,
    travelSavingsCents:2500,waitSavingsCents:4000,walletReleasedCents:2500}
  const current=ride({status:'completed',expiresAt:now-1,service,
    fare:{minutes:10,totalCents:10000,returnWaitMinutes:0,returnWaitCents:0,method:'wallet',
      walletPaidCents:10000,paidAt:now,roundTripAdjustment:{...adjustment,notes:privateValue}}})
  const older=ride({status:'completed',expiresAt:now-1,service:{type:'roundTrip',returnAt:now},
    fare:{minutes:15,totalCents:12500,method:'cash',paidAt:now}})
  const {rides}=await fixture({archived:[current,older]}).send()
  const record=rides.find(r=>r.id===current.id)
  assert.equal(record.roundTrip.startedAt,service.startedAt)
  assert.equal(record.roundTrip.reservedWaitMinutes,10)
  assert.deepEqual(record.roundTripAdjustment,adjustment)
  assert.equal(record.minutes,10)
  assert.equal(record.totalCents,10000)
  assert.equal(record.walletPaidCents,10000)
  assert.equal(record.returnWaitMinutes,0)
  assert.equal(record.returnWaitCents,0)
  const legacy=rides.find(r=>r.id===older.id)
  assert.equal(legacy.totalCents,12500)
  assert.equal(legacy.roundTripAdjustment,undefined)
})

test('admin shows reserved rental time and wallet hold before completion and only settled savings afterwards',async()=>{
  const service={type:'rental',hours:2,startedAt:now-45*60000,notes:privateValue}
  const adjustment={reservedMinutes:120,savingsCents:27000,walletReleasedCents:15000}
  const current=ride({service,walletReservedCents:60000,fare:{totalCents:72500,minutes:120}})
  const settled=ride({status:'completed',expiresAt:now-1,service,adminCompletedAt:now-1,
    fare:{totalCents:45500,minutes:45,waitingCents:500,waitingMinutes:2,walletPaidCents:45000,
      rentalAdjustment:{...adjustment,notes:privateValue}}})
  const older=ride({status:'completed',expiresAt:now-1,service:{type:'rental',hours:2},
    fare:{minutes:120,totalCents:72500,method:'cash',paidAt:now}})
  const {rides}=await fixture({rides:[current,settled],archived:[older]}).send()
  const provisional=rides.find(r=>r.id===current.id)
  assert.deepEqual(provisional.rental,{hours:2,startedAt:service.startedAt})
  assert.equal(provisional.totalCents,72500)
  assert.equal(provisional.walletReservedCents,60000)
  assert.equal(provisional.rentalAdjustment,undefined)
  const record=rides.find(r=>r.id===settled.id)
  assert.equal(record.adminCompletedAt,now-1)
  assert.deepEqual(record.rentalAdjustment,adjustment)
  assert.equal(record.minutes,45)
  assert.equal(record.walletReservedCents,undefined)
  assert.equal(record.walletPaidCents,45000)
  assert.equal(record.totalCents-record.walletPaidCents,record.waitingCents)
  const legacy=rides.find(r=>r.id===older.id)
  assert.deepEqual(legacy.rental,{hours:2})
  assert.equal(legacy.totalCents,72500)
  assert.equal(legacy.rentalAdjustment,undefined)
})

test('admin separates the rental quote from the overtime charge and final cash due',async()=>{
  const service={type:'rental',hours:2,startedAt:now-126*60_000,overtime:true,notes:privateValue}
  const adjustment={reservedMinutes:120,savingsCents:0,walletReleasedCents:0,extraMinutes:6,extraCents:3000}
  const current=ride({service,category:{...defaultCatalog.categories[0],perMinuteCents:400},
    walletReservedCents:72500,fare:{totalCents:72500,minutes:120}})
  const settled=ride({status:'completed',expiresAt:now-1,service,
    fare:{totalCents:75500,minutes:126,walletPaidCents:72500,rentalAdjustment:{...adjustment,notes:privateValue}}})
  const {rides}=await fixture({rides:[current],archived:[settled]}).send()
  const quote=rides.find(r=>r.id===current.id)
  assert.deepEqual(quote.rental,{hours:2,startedAt:service.startedAt,overtime:true,perMinuteCents:400})
  assert.equal(quote.totalCents,quote.walletReservedCents)
  assert.equal(quote.rentalAdjustment,undefined)
  const record=rides.find(r=>r.id===settled.id)
  assert.deepEqual(record.rental,{hours:2,startedAt:service.startedAt,overtime:true})
  assert.deepEqual(record.rentalAdjustment,adjustment)
  assert.equal(record.minutes,126)
  assert.equal(record.totalCents,75500)
  assert.equal(record.totalCents-record.walletPaidCents,adjustment.extraCents)
  assert.equal(record.paidAt,undefined)
})
