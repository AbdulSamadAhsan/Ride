import assert from 'node:assert/strict'
import {createECDH,randomBytes} from 'node:crypto'
import test from 'node:test'
import {counterEarnings} from '../shared/bids.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'

const token=()=>randomBytes(32).toString('hex')
const publicKey=()=>createECDH('prime256v1').generateKeys().toString('base64url')
const start=Date.UTC(2026,11,18,10)
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558,address:'Private street 101'},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:null,riders:1,vehicle:0,
}
const booking=()=>({action:'create',token:token(),plan,riderName:'Hassan',pickupNote:'By the blue gate',requirePin:true})

async function post(dispatch,body,expected=200) {
  const response=await dispatch(new Request('https://roam.invalid/api/dispatch',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  }))
  const raw=await response.text()
  const data=JSON.parse(raw)
  assert.equal(response.status,expected,body.action+' '+(data.error??''))
  assert.match(response.headers.get('cache-control'),/no-store/)
  assert.doesNotMatch(raw,/"(?:subscription|endpoint|p256dh|sessionHash|driverHash|driverShifts|rideAlerts|notice)"\s*:/)
  return data
}

// Register once, then isolate the account directory and dispatch queue in every test.
async function register() {
  const password=token()
  const settings={adminEmail:'office@example.test',adminPassword:await passwordRecord(password)}
  const storage=memoryAccounts(),now=()=>start
  const accounts=makeAccounts({storage,now,...settings})
  const dispatch=makeDispatch({accounts,now,read:async()=>({rides:[]})})
  const {key}=await post(dispatch,{action:'loginAdmin',email:settings.adminEmail,password})
  const drivers=[]
  for(const name of ['Ali','Talha','Zara','Sana','Asad']) {
    const plate='TEST-'+name.toUpperCase()
    const driver={name,plate,car:'Blue car',vehicle:name==='Asad'?1:0}
    const user=await post(dispatch,{action:'registerDriver',cnic:'12345-1234567-1',email:name+'@example.test',password:token(),driver})
    const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/test-'+name,
      keys:{p256dh:publicKey(),auth:randomBytes(16).toString('base64url')}}
    drivers.push({plate,auth:{token:user.token,key:user.key},subscription})
  }
  const directory=await post(dispatch,{action:'adminAccounts',key})
  for(const d of drivers)d.id=directory.accounts.find(a=>a.plate===d.plate).id
  return {settings,key,drivers,records:(await storage.read()).data}
}
const seed=register()

async function fixture({beforeRecipients}={}) {
  const {settings,records,key,drivers}=await seed
  const storage=memoryAccounts()
  await storage.write(records,0)
  let clock=start,queue={version:0,rides:[]},conflicts=0
  const now=()=>clock
  const tasks=[],deliveries=[],failing=new Set()
  const push={publicKey:publicKey(),async send(subscription,payload) {
    const committed=queue.rides.some(r=>r.id===payload.rideId)
    deliveries.push({subscription,payload,committed})
    if(failing.has(subscription.endpoint))throw new Error('Simulated provider outage')
    return 'sent'
  }}
  const accounts=makeAccounts({storage,now,...settings})
  if(beforeRecipients) {
    const load=accounts.rideRecipients
    accounts.rideRecipients=async()=>{beforeRecipients();return load()}
  }
  const dispatch=makeDispatch({
    accounts,now,push,background:task=>tasks.push(task),
    read:async()=>structuredClone(queue),
    write:async(rides,version,snapshot)=>{
      if(conflicts) {conflicts--;return false}
      if(version!==queue.version)return false
      queue=structuredClone({...snapshot,version:version+1,rides})
      return true
    },
  })
  async function send(body,expected) {
    const result=await post(dispatch,body,expected)
    while(tasks.length)await Promise.all(tasks.splice(0))
    return result
  }
  const drive=(d,action,fields={},expected)=>send({action,...d.auth,...fields},expected)
  const list=(d,fields={})=>drive(d,'list',{sessionAvailability:true,expectedPlate:d.plate,...fields})
  async function enroll(d,muted=false) {
    await list(d)
    const result=await drive(d,'rideAlerts',{subscription:d.subscription,muted})
    assert.deepEqual(result,{enabled:true,muted})
  }
  const state=({rideId,notice,kind},fields={})=>send({action:'rideAlertState',id:rideId,notice,kind,...fields})
  const admin=(action,fields={})=>send({action,key,...fields})
  async function assign(id,d,mode='direct') {
    const ride=(await admin('adminLiveRides')).rides.find(r=>r.id===id)
    await admin('adminAssignDriver',{id,mode,driverId:d.id,expectedPlate:d.plate,expectedVersion:ride.version})
  }
  function take(d,kind,rideId,muted=false) {
    const index=deliveries.findIndex(item=>item.subscription.endpoint===d.subscription.endpoint && item.payload.kind===kind)
    assert.ok(index>=0,'Expected '+kind+' notification for '+d.plate)
    const [{subscription,payload,committed}]=deliveries.splice(index,1)
    assert.equal(committed,true)
    assert.deepEqual(subscription,d.subscription)
    const {notice,expiresAt}=payload
    assert.match(notice,/^[a-f0-9]{32}$/)
    assert.ok(Number.isSafeInteger(expiresAt) && expiresAt>clock)
    // Only an opaque notice and routing fields may leave the server.
    assert.deepEqual(payload,{type:'roam-ride',kind,rideId,notice,expiresAt,muted})
    return payload
  }
  return {drivers,send,drive,list,enroll,state,admin,assign,take,deliveries,now,
    advance:ms=>{clock+=ms},loseWrites:n=>{conflicts=n},failFor:d=>failing.add(d.subscription.endpoint)}
}

