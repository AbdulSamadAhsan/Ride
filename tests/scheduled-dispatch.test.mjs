import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {makeDispatch,makeDispatchWorker} from '../api/dispatch.mjs'
import {makeEnqueue,nextDispatchAt} from '../shared/dispatch-wake.mjs'
import {calculateFare} from '../shared/fare.mjs'
import {setAvailability} from '../shared/live-dispatch.mjs'

const id=()=>randomBytes(32).toString('hex')
const minute=60000,day=1440*minute
const start=Date.UTC(2026,11,18,10)
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:start+60*minute,riders:1,vehicle:0,
}
const total=calculateFare(plan).totalCents
const due=plan.when-15*minute

// A driver has opted in and gone online. No browser polls the app during
// dispatch. Independent workers share only storage and a fake push service.
function fixture() {
  let time=start,queue={version:0,rides:[],archives:[],office:{payments:[],cases:[]}}
  const now=()=>time
  const archive=[],deliveries=[],tasks=[],scheduled=[]
  const token=id(),riderId=id(),riderKey=id(),profile=id(),owner=id()
  const driver={token:id(),key:id()},sessionHash=id()
  const identity={owner:driver.token,driver:{name:'Ali',plate:'TEST-8',car:'White Alto',vehicle:0},
    sessionHash,sessions:[{hash:sessionHash,until:start+32*day}]}
  assert.equal(setAvailability(queue,identity,start,true),true)
  const subscription={endpoint:'https://example.invalid/test',keys:{auth:id()}}
  const accounts={
    async authorize(role,body) {
      if(role==='rider' && body.token===riderId && body.key===riderKey)return {profile,owner,name:'Sara'}
      if(role==='driver' && body.token===driver.token && body.key===driver.key)return identity
      return Response.json({error:'Sign in.'},{status:401})
    },
    repeatAccessFor:async profiles=>async key=>key===profile && profiles.includes(key),
    rideRecipients:async()=>[{...identity,subscription,muted:false}],
  }
  const deps={
    accounts,now,enqueue:async at=>{scheduled.push(at)},background:task=>tasks.push(task),
    read:async(writing,{action}={})=>structuredClone(action==='riderHistory'
      ? {...queue,rides:[...archive,...queue.rides]} : queue),
    async write(rides,version,snapshot) {
      if(queue.version!==version)return false
      queue=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
    push:{async send(target,payload) {
      const committed=queue.rides.some(r=>r.id===payload.rideId && r.status==='searching' && !r.deferredAlert)
      deliveries.push({target,payload,committed})
      return 'sent'
    }},
  }
  async function flush() {
    while(tasks.length)await Promise.all(tasks.splice(0))
  }
  async function send(body) {
    const response=await makeDispatch(deps)(new Request('https://roam.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const data=await response.json()
    assert.equal(response.status,200,body.action+' '+(data.error??''))
    await flush()
    return data
  }
  const rider=(action,fields={})=>send({action,token,riderId,riderKey,...fields})
  const book=(fields={})=>rider('create',{plan,autoDispatch:true,historyToken:riderId,expectedTotalCents:total,...fields})
  const drive=(action,fields={})=>send({action,...driver,...fields})
  async function wake() {
    await makeDispatchWorker(deps)()
    await flush()
  }
  function archiveAndCredit(amountCents) {
    archive.push(...queue.rides.splice(0))
    queue.archives=[{path:'test-archive'}]
    queue.office.topUps=[{profile,status:'confirmed',amountCents}]
    queue.version++
  }
  return {book,rider,drive,wake,archiveAndCredit,archive,deliveries,scheduled,subscription,deps,
    now,at:t=>time=t,view:()=>queue}
}

test('closed browsers get one scheduled request when pickup opens, without starting the driver timer',async()=>{
  const f=fixture()
  const {ride}=await f.book()
  assert.deepEqual(f.scheduled,[due])
  f.at(due-1)
  await f.wake()
  assert.equal(f.deliveries.length,0)
  assert.equal(f.view().rides[0].deferredAlert.at,due)
  assert.ok(f.scheduled.includes(due))
  f.at(due)
  await Promise.all([f.wake(),f.wake()])
  await f.wake()
  assert.equal(f.deliveries.length,1)
  const [{target,payload,committed}]=f.deliveries
  assert.equal(committed,true)
  assert.deepEqual(target,f.subscription)
  assert.equal(payload.type,'roam-ride')
  assert.equal(payload.kind,'request')
  assert.equal(payload.rideId,ride.id)
  assert.equal(f.view().rides[0].offerDeadlines,undefined)
  f.at(due+97000)
  const [offer]=(await f.drive('list')).rides
  assert.equal(offer.id,ride.id)
  assert.equal(offer.acceptBy,f.now()+30000)
  assert.equal(offer.offerRound,0)
})

test('a queued wake does not ring or reopen an already cancelled or accepted booking',async()=>{
  for(const status of ['cancelled','accepted']) {
    const f=fixture()
    const {ride}=await f.book()
    if(status==='cancelled')await f.rider('cancel')
    f.at(due)
    if(status==='accepted')await f.drive('accept',{id:ride.id})
    const before=structuredClone(f.view().rides)
    await f.wake()
    assert.equal(f.deliveries.length,0)
    assert.equal(f.view().rides[0].status,status)
    assert.deepEqual(f.view().rides,before)
  }
})

test('a daily pickup activates once in the background, preserving archived fees and reserving wallet credit once',async()=>{
  const f=fixture()
  const {ride}=await f.book({repeat:{frequency:'daily',count:3,expectedCents:total},pickupNote:'By the gate'})
  f.at(due)
  await f.drive('accept',{id:ride.id})
  f.at(due+2*minute+1)
  const {cancellation}=await f.rider('cancelQuote')
  assert.ok(cancellation.chargeCents>0)
  await f.rider('cancel',{expectedChargeCents:cancellation.chargeCents,expectedWalletPaidCents:0})
  f.archiveAndCredit(1000)
  const before=structuredClone(f.archive)
  f.at(due+day-1)
  await f.wake()
  assert.equal(f.view().rides.length,0)
  assert.equal(f.deliveries.length,0)
  f.at(due+day)
  await Promise.all([f.wake(),f.wake()])
  await f.wake()
  assert.equal(f.view().rides.length,1)
  const [next]=f.view().rides
  assert.equal(next.repeat.number,2)
  assert.equal(next.plan.when,plan.when+day)
  assert.equal(next.pickupNote,'By the gate')
  assert.equal(next.fare.priorFeeCents,cancellation.chargeCents)
  assert.equal(next.fare.totalCents,total+cancellation.chargeCents)
  assert.equal(next.walletReservedCents,1000)
  assert.deepEqual(f.archive,before)
  assert.deepEqual(f.view().office.repeatBookings[0].dates,[plan.when+2*day])
  assert.deepEqual(f.deliveries.map(d=>d.payload.rideId),[next.id])
  assert.ok(f.scheduled.includes(due+2*day))
})

test('a storage outage rejects the wake so it can be retried',async()=>{
  const f=fixture()
  const wake=makeDispatchWorker({...f.deps,read:async()=>{throw new Error('Store unavailable')}})
  await assert.rejects(wake(),/Store unavailable/)
  assert.equal(f.deliveries.length,0)
})

test('abandoned boarding releases the ticket and credits the wallet exactly once even with no push service',async()=>{
  const f=fixture(),office=f.view().office,profile=id(),ticketId=id()
  const ticket={profile,id:ticketId,status:'booked',walletPaidCents:9321}
  office.topUps=[{id:id(),profile,method:'bus',ticketId,amountCents:-9321,status:'confirmed'}]
  office.busTrips=[{revision:2,departsAt:start,stops:[{minutes:0},{minutes:30}],tickets:[ticket],status:'boarding',stopIndex:0}]
  const wake=makeDispatchWorker({...f.deps,push:undefined})
  f.at(start+150*minute)
  await wake()
  assert.equal(f.scheduled.at(-1),f.now()+1)
  assert.equal(f.view().office.topUps.length,1)
  f.at(f.now()+1)
  await Promise.all([wake(),wake()])
  await wake()
  const {busTrips,topUps}=f.view().office
  assert.equal(busTrips[0].status,'cancelled')
  assert.equal(busTrips[0].tickets[0].status,'cancelled')
  assert.deepEqual(topUps.map(t=>t.amountCents),[9321,-9321])
  assert.equal(nextDispatchAt(f.view(),f.now(),false),undefined)
})

test('timer sends only a version, coalesces an identical wake and safely relays distant weekly pickups',async()=>{
  const calls=[]
  const schedule=makeEnqueue({send:async(...args)=>calls.push(args)},()=>start)
  await schedule(start+28*day)
  await schedule(start+28*day)
  await schedule(due+1)
  assert.equal(calls.length,2)
  const [topic,payload,options]=calls[0]
  assert.equal(topic,'roam-dispatch')
  assert.deepEqual(payload,{version:1})
  assert.ok(options.delaySeconds>=5*day/1000 && options.delaySeconds<options.retentionSeconds)
  assert.equal(calls[1][2].delaySeconds,(due-start)/1000+1)
  assert.notEqual(options.idempotencyKey,calls[1][2].idempotencyKey)
})

test('a failed timer send does not roll back a booking and the catalog can restore the wake',async t=>{
  const f=fixture()
  t.mock.method(console,'warn',()=>{})
  const schedule=f.deps.enqueue
  f.deps.enqueue=async()=>{throw new Error('queue unavailable')}
  const {ride}=await f.book()
  assert.equal(f.view().rides[0].id,ride.id)
  assert.equal(console.warn.mock.callCount(),1)
  f.deps.enqueue=schedule
  await f.rider('catalog')
  assert.deepEqual(f.scheduled,[due])
  f.at(due)
  await f.wake()
  assert.equal(f.deliveries.length,1)
})

test('an unavailable rider never gets a duplicate trip and an admin block pauses timers',async()=>{
  const f=fixture()
  await f.book({repeat:{frequency:'weekly',count:3,expectedCents:total}})
  f.at(due)
  await f.wake()
  assert.equal(f.scheduled.at(-1),due+7*day)
  f.at(due+7*day)
  await f.wake()
  assert.equal(f.view().rides.length,1)
  assert.equal(f.scheduled.at(-1),f.now()+minute)
  const {office}=f.view()
  office.guestBlocks=[{profile:office.repeatBookings[0].profile}]
  assert.equal(nextDispatchAt(f.view(),f.now(),true),undefined)
})

test('a queue callback cannot send alerts when the conditional write fails',async()=>{
  const f=fixture()
  await f.book()
  f.at(due)
  await assert.rejects(makeDispatchWorker({...f.deps,write:async()=>false})(),/changed during scheduled/)
  assert.equal(f.deliveries.length,0)
  assert.equal(f.view().rides[0].deferredAlert.at,due)
})

test('transient queue errors retry the same timer and overdue series share a retry minute',async()=>{
  const keys=[]
  const schedule=makeEnqueue({send:async(topic,message,{idempotencyKey})=>{
    keys.push(idempotencyKey)
    if(keys.length===1)throw new Error('Connection reset')
  }},()=>start)
  await schedule(due)
  await schedule(due)
  assert.equal(keys.length,2)
  assert.equal(keys[0],keys[1])
  const snapshot={rides:[],office:{repeatBookings:[{dates:[plan.when]}]}}
  assert.equal(nextDispatchAt(snapshot,due-1,true),due)
  assert.equal(nextDispatchAt(snapshot,due+100,true),due+minute)
  assert.equal(nextDispatchAt(snapshot,due+17000,true),due+minute)
  assert.equal(nextDispatchAt(snapshot,due+17000,true,1000),due+18000)
})
