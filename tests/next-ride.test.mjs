import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {nextEligible} from '../shared/next-ride.mjs'

const id=()=>randomBytes(32).toString('hex')
const plan={
  pickup:{name:'Main market',lat:31.523,lon:74.339,address:'Private apartment'},
  dropoff:{name:'Library',lat:31.598,lon:74.318},when:null,riders:1,vehicle:0,
}
const car={name:'Arif',plate:'TEST-A',vehicle:0,car:'White Alto'}
const auth={key:id(),token:id()}
const alternate={key:id(),token:id()}
const privateNote='Look for gate ten'
function fixture() {
  let clock=Date.UTC(2026,11,17,12),suspended=false
  let queue={rides:[],archives:[],office:{cases:[],payments:[]},version:1}
  const first=id(),next=id(),driverId=id(),secondId=id()
  const accounts={
    authorize:async(role,body)=>{
      if(role==='admin' && body.key==='admin')return {}
      if(role!=='driver')return
      if(body.key===auth.key && body.token===auth.token)return {owner:driverId,driver:car,suspended}
      if(body.key===alternate.key && body.token===alternate.token)
        return {owner:secondId,driver:{...car,name:'Bilal',plate:'TEST-B'}}
    },
    activeDriver:async owner=>owner===driverId && !suspended ? car:undefined,
  }
  const dispatch=makeDispatch({accounts,now:()=>clock,
    read:async()=>structuredClone(queue),
    write:async(rides,version,snapshot)=>{
      if(version!==queue.version)return false
      queue=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
  })
  async function send(body,expected=200) {
    const response=await dispatch(new Request('https://test.invalid/api/dispatch',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
    const raw=await response.text()
    assert.doesNotMatch(raw,/"(?:owner|driverHash|nextRide|previousTripId|historyOwner|afterId|offerDeadlines|sessionHash|previousDrivers)"\s*:/)
    const data=JSON.parse(raw)
    assert.ok([expected].flat().includes(response.status),body.action+' '+response.status+' '+data.error)
    return data
  }
  const ride=(action,fields={},status)=>send({token:next,action,...fields},status)
  const drive=(action,fields={},status)=>send({action,...auth,...fields},status)
  const other=(action,fields={},status)=>send({action,...alternate,...fields},status)
  const book=async(token,fields={})=>(await send({action:'create',token,plan,...fields})).ride.id
  async function start(options) {
    const currentId=await book(first,options)
    await drive('accept',{id:currentId})
    await drive('arrive',{id:currentId})
    await drive('start',{id:currentId})
    const id=await book(next,{requirePin:true,pickupNote:privateNote})
    return {currentId,id}
  }
  const list=currentId=>drive('list',{previousId:currentId,includeNext:true})
  const accept=(fields,status)=>drive('acceptNext',{expectedPlate:car.plate,offerRound:0,matchRound:0,...fields},status)
  async function reserve() {
    const pair=await start()
    await list(pair.currentId)
    await accept(pair)
    return pair
  }
  async function finish(currentId) {
    const {otp}=await send({token:first,action:'endOtp',id:currentId})
    return drive('finish',{id:currentId,otp})
  }
  const block=()=>{queue.office.driverBlocks=[{owner:queue.rides[1].owner,driverHash:driverId}]}
  return {next,send,book,ride,drive,other,start,list,accept,reserve,finish,block,
    advance:n=>clock+=n,now:()=>clock,suspend:()=>{suspended=true}}
}

test('next pickup stays private, free to cancel and exclusive until the current ride finishes',async()=>{
  const f=fixture()
  const pair=await f.start()
  const {currentId,id}=pair
  assert.deepEqual((await f.drive('list')).rides,[])
  await f.accept(pair,409)
  const {rides:[preview]}=await f.list(currentId)
  assert.equal(preview.id,id)
  assert.ok(preview.earnings.netCents>0)
  assert.equal(preview.acceptBy,f.now()+30000)
  await f.accept({...pair,expectedPlate:'wrong'},409)
  await f.accept({...pair,expectedNetCents:preview.earnings.netCents-1},409)
  await f.accept({...pair,currentId:id},409)
  await f.accept({...pair,expectedNetCents:preview.earnings.netCents})
  await f.accept(pair)
  const {queuedRide,ride,rides}=await f.list(currentId)
  assert.equal(ride.id,currentId)
  assert.equal(queuedRide.id,id)
  assert.equal(queuedRide.plan.pickup.address,'')
  assert.equal(queuedRide.pickupNote,undefined)
  assert.equal(queuedRide.startPin,undefined)
  assert.deepEqual(queuedRide.earnings,preview.earnings)
  assert.deepEqual(rides,[])
  assert.deepEqual((await f.other('list')).rides,[])
  await f.other('accept',{id},409)
  await f.other('releaseNext',pair,409)
  await f.drive('arrive',{id},403)
  await f.drive('start',{id},403)
  f.advance(5*60000)
  const waiting=(await f.ride('status')).ride
  assert.equal(waiting.status,'searching')
  assert.deepEqual(waiting.queuedDriver,car)
  assert.equal(waiting.startPin,undefined)
  assert.equal(waiting.feeStartsAt,undefined)
  assert.equal((await f.ride('cancelQuote')).cancellation.chargeCents,0)
  await f.drive('finish',{id:currentId,otp:'000000'},409)
  assert.equal((await f.list(currentId)).queuedRide.id,id)
  const result=await f.finish(currentId)
  assert.equal(result.ride.status,'completed')
  const promoted=await f.list(currentId)
  assert.equal(promoted.completedRide.id,currentId)
  assert.equal(promoted.queuedRide,undefined)
  assert.equal(promoted.ride.id,id)
  assert.equal(promoted.ride.status,'accepted')
  assert.equal(promoted.ride.pickupNote,privateNote)
  assert.deepEqual(promoted.ride.earnings,preview.earnings)
  const active=(await f.ride('status')).ride
  assert.equal(active.queuedDriver,undefined)
  assert.equal(active.acceptedAt,f.now())
  assert.equal(active.feeStartsAt,f.now()+120000)
  assert.equal(active.quoteCents,waiting.quoteCents)
  assert.match(active.startPin,/^\d{4}$/)
  await f.drive('collect',{id:currentId,method:'cash'})
  await f.drive('arrive',{id})
  await f.drive('start',{id,pin:active.startPin})
})

test('a driver may release a reservation and only other drivers receive that next search',async()=>{
  const f=fixture()
  const pair=await f.reserve()
  await f.drive('releaseNext',pair)
  assert.deepEqual((await f.list(pair.currentId)).rides,[])
  assert.equal((await f.ride('status')).ride.queuedDriver,undefined)
  assert.equal((await f.other('list')).rides[0].id,pair.id)
  await f.other('accept',{id:pair.id})
  await f.finish(pair.currentId)
  assert.equal((await f.ride('status')).ride.driver.name,'Bilal')
  assert.equal((await f.drive('list')).ride,undefined)
})

test('a free rider cancellation frees the queue slot and cannot be promoted by an admin finish',async()=>{
  const f=fixture()
  const pair=await f.reserve()
  const cancelled=await f.ride('cancel')
  assert.equal(cancelled.ride.cancellation.chargeCents,0)
  assert.equal((await f.list(pair.currentId)).queuedRide,undefined)
  const next=await f.book(id())
  await f.list(pair.currentId)
  await f.accept({...pair,id:next})
  const admin={key:'admin',id:pair.currentId}
  const {otp}=await f.send({action:'adminEndOtp',...admin})
  await f.send({action:'adminFinish',...admin,otp})
  assert.equal((await f.ride('status')).ride.status,'cancelled')
  assert.equal((await f.drive('list')).ride.id,next)
})

test('stale offers cannot be queued and competing tabs reserve at most one next pickup',async()=>{
  const f=fixture()
  const pair=await f.start()
  const second=await f.book(id())
  await f.list(pair.currentId)
  f.advance(30000)
  await f.accept(pair,409)
  const fresh=await f.list(pair.currentId)
  assert.equal(fresh.rides.length,2)
  assert.equal(fresh.rides[0].offerRound,1)
  const decisions=await Promise.all([pair.id,second].map(id=>f.accept({...pair,id,offerRound:1},[200,409])))
  assert.equal(decisions.filter(r=>r.ok).length,1)
  const chosen=(await f.list(pair.currentId)).queuedRide
  assert.ok([pair.id,second].includes(chosen.id))
  assert.equal((await f.other('list')).rides.length,1)
  await f.finish(pair.currentId)
  assert.equal((await f.drive('list')).ride.id,chosen.id)
})

test('suspension, a new block and a stale active ride restore the next search to other drivers',async()=>{
  for(const change of ['suspend','block','expire']) {
    const f=fixture()
    const {currentId,id}=await f.reserve()
    if(change==='expire')f.advance(10*3600000)
    else {
      f[change]()
      await f.finish(currentId)
    }
    assert.equal((await f.ride('status')).ride.queuedDriver,undefined)
    assert.equal((await f.other('list')).rides[0].id,id)
    await f.other('accept',{id})
  }
})

test('queueing requires a current in-progress ride and an ordinary unreserved request',()=>{
  const current={id:'a',expiresAt:500,status:'riding'}
  const ride={id:'b',status:'searching',searchStartedAt:0}
  assert.ok(nextEligible(current,ride,10))
  for(const extra of [{status:'arrived'},{pool:{}},{expiresAt:10}])
    assert.equal(nextEligible({...current,...extra},ride,10),false)
  for(const extra of [{service:{type:'rental'}},{service:{type:'parcel'}},{pool:{}},
    {fare:{bidPercent:90}},{manualOffer:{expiresAt:30}},{nextRide:{until:40}}])
    assert.equal(nextEligible(current,{...ride,...extra},10),false)
})

test('a driver can still reserve and activate a next pickup after ten hours on a rental',async()=>{
  const f=fixture()
  const pair=await f.start({service:{type:'rental',hours:9}})
  f.advance(10*3_600_000+1)
  const list=await f.list(pair.currentId)
  assert.equal(list.ride.status,'riding')
  assert.equal(list.rides[0].id,pair.id)
  await f.accept(pair)
  assert.ok((await f.ride('status')).ride.queuedDriver)
  await f.finish(pair.currentId)
  assert.equal((await f.ride('status')).ride.status,'accepted')
})
