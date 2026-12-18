import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'

const token=()=>randomBytes(32).toString('hex')
const minute=60000
const gps={lat:24.8662,lon:67.0327,accuracy:22}
const stops=[{name:'Saddar',minutes:0,lat:24.87,lon:67.03},{name:'Museum',minutes:10},{name:'Campus',minutes:20}]
const start=Date.UTC(2026,11,18,3)

async function post(handler,body,expected=200) {
  const response=await handler(new Request('https://local.invalid/api',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  }))
  const data=await response.json()
  assert.equal(response.status,expected,body.action+' · '+response.status+' '+(data.error??''))
  assert.match(response.headers.get('cache-control'),/no-store/)
  return data
}

// Exercise the actual dashboard proxy, dispatch and account checks against
// a private in-memory ledger. GPS and consent belong to one driver session.
async function fixture() {
  let clock=start,snapshot={rides:[],archives:[],version:0}
  const now=()=>clock
  const email='owner@example.test',password=token()
  const accounts=makeAccounts({storage:memoryAccounts(),now,adminEmail:email,adminPassword:await passwordRecord(password)})
  const dispatch=makeDispatch({accounts,now,read:async()=>structuredClone(snapshot),
    write:async(rides,version,state)=>{
      if(snapshot.version!==version)return false
      snapshot=structuredClone({...state,rides,version:version+1})
      return true
    },
  })
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  const {key}=await post(gateway,{action:'loginAdmin',email,password})
  const admin=(action,fields={},expected)=>post(gateway,{action,key,...fields},expected)
  const driver=await post(dispatch,{action:'registerDriver',cnic:'12345-1234567-1',email:'driver@example.test',password:token(),
    driver:{name:'Amir',vehicle:0,plate:'TEST-100',car:'Silver sedan'}})
  const drive=(action,fields={})=>post(dispatch,{action,key:driver.key,token:driver.token,...fields})
  const driverId=(await admin('adminBusTrips')).drivers[0].id
  async function schedule(fields={}) {
    const trip={id:token().slice(0,24),revision:0,name:'University Express',city:'Karachi',plate:'BUS-101',driverId,
      capacity:8,fareCents:5000,departsAt:start+20*minute,status:'scheduled',stops,...fields}
    const saved=(await admin('saveBusTrip',{trip})).trips.find(t=>t.id===trip.id)
    return {id:trip.id,revision:saved.revision}
  }
  const live=async()=>(await admin('adminLiveBuses')).trips
  const share=(trip,fields={})=>drive('busLocation',{...trip,...gps,version:0,shareWithFleet:true,...fields})
  return {dispatch,admin,drive,driverKey:driver.key,password,schedule,live,share,now,advance:ms=>{clock+=ms}}
}

test('the live fleet map is owner-only and excludes manifests, secrets and legacy rider-only GPS',async()=>{
  const f=await fixture()
  const trip=await f.schedule()
  const staff={email:'finance@example.test',password:token()}
  await f.admin('createStaff',{role:'finance',name:'Finance',email:staff.email,newPassword:staff.password,password:f.password})
  const staffSession=await post(f.dispatch,{action:'loginAdmin',...staff})
  await f.admin('adminLiveBuses',{key:staffSession.key},401)
  await post(f.dispatch,{action:'adminLiveBuses',key:f.driverKey},401)
  await post(f.dispatch,{action:'adminLiveBuses'},401)
  const passenger=await post(f.dispatch,{action:'registerRider',name:'Passenger',email:'passenger@example.test',password:token()})
  const rider={token:passenger.token,riderId:passenger.token,riderKey:passenger.key}
  await post(f.dispatch,{action:'bookBus',...rider,...trip,requestId:token(),seats:[1],from:0,to:2,expectedTotalCents:5000})
  await post(f.dispatch,{action:'adminLiveBuses',key:passenger.key},401)
  await f.share(trip,{shareWithFleet:undefined})
  assert.equal((await f.live())[0].busPosition,undefined)
  assert.deepEqual((await post(f.dispatch,{action:'busTickets',...rider})).tickets[0].busPosition,{...gps,at:start})
  f.advance(10000)
  await f.share(trip,{at:0,extra:'unused'})
  const data=await f.admin('adminLiveBuses')
  assert.deepEqual(data,{now:f.now(),trips:[{...trip,driverName:'Amir',name:'University Express',city:'Karachi',
    plate:'BUS-101',capacity:8,stops,status:'scheduled',stopIndex:0,departsAt:start+20*minute,busPosition:{...gps,at:f.now()}}]})
  for(const response of [await f.admin('adminBusTrips'),await f.drive('driverBusTrips'),await post(f.dispatch,{action:'busSchedule'})]) {
    assert.doesNotMatch(JSON.stringify(response),/"(?:busPosition|locationSession|shareWithFleet)"|24\.8662|67\.0327/)
  }
})