test('one private alert per committed request, including retries, with the full timer on first open',async()=>{
  const f=await fixture()
  const [driver]=f.drivers
  await f.enroll(driver)
  const body=booking()
  f.loseWrites(6)
  await f.send(body,409)
  assert.deepEqual(f.deliveries,[])
  f.loseWrites(1)
  const {ride:{id}}=await f.send(body)
  assert.equal((await f.send(body)).ride.id,id)
  const notice=f.take(driver,'request',id)
  assert.deepEqual(await f.state(notice),{available:true,muted:false})
  assert.deepEqual(await f.state(notice,{notice:token().slice(0,32)}),{available:false})
  assert.deepEqual(await f.state(notice,{id:token().slice(0,24)}),{available:false})
  assert.deepEqual(await f.state(notice,{kind:'assigned'}),{available:false})
  await f.admin('adminOverview')
  await f.list(driver,{countOnly:true})
  f.advance(97_000)
  assert.deepEqual(await f.state(notice),{available:false})
  const [offer]=(await f.list(driver)).rides
  assert.equal(offer.id,id)
  assert.equal(offer.offerRound,0)
  assert.equal(offer.acceptBy,f.now()+30_000)
  assert.deepEqual(f.deliveries,[])
  await f.drive(driver,'accept',{id})
  assert.deepEqual(await f.state(notice),{available:false})
})

test('only online, eligible, unoccupied drivers receive the request',async()=>{
  const f=await fixture()
  const [eligible,offline,suspended,busy,wrongCategory]=f.drivers
  await f.enroll(busy)
  const first=(await f.send(booking())).ride
  f.take(busy,'request',first.id)
  await f.list(busy)
  await f.drive(busy,'accept',{id:first.id})
  for(const d of [eligible,offline,suspended,wrongCategory])await f.enroll(d)
  await f.drive(offline,'setDriverAvailability',{online:false})
  await f.admin('setSuspension',{accountId:suspended.id,role:'driver',suspended:true,reason:'Checking registration'})
  f.advance(120_000)
  const {ride}=await f.send(booking())
  f.take(eligible,'request',ride.id)
  assert.deepEqual(f.deliveries,[])
})

test('scheduled pickup sends once on the first dispatch check within 15 minutes of pickup',async()=>{
  const f=await fixture()
  const [driver]=f.drivers
  await f.enroll(driver)
  const body={...booking(),autoDispatch:true,plan:{...plan,when:start+3_600_000}}
  const {ride}=await f.send(body)
  const status=()=>f.send({action:'status',token:body.token})
  f.advance(45*60_000-1)
  await status()
  assert.deepEqual((await f.list(driver)).rides,[])
  assert.deepEqual(f.deliveries,[])
  f.advance(1)
  f.loseWrites(1)
  await status()
  const notice=f.take(driver,'request',ride.id)
  assert.equal((await f.state(notice)).available,true)
  await status()
  f.advance(8_000)
  const [offer]=(await f.list(driver)).rides
  assert.equal(offer.acceptBy,f.now()+30_000)
  assert.deepEqual(f.deliveries,[])
})

