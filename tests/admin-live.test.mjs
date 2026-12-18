import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'

const random=()=>randomBytes(32).toString('hex')
const start=Date.UTC(2026,11,18,10)
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558,address:'Private street 101'},
  stops:[{name:'F-8 Markaz',lat:33.7101,lon:73.0371}],
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:null,riders:1,vehicle:0,
}
const gps={live:true,version:0,lat:33.710833,lon:73.067123,accuracy:20}
const secretNote='Only the assigned driver can read this.'
const secretChat='Private trip conversation'
const forbidden=/"(?:cookieHash|owner|profile|driverHash|accountRequest|historyOwner|sessionHash|previousDrivers|offerDeadlines|rejectedBy|passwordHash)"\s*:/
const denied=[400,401,403,404,409]

async function post(handler,body,expected=200) {
  const response=await handler(new Request('https://roam.invalid/api',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  }))
  const raw=await response.text()
  const data=JSON.parse(raw)
  assert.ok([].concat(expected).includes(response.status),body.action+' returned '+response.status+' '+(data.error??''))
  assert.match(response.headers.get('cache-control'),/no-store/)
  assert.doesNotMatch(raw,forbidden)
  if(!response.ok)assert.deepEqual(Object.keys(data),['error'])
  return data
}

// Pay the registration cost once. Each test uses an independent copy of
// the real account records and a new versioned, in-memory dispatch queue.
async function register() {
  const adminPassword=random()
  const settings={adminEmail:'owner@example.test',adminPassword:await passwordRecord(adminPassword)}
  const storage=memoryAccounts()
  const now=()=>start
  const accounts=makeAccounts({storage,...settings,now})
  const dispatch=makeDispatch({accounts,now,read:async()=>({rides:[]})})
  const create=(action,options)=>post(dispatch,{action,...options})
  const {key}=await create('loginAdmin',{email:settings.adminEmail,password:adminPassword})
  const support={email:'support@example.test',password:random()}
  await create('createStaff',{key,role:'support',name:'Support',email:support.email,password:adminPassword,newPassword:support.password})
  const staff=await create('loginAdmin',support)
  const rider=await create('registerRider',{email:'rider@example.test',password:random(),name:'Sana'})
  const drivers=[]
  for(const name of ['Ali','Talha','Zara','Asad']) {
    const driver={name,plate:'TEST-'+name.toUpperCase(),car:'Blue car',vehicle:name==='Asad'?1:0}
    const user=await create('registerDriver',{cnic:'12345-1234567-1',email:name+'@example.test',password:random(),driver})
    drivers.push({name,plate:driver.plate,token:user.token,key:user.key,onlineInstance:random().slice(0,32)})
  }
  const directory=await create('adminAccounts',{key})
  for(const d of drivers)d.id=directory.accounts.find(u=>u.plate===d.plate).id
  return {settings,key,staff:staff.key,rider,drivers,records:(await storage.read()).data}
}
const seed=register()