test('driver GPS disappears on timeout, stop, suspension or logout',async()=>{
  const f=await fixture()
  const trip=await f.schedule()
  const point=async()=>(await f.live())[0].busPosition
  await f.share(trip)
  f.advance(minute-1)
  assert.equal((await point()).at,start)
  f.advance(1)
  assert.equal(await point(),undefined)
  await f.share(trip)
  assert.equal((await point()).at,f.now())
  await f.drive('busLocation',{...trip,version:0,stop:true})
  assert.equal(await point(),undefined)
  await f.share(trip,{version:1})
  // A dedicated bus driver's simultaneous departure has its own consent.
  const credentials={email:'second@example.test',password:token()}
  const {accounts}=await f.admin('adminRegisterDriver',{cnic:'12345-1234567-1',driver:{name:'Sara',busOnly:true},...credentials})
  const driverId=accounts.find(a=>a.email===credentials.email).id
  const {key,token:id}=await post(f.dispatch,{action:'loginDriver',...credentials})
  const second=await f.schedule({driverId,plate:'BUS-202',departsAt:start+24*minute})
  await post(f.dispatch,{action:'busLocation',key,token:id,...second,...gps,lat:24.91,version:0,shareWithFleet:true})
  assert.deepEqual((await f.live()).map(t=>[t.plate,t.busPosition.lat]),[['BUS-101',gps.lat],['BUS-202',24.91]])
  await f.drive('logoutDriver',{sessionAvailability:true})
  assert.equal(await point(),undefined)
  assert.equal((await f.live())[1].busPosition.at,f.now())
  await f.admin('setSuspension',{role:'driver',accountId:driverId,suspended:true,reason:'Registration review'})
  assert.equal((await f.live())[1].busPosition,undefined)
})

test('only active departures appear and stop progress follows boarding through completion',async()=>{
  const f=await fixture()
  await f.schedule({driverId:'',plate:'',status:'draft'})
  const trip=await f.schedule({departsAt:start+31*minute})
  const later=await f.schedule({departsAt:start+120*minute})
  assert.deepEqual(await f.live(),[])
  f.advance(minute)
  assert.deepEqual((await f.live()).map(t=>t.id),[trip.id])
  await f.drive('startBusTrip',trip)
  assert.equal((await f.live())[0].status,'boarding')
  f.advance(30*minute)
  await f.drive('nextBusStop',{id:trip.id,stopIndex:0})
  assert.equal((await f.live())[0].stopIndex,1)
  f.advance(10*minute)
  await f.share(trip)
  assert.equal((await f.live())[0].busPosition.at,f.now())
  await f.drive('nextBusStop',{id:trip.id,stopIndex:1})
  assert.deepEqual(await f.live(),[])
  f.advance(49*minute)
  assert.deepEqual((await f.live()).map(t=>t.id),[later.id])
  await f.admin('cancelBusTrip',later)
  assert.deepEqual(await f.live(),[])
})
