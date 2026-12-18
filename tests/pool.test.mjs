import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {calculateFare} from '../shared/fare.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {fleetDriverId} from '../shared/driver-safety.mjs'

const secret=()=>randomBytes(32).toString('hex')
const plan={
  pickup:{name:'Mazar-e-Quaid',lat:24.874512,lon:67.040412,address:'Private street 44'},
  dropoff:{name:'Dolmen Mall Clifton',lat:24.802324,lon:67.029826,address:'Private flat 9'},
  when:null,riders:1,vehicle:0,
}
const publicPool={mode:'public'},privatePool={mode:'private'}
const total=calculateFare(plan).totalCents
const discounted=total-Math.round(total*.2)
const denied=[400,401,403,404,409]
const answer=o=>({id:o.id,offerRound:o.offerRound,matchRound:o.matchRound??0,
  manualOfferId:o.manualOfferId,poolRevision:o.pool.revision})

// Synthetic identities, the actual dispatch state machine, and an atomic
// snapshot store with an optional concurrent write between read and commit.
function fixture() {
  const people=['First','Second','Third','Fourth'].map(name=>({
    name,owner:secret(),profile:secret(),riderId:secret(),riderKey:secret(),token:secret(),
  }))
  const drivers=['Ali','Farhan','Bilal'].map(name=>({
    owner:secret(),driver:{name,car:'White Alto',plate:'TEST-'+name,vehicle:0},
    token:secret(),key:secret(),sessionHash:secret(),onlineInstance:secret().slice(0,32),
  }))
  let time=Date.UTC(2026,11,18,10),beforeWrite
  let queue={version:0,rides:[],archives:[],office:{cases:[],payments:[],topUps:[
    {profile:people[0].profile,status:'confirmed',amountCents:total},
  ]}}
  const accounts={
    authorize:async(role,body)=>role==='driver'
      ? drivers.find(d=>d.token===body.token && d.key===body.key)
      : people.find(p=>p.riderId===body.token && p.riderKey===body.key),
    dispatchDrivers:async()=>drivers.map(d=>({...d,sessions:[d.sessionHash],driverId:fleetDriverId(d.owner)})),
  }
  const dispatch=makeDispatch({accounts,now:()=>time,read:async()=>structuredClone(queue),
    write:async(rides,version,snapshot)=>{
      if(beforeWrite) {
        const f=beforeWrite
        beforeWrite=undefined
        await f()
      }
      if(queue.version!==version)return false
      queue=structuredClone({...snapshot,rides,version:version+1})
      return true
    }})
  async function send(body,status=200) {
    const res=await dispatch(new Request('https://roam.invalid/api/dispatch',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
    }))
    const raw=await res.text()
    const result=JSON.parse(raw)
    assert([].concat(status).includes(res.status),body.action+' returned '+res.status+' '+(result.error??''))
    assert.doesNotMatch(raw,/"(?:owner|profile|peer|leader|historyOwner|accountRequest|driverHash|key|sessionHash|previousDrivers|rejectedBy)"\s*:/)
    return result
  }
  const rider=(i,action,fields={},status)=>{
    const {token,riderId,riderKey}=people[i]
    return send({action,riderId,riderKey,token:action==='findPools'?riderId:token,...fields},status)
  }
  const book=async(i,pool=publicPool,extra={},status)=>(await rider(i,'create',
    {historyToken:people[i].riderId,plan,pool,...extra},status)).ride
  const check=async i=>(await rider(i,'status')).ride
  const drive=(i,action,fields={},status)=>{
    const {token,key,onlineInstance}=drivers[i]
    return send({action,key,token,onlineInstance,...fields},status)
  }
  const list=(i=0)=>drive(i,'list')
  const admin=(ride,i,mode='direct',status)=>send({action:'adminAssignDriver',id:ride.id,
    expectedVersion:ride.version,driverId:fleetDriverId(drivers[i].owner),expectedPlate:drivers[i].driver.plate,mode},status)
  return {send,people,drivers,book,rider,drive,check,list,admin,now:()=>time,
    hot:()=>queue,advance:ms=>{time+=ms},intercept:f=>{beforeWrite=f}}
}