async function fixture() {
  const {settings,key,staff,drivers,rider,records}=await seed
  const storage=memoryAccounts()
  await storage.write(records,0)
  const credit={profile:records.riders[0].profile,status:'confirmed',amountCents:1900}
  let time=start,queue={version:0,rides:[],office:{cases:[],payments:[],topUps:[credit]}},beforeCommit
  const now=()=>time
  const accounts=makeAccounts({storage,...settings,now})
  const dispatch=makeDispatch({
    accounts,now,read:async()=>structuredClone(queue),
    write:async(rides,version,snapshot)=>{
      if(beforeCommit) {
        const fn=beforeCommit
        beforeCommit=undefined
        await fn()
      }
      if(queue.version!==version)return false
      queue=structuredClone({...snapshot,version:version+1,rides})
      return true
    },
  })
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  const customer={token:random(),riderId:rider.token,riderKey:rider.key}
  const admin=async(action,extra={},expected)=>{
    const result=await post(gateway,{action,key,...extra},expected)
    if(['adminLiveRides','adminAssignDriver','adminWithdrawOffer'].includes(action)) {
      const raw=JSON.stringify(result)
      assert.doesNotMatch(raw,/"(?:privateKey|key|token|onlineInstance|driverPosition|email|phone|guest|pickupNote|messages|startPin|endChallenge|pinNonce|tripShare|manualOfferId|driverBlocks|women|womenOnly|address)"\s*:/)
      for(const value of [key,customer.token,rider.key,rider.token,secretNote,secretChat,'Private street 101',
        ...drivers.flatMap(d=>[d.key,d.token,d.onlineInstance]),...records.users.map(u=>u.owner)])assert.ok(!raw.includes(value),action)
    }
    return result
  }
  const live=()=>admin('adminLiveRides')
  const first=async()=>(await live()).rides[0]
  const ride=(action,extra={},status)=>post(dispatch,{action,...customer,...extra},status)
  const book=async(extra={})=>(await ride('create',{plan,historyToken:rider.token,requirePin:true,
    pickupNote:secretNote,promoCode:'ROAM10',...extra})).ride
  const drive=({key,token},action,extra={},status)=>post(dispatch,{action,key,token,...extra},status)
  const list=(d,extra={},status)=>drive(d,'list',{onlineInstance:d.onlineInstance,expectedPlate:d.plate,...extra},status)
  const assign=({id,version},d,mode='direct',expected,extra={})=>admin('adminAssignDriver',{
    id,driverId:d.id,expectedPlate:d.plate,expectedVersion:version,mode,...extra},expected)
  const withdraw=({id,version},expected)=>admin('adminWithdrawOffer',{id,expectedVersion:version},expected)
  const status=async()=>(await ride('status')).ride
  return {key,staff,drivers,dispatch,admin,live,first,list,ride,book,status,drive,assign,withdraw,
    time:now,advance:ms=>{time+=ms},intercept:fn=>{beforeCommit=fn},queue:()=>queue}
}

const answer=offer=>({id:offer.id,manualOfferId:offer.manualOfferId,
  matchRound:offer.matchRound??0,offerRound:offer.offerRound??0})

test('only the owner can operate live dispatch, including through the gateway and after logout',async()=>{
  const f=await fixture()
  const [a]=f.drivers
  const {id}=await f.book()
  await f.list(a)
  const current=await f.first()
  for(const action of ['adminLiveRides','adminAssignDriver','adminWithdrawOffer']) {
    for(const key of [a.key,f.staff,'as_'+random()]) {
      const fields={id,key,driverId:a.id,mode:'direct',expectedPlate:a.plate,expectedVersion:current.version}
      await f.admin(action,fields,[401,403])
      await post(f.dispatch,{action,...fields},[401,403])
    }
  }
  assert.equal((await f.status()).status,'searching')
  await f.admin('logoutAdmin')
  await f.admin('adminLiveRides',{},401)
  await f.assign(current,a,'direct',401)
})

test('live tracking includes all active stages, shows only explicitly shared fresh fixes and drops closed trips',async()=>{
  const f=await fixture()
  const [a]=f.drivers
  const {id}=await f.book()
  const other=await post(f.dispatch,{action:'create',plan,token:random()})
  assert.equal((await f.live()).rides.length,2)
  const row=async()=> (await f.live()).rides.find(r=>r.id===id)
  const initial=await row()
  assert.equal(initial.status,'searching')
  assert.equal(initial.pickup.name,plan.pickup.name)
  assert.equal(initial.stops[0].name,plan.stops[0].name)
  assert.equal(initial.position,undefined)
  await f.drive(a,'accept',{id})
  await f.drive(a,'location',{id,minutes:5})
  assert.equal((await row()).position,undefined)
  await f.drive(a,'location',{id,...gps})
  assert.ok((await f.status()).driverPosition)
  assert.equal((await row()).position,undefined)
  f.advance(12000)
  await f.drive(a,'location',{id,...gps,shareWithAdmin:true})
  assert.equal((await row()).status,'accepted')
  assert.deepEqual((await row()).position,{lat:33.7108,lon:73.0671,at:f.time(),accuracy:20})
  await f.drive(a,'location',{id,version:0,live:true,stop:true})
  assert.equal((await row()).position,undefined)
  await f.drive(a,'location',{id,...gps,version:1,shareWithAdmin:true})
  await f.drive(a,'arrive',{id})
  assert.equal((await row()).status,'arrived')
  await f.drive(a,'start',{id,pin:(await f.status()).startPin})
  await f.drive(a,'stopReached',{id,stopNumber:1})
  const riding=await row()
  assert.equal(riding.status,'riding')
  assert.equal(riding.reachedStops,1)
  assert.equal(riding.assignmentAllowed,false)
  f.advance(59999)
  assert.ok((await row()).position)
  f.advance(1)
  assert.equal((await row()).position,undefined)
  const {otp}=await f.ride('endOtp',{id})
  await f.drive(a,'finish',{id,otp})
  assert.deepEqual((await f.live()).rides.map(r=>r.id),[other.ride.id])
})

