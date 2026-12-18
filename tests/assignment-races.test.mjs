import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {test} from 'node:test'
import {setImmediate as flush} from 'node:timers/promises'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'

const secret=()=>randomBytes(32).toString('hex')
const now=()=>Date.UTC(2026,11,18,10)
const driver={name:'Ali',plate:'KHI-111',car:'Silver Alto',vehicle:0}
const extra={plate:'KHI-222',car:'Red Honda City',vehicle:1}
const plan={
  pickup:{name:'Park',lat:31.77,lon:74.41},
  dropoff:{name:'Library',lat:31.8,lon:74.4},
  when:null,riders:1,vehicle:driver.vehicle,
}
const auth=({key,token})=>({key,token})

async function post(dispatch,body,expected=200) {
  const response=await dispatch(new Request('https://roam.invalid/api/dispatch',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  }))
  const data=await response.json()
  assert.ok([expected].flat().includes(response.status),body.action+' '+response.status+' '+(data.error??''))
  return {...data,http:response.status}
}

// Hash the credentials once. Each scenario gets a separate copy of the two
// valid driver sessions, admin session and independently versioned stores.
async function register() {
  const password=secret()
  const settings={adminEmail:'office@example.test',adminPassword:await passwordRecord(password)}
  const storage=memoryAccounts()
  const accounts=makeAccounts({storage,now,...settings})
  const dispatch=makeDispatch({accounts,now,read:async()=>({rides:[]})})
  const {key}=await post(dispatch,{action:'loginAdmin',email:settings.adminEmail,password})
  const login={email:'ali@example.test',password}
  const first=auth(await post(dispatch,{action:'registerDriver',cnic:'12345-1234567-1',driver,...login}))
  const second=auth(await post(dispatch,{action:'loginDriver',...login}))
  const {accounts:[{id}]}=await post(dispatch,{action:'adminAccounts',key})
  return {settings,key,id,first,second,records:(await storage.read()).data}
}
const seed=register()

async function fixture() {
  const {settings,key,id,first,second,records}=await seed
  const storage=memoryAccounts()
  await storage.write(records,0)
  // Yield both stores' writes so concurrent operations can read the same
  // initial state. No wall-clock delays and no shared state between tests.
  const save=storage.write
  storage.write=async(...args)=>{await flush();return save(...args)}
  let queue={version:0,rides:[],archives:[]},beforeAssignment
  const dispatch=makeDispatch({
    accounts:makeAccounts({storage,now,...settings}),now,
    read:async()=>structuredClone(queue),
    write:async(rides,version,snapshot)=>{
      if(beforeAssignment && rides.some(r=>r.status==='accepted')) {
        const change=beforeAssignment
        beforeAssignment=undefined
        await change()
      }
      await flush()
      if(version!==queue.version)return false
      queue=structuredClone({...snapshot,version:version+1,rides})
      return true
    },
  })
  const admin=(action,fields={},expected)=>post(dispatch,{action,key,...fields},expected)
  const drive=(action,fields={},expected)=>post(dispatch,{action,...first,...fields},expected)
  const edit=(action,fields,expected)=>post(dispatch,{action,...second,expectedPlate:driver.plate,...fields},expected)
  const token=secret()
  const status=async()=>(await post(dispatch,{action:'status',token})).ride
  const book=()=>post(dispatch,{action:'create',token,plan})
  async function offers(mode) {
    const ride=await status()
    const {rides:[offer]}=await drive('list',{sessionAvailability:true,expectedPlate:driver.plate})
    assert.equal(offer.id,ride.id)
    const {rides:[live]}=await admin('adminLiveRides')
    assert.ok(live.eligible.includes(id))
    const fields={id:ride.id,expectedPlate:driver.plate}
    return mode==='direct'
      ? expected=>admin('adminAssignDriver',{...fields,mode,driverId:id,expectedVersion:live.version},expected)
      : expected=>drive('accept',{...fields,offerRound:offer.offerRound},expected)
  }
  return {book,offers,status,admin,drive,edit,id,intercept:fn=>{beforeAssignment=fn}}
}

