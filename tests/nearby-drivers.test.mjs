import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import test from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts} from '../shared/accounts.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'

const random=()=>randomBytes(32).toString('hex')
const hash=text=>createHash('sha256').update(text).digest('hex')
const start=Date.UTC(2026,11,18,10)
const pickup={name:'F-7 Markaz',lat:33.7214,lon:73.0558}
const mall={name:'Centaurus Mall',lat:33.70778,lon:73.04964}
const airport={name:'Islamabad International Airport',lat:33.5564,lon:72.8344}
const position={nearby:true,women:false,lat:33.71327,lon:73.06132}

async function post(dispatch,body,status=200) {
  const response=await dispatch(new Request('https://roam.invalid/api/dispatch',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  }))
  const data=await response.json()
  assert.equal(response.status,status,body.action+' '+(data.error??''))
  assert.match(response.headers.get('cache-control'),/no-store/)
  if(!response.ok)assert.deepEqual(Object.keys(data),['error'])
  return data
}

// Register once, then use the real account directory with a fresh copy per test.
async function register() {
  const storage=memoryAccounts(),now=()=>start
  const accounts=makeAccounts({storage,now})
  const dispatch=makeDispatch({accounts,now,read:async()=>({rides:[]})})
  const user=await post(dispatch,{action:'registerRider',name:'Sara',email:'rider@example.test',password:random()})
  const rider={riderId:user.token,token:user.token,riderKey:user.key}
  const credentials={email:'driver@example.test',password:random()}
  async function driver(name,vehicle,login) {
    const {key,token}=await post(dispatch,{action:'registerDriver',...login,cnic:'12345-1234567-1',
      driver:{name,vehicle,car:'Blue car',plate:'TEST-'+name.toUpperCase()}})
    return {key,token}
  }
  const car=await driver('Ali',0,credentials)
  const bike=await driver('Zara',4,{email:'bike@example.test',password:random()})
  const {key,token}=await post(dispatch,{action:'loginDriver',...credentials})
  return {rider,car,bike,second:{key,token},records:(await storage.read()).data}
}
const seed=register()

async function fixture() {
  const {rider,car,bike,second,records}=await seed
  const storage=memoryAccounts()
  await storage.write(records,0)
  const update=async change=>{
    const {data,version}=await storage.read()
    change(data)
    assert.equal(await storage.write(data,version),true)
  }
  let time=start,queue={version:0,rides:[],archives:[],office:{cases:[],payments:[]}}
  const now=()=>time,guest={token:random()}
  const accounts=makeAccounts({storage,now})
  const dispatch=makeDispatch({accounts,now,read:async()=>structuredClone(queue),
    async write(rides,version,snapshot) {
      if(queue.version!==version)return false
      queue=structuredClone({...snapshot,version:version+1,rides})
      return true
    },
  })
  const send=(body,status)=>post(dispatch,body,status)
  const online=(who,online=true)=>send({action:'setDriverAvailability',...who,online})
  const publish=(who,fields={})=>send({action:'presence',...who,...position,riderMap:true,...fields})
  const map=async(fields={},status=200)=>{
    const before=structuredClone(queue)
    const result=await send({action:'nearbyDrivers',...guest,pickup,riders:1,...fields},status)
    assert.deepEqual(queue,before,'map reads must never reserve a ride or start an offer timer')
    if(status===200) {
      assert.deepEqual(Object.keys(result).sort(),['drivers','now','radiusKm'])
      assert.equal(result.radiusKm,5)
      assert.equal(result.now,time)
      for(const d of result.drivers)assert.deepEqual(Object.keys(d).sort(),['expiresAt','lat','lon','vehicle'])
    }
    return result.drivers
  }
  const vehicles=async fields=>(await map(fields)).map(d=>d.vehicle).sort()
  const carOwner=records.users.find(d=>d.id===car.token).owner
  return {car,bike,second,rider,guest,carOwner,profile:records.riders[0].profile,online,publish,send,map,
    vehicles,update,queue:()=>queue,advance:ms=>time+=ms}
}