test('manual dispatch checks online status, plate, category, expiry, women-only preference, suspension and sign-out',async()=>{
  const f=await fixture()
  const [a,b,c,wrong]=f.drivers
  await f.book({womenOnly:true})
  const empty=await f.first()
  assert.deepEqual(empty.eligible,[])
  await f.assign(empty,a,'direct',denied)
  for(const d of [a,b,c,wrong]) {
    await f.list(d)
    if(d!==a)await f.drive(d,'presence',{nearby:false,women:true})
  }
  const before=await f.first()
  assert.deepEqual([...before.eligible].sort(),[b.id,c.id].sort())
  await f.assign(before,b,'direct',denied,{expectedPlate:a.plate})
  await f.assign(before,b,'unknown',denied)
  await f.assign(before,wrong,'offer',denied)
  await f.assign(before,a,'direct',denied)
  await f.drive(b,'driverOffline',{onlineInstance:b.onlineInstance})
  await f.assign(before,b,'direct',denied)
  await f.admin('setSuspension',{accountId:c.id,role:'driver',suspended:true,reason:'Awaiting review'})
  await f.assign(before,c,'offer',denied)
  assert.deepEqual((await f.first()).eligible,[])
  await f.list(b)
  assert.ok((await f.first()).eligible.includes(b.id))
  f.advance(45000)
  assert.deepEqual((await f.first()).eligible,[])
  await f.list(b)
  await f.drive(b,'logoutDriver')
  assert.deepEqual((await f.first()).eligible,[])
})

test('only an open inbox marks a driver online and closing the last tab releases a manual offer',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  const {id}=await f.book()
  await f.list(a,{countOnly:true})
  await f.list(a,{tripOnly:true})
  await f.list(a,{expectedPlate:b.plate})
  await f.list(a,{onlineInstance:'invalid'})
  assert.deepEqual((await f.live()).drivers,[])
  const secondTab=random().slice(0,32)
  await f.list(a)
  await f.list(a,{onlineInstance:secondTab})
  assert.deepEqual((await f.first()).eligible,[a.id])
  await f.assign(await f.first(),a,'offer')
  await f.drive(a,'driverOffline',{onlineInstance:a.onlineInstance})
  const offer=(await f.list(a,{onlineInstance:secondTab})).rides[0]
  assert.ok(offer.manualOfferId)
  assert.deepEqual((await f.list(b)).rides,[])
  await f.drive(a,'driverOffline',{onlineInstance:secondTab})
  assert.equal((await f.first()).manualOffer,undefined)
  await f.drive(a,'accept',answer(offer),denied)
  assert.equal((await f.list(b)).rides[0].id,id)
})

const sessionList=(f,d,extra={})=>f.drive(d,'list',{sessionAvailability:true,expectedPlate:d.plate,...extra})

test('signed-in background drivers remain eligible for offers and reassignment without open tabs or fresh GPS',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  const {id}=await f.book()
  await sessionList(f,a,{tripOnly:true})
  assert.deepEqual((await f.live()).drivers,[])
  await sessionList(f,a)
  const badge=await sessionList(f,b,{countOnly:true})
  assert.deepEqual(badge.rides,[])
  assert.equal(badge.offerCount,1)
  f.advance(2*3600000)
  const {drivers,rides:[searching]}=await f.live()
  assert.deepEqual(drivers.filter(d=>d.online).map(d=>d.driverId).sort(),[a.id,b.id].sort())
  assert.deepEqual([...searching.eligible].sort(),[a.id,b.id].sort())
  await f.assign(searching,a,'offer')
  const [offer]=(await sessionList(f,a)).rides
  assert.ok(offer.manualOfferId)
  assert.equal(offer.acceptBy,f.time()+30000)
  await f.drive(a,'accept',answer(offer))
  const accepted=await f.first()
  assert.equal(accepted.driver.driverId,a.id)
  assert.deepEqual(accepted.eligible,[b.id])
  await f.assign(accepted,b)
  assert.equal((await f.status()).driver.plate,b.plate)
  assert.equal((await sessionList(f,b)).ride.id,id)
})