for(const release of ['timeout','rejection'])test('nearby priority alerts widen once on '+release+' while matching preferences stay in effect',async()=>{
  const f=await fixture()
  const [nearest,other,unmatched]=f.drivers
  for(const d of [nearest,other,unmatched])await f.enroll(d)
  const position={nearby:true,women:true,lat:33.72,lon:73.055}
  await f.drive(nearest,'presence',position)
  await f.drive(other,'presence',{...position,lat:33.69})
  const body={...booking(),priority:'nearby',womenOnly:true}
  const {ride:{id}}=await f.send(body)
  f.take(nearest,'request',id)
  assert.deepEqual(f.deliveries,[])
  const status=()=>f.send({action:'status',token:body.token})
  if(release==='timeout') {
    f.advance(29_999)
    await status()
    assert.deepEqual(f.deliveries,[])
    f.advance(1)
    await status()
  } else {
    await f.list(nearest)
    await f.drive(nearest,'reject',{id})
  }
  f.take(other,'request',id)
  f.advance(30_001)
  await status()
  assert.deepEqual((await f.list(unmatched)).rides,[])
  assert.deepEqual(f.deliveries,[])
})

for(const release of ['expiry','withdrawal'])test('priority handoff waits for an overlapping admin offer’s '+release,async()=>{
  const f=await fixture()
  const [nearest,other]=f.drivers
  await f.enroll(nearest)
  await f.enroll(other)
  await f.drive(nearest,'presence',{nearby:true,women:false,lat:33.72,lon:73.055})
  const body={...booking(),priority:'nearby'}
  const status=()=>f.send({action:'status',token:body.token})
  const {ride:{id}}=await f.send(body)
  f.take(nearest,'request',id)
  f.advance(5_000)
  await f.assign(id,nearest,'offer')
  const offer=f.take(nearest,'offer',id)
  f.advance(25_000)
  await status()
  assert.equal((await f.state(offer)).available,true)
  assert.deepEqual(f.deliveries,[])
  if(release==='withdrawal') {
    f.advance(1_000)
    const [ride]=(await f.admin('adminLiveRides')).rides
    await f.admin('adminWithdrawOffer',{id,expectedVersion:ride.version})
  } else f.advance(5_000)
  await status()
  assert.deepEqual(await f.state(offer),{available:false})
  f.take(other,'request',id)
  f.advance(5_000)
  await status()
  assert.deepEqual(f.deliveries,[])
})

test('subscription changes need valid credentials and a valid browser endpoint, and disabling invalidates notices',async()=>{
  const f=await fixture()
  const [driver,other]=f.drivers
  await f.list(driver)
  const fields={subscription:driver.subscription,muted:false}
  await f.drive(driver,'rideAlerts',{...fields,key:other.auth.key},401)
  await f.drive(driver,'rideAlerts',{...fields,subscription:{...driver.subscription,endpoint:'https://example.invalid/push'}},400)
  await f.enroll(driver,true)
  const {ride}=await f.send(booking())
  const notice=f.take(driver,'request',ride.id,true)
  assert.deepEqual(await f.state(notice),{available:true,muted:true})
  await f.drive(driver,'rideAlerts',{muted:false})
  assert.deepEqual(await f.state(notice),{available:true,muted:false})
  assert.equal((await f.drive(driver,'rideAlerts',{subscription:null,muted:false})).enabled,false)
  assert.deepEqual(await f.state(notice),{available:false})
  await f.send(booking())
  assert.deepEqual(f.deliveries,[])
})