test('existing dispatch-only GPS stays private until separately enabled and opting out removes only the rider marker',async()=>{
  const f=await fixture()
  await f.online(f.car)
  await f.send({action:'presence',...f.car,...position})
  assert.deepEqual(await f.map(),[])
  await f.send({action:'presence',...f.car,...position,nearby:false,riderMap:true},400)
  await f.send({action:'presence',...f.car,...position,riderMap:'true'},400)
  await f.publish(f.car)
  const [marker]=await f.map()
  assert.equal(marker.vehicle,0)
  assert.equal(marker.expiresAt,start+90000)
  assert.notEqual(marker.lat,+position.lat.toFixed(3))
  assert.notEqual(marker.lon,+position.lon.toFixed(3))
  assert.ok(Math.abs(marker.lat-position.lat)<0.006 && Math.abs(marker.lon-position.lon)<0.008)
  assert.deepEqual(await f.map({pickup:mall}),[marker])
  // The displayed cell center, not a more precise internal coordinate,
  // determines which pickups fall within the public five-kilometre radius.
  const offset=km=>({pickup:{lat:marker.lat+km/111.2,lon:marker.lon}})
  assert.deepEqual(await f.map(offset(4.99)),[marker])
  assert.deepEqual(await f.map(offset(5.01)),[])
  assert.deepEqual(await f.map({pickup:airport}),[])
  await f.publish(f.car,{riderMap:false})
  assert.deepEqual(await f.map(),[])
  assert.equal(f.queue().office.available[0].lat,+position.lat.toFixed(3))
})

test('availability expires at 90 seconds and never survives manual offline or logout of the sharing device',async()=>{
  const f=await fixture()
  await f.online(f.car)
  await f.publish(f.car)
  f.advance(89999)
  assert.deepEqual(await f.vehicles(),[0])
  f.advance(1)
  assert.deepEqual(await f.map(),[])
  await f.publish(f.car)
  await f.online(f.car,false)
  assert.deepEqual(await f.map(),[])
  await f.online(f.car)
  assert.deepEqual(await f.map(),[])
  await f.online(f.second)
  await f.publish(f.car)
  assert.deepEqual(await f.vehicles(),[0])
  await f.send({action:'logoutDriver',...f.car,sessionAvailability:true})
  assert.deepEqual(await f.map(),[])
  await f.publish(f.second)
  assert.deepEqual(await f.vehicles(),[0])
})

test('a shorter driver session limits marker lifetime even if the shared GPS is still fresh',async()=>{
  const f=await fixture()
  await f.update(data=>{
    const session=data.sessions.find(s=>s.hash===hash(f.car.key))
    session.until=start+30000
  })
  await f.online(f.car)
  await f.publish(f.car)
  assert.equal((await f.map())[0].expiresAt,start+30000)
  f.advance(30000)
  assert.deepEqual(await f.map(),[])
})

test('ride type, seats, women-only selection and live airport rules apply across the full route',async()=>{
  const f=await fixture()
  await f.online(f.car)
  await f.online(f.bike)
  await f.publish(f.car)
  await f.publish(f.bike,{women:true})
  assert.deepEqual(await f.vehicles(),[0,4])
  assert.deepEqual(await f.vehicles({vehicle:0}),[0])
  assert.deepEqual(await f.vehicles({vehicle:4}),[4])
  assert.deepEqual(await f.vehicles({riders:2}),[0])
  assert.deepEqual(await f.vehicles({womenOnly:true}),[4])
  assert.deepEqual(await f.vehicles({dropoff:airport}),[0])
  assert.deepEqual(await f.vehicles({dropoff:mall,stops:[airport]}),[0])
  const catalog=f.queue().catalog=structuredClone(defaultCatalog)
  catalog.categories[4].airportEligible=true
  catalog.categories[0].airportEligible=false
  assert.deepEqual(await f.vehicles({dropoff:airport}),[4])
})

test('driver blocks are scoped to the signed-in rider or guest history, and suspended riders cannot query the map',async()=>{
  const f=await fixture()
  await f.online(f.car)
  await f.publish(f.car)
  const book=f.queue().office
  book.driverBlocks=[{driverHash:f.carOwner,profile:f.profile}]
  assert.deepEqual(await f.map(f.rider),[])
  assert.deepEqual(await f.vehicles(),[0])
  book.driverBlocks=[{driverHash:f.carOwner,profile:hash('history:'+f.guest.token)}]
  assert.deepEqual(await f.map(),[])
  assert.deepEqual(await f.vehicles(f.rider),[0])
  book.guestBlocks=[{profile:hash('history:'+f.guest.token)}]
  await f.map({},403)
  await f.map({...f.rider,token:f.guest.token},403)
  await f.update(data=>{data.riders[0].suspended=true})
  await f.map(f.rider,403)
})

