import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {setAvailability} from '../shared/live-dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {pickupTimestamp,pickupFields} from '../shared/pakistan-time.mjs'

const token=()=>randomBytes(32).toString('hex')
const minute=60_000, day=24*60*minute
const start=pickupTimestamp('2026-12-29','21:00')
const regular={token:token(),key:token(),owner:token()}
const bus={token:token(),key:token(),owner:token()}
const shift={startsAt:start+minute,endsAt:start+4*60*minute}
const identity=({id,revision})=>({id,revision})
const call=async (dispatch,body,want=200)=>{
  const res=await dispatch(new Request('https://local.invalid/api/dispatch',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  }))
  const result=await res.json()
  assert.equal(res.status,want,JSON.stringify(result))
  assert.match(res.headers.get('cache-control'),/no-store/)
  if(want!==200)assert.ok(result.error)
  if(/Shift/.test(body.action)) {
    assert.doesNotMatch(JSON.stringify(result),/driverHash|owner|sessionHash|token|key|availability|busTrips/)
    if(want===200)for(const s of result.shifts)
      assert.deepEqual(Object.keys(s).sort(),['endsAt','id','revision','startsAt'])
  }
  return result
}
function fixture(realAccounts,legacy={}) {
  let time=start,suspended=false,failedWrites=0
  let queue={version:0,rides:[{id:token(),status:'accepted'}],office:{
    cases:[],payments:[],availability:[{driverHash:regular.owner}],busTrips:[{id:token()}],...legacy,
  }}
  const accounts=realAccounts??{async authorize(role,body){
    assert.equal(role,'driver')
    const driver=[regular,bus].find(d=>d.token===body.token && d.key===body.key)
    if(!driver)return Response.json({error:'Sign in.'},{status:401,headers:{'cache-control':'no-store'}})
    return {owner:driver.owner,driver:{busOnly:driver===bus},suspended}
  }}
  const dispatch=makeDispatch({now:()=>time,accounts,
    read:async()=>structuredClone(queue),
    write:async(rides,version,snapshot)=>{
      if(failedWrites){failedWrites--;return false}
      if(version!==queue.version)return false
      queue=structuredClone({...snapshot,rides,version:version+1})
      return true
    }})
  const send=(user,action,other={},status)=>call(dispatch,{action,key:user.key,token:user.token,...other},status)
  return {
    dispatch,snapshot:()=>structuredClone(queue),
    advance:milliseconds=>{time+=milliseconds},suspend:()=>{suspended=true},lose:n=>{failedWrites=n},
    list:(user,status)=>send(user,'driverShifts',{},status),
    save:(user,entry,status)=>send(user,'saveDriverShift',entry,status),
    remove:(user,entry,status)=>send(user,'cancelDriverShift',entry,status),
  }
}

test('real driver and bus sessions can use private shifts independently of dispatch availability',async()=>{
  const password=token()
  const accounts=makeAccounts({storage:memoryAccounts(),now:()=>start,adminEmail:'owner@example.test',
    adminPassword:await passwordRecord(password)})
  const f=fixture(accounts)
  const {key}=await call(f.dispatch,{action:'loginAdmin',email:'owner@example.test',password})
  const rideDriver=await call(f.dispatch,{action:'registerDriver',cnic:'12345-1234567-1',email:'driver@example.test',password,
    driver:{name:'Ali',plate:'KHI-002',car:'Silver sedan',vehicle:0}})
  await call(f.dispatch,{action:'adminRegisterDriver',cnic:'12345-1234567-1',key,driver:{name:'Bilal',busOnly:true},
    email:'bus@example.test',password})
  const busDriver=await call(f.dispatch,{action:'loginDriver',email:'bus@example.test',password})
  const rider=await call(f.dispatch,{action:'registerRider',email:'rider@example.test',password,name:'Faris'})
  assert.deepEqual((await f.list(rideDriver)).shifts,[])
  const [saved]=(await f.save(rideDriver,{...shift,driverHash:bus.owner})).shifts
  assert.deepEqual((await f.list(busDriver)).shifts,[])
  await f.remove(busDriver,identity(saved),409)
  await f.save(busDriver,shift)
  await f.list(rider,401)
  await f.list({key,token:rideDriver.token},401)
  await f.list({key:rideDriver.key,token:busDriver.token},401)
  const newSession=await call(f.dispatch,{action:'loginDriver',email:'driver@example.test',password})
  assert.deepEqual((await f.list(newSession)).shifts,[saved])
})