test('a worker rechecks late notices after a driver goes offline, signs out or the rider cancels',async()=>{
  const f=await fixture()
  const [offline,logout,available]=f.drivers
  for(const driver of [offline,logout,available])await f.enroll(driver)
  const body=booking()
  const {ride:{id}}=await f.send(body)
  const notices=[offline,logout,available].map(d=>f.take(d,'request',id))
  await f.drive(offline,'setDriverAvailability',{online:false})
  await f.drive(logout,'logoutDriver',{sessionAvailability:true})
  assert.deepEqual(await f.state(notices[0]),{available:false})
  assert.deepEqual(await f.state(notices[1]),{available:false})
  assert.equal((await f.state(notices[2])).available,true)
  await f.send({action:'cancel',token:body.token})
  assert.deepEqual(await f.state(notices[2]),{available:false})
})

test('a timed admin offer and direct reassignment notify only the intended driver',async()=>{
  const f=await fixture()
  const [first,second]=f.drivers
  await f.enroll(first)
  await f.enroll(second)
  const {ride:{id}}=await f.send(booking())
  const old=f.take(first,'request',id)
  f.take(second,'request',id)
  await f.assign(id,first,'offer')
  const offer=f.take(first,'offer',id)
  assert.deepEqual(await f.state(old),{available:false})
  assert.equal((await f.state(offer)).available,true)
  const [request]=(await f.list(first)).rides
  assert.equal(offer.expiresAt,request.acceptBy)
  assert.deepEqual(f.deliveries,[])
  await f.drive(first,'accept',{id,manualOfferId:request.manualOfferId})
  assert.deepEqual(await f.state(offer),{available:false})
  await f.assign(id,second)
  const assigned=f.take(second,'assigned',id)
  assert.equal((await f.state(assigned)).available,true)
  assert.equal((await f.list(second)).ride.id,id)
  assert.deepEqual(f.deliveries,[])
})

test('driver cancellation starts a fresh notification round without alerting the previous driver',async()=>{
  const f=await fixture()
  const [first,second]=f.drivers
  await f.enroll(first)
  await f.enroll(second)
  const {ride:{id}}=await f.send(booking())
  f.take(first,'request',id)
  const original=f.take(second,'request',id)
  await f.list(first)
  await f.drive(first,'accept',{id})
  assert.deepEqual(await f.state(original),{available:false})
  await f.drive(first,'cancelDriver',{id})
  const replacement=f.take(second,'request',id)
  assert.notEqual(original.notice,replacement.notice)
  assert.deepEqual(await f.state(original),{available:false})
  assert.equal((await f.state(replacement)).available,true)
  assert.equal((await f.list(second)).rides[0].matchRound,1)
  assert.deepEqual(f.deliveries,[])
})

test('provider errors leave the booking, other deliveries and foreground acceptance intact',async()=>{
  const f=await fixture()
  const [first,second]=f.drivers
  await f.enroll(first)
  await f.enroll(second)
  f.failFor(first)
  const {ride}=await f.send(booking())
  f.take(first,'request',ride.id)
  f.take(second,'request',ride.id)
  assert.deepEqual(f.deliveries,[])
  assert.equal((await f.list(first)).rides[0].id,ride.id)
  assert.equal((await f.drive(first,'accept',{id:ride.id})).ride.status,'accepted')
})

test('a pending admin offer does not silence another request available in the inbox',async()=>{
  const f=await fixture()
  const [driver]=f.drivers
  await f.enroll(driver)
  const {ride}=await f.send(booking())
  f.take(driver,'request',ride.id)
  await f.assign(ride.id,driver,'offer')
  f.take(driver,'offer',ride.id)
  const {ride:other}=await f.send(booking())
  const notice=f.take(driver,'request',other.id)
  assert.equal((await f.state(notice)).available,true)
  assert.equal((await f.list(driver)).rides.length,2)
  await f.drive(driver,'accept',{id:other.id})
  assert.equal((await f.state(notice)).available,false)
  assert.equal((await f.admin('adminLiveRides')).rides.find(r=>r.id===ride.id).manualOffer,undefined)
})