test('active trips, next reservations, bus duty and changing vehicle records exclude otherwise fresh markers',async()=>{
  const f=await fixture()
  await f.online(f.car)
  await f.publish(f.car)
  const {office,rides}=f.queue(),until=start+60000
  for(const status of ['accepted','arrived','riding']) {
    rides[0]={status,driverHash:f.carOwner,expiresAt:until}
    assert.deepEqual(await f.map(),[])
  }
  rides[0]={status:'searching',searchStartedAt:start,nextRide:{owner:f.carOwner,until}}
  assert.deepEqual(await f.map(),[])
  rides[0]={status:'searching',searchStartedAt:start,manualOffer:{owner:f.carOwner,expiresAt:until,routeVersion:0}}
  assert.deepEqual(await f.map(),[])
  rides.length=0
  office.busTrips=[{status:'boarding',driverHash:f.carOwner,stopIndex:1}]
  assert.deepEqual(await f.map(),[])
  office.busTrips=[]
  office.fleetReservations=[{key:f.carOwner,until}]
  assert.deepEqual(await f.map(),[])
  office.fleetReservations=[]
  assert.deepEqual(await f.vehicles(),[0])
  await f.update(data=>{data.users.find(d=>d.owner===f.carOwner).driver.plate='NEW-PLATE'})
  assert.deepEqual(await f.map(),[])
  await f.update(data=>{const d=data.users.find(d=>d.owner===f.carOwner);d.driver.plate='TEST-ALI';d.suspended=true})
  assert.deepEqual(await f.map(),[])
})

test('invalid pickup, category and rider inputs cannot silently return unfiltered locations',async()=>{
  const f=await fixture()
  await f.online(f.car)
  await f.publish(f.car)
  for(const fields of [{pickup:null},{pickup:{lat:51,lon:0}},{vehicle:-1},{riders:0},{womenOnly:'yes'},
    {dropoff:{lat:51,lon:0}},{stops:[mall,null]},{stops:[mall,mall,mall,mall]},{searchingId:'invalid'}])
    await f.map(fields,400)
})

test('a guest search uses the booked route and category without starting a timer, and a declined driver disappears',async()=>{
  const f=await fixture()
  for(const who of [f.car,f.bike]) {
    await f.online(who)
    await f.publish(who)
  }
  const plan={pickup,dropoff:mall,vehicle:0,riders:1,when:null}
  const {ride:{id}}=await f.send({action:'create',token:random(),historyToken:f.guest.token,plan})
  const search={searchingId:id,pickup:undefined,riders:undefined}
  assert.deepEqual(await f.vehicles(search),[0])
  assert.deepEqual(await f.vehicles({...search,pickup:airport,vehicle:4}),[0])
  assert.deepEqual(await f.map({...f.rider,...search}),[])
  assert.deepEqual(await f.map({...search,searchingId:random().slice(0,24)}),[])
  assert.equal(f.queue().rides[0].offerDeadlines,undefined)
  await f.send({action:'list',...f.car})
  await f.send({action:'reject',...f.car,id})
  assert.deepEqual(await f.map(search),[])
  assert.deepEqual(await f.vehicles(),[0,4])
})

test('a registered rider sees only matches for their own open request and none after cancellation',async()=>{
  const f=await fixture()
  await f.online(f.car)
  await f.publish(f.car)
  const plan={pickup,dropoff:mall,vehicle:0,riders:1,when:null}
  const trip={...f.rider,token:random()}
  const {ride:{id}}=await f.send({action:'create',...trip,historyToken:f.rider.token,plan,womenOnly:true})
  const search={...f.rider,searchingId:id}
  assert.deepEqual(await f.map(search),[])
  await f.publish(f.car,{women:true})
  assert.deepEqual(await f.vehicles(search),[0])
  assert.deepEqual(await f.map({searchingId:id}),[])
  await f.send({action:'cancel',...trip})
  assert.deepEqual(await f.map(search),[])
})