test('weekly plans keep Pakistan overnight times, apply atomically, and allow adjacent shifts',async()=>{
  const f=fixture(),original=f.snapshot()
  const blocker={startsAt:shift.startsAt+2*7*day,endsAt:shift.endsAt+2*7*day}
  const [saved]=(await f.save(regular,blocker)).shifts
  await f.save(regular,{...shift,weeks:3},409)
  assert.deepEqual((await f.list(regular)).shifts,[saved])
  await f.remove(regular,identity(saved))
  const {shifts}=await f.save(regular,{...shift,weeks:3})
  assert.equal(new Set(shifts.map(s=>s.id)).size,3)
  assert.deepEqual(shifts.map(s=>pickupFields(s.startsAt)),['2026-12-29T21:01','2027-01-05T21:01','2027-01-12T21:01'])
  assert.equal(pickupFields(shifts[0].endsAt),'2026-12-30T01:00')
  const adjacent={startsAt:shift.endsAt,endsAt:shift.endsAt+minute}
  await f.save(regular,adjacent)
  await f.save(regular,{...adjacent,startsAt:shift.endsAt-minute},409)
  await f.save(bus,shift)
  const {driverShiftPlans,...office}=f.snapshot().office
  assert.equal(driverShiftPlans.length,5)
  assert.deepEqual(office,original.office)
  assert.deepEqual(f.snapshot().rides,original.rides)
})

test('edits target one occurrence, reject stale revisions and cover active and expired plans',async()=>{
  const f=fixture()
  const [first,second]=(await f.save(regular,{...shift,weeks:2})).shifts
  const [changed,unchanged]=(await f.save(regular,{...identity(first),...shift,endsAt:shift.endsAt+minute})).shifts
  assert.equal(changed.id,first.id)
  assert.equal(changed.revision,first.revision+1)
  assert.deepEqual(unchanged,second)
  await f.save(regular,{...identity(first),...shift},409)
  await f.remove(regular,identity(first),409)
  await f.save(bus,{...identity(changed),...shift},409)
  await f.save(regular,{...identity(changed),...shift,weeks:2},400)
  await f.save(regular,{...identity(changed),startsAt:second.startsAt,endsAt:second.endsAt},409)
  f.advance(minute)
  await f.save(regular,{...identity(changed),startsAt:start+2*minute,endsAt:shift.endsAt},409)
  assert.deepEqual((await f.remove(regular,identity(changed))).shifts,[second])
  f.advance(second.endsAt-start-minute)
  assert.deepEqual((await f.list(regular)).shifts,[])
  await f.remove(regular,identity(second),409)
  assert.equal(f.snapshot().office.driverShiftPlans.length,1)
  await f.save(bus,{startsAt:second.endsAt+minute,endsAt:second.endsAt+5*minute})
  assert.equal(f.snapshot().office.driverShiftPlans.length,1)
})

test('rejects invalid shift ranges, repeat overflow, suspended accounts and invalid tokens',async()=>{
  const f=fixture()
  for(const change of [
    {startsAt:start},{startsAt:start-1},{startsAt:shift.startsAt+1},{startsAt:String(shift.startsAt)},
    {endsAt:shift.startsAt},{endsAt:shift.startsAt+day},{endsAt:shift.startsAt-minute},
    {weeks:0},{weeks:13},{weeks:1.2},{weeks:'2'},{weeks:null},
    {startsAt:start+15*day,endsAt:start+15*day+minute,weeks:12},
  ])await f.save(regular,{...shift,...change},400)
  await f.list({token:[]},401)
  await f.save({key:regular.key,token:'x'},shift,401)
  f.suspend()
  await f.save(regular,shift,403)
  await f.list(bus,403)
  assert.equal(f.snapshot().version,0)
})

test('overlapping simultaneous saves only commit one schedule and retries are bounded',async()=>{
  const f=fixture()
  f.lose(6)
  await f.save(regular,shift,409)
  assert.equal(f.snapshot().version,0)
  const submit=()=>f.dispatch(new Request('https://local.invalid/api/dispatch',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({action:'saveDriverShift',key:regular.key,token:regular.token,...shift,weeks:12}),
  }))
  const results=await Promise.all([submit(),submit()])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  assert.equal((await f.list(regular)).shifts.length,12)
  assert.equal(f.snapshot().version,1)
})


test('either writer separates legacy calendar rows and retains other drivers’ active and offline sessions',async()=>{
  const planned={...shift,id:token().slice(0,24),revision:1,driverHash:bus.owner}
  const sessions=[true,false].map(online=>({owner:token(),session:token(),online,until:start+day}))
  const f=fixture(undefined,{driverShifts:[...sessions,planned]})
  const [visible]=(await f.list(bus)).shifts
  assert.equal(visible.id,planned.id)
  assert.equal(f.snapshot().version,0)
  const copy=f.snapshot()
  const sessionHash=token()
  assert.ok(setAvailability(copy,{owner:regular.owner,sessionHash,driver:{plate:'RIDE-55',vehicle:0},
    sessions:[{hash:sessionHash,until:start+day}]},start,true))
  assert.deepEqual(copy.office.driverShiftPlans,[planned])
  assert.deepEqual(copy.office.driverShifts.slice(0,2),sessions)
  assert.equal(copy.office.driverShifts.length,3)
  f.lose(1)
  const [changed]=(await f.save(bus,{...visible,endsAt:visible.endsAt+minute})).shifts
  assert.deepEqual(f.snapshot().office.driverShifts,sessions)
  assert.deepEqual(f.snapshot().office.driverShiftPlans,[{...changed,driverHash:bus.owner}])
  assert.deepEqual((await f.list(bus)).shifts,[changed])
  assert.deepEqual((await f.list(regular)).shifts,[])
})