test('carpool priority alerts widen exactly once regardless of which rider chose nearest driver',async()=>{
  for(const first of [true,false]) {
    const f=await fixture()
    const [nearest,other]=f.drivers
    for(const d of [nearest,other])await f.enroll(d)
    await f.drive(nearest,'presence',{nearby:true,women:false,lat:33.72,lon:73.055})
    await f.drive(other,'presence',{nearby:true,women:false,lat:33.69,lon:73.055})
    async function join(name,nearby) {
      const {key,token:riderId}=await f.send({action:'registerRider',name,email:name+'@example.test',password:token()})
      const auth={riderId,riderKey:key,token:token()}
      const {ride}=await f.send({action:'create',plan,pool:{mode:'public'},...auth,historyToken:riderId,
        priority:nearby?'nearby':'all'})
      return {auth,ride}
    }
    const {auth,ride:{id}}=await join('Zain',first)
    assert.equal(f.deliveries.length,0)
    assert.equal((await join('Hadi',!first)).ride.pool.matched,true)
    f.take(nearest,'request',id)
    assert.equal(f.deliveries.length,0)
    assert.equal((await f.list(other)).rides.length,0)
    f.advance(30000)
    await f.send({action:'status',...auth})
    assert.equal((await f.list(other)).rides[0].id,id)
    f.take(other,'request',id)
    assert.equal(f.deliveries.length,0)
  }
})

test('a suspended or switched driver releases an exclusive offer and other drivers receive it once',async()=>{
  for(const suspended of [true,false]) {
    const f=await fixture()
    const [a,b]=f.drivers
    for(const d of [a,b])await f.enroll(d)
    const extra={car:'Teal Honda City',vehicle:1,plate:'KHI-222'}
    if(!suspended)await f.drive(a,'addVehicle',{expectedPlate:a.plate,driver:extra})
    const body=booking()
    const {ride:{id}}=await f.send(body)
    for(const d of [a,b])f.take(d,'request',id)
    await f.assign(id,a,'offer')
    f.take(a,'offer',id)
    const {manualOfferId}=(await f.list(a)).rides[0]
    assert.equal((await f.list(b)).rides.length,0)
    if(suspended)await f.admin('setSuspension',{accountId:a.id,role:'driver',suspended:true,reason:'Testing suspension'})
    else await f.drive(a,'switchVehicle',{expectedPlate:a.plate,plate:extra.plate})
    const [live]=(await f.admin('adminLiveRides')).rides
    assert.equal(live.manualOffer,undefined)
    assert.deepEqual(live.eligible,[b.id])
    f.loseWrites(1)
    if(suspended)await f.send({action:'status',token:body.token})
    assert.equal((await f.list(b)).rides[0].id,id)
    const notice=f.take(b,'request',id)
    assert.equal((await f.state(notice)).available,true)
    assert.equal(f.deliveries.length,0)
    await f.drive(a,'accept',{id,manualOfferId},suspended?403:409)
    await f.drive(b,'accept',{id})
  }
})

async function registerCustomer(f,name) {
  const {key,token:riderId}=await f.send({action:'registerRider',name,email:name+'@example.test',password:token()})
  return {riderId,riderKey:key,token:token()}
}
async function counter(f,driver,ride,bidPercent=105) {
  const {id,matchRound=0,offerRound=0}=ride
  return f.drive(driver,'counterFare',{id,matchRound,offerRound,bidPercent,
    expectedPlate:driver.plate,expectedNetCents:counterEarnings(ride,bidPercent).netCents})
}
test('A pending timed offer for one pickup must not block a counteroffer on another eligible booking',async()=>{
  const f=await fixture(),[d]=f.drivers
  await f.enroll(d)
  const first=(await f.send(booking())).ride
  await f.assign(first.id,d,'offer')
  const body={...booking(),bidPercent:90}
  const second=(await f.send(body)).ride
  const offer=(await f.list(d)).rides.find(r=>r.id===second.id)
  assert.equal(offer.bidPercent,90)
  assert.equal(offer.manualOfferId,undefined)
  await counter(f,d,offer)
  assert.equal((await f.send({action:'status',token:body.token})).ride.counterOffers.length,1)
})