test('going offline releases an exclusive offer and stale inbox or badge polls cannot opt back in',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  const {id}=await f.book()
  await sessionList(f,a)
  await sessionList(f,b)
  const initial=await f.first()
  await f.assign(initial,a,'offer')
  const pending=await f.first()
  const [offer]=(await sessionList(f,a)).rides
  assert.ok(offer.manualOfferId)
  await f.drive(a,'setDriverAvailability',{online:false})
  assert.equal((await f.first()).manualOffer,undefined)
  await f.withdraw(pending,denied)
  await f.drive(a,'accept',answer(offer),denied)
  assert.equal((await sessionList(f,b)).rides[0].id,id)
  f.advance(3600000)
  for(const extra of [{countOnly:true},{}]) {
    const result=await sessionList(f,a,extra)
    assert.equal(result.online,false)
    assert.deepEqual(result.rides,[])
  }
  const offline=await f.first()
  assert.deepEqual(offline.eligible,[b.id])
  await f.assign(offline,a,'direct',denied)
  await f.drive(a,'setDriverAvailability',{online:true})
  assert.equal((await sessionList(f,a)).rides[0].id,id)
  assert.ok((await f.first()).eligible.includes(a.id))
  await f.assign(initial,a,'direct',denied)
  assert.equal((await f.status()).status,'searching')
})

test('background availability never bypasses session, suspension, category or busy checks',async()=>{
  const f=await fixture()
  const [a,b,c,wrong]=f.drivers
  const {id}=await f.book()
  for(const driver of f.drivers)await sessionList(f,driver)
  f.advance(90000)
  const initial=await f.first()
  assert.deepEqual([...initial.eligible].sort(),[a.id,b.id,c.id].sort())
  await f.drive(a,'logoutDriver')
  await f.drive(a,'setDriverAvailability',{online:true},401)
  await f.admin('setSuspension',{accountId:b.id,role:'driver',suspended:true,reason:'Checking registration'})
  const other=await post(f.dispatch,{action:'create',plan,token:random()})
  const otherRow=(await f.live()).rides.find(r=>r.id===other.ride.id)
  await f.assign(otherRow,c)
  for(const driver of [a,b,c,wrong])await f.assign(initial,driver,'offer',denied)
  const current=(await f.live()).rides.find(r=>r.id===id)
  assert.deepEqual(current.eligible,[])
  assert.equal(current.status,'searching')
})

test('an explicit offline decision wins a simultaneous assignment retry',async()=>{
  const f=await fixture()
  const [a]=f.drivers
  await f.book()
  await sessionList(f,a)
  f.advance(60000)
  const initial=await f.first()
  assert.deepEqual(initial.eligible,[a.id])
  f.intercept(()=>f.drive(a,'setDriverAvailability',{online:false}))
  await f.assign(initial,a,'direct',denied)
  assert.deepEqual((await f.first()).eligible,[])
  assert.equal((await f.status()).status,'searching')
})

test('logout ends one driver session while going offline applies to every open session',async()=>{
  const f=await fixture()
  const credentials={email:'multisession@example.test',password:random()}
  const driver={name:'Sam',plate:'TEST-SAM',car:'Silver car',vehicle:0}
  const login=async action=>({...await post(f.dispatch,{action,...credentials,
    ...(action==='registerDriver' && {cnic:'12345-1234567-1',driver})}),plate:driver.plate})
  const first=await login('registerDriver')
  const second=await login('loginDriver')
  await f.book()
  await sessionList(f,first)
  await sessionList(f,second)
  assert.equal((await f.live()).drivers.length,1)
  await f.drive(first,'logoutDriver',{sessionAvailability:true})
  f.advance(60000)
  assert.equal((await f.first()).eligible.length,1)
  const third=await login('loginDriver')
  await sessionList(f,third)
  await f.drive(second,'setDriverAvailability',{online:false})
  assert.equal((await sessionList(f,third)).online,false)
  assert.deepEqual((await f.first()).eligible,[])
  await f.drive(third,'setDriverAvailability',{online:true})
  await f.drive(third,'driverOffline',{onlineInstance:random().slice(0,32)})
  assert.equal((await sessionList(f,second)).online,false)
  assert.equal((await f.first()).eligible.length,1)
  await f.drive(third,'logoutDriver',{sessionAvailability:true})
  assert.deepEqual((await f.first()).eligible,[])
})