for(const mode of ['accept','direct']) {
  for(const action of ['switchVehicle','updateDriver']) {
    test(mode+' and '+action+' from another session cannot both succeed',async()=>{
      const f=await fixture()
      const switching=action==='switchVehicle'
      // A profile edit may change categories while keeping the same plate.
      const edited={...driver,...extra,plate:switching?extra.plate:driver.plate}
      if(switching)await f.edit('addVehicle',{driver:extra})
      await f.book()
      const assign=await f.offers(mode)
      const [result,changed]=await Promise.all([
        assign([200,409]),
        f.edit(action,switching?{plate:extra.plate}:{driver:edited},[200,409]),
      ])
      const {driver:active}=await f.drive('driverVehicles')
      const ride=await f.status()
      assert.equal(ride.status,result.http===200?'accepted':'searching')
      assert.deepEqual(active,changed.http===200?edited:driver)
      if(result.http===200)assert.deepEqual(ride.driver,active)
      assert.deepEqual([result.http,changed.http].sort(),[200,409])
    })
  }

  test(mode+' rechecks eligibility after a suspension commits during assignment',async()=>{
    const f=await fixture()
    await f.book()
    const assign=await f.offers(mode)
    const account={accountId:f.id,role:'driver'}
    f.intercept(()=>f.admin('setSuspension',{...account,suspended:true,reason:'Fleet review'}))
    const result=await assign([200,403,409])
    const {accounts:[user]}=await f.admin('adminAccounts')
    assert.equal(user.suspended,true)
    assert.equal((await f.status()).status,'searching')
    assert.notEqual(result.http,200)
    // A failed attempt must not strand the booking or leave a stale lock.
    await f.admin('setSuspension',{...account,suspended:false})
    const retry=await f.offers(mode)
    await retry()
    assert.deepEqual((await f.status()).driver,driver)
  })
}

test('bus registration and garage addition cannot concurrently claim the same normalized plate',async()=>{
  const f=await fixture()
  const bus={id:secret().slice(0,24),revision:0,capacity:25,plate:'KHI-610'}
  const car={...extra,plate:'KHI 610'}
  const [registered,added]=await Promise.all([
    f.admin('saveBus',{bus},[200,409]),
    f.edit('addVehicle',{driver:car},[200,409]),
  ])
  const {buses}=await f.admin('adminBusTrips')
  const {vehicles}=await f.drive('driverVehicles')
  assert.equal(buses.some(b=>b.plate===bus.plate),registered.http===200)
  assert.equal(vehicles.some(v=>v.plate===car.plate),added.http===200)
  assert.deepEqual([registered.http,added.http].sort(),[200,409])
})

test('independent bus and active vehicle edits can both progress across the two stores',async()=>{
  const f=await fixture()
  const bus={id:secret().slice(0,24),revision:0,capacity:25,plate:'KHI-610'}
  const changed={...driver,plate:'KHI 300'}
  const [registered,edited]=await Promise.all([
    f.admin('saveBus',{bus},[200,409]),
    f.edit('updateDriver',{driver:changed},[200,409]),
  ])
  assert.deepEqual([registered.http,edited.http],[200,200])
  assert.deepEqual((await f.drive('driverVehicles')).driver,changed)
  assert.ok((await f.admin('adminBusTrips')).buses.some(entry=>entry.plate===bus.plate))
})

test('interrupted reservations release only their own claims and retain unrelated updates',async()=>{
  const {protectDriver,protectBusPlate,changingDriver,claimingPlate}=await import('../shared/fleet-guard.mjs')
  const store=memoryAccounts()
  const queue={rides:[],version:0,office:{payments:[],cases:[]}}
  const save=async(rides,version,snapshot)=>{
    if(version!==queue.version)return false
    Object.assign(queue,structuredClone(snapshot),{version:version+1})
    return true
  }
  const reserve=protectDriver(async()=>structuredClone(queue),save,now)
  const one=secret(),two=secret()
  await assert.rejects(reserve(one,false,async()=>{
    assert.ok(changingDriver(queue,one,now()))
    await reserve(two,false,async()=>{
      assert.ok(changingDriver(queue,one,now()))
      assert.ok(changingDriver(queue,two,now()))
      queue.office.payments.push({amountCents:3400})
      queue.version++
      return true
    })
    assert.equal(changingDriver(queue,two,now()),false)
    throw new Error('Lost response')
  }),/Lost response/)
  assert.deepEqual(queue.office,{payments:[{amountCents:3400}],cases:[]})
  const bus=protectBusPlate(store,now)
  await assert.rejects(bus('KHI 111',async()=>{
    assert.ok(claimingPlate((await store.read()).data,'KHI-111',now()))
    throw new Error('Lost response')
  }),/Lost response/)
  assert.equal((await store.read()).data.fleetReservations,undefined)
})