test('The rider can use a valid counteroffer after the driver receives a timed offer for a different trip',async()=>{
  const f=await fixture(),[d,replacement]=f.drivers
  await f.enroll(d)
  const body={...booking(),bidPercent:90}
  const {ride}=await f.send(body)
  await counter(f,d,(await f.list(d)).rides[0])
  const other=(await f.send(booking())).ride
  await f.assign(other.id,d,'offer')
  await f.enroll(replacement)
  const {counterOffers}= (await f.send({action:'status',token:body.token})).ride
  assert.equal(counterOffers.length,1)
  const c=counterOffers[0]
  assert.ok(c.expiresAt>f.now())
  const result=await f.send({action:'takeCounter',id:ride.id,token:body.token,
    counterId:c.id,expectedTotalCents:c.totalCents,matchRound:0})
  assert.equal(result.ride.status,'accepted')
  const unassigned=(await f.admin('adminLiveRides')).rides.find(r=>r.id===other.id)
  assert.equal(unassigned.manualOffer,undefined)
  assert.equal((await f.list(replacement)).rides[0].id,other.id)
  assert.equal((await f.state(f.take(replacement,'request',other.id))).available,true)
})

test('A carpool rematched by cancellation needs a replacement alert after the old one is invalidated',async()=>{
  const f=await fixture(),[d]=f.drivers
  await f.enroll(d)
  async function join(name) {
    const auth=await registerCustomer(f,name)
    const {ride}=await f.send({action:'create',plan,pool:{mode:'public'},...auth,historyToken:auth.riderId})
    return {auth,ride}
  }
  const {ride:{id}}=await join('Zain')
  const exiting=await join('Hadi')
  const waiting=await join('Asim')
  assert.equal(waiting.ride.pool.matched,false)
  const old=f.take(d,'request',id)
  assert.equal((await f.state(old)).available,true)
  const before=(await f.list(d)).rides[0]
  f.loseWrites(1)
  await f.send({action:'cancel',...exiting.auth})
  assert.equal((await f.state(old)).available,false)
  assert.equal((await f.send({action:'status',...waiting.auth})).ride.pool.matched,true)
  const after=(await f.list(d)).rides[0]
  assert.notDeepEqual([after.id,after.pool.revision],[before.id,before.pool.revision])
  assert.equal(after.pool.matched,true)
  const fresh=f.take(d,'request',after.id)
  assert.equal(f.deliveries.length,0)
  assert.equal((await f.state(fresh)).available,true)
})

for(const mode of ['driver','admin','expiry'])test('releasing a queued trip alerts replacements once · '+mode,async()=>{
  const f=await fixture(),[a,b]=f.drivers
  await f.enroll(a)
  const first={...booking(),requirePin:false}
  const currentId=(await f.send(first)).ride.id
  f.take(a,'request',currentId)
  await f.drive(a,'accept',{id:currentId})
  await f.drive(a,'arrive',{id:currentId})
  await f.drive(a,'start',{id:currentId})
  await f.enroll(b)
  const next=booking()
  const {ride:{id}}=await f.send(next)
  const firstAlert=f.take(b,'request',id)
  const [offer]=(await f.list(a,{previousId:currentId,includeNext:true})).rides
  await f.drive(a,'acceptNext',{currentId,id,matchRound:0,offerRound:offer.offerRound,expectedPlate:a.plate,expectedNetCents:offer.earnings.netCents})
  assert.equal((await f.state(firstAlert)).available,false)
  if(mode==='expiry') {
    f.advance(10*3600_000)
    f.loseWrites(1)
  } else {
    await f.admin('setSuspension',{accountId:a.id,role:'driver',suspended:true,reason:'Testing suspension'})
    const {otp}=mode==='driver' ? await f.send({action:'endOtp',id:currentId,token:first.token}) :
      await f.admin('adminEndOtp',{id:currentId})
    f.loseWrites(1)
    if(mode==='driver')await f.drive(a,'finish',{id:currentId,otp})
    else await f.admin('adminFinish',{id:currentId,otp})
  }
  assert.equal((await f.send({action:'status',token:next.token})).ride.queuedDriver,undefined)
  assert.equal((await f.list(b)).rides[0].id,id)
  const fresh=f.take(b,'request',id)
  assert.ok(f.deliveries.every(d=>d.subscription.endpoint!==b.subscription.endpoint))
  assert.equal((await f.state(fresh)).available,true)
})