test('sign-out releases pending offers and a concurrent admin decision cannot assign a signed-out session',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  await f.book()
  await sessionList(f,a)
  await sessionList(f,b)
  await f.assign(await f.first(),a,'offer')
  const logout=d=>f.drive(d,'logoutDriver',{sessionAvailability:true})
  await logout(a)
  const after=await f.first()
  assert.equal(after.manualOffer,undefined)
  assert.deepEqual(after.eligible,[b.id])
  f.intercept(()=>logout(b))
  await f.assign(after,b,'direct',409)
  assert.deepEqual((await f.live()).drivers,[])
})

test('offline and logout cannot drop a new assignment before the background driver sees it',async()=>{
  const f=await fixture()
  const [a]=f.drivers
  const {id}=await f.book()
  await sessionList(f,a)
  f.advance(120000)
  const ride=await f.first()
  f.intercept(()=>f.assign(ride,a))
  await f.drive(a,'setDriverAvailability',{online:false},409)
  await f.drive(a,'logoutDriver',{sessionAvailability:true},409)
  assert.equal((await sessionList(f,a)).ride.id,id)
  assert.equal((await f.status()).driver.plate,a.plate)
})

test('a refused driver resume does not leave an assignable shift after reinstatement',async()=>{
  const f=await fixture()
  const [a]=f.drivers
  await f.book()
  await sessionList(f,a)
  const suspend=suspended=>f.admin('setSuspension',{accountId:a.id,role:'driver',suspended,reason:'Verification'})
  await suspend(true)
  await f.drive(a,'resumeDriver',{},403)
  f.advance(200000)
  await suspend(false)
  const row=await f.first()
  assert.deepEqual(row.eligible,[])
  await f.assign(row,a,'direct',409)
})

test('going offline includes a second session that started work during the first write',async()=>{
  const f=await fixture()
  const credentials={email:'race@example.test',password:random()}
  const driver={name:'Ali',plate:'XY-100',car:'Blue car',vehicle:0}
  const first={...await post(f.dispatch,{action:'registerDriver',cnic:'12345-1234567-1',driver,...credentials}),plate:driver.plate}
  await f.book()
  await sessionList(f,first)
  let second
  f.intercept(async()=>{
    second={...await post(f.dispatch,{action:'loginDriver',...credentials}),plate:driver.plate}
    await sessionList(f,second)
  })
  await f.drive(first,'setDriverAvailability',{online:false})
  assert.equal((await sessionList(f,second)).online,false)
  assert.deepEqual((await f.first()).eligible,[])
})