test('unmatched pools stay out of driver offers, expose only a rounded route, and enforce account, seat and route rules',async()=>{
  const f=fixture()
  await f.send({action:'create',token:secret(),plan,pool:publicPool},403)
  await f.send({action:'findPools',token:secret()},403)
  for(const extra of [{pool:null},{pool:{mode:'fake'}},{pool:{mode:'public',code:'test'}},
    {plan:{...plan,vehicle:4}},{plan:{...plan,riders:4}},{plan:{...plan,when:f.now()+60000}},
    {plan:{...plan,stops:[{name:'Park',lat:24.854,lon:67.032}]}},{requirePin:true},
    {promoCode:'ROAM10'},{bidPercent:95},{guest:{name:'Guest'}},{splitFare:true}])
    await f.book(0,publicPool,extra,denied)
  const a=await f.book(0,publicPool,{pickupNote:'Find the green jacket'})
  assert.equal(a.quoteCents,discounted)
  assert.equal(a.pool.matched,false)
  assert.deepEqual((await f.list()).rides,[])
  assert.deepEqual((await f.rider(0,'findPools')).pools,[])
  const {pools}=await f.rider(1,'findPools')
  assert.equal(pools.length,1)
  assert.deepEqual(pools[0],{plan:{pickup:{name:'Mazar-e-Quaid',lat:24.8745,lon:67.0404},
    dropoff:{name:'Dolmen Mall Clifton',lat:24.8023,lon:67.0298},when:null,riders:1,vehicle:0},
    availableSeats:3,womenOnly:false})
  await f.drive(0,'accept',{id:a.id,poolRevision:0},denied)
  const row=(await f.send({action:'adminLiveRides'})).rides[0]
  assert.equal(row.assignmentAllowed,false)
  await f.admin(row,0,'direct',denied)
  const b=await f.book(1,publicPool,{plan:pools[0].plan})
  assert.equal(b.pool.matched,true)
  assert.equal((await f.check(0)).pool.seats,2)
  assert.deepEqual((await f.rider(2,'findPools')).pools,[])
  await f.admin(row,0,'direct',409)
})

test('private invitations are isolated, route-bound, one use and rotate if either party leaves before dispatch',async()=>{
  const f=fixture()
  const a=await f.book(0,privatePool,{plan:{...plan,riders:2}})
  const {code}=a.pool
  assert.match(code,/^[A-HJ-NP-Z2-9]{12}$/)
  assert.deepEqual((await f.rider(1,'findPools')).pools,[])
  const found=await f.rider(1,'findPools',{code:code.toLowerCase()})
  assert.equal(found.pools[0].availableSeats,2)
  assert(!JSON.stringify(found).includes(code))
  const invitation={mode:'private',code}
  for(const extra of [{plan:{...plan,vehicle:1}},{plan:{...plan,riders:3}},{womenOnly:true},
    {plan:{...plan,pickup:{...plan.pickup,lat:24.876}}},{plan:{...plan,dropoff:{...plan.dropoff,lon:67.09}}}])
    await f.book(1,invitation,extra,409)
  f.intercept(()=>f.book(2,invitation))
  await f.book(1,invitation,{},409)
  assert.equal(f.hot().rides.length,2)
  assert.equal((await f.check(0)).pool.code,undefined)
  assert(!JSON.stringify(await f.list()).includes(code))
  assert.deepEqual((await f.rider(3,'findPools',{code})).pools,[])
  await f.rider(0,'cancel')
  const replacement=(await f.check(2)).pool
  assert.equal(replacement.matched,false)
  assert.match(replacement.code,/^[A-HJ-NP-Z2-9]{12}$/)
  assert.notEqual(replacement.code,code)
  await f.book(3,invitation,{},409)
  await f.book(3,{mode:'private',code:replacement.code})
  assert.equal((await f.list()).rides.length,1)
})