test('Nearest priority should go to the nearest eligible driver after the physically closest driver is suspended',async()=>{
  const f=await fixture(),[a,b]=f.drivers
  for(const d of [a,b]) await f.enroll(d)
  await f.drive(a,'presence',{nearby:true,women:false,lat:33.72,lon:73.055})
  await f.drive(b,'presence',{nearby:true,women:false,lat:33.69,lon:73.055})
  await f.admin('setSuspension',{accountId:a.id,role:'driver',suspended:true,reason:'Testing suspension'})
  const {ride:{id}}=await f.send({...booking(),priority:'nearby'})
  const {rides:[current],drivers}=await f.admin('adminLiveRides')
  assert.deepEqual(drivers.map(d=>d.driverId),[b.id])
  const visible=(await f.list(b)).rides
  const count=f.deliveries.length
  f.advance(30000)
  assert.equal((await f.list(b)).rides[0]?.id,id)
  assert.deepEqual({eligible:current.eligible,inbox:visible.map(r=>r.id),push:count},
    {eligible:[b.id],inbox:[id],push:1})
})

test('After a driver is suspended, the next rider refresh should no longer offer that driver’s counterfare',async()=>{
  const f=await fixture(),[a]=f.drivers
  await f.enroll(a)
  const body={...booking(),bidPercent:90}
  const {ride}=await f.send(body)
  await counter(f,a,(await f.list(a)).rides[0])
  const offer=(await f.send({action:'status',token:body.token})).ride.counterOffers[0]
  await f.admin('setSuspension',{accountId:a.id,role:'driver',suspended:true,reason:'Testing suspension'})
  const refreshed=(await f.send({action:'status',token:body.token})).ride
  await f.send({action:'takeCounter',id:ride.id,token:body.token,counterId:offer.id,
    expectedTotalCents:offer.totalCents,matchRound:0},409)
  assert.equal(refreshed.counterOffers.length,0,'The suspended driver’s offer is still presented as actionable')
})

test('expiry alerts the driver once about the reopened pickup, never twice about the unrelated ride',async()=>{
  const f=await fixture()
  const [d]=f.drivers
  await f.enroll(d)
  const first=booking(),second=booking()
  const {ride}=await f.send(first)
  f.take(d,'request',ride.id)
  await f.assign(ride.id,d,'offer')
  f.take(d,'offer',ride.id)
  f.advance(1000)
  const {ride:other}=await f.send(second)
  const delivered=f.take(d,'request',other.id)
  assert.equal((await f.state(delivered)).available,true)
  f.advance(30000)
  await f.send({action:'status',token:second.token})
  assert.ok((await f.list(d)).rides.some(r=>r.id===other.id))
  f.take(d,'request',ride.id)
  await f.list(d)
  assert.equal(f.deliveries.length,0)
})

for(const cause of ['suspension','block'])test('a '+cause+' reopens a reserved pickup without waiting for the preceding ride',async()=>{
  const f=await fixture(),[current,replacement]=f.drivers
  await f.enroll(current)
  const rider=await registerCustomer(f,'Asma')
  const history=await f.send({...booking(),...rider,historyToken:rider.riderId})
  await f.drive(current,'accept',{id:history.ride.id})
  await f.send({action:'cancel',...rider})
  const first={...booking(),requirePin:false}
  const currentId=(await f.send(first)).ride.id
  for(const action of ['accept','arrive','start'])await f.drive(current,action,{id:currentId})
  await f.enroll(replacement)
  f.deliveries.length=0
  const next={...rider,token:token()}
  const {ride:{id}}=await f.send({...booking(),...next,historyToken:rider.riderId})
  const old=f.take(replacement,'request',id)
  const [offer]=(await f.list(current,{previousId:currentId,includeNext:true})).rides
  await f.drive(current,'acceptNext',{currentId,id,offerRound:offer.offerRound,matchRound:0,
    expectedPlate:current.plate,expectedNetCents:offer.earnings.netCents})
  const status=async()=>(await f.send({action:'status',...next})).ride
  assert.equal((await status()).queuedDriver.plate,current.plate)
  if(cause==='suspension')await f.admin('setSuspension',{role:'driver',accountId:current.id,suspended:true,reason:'Under review'})
  else await f.send({action:'setDriverBlock',...rider,token:rider.riderId,id:history.ride.id,driverId:current.id,blocked:true})
  const row=(await f.admin('adminLiveRides')).rides.find(r=>r.id===id)
  assert.equal(row.lockReason,undefined)
  assert.deepEqual(row.eligible,[replacement.id])
  f.loseWrites(1)
  assert.equal((await status()).queuedDriver,undefined)
  assert.equal((await f.state(old)).available,false)
  assert.equal((await f.state(f.take(replacement,'request',id))).available,true)
  assert.equal((await f.list(replacement)).rides[0].id,id)
  await f.drive(replacement,'accept',{id})
  assert.equal((await status()).driver.plate,replacement.plate)
  const {otp}=await f.send({action:'endOtp',id:currentId,token:first.token})
  await f.drive(current,'finish',{id:currentId,otp})
  assert.equal((await status()).driver.plate,replacement.plate)
  assert.equal(f.deliveries.length,0)
})