test('replacing an arrived driver retains payment and clears private contact, GPS, sharing and PIN before the new pickup',async()=>{
  const f=await fixture()
  const [a,b,c]=f.drivers
  const quote=await f.book()
  const {id}=quote
  assert.equal(quote.walletReservedCents,1900)
  for(const d of [a,b,c])await f.list(d)
  const searching=await f.first()
  assert.equal((await f.assign(searching,a)).ok,true)
  const accepted=await f.status()
  assert.equal(accepted.driver.plate,a.plate)
  assert.equal(accepted.assignedByAdmin,true)
  assert.equal((await f.list(a)).ride.id,id)
  await f.assign(searching,b,'direct',denied)
  await f.drive(a,'messageDriver',{id,messageId:random(),text:secretChat})
  await f.ride('contactRider',{id,phone:'+923001234567'})
  const {tripShare}=await f.ride('shareTrip',{id,op:'start',version:0})
  await f.drive(a,'location',{id,...gps,shareWithAdmin:true})
  await f.drive(a,'arrive',{id})
  const arrived=await f.first()
  assert.equal(arrived.driver.driverId,a.id)
  assert.ok(arrived.position)
  f.advance(3000)
  assert.equal((await f.assign(arrived,b)).ok,true)
  const replacement=await f.status()
  assert.equal(replacement.status,'accepted')
  assert.equal(replacement.matchRound,1)
  assert.equal(replacement.driver.plate,b.plate)
  assert.notEqual(replacement.startPin,accepted.startPin)
  assert.equal(replacement.feeStartsAt,f.time()+120000)
  assert.equal(replacement.quoteCents,quote.quoteCents)
  assert.equal(replacement.walletReservedCents,1900)
  assert.equal(replacement.quotePromoCode,'ROAM10')
  assert.equal(replacement.pickupNote,secretNote)
  for(const key of ['driverPosition','messages','tripShare','phones','arrivedAt','arrival'])assert.equal(replacement[key],undefined)
  await post(f.dispatch,{action:'followTrip',token:tripShare.code},404)
  assert.equal((await f.first()).position,undefined)
  assert.equal((await f.list(a,{previousId:id})).reassigned,true)
  await f.drive(a,'arrive',{id},denied)
  await f.drive(a,'location',{id,...gps,shareWithAdmin:true},denied)
  const former=(await f.drive(a,'driverHistory')).rides[0]
  assert.equal(former.status,'cancelled')
  assert.equal(former.fare,undefined)
  assert.equal(former.driver.plate,a.plate)
  const fresh=await f.first()
  await f.assign(fresh,a,'direct',denied)
  await f.drive(b,'arrive',{id})
  await f.drive(b,'start',{id,pin:accepted.startPin},403)
  await f.drive(b,'start',{id,pin:replacement.startPin})
  for(const mode of ['direct','offer'])await f.assign(await f.first(),c,mode,denied)
  assert.equal((await f.status()).driver.plate,b.plate)
  assert.equal(f.queue().office.audit.filter(a=>a.action==='adminAssignDriver').length,2)
})

test('a 30-second manual offer is exclusive, withdrawable and stale on expiry, returning a search to the normal inbox',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  const {id}=await f.book()
  for(const d of [a,b])await f.list(d)
  await f.assign(await f.first(),a,'offer')
  const pending=await f.first()
  assert.equal(pending.manualOffer.plate,a.plate)
  assert.equal(pending.manualOffer.expiresAt,f.time()+30000)
  assert.equal(pending.assignmentAllowed,false)
  const first=(await f.list(a)).rides[0]
  assert.ok(first.manualOfferId)
  assert.equal(first.acceptBy,f.time()+30000)
  assert.equal((await f.status()).driver,undefined)
  assert.deepEqual((await f.list(b)).rides,[])
  await f.drive(b,'accept',{id},denied)
  await f.drive(a,'accept',{id},denied)
  await f.drive(b,'accept',answer(first),denied)
  await f.drive(a,'accept',{...answer(first),offerRound:1},denied)
  assert.equal((await f.withdraw(pending)).ok,true)
  await f.drive(a,'accept',answer(first),denied)
  assert.equal((await f.list(b)).rides[0].id,id)
  await f.assign(await f.first(),a,'offer')
  const offer=(await f.list(a)).rides[0]
  assert.notEqual(offer.manualOfferId,first.manualOfferId)
  await f.withdraw(pending,denied)
  f.advance(29999)
  assert.equal((await f.list(a)).rides[0].acceptBy,offer.acceptBy)
  f.advance(1)
  await f.drive(a,'accept',answer(offer),denied)
  assert.equal((await f.first()).manualOffer,undefined)
  const regular=(await f.list(b)).rides[0]
  assert.equal(regular.manualOfferId,undefined)
  await f.drive(b,'accept',answer(regular))
  const assigned=await f.status()
  assert.equal(assigned.driver.plate,b.plate)
  assert.ok(!assigned.assignedByAdmin && !assigned.adminOfferAccepted)
})