test('one offer binds both bookings, synchronizes pickup and departure, protects chats, and settles two independent OTPs and payments',async()=>{
  const f=fixture()
  const a=await f.book(0,publicPool,{useWallet:true,expectedWalletCents:discounted})
  const b=await f.book(1,publicPool,{pickupNote:'Second rider only'})
  const {rides}=await f.list()
  assert.equal(rides.length,1)
  const [o]=rides
  assert.equal(o.pool.partnerNetCents,o.earnings.netCents)
  assert.equal(o.pool.partnerQuoteCents,discounted)
  assert.equal(o.pool.seats,2)
  assert(!JSON.stringify(o).includes('Second rider only'))
  await f.drive(0,'accept',{...answer(o),id:b.id},409)
  await f.drive(0,'accept',answer(o))
  const accepted=await f.list()
  assert.equal(accepted.poolRide.id,b.id)
  assert.equal(accepted.poolRide.pickupNote,'Second rider only')
  await f.rider(0,'messageRider',{id:a.id,messageId:secret(),text:'Red hat'})
  assert(!JSON.stringify(await f.check(1)).includes('Red hat'))
  assert(!JSON.stringify(await f.check(0)).includes('Second rider only'))
  await f.drive(0,'arrive',{id:b.id})
  assert.equal((await f.check(0)).status,'arrived')
  await f.drive(0,'start',{id:a.id})
  assert.equal((await f.check(1)).status,'riding')
  await f.rider(1,'cancel',{},409)
  const {otp}=await f.rider(0,'endOtp',{id:a.id})
  await f.drive(0,'finish',{id:b.id,otp},409)
  const first=await f.drive(0,'finish',{id:a.id,otp})
  assert.equal(first.ride.fare.method,'wallet')
  assert.equal(first.ride.fare.walletPaidCents,discounted)
  assert.equal((await f.list()).ride.id,b.id)
  assert.equal((await f.check(1)).status,'riding')
  const second=await f.rider(1,'endOtp',{id:b.id})
  await f.drive(0,'finish',{id:b.id,otp:second.otp})
  const result=await f.drive(0,'collect',{id:b.id,method:'cash'})
  assert.equal(result.ride.fare.totalCents,discounted)
  assert.equal(result.ride.fare.method,'cash')
  assert.equal(result.ride.fare.walletPaidCents,undefined)
  assert.equal((await f.check(0)).fare.method,'wallet')
  assert.equal((await f.list()).ride,undefined)
})

test('both safety checks apply to direct dispatch, manual offers and driver reassignment',async()=>{
  const f=fixture()
  const a=await f.book(0)
  const b=await f.book(1)
  const stale=(await f.list()).rides[0]
  f.hot().office.driverBlocks=[{profile:f.people[1].profile,driverHash:f.drivers[0].owner}]
  assert.equal((await f.list()).rides.length,0)
  await f.drive(0,'accept',answer(stale),409)
  await f.list(1)
  const live=async()=>(await f.send({action:'adminLiveRides'})).rides
  const rows=await live()
  assert.equal(rows.find(r=>r.id===b.id).assignmentAllowed,false)
  const primary=rows.find(r=>r.id===a.id)
  await f.admin(primary,0,'direct',409)
  await f.admin(primary,1,'offer')
  const offer=(await f.list(1)).rides[0]
  assert.ok(offer.manualOfferId)
  assert.equal(offer.pool.seats,2)
  await f.drive(1,'accept',answer(offer))
  await f.drive(1,'arrive',{id:a.id})
  await f.list(2)
  await f.admin((await live()).find(r=>r.id===a.id),2)
  for(const i of [0,1]) {
    const current=await f.check(i)
    assert.equal(current.status,'accepted')
    assert.equal(current.driver.plate,f.drivers[2].driver.plate)
    assert.equal(current.arrivedAt,undefined)
    assert.equal(current.matchRound,1)
  }
})

