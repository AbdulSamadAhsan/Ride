import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {fleetDriverId} from '../shared/driver-safety.mjs'
import {sessionId,setAvailability} from '../shared/live-dispatch.mjs'
import {updatePresence} from '../shared/matching.mjs'
import {makeRideNotifier,prepareRequest,requestDue,rideAlertState} from '../shared/ride-push.mjs'

const hex=(bytes=32)=>randomBytes(bytes).toString('hex')
const time=Date.UTC(2026,11,18,10),now=()=>time
const pickup={name:'F-7 Markaz',lat:33.7214,lon:73.0558}
const plan={pickup,dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},riders:1,vehicle:0,when:null}

function fixture() {
  const ride={id:hex(12),owner:hex(),historyOwner:hex(),createdAt:time,status:'searching',searchStartedAt:time,plan}
  const snapshot={rides:[ride],office:{payments:[],cases:[]}}
  const drivers=[]
  function online(name,lat) {
    const owner=hex(),sessionHash=hex(),driver={name,vehicle:0,plate:'TEST-'+name,car:'White Alto'}
    const account={owner,driver,driverId:fleetDriverId(owner),sessionHash,sessions:[sessionHash],
      subscription:{keys:{auth:hex()}},muted:false}
    drivers.push(account)
    assert.ok(setAvailability(snapshot,{...account,sessions:[{hash:sessionHash,until:time+3600000}]},time,true))
    assert.ok(updatePresence(snapshot.office,owner,driver,
      {nearby:true,riderMap:true,women:false,lat,lon:pickup.lon},time,sessionId(sessionHash)))
    return account
  }
  const first=online('Ali',33.721),second=online('Sara',33.705)
  snapshot.rides.push({id:hex(12),driverHash:first.owner,driver:first.driver,status:'completed',plan,
    fare:{totalCents:15000,method:'cash',paidAt:time-1000},earnings:{netCents:9000}})
  const accounts={authorize:async()=>({}),offerDrivers:async()=>drivers,dispatchDrivers:async()=>drivers,
    rideRecipients:async()=>drivers}
  const delivered=[],tasks=[]
  const deps={accounts,now,read:async()=>snapshot,write:async()=>true,background:t=>tasks.push(t),
    push:{async send(subscription,payload){delivered.push({subscription,payload})}}}
  const dispatch=makeDispatch(deps)
  const notify=makeRideNotifier(deps)
  async function post(action,fields={},status=200) {
    const response=await dispatch(new Request('https://test.example/api/dispatch',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({action,...fields})}))
    const result=await response.json()
    assert.equal(response.status,status,action+' '+(result.error??''))
    return result
  }
  const pause=()=>post('saveDuesLimit',{limitCents:5000,revision:0})
  const map=async()=> (await post('nearbyDrivers',{token:hex(),pickup,riders:1})).drivers
  async function ring() {
    await notify(snapshot,[prepareRequest(snapshot,ride,time)])
    await Promise.all(tasks.splice(0))
    return delivered.splice(0)
  }
  const available=async({payload})=>(await rideAlertState({id:ride.id,...payload},accounts,deps.read,now)).available
  return {ride,snapshot,first,second,post,pause,map,ring,available}
}

test('a dues pause hides the map marker and hands off nearby priority without waiting for expiry',async()=>{
  const {ride,snapshot,first,second,pause,map,ring,available,post}=fixture()
  ride.priority='nearby'
  const original=await map()
  assert.equal(original.length,2)
  const [notice]=await ring()
  assert.equal(notice.subscription,first.subscription)
  assert.equal(await available(notice),true)
  assert.equal(requestDue(snapshot,ride,time),false)
  await pause()
  assert.deepEqual(await map(),original.slice(0,1))
  assert.equal(await available(notice),false)
  assert.equal(requestDue(snapshot,ride,time),true)
  assert.deepEqual((await ring()).map(d=>d.subscription),[second.subscription])
  assert.equal(snapshot.office.driverShifts.every(d=>d.online),true)
  assert.equal(snapshot.office.available.length,2)
  await post('saveDuesLimit',{limitCents:null,revision:1})
  assert.deepEqual(await map(),original)
})

test('paused drivers cannot receive ordinary request pushes, even with a fresh online session',async()=>{
  const {pause,ring,second,available}=fixture()
  await pause()
  const sent=await ring()
  assert.deepEqual(sent.map(d=>d.subscription),[second.subscription])
  assert.equal(await available(sent[0]),true)
})

test('a paused replacement cannot displace the assigned driver through a stale or fresh admin decision',async()=>{
  for(const status of ['accepted','arrived']) {
    const {ride,first,second,post,pause}=fixture()
    Object.assign(ride,{status,driverHash:second.owner,driver:second.driver,acceptedAt:time-10000,
      expiresAt:time+3600000,...(status==='arrived'&&{arrivedAt:time-1000})})
    const view=async()=> (await post('adminLiveRides')).rides[0]
    const before=await view()
    assert.deepEqual(before.eligible,[first.driverId])
    const assign=(mode,version,expected)=>post('adminAssignDriver',{id:ride.id,driverId:first.driverId,
      expectedPlate:first.driver.plate,expectedVersion:version,mode},expected)
    await assign('offer',before.version,200)
    assert.equal(ride.manualOffer.owner,first.owner)
    await pause()
    assert.equal(ride.manualOffer,undefined)
    const after=await view()
    assert.deepEqual(after.eligible,[])
    assert.notEqual(after.version,before.version)
    await assign('direct',before.version,409)
    for(const mode of ['direct','offer'])await assign(mode,after.version,409)
    assert.equal(ride.driverHash,second.owner)
    assert.equal(ride.status,status)
    assert.equal(ride.deferredAlert,undefined)
  }
})