test('a proposed replacement sees only a coarse request until acceptance, while rejection leaves the original driver in place',async()=>{
  const f=await fixture()
  const [a,b,c]=f.drivers
  const {id}=await f.book()
  for(const d of [a,b,c])await f.list(d)
  await f.drive(a,'accept',{id})
  await f.drive(a,'messageDriver',{id,messageId:random(),text:secretChat})
  await f.drive(a,'location',{id,...gps,shareWithAdmin:true})
  await f.drive(a,'arrive',{id})
  const original=await f.status()
  await f.assign(await f.first(),b,'offer')
  const proposed=(await f.list(b)).rides[0]
  assert.equal(proposed.status,'searching')
  assert.ok(proposed.manualOfferId)
  for(const value of [secretNote,secretChat,a.plate,'Private street 101','33.7108'])assert.ok(!JSON.stringify(proposed).includes(value))
  for(const field of ['driver','driverPosition','messages','startPin','phones','arrival','arrivedAt','guest','pickupNote','routeChange'])
    assert.equal(proposed[field],undefined,field)
  assert.equal((await f.list(a)).ride.status,'arrived')
  assert.equal((await f.status()).driver.plate,a.plate)
  await f.drive(b,'reject',answer(proposed))
  const after=await f.status()
  assert.equal(after.driver.plate,a.plate)
  assert.equal(after.startPin,original.startPin)
  assert.equal(after.messages[0].text,secretChat)
  assert.equal((await f.first()).manualOffer,undefined)
  await f.drive(b,'accept',answer(proposed),denied)
  await f.assign(await f.first(),c,'offer')
  const target=(await f.list(c)).rides[0]
  await f.drive(c,'accept',answer(target))
  const replacement=await f.status()
  assert.equal(replacement.driver.plate,c.plate)
  assert.equal(replacement.status,'accepted')
  assert.equal(replacement.matchRound,1)
  assert.equal(replacement.adminOfferAccepted,true)
  assert.notEqual(replacement.startPin,original.startPin)
  assert.equal(replacement.driverPosition,undefined)
  assert.equal(replacement.messages,undefined)
  assert.equal((await f.first()).manualOffer,undefined)
})

test('concurrent dispatch and normal acceptance cannot overwrite an active assignment, or replace a driver after a trip starts',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  const {id}=await f.book()
  const initial=(await f.list(a)).rides[0]
  await f.list(b)
  f.intercept(()=>f.drive(a,'accept',answer(initial)))
  await f.assign(await f.first(),b,'direct',denied)
  assert.equal((await f.status()).driver.plate,a.plate)
  await f.drive(a,'arrive',{id})
  const pin=(await f.status()).startPin
  await f.assign(await f.first(),b,'offer')
  const target=(await f.list(b)).rides[0]
  f.intercept(()=>f.drive(a,'start',{id,pin}))
  await f.drive(b,'accept',answer(target),denied)
  const unchanged=await f.first()
  assert.equal(unchanged.status,'riding')
  assert.equal(unchanged.driver.plate,a.plate)
  assert.equal(unchanged.manualOffer,undefined)
  assert.equal(f.queue().rides.length,1)
})

test('the dispatcher cannot bypass a block, another active assignment or scheduled matching time',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  const {id}=await f.book()
  await f.list(a)
  await f.list(b)
  await f.drive(a,'accept',{id})
  await f.ride('setDriverBlock',{token:(await seed).rider.token,id,driverId:a.id,blocked:true})
  await f.ride('cancel')
  await f.list(a)
  const when=f.time()+3600000
  const other=await f.book({token:random(),plan:{...plan,when},autoDispatch:true})
  const target=async()=>(await f.live()).rides.find(r=>r.id===other.id)
  const scheduled=await target()
  assert.deepEqual(scheduled.eligible,[])
  await f.assign(scheduled,b,'direct',denied)
  f.advance(45*60000)
  await f.list(a)
  await f.list(b)
  const open=await target()
  assert.deepEqual(open.eligible,[b.id])
  await f.assign(open,a,'offer',denied)
  const another=await post(f.dispatch,{action:'create',plan,token:random()})
  await f.drive(b,'accept',{id:another.ride.id})
  await f.assign(open,b,'direct',denied)
  assert.deepEqual((await target()).eligible,[])
})