test('changing a pairing invalidates pending decisions, rejects and cancellations cover both and the remaining quote is protected',async()=>{
  const f=fixture()
  await f.book(0)
  const b=await f.book(1)
  await f.book(2)
  const first=(await f.list()).rides[0]
  await f.drive(0,'reject',answer(first))
  const other=(await f.list(1)).rides[0]
  f.intercept(()=>f.rider(1,'cancel'))
  await f.drive(1,'accept',answer(other),409)
  assert.equal((await f.check(0)).pool.matched,true)
  assert.equal((await f.check(2)).pool.matched,true)
  assert.equal((await f.list()).rides.length,0)
  const fresh=(await f.list(1)).rides[0]
  assert.notEqual(fresh.id,b.id)
  await f.drive(1,'accept',answer(fresh))
  await f.drive(1,'cancelDriver',{id:fresh.id})
  for(const i of [0,2])assert.equal((await f.check(i)).status,'searching')
  assert.deepEqual((await f.list(1)).rides,[])
  const last=(await f.list(2)).rides[0]
  await f.drive(2,'accept',answer(last))
  await f.rider(2,'cancel')
  const survivor=await f.check(0)
  assert.equal(survivor.status,'accepted')
  assert.equal(survivor.pool.solo,true)
  assert.equal(survivor.quoteCents,discounted)
  assert.equal((await f.list(2)).poolRide,undefined)
  await f.drive(2,'arrive',{id:survivor.id})
  await f.drive(2,'start',{id:survivor.id})
  assert.equal((await f.check(0)).status,'riding')
})

test('a new partner on the same request invalidates an older offer and cannot expose a private address',async()=>{
  const f=fixture()
  const a=await f.book(0,publicPool,{plan:{...plan,pickup:{...plan.pickup,name:'House 42, Private Street'}}})
  const found=(await f.rider(1,'findPools')).pools[0]
  assert.equal(found.plan.pickup.name,'Shared pickup')
  assert(!JSON.stringify(found).includes('Private'))
  await f.book(1)
  const [old]=(await f.list()).rides
  await f.rider(1,'cancel')
  assert.equal((await f.check(0)).pool.matched,false)
  assert.equal((await f.list()).rides.length,0)
  await f.book(2,publicPool,{plan:{...plan,riders:2}})
  const [fresh]=(await f.list()).rides
  assert.equal(old.id,a.id)
  assert.equal(fresh.id,a.id)
  assert.equal(fresh.pool.seats,3)
  assert.notEqual(old.pool.revision,fresh.pool.revision)
  await f.drive(0,'reject',answer(old),409)
  await f.drive(0,'accept',answer(old),409)
  await f.drive(0,'accept',answer(fresh))
  assert.equal((await f.check(2)).status,'accepted')
})

test('both bookings must opt into the same driver preference, with independent charges on arrival',async()=>{
  const f=fixture()
  f.hot().catalog={...defaultCatalog,categories:defaultCatalog.categories.map(c=>({...c,
    waitFreeMinutes:1,waitPerMinuteCents:500}))}
  await f.book(0,publicPool,{womenOnly:true})
  await f.book(1)
  assert.equal((await f.check(0)).pool.matched,false)
  await f.book(2,publicPool,{womenOnly:true})
  assert.equal((await f.check(0)).pool.matched,true)
  assert.equal((await f.list()).rides.length,0)
  await f.drive(0,'presence',{nearby:false,women:true})
  const [offer]=(await f.list()).rides
  await f.drive(0,'accept',answer(offer))
  await f.drive(0,'arrive',{id:offer.id})
  const quote=await f.rider(2,'cancelQuote')
  const charge=Math.round(discounted/10)
  assert.equal(quote.cancellation.chargeCents,charge)
  await f.rider(2,'cancel',{expectedChargeCents:charge,expectedWalletPaidCents:0})
  f.advance(61000)
  await f.drive(0,'start',{id:offer.id})
  const sole=await f.check(0)
  assert.equal(sole.waitingCents,500)
  assert.equal(sole.quoteCents,discounted+500)
  assert.equal((await f.check(2)).cancellation.deferredCents,charge)
  assert.equal((await f.check(1)).pool.matched,false)
})

test('acceptance rechecks the net shown for each carpool passenger independently',async()=>{
  const f=fixture()
  await f.book(0)
  await f.book(1)
  const [offer]=(await f.list()).rides
  const decision={...answer(offer),expectedNetCents:offer.earnings.netCents,expectedPartnerNetCents:offer.pool.partnerNetCents}
  await f.drive(0,'accept',{...decision,expectedPartnerNetCents:decision.expectedPartnerNetCents+1},409)
  for(const i of [0,1])assert.equal((await f.check(i)).status,'searching')
  await f.drive(0,'accept',decision)
  for(const i of [0,1])assert.equal((await f.check(i)).status,'accepted')
})