for(const end of ['withdrawal','rejection','expiry'])test('nearby fallback gets a new public notice after private offer '+end,async()=>{
  const f=await fixture(),[chosen,other]=f.drivers
  for(const d of [chosen,other])await f.enroll(d)
  const body={...booking(),priority:'nearby'}
  const {ride:{id}}=await f.send(body)
  f.take(chosen,'request',id)
  const original=f.take(other,'request',id)
  await f.assign(id,chosen,'offer')
  f.take(chosen,'offer',id)
  assert.equal((await f.state(original)).available,false)
  if(end==='withdrawal') {
    const [row]=(await f.admin('adminLiveRides')).rides
    await f.admin('adminWithdrawOffer',{id,expectedVersion:row.version})
  } else if(end==='rejection') {
    const [{manualOfferId}]=(await f.list(chosen)).rides
    await f.drive(chosen,'reject',{id,manualOfferId})
  } else f.advance(30_001)
  await f.send({action:'status',token:body.token})
  const fresh=f.take(other,'request',id)
  assert.equal((await f.state(fresh)).available,true)
  assert.equal((await f.state(original)).available,false)
  f.advance(30_001)
  assert.equal((await f.list(other)).rides[0].id,id)
  assert.equal(f.deliveries.length,0)
})

for(const cause of ['offline','suspended','busy'])test('nearby alerts follow the next eligible driver once when the first becomes '+cause,async()=>{
  const f=await fixture(),[near,next,unmatched]=f.drivers
  for(const d of [near,next,unmatched])await f.enroll(d)
  const position={nearby:true,women:true,lat:33.72,lon:73.055}
  await f.drive(near,'presence',position)
  await f.drive(next,'presence',{...position,lat:33.69})
  const body={...booking(),priority:'nearby',womenOnly:true}
  const {ride:{id}}=await f.send(body)
  const original=f.take(near,'request',id)
  assert.equal(f.deliveries.length,0)
  f.advance(2500)
  if(cause==='offline')await f.drive(near,'setDriverAvailability',{online:false})
  else if(cause==='suspended')await f.admin('setSuspension',{role:'driver',accountId:near.id,suspended:true,reason:'Under review'})
  else {
    await f.drive(near,'accept',{id:(await f.send(booking())).ride.id})
    f.deliveries.length=0
  }
  const status=()=>f.send({action:'status',token:body.token})
  f.loseWrites(1)
  await Promise.all([status(),status()])
  assert.equal((await f.state(original)).available,false)
  const replacement=f.take(next,'request',id)
  assert.equal((await f.state(replacement)).available,true)
  f.advance(27_501)
  await status()
  assert.equal(f.deliveries.length,0)
  assert.equal((await f.list(next)).rides[0].acceptBy,f.now()+30_000)
})

test('when a replacement lookup crosses the priority deadline, each driver gets one alert',async()=>{
  let slow=false
  const f=await fixture({beforeRecipients(){if(slow){f.advance(2000);slow=false}}})
  const [first,second,third]=f.drivers
  for(const [driver,lat] of [[first,33.72],[second,33.69],[third,33.67]]) {
    await f.enroll(driver)
    await f.drive(driver,'presence',{nearby:true,women:false,lat,lon:73.055})
  }
  const body={...booking(),priority:'nearby'}
  const {ride:{id}}=await f.send(body)
  f.take(first,'request',id)
  f.advance(29_000)
  await f.drive(first,'setDriverAvailability',{online:false})
  slow=true
  for(let i=0;i<2;i++)await f.send({action:'status',token:body.token})
  f.take(second,'request',id)
  f.take(third,'request',id)
  assert.equal(f.deliveries.length,0)
})