test('exclusive offers use the booking’s driver timer even after the owner changes both timers',async()=>{
  const f=await fixture()
  const [a,b]=f.drivers
  const rules={driverOfferSeconds:55,riderCounterSeconds:18}
  await f.admin('saveRules',{revision:0,rules,key:f.staff},[401,403])
  await f.admin('saveRules',{revision:0,rules})
  const ride=await f.book({catalogRevision:1,driverOfferSeconds:10})
  assert.equal(ride.driverOfferSeconds,55)
  await f.list(a)
  const initial=await f.first()
  assert.equal(initial.driverOfferSeconds,55)
  await f.admin('saveRules',{revision:1,rules:{driverOfferSeconds:12,riderCounterSeconds:42}})
  await f.assign(initial,a,'offer',200,{driverOfferSeconds:10})
  const offer=(await f.list(a)).rides[0]
  assert.equal(offer.acceptBy,start+55000)
  assert.equal((await f.first()).manualOffer.expiresAt,start+55000)
  f.advance(31000)
  assert.deepEqual((await f.list(b)).rides,[])
  assert.equal((await f.list(a)).rides[0].acceptBy,offer.acceptBy)
  f.advance(24000)
  await f.drive(a,'accept',answer(offer),denied)
  assert.equal((await f.first()).manualOffer,undefined)
  assert.equal((await f.list(b)).rides[0].acceptBy,f.time()+55000)
})

test('a driver returning from the background can complete a rider booking and both histories show the paid receipt',async()=>{
  const f=await fixture()
  const [d]=f.drivers
  await sessionList(f,d)
  f.advance(3600000)
  const {id,quoteCents,walletReservedCents}=await f.book()
  assert.equal(walletReservedCents,1900)
  assert.deepEqual((await f.first()).eligible,[d.id])
  const badge=await sessionList(f,d,{countOnly:true})
  assert.equal(badge.offerCount,1)
  assert.deepEqual(badge.rides,[])
  f.advance(90000)
  const [offer]=(await sessionList(f,d)).rides
  assert.equal(offer.id,id)
  assert.equal(offer.acceptBy,f.time()+30000)
  await f.drive(d,'accept',answer(offer))
  assert.equal((await f.status()).driver.plate,d.plate)
  await f.drive(d,'arrive',{id})
  const arrival=await f.status()
  assert.equal(arrival.status,'arrived')
  await f.drive(d,'start',{id,pin:arrival.startPin})
  f.advance(120000)
  assert.equal((await sessionList(f,d,{tripOnly:true})).ride.status,'riding')
  await f.drive(d,'stopReached',{id,stopNumber:1})
  const {otp}=await f.ride('endOtp',{id})
  await f.drive(d,'finish',{id,otp})
  const cashReceivedCents=quoteCents-walletReservedCents
  await f.drive(d,'collect',{id,method:'cash',cashReceivedCents})
  assert.deepEqual((await f.live()).rides,[])
  f.advance(90000)
  const riderHistory=await f.ride('riderHistory',{token:(await seed).rider.token})
  const driverHistory=await f.drive(d,'driverHistory')
  for(const {rides} of [riderHistory,driverHistory]) {
    assert.equal(rides.length,1)
    const [receipt]=rides
    assert.equal(receipt.id,id)
    assert.equal(receipt.status,'completed')
    assert.equal(receipt.fare.method,'cash')
    assert.equal(receipt.fare.walletPaidCents,walletReservedCents)
    assert.equal(receipt.fare.totalCents,quoteCents)
    assert.ok(receipt.fare.paidAt)
  }
  assert.equal(riderHistory.walletBalanceCents,0)
  assert.equal((await f.live()).drivers[0].driverId,d.id)
})

test('a replacement offer with stale earnings or a suspended recipient preserves the active assignment',async()=>{
  const f=await fixture()
  const [a,b,c]=f.drivers
  const {id}=await f.book()
  for(const d of [a,b,c])await sessionList(f,d)
  await f.drive(a,'accept',{id})
  await f.assign(await f.first(),b,'offer')
  const [offer]=(await sessionList(f,b)).rides
  await f.drive(b,'accept',{...answer(offer),expectedNetCents:offer.earnings.netCents+1},409)
  assert.equal((await f.status()).driver.plate,a.plate)
  assert.equal((await f.first()).manualOffer.plate,b.plate)
  await f.admin('setSuspension',{accountId:b.id,role:'driver',suspended:true,reason:'Testing suspension'})
  const current=await f.first()
  assert.equal(current.manualOffer,undefined)
  assert.equal(current.driver.plate,a.plate)
  assert.deepEqual(current.eligible,[c.id])
  await f.assign(current,c)
  assert.equal((await f.status()).driver.plate,c.plate)
})
