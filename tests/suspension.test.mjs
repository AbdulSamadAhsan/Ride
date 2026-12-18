import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {referralCode} from '../shared/rewards.mjs'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'

const secret=()=>randomBytes(32).toString('hex')
const admin={email:'admin@example.test',password:secret()}
const adminPassword=passwordRecord(admin.password)
// One person may have both accounts. A suspension applies only to the selected role.
const rider={email:'sam@example.test',password:secret()}
const driver={email:rider.email,password:secret()}
const car={name:'Sam',car:'Silver Alto',plate:'ISB-815',vehicle:0}
const plan={
  pickup:{name:'Park',lat:31.77,lon:74.41},dropoff:{name:'Library',lat:31.80,lon:74.40},
  when:null,riders:1,vehicle:0,
}
const reason='Pending review of account documents'
const auth=({key,token})=>({key,token})
const riderAuth=({key,token})=>({riderId:token,riderKey:key})

// Exercise the real office gateway and account store without external services.
async function fixture(remember=false) {
  const storage=memoryAccounts(),password=await adminPassword
  const cookies=new Map()
  let now=Date.UTC(2026,11,14,12),rides=[],version=0,dispatch,accounts,officeData,beforeRead,beforeWrite
  function restart() {
    accounts=makeAccounts({storage,adminEmail:admin.email,adminPassword:password,now:()=>now})
    dispatch=makeDispatch({accounts,
      now:()=>now,
      read:async()=>{
        const hook=beforeRead
        beforeRead=undefined
        if(hook)await hook()
        return structuredClone({rides,version,archives:[],office:officeData})
      },
      write:async(next,expected,snapshot)=>{
        const hook=beforeWrite
        beforeWrite=undefined
        if(hook)await hook()
        if (expected!==version) return false
        rides=structuredClone(next)
        officeData=structuredClone(snapshot.office)
        version++
        return true
      },
    })
  }
  restart()
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  async function send(body,expected=200,post=dispatch) {
    const cookie=post===gateway ? '' : [...cookies.values()].join('; ')
    const response=await post(new Request('https://roam.invalid/api',{
      method:'POST',headers:{'Content-Type':'application/json',cookie},body:JSON.stringify(body),
    }))
    for (const value of response.headers.getSetCookie()) {
      cookies.set(value.split('=')[0],value.split(';')[0])
    }
    const raw=await response.text()
    assert.match(response.headers.get('cache-control'),/no-store/)
    assert.doesNotMatch(raw,/"(?:password|passwordHash|owner|profile|sessionHash|cookieHash|sessions|hash|failures|riderKey)":/)
    if (!['setSuspension','adminAccounts'].includes(body.action) || !response.ok) {
      assert.ok(!raw.includes(reason),body.action+' leaked a private reason')
    }
    const data=JSON.parse(raw)
    if (expected==='denied') assert.ok(response.status>=400 && response.status<500,body.action)
    else assert.equal(response.status,expected,body.action+' '+(data.error??''))
    if (!response.ok) assert.deepEqual(Object.keys(data),['error'])
    return data
  }
  const {key}=await send({action:'loginAdmin',...admin},200,gateway)
  const r=await send({action:'registerRider',...rider,name:'Sam',remember})
  const d=await send({action:'registerDriver',cnic:'12345-1234567-1',...driver,driver:car,remember})
  const office=(fields,expected)=>send({key,...fields},expected,gateway)
  const list=async()=>(await office({action:'adminAccounts'})).accounts
  const initial=await list()
  const target=role=>initial.find(a=>a.role===role)
  const change=(role,suspended=true)=>({
    action:'setSuspension',role,accountId:target(role).id,suspended,...(suspended && {reason}),
  })
  const book=(session=r,token=secret(),expected)=>send({
    action:'create',plan,token,historyToken:session.token,...riderAuth(session),
  },expected)
  const drive=(action,fields={},expected)=>send({action,...auth(d),...fields},expected)
  return {send,office,list,initial,change,book,drive,restart,key,r,d,storage,get accounts(){return accounts},advance:ms=>{now+=ms},now:()=>now,
    beforeRead:hook=>{beforeRead=hook},beforeWrite:hook=>{beforeWrite=hook}}
}

test('a customer suspension invalidates a new ride before the queue read and before a competing booking save',async()=>{
  const f=await fixture()
  const token=secret()
  await f.book(f.r,token)
  f.beforeRead(async()=>{
    await f.office(f.change('rider'))
    // A second device may cancel the old booking, but this must not let
    // the pending request create a new ride after the suspension.
    await f.send({action:'cancel',token,...riderAuth(f.r)})
  })
  await f.book(f.r,secret(),403)
  assert.deepEqual((await f.drive('list')).rides,[])
  await f.office(f.change('rider',false))
  f.beforeWrite(()=>f.office(f.change('rider')))
  await f.book(f.r,secret(),403)
  assert.deepEqual((await f.drive('list')).rides,[])
  await f.office(f.change('rider',false))
  assert.equal((await f.book()).ride.status,'searching')
})

test('only an authenticated admin can inspect or suspend an actual rider or driver account',async()=>{
  const f=await fixture()
  assert.equal(f.initial.length,2)
  for (const a of f.initial) {
    assert.match(a.id,/^[a-f0-9]{16}$/)
    assert.ok(['driver','rider'].includes(a.role))
    assert.equal(a.name,'Sam')
    assert.equal(a.email,rider.email)
    assert.equal(a.plate,a.role==='driver'?car.plate:undefined)
    assert.equal(a.createdAt,f.now())
    assert.equal(a.suspended,false)
    assert.ok(Object.keys(a).every(k=>['id','role','name','email','plate','createdAt','suspended'].includes(k)))
  }
  assert.notEqual(f.initial[0].id,f.initial[1].id)
  const action=f.change('rider')
  for (const key of [undefined,f.r.key,f.d.key]) {
    for (const request of [{action:'adminAccounts'},action]) {
      await f.send({...request,key},'denied')
      await f.office({...request,key},'denied')
    }
  }
  for (const invalid of [
    {role:'admin'},{role:'driver'},{accountId:secret()},{suspended:'true'},{suspended:undefined},
    {reason:undefined},{reason:'  '},{reason:' ok '},{reason:'x'.repeat(201)},{reason:['test']},
  ]) {
    await f.office({...action,...invalid},'denied')
    await f.send({...action,key:f.key,...invalid},'denied')
  }
  assert.deepEqual(await f.list(),f.initial)
  await f.office({action:'logoutAdmin'})
  await f.office(action,'denied')
  await f.office({action:'adminAccounts'},'denied')
})

test('suspension survives restart, blocks sign-in and remembered sessions, and can be lifted independently',async()=>{
  const f=await fixture(true)
  assert.ok(f.r.persistent && f.d.persistent)
  f.advance(1000)
  const {accounts}=await f.office(f.change('rider'))
  const blocked=accounts.find(a=>a.role==='rider')
  assert.equal(blocked.suspended,true)
  assert.equal(blocked.reason,reason)
  assert.equal(blocked.changedAt,f.now())
  assert.equal(accounts.find(a=>a.role==='driver').suspended,false)
  f.restart()
  await f.office({...f.change('rider'),reason:'Another reason'},409)
  assert.deepEqual(await f.list(),accounts)
  await f.book(f.r,secret(),403)
  await f.send({action:'resumeRider',...auth(f.r)},403)
  await f.send({action:'updateRider',...auth(f.r),name:'New name'},403)
  await f.send({action:'requestTopUp',...riderAuth(f.r),token:f.r.token,amountCents:12_500},403)
  await f.send({action:'loginRider',...rider},403)
  await f.send({action:'loginRider',...rider,password:secret()},401)
  assert.deepEqual((await f.drive('list')).rides,[])
  await f.office(f.change('rider',false))
  const restored=await f.send({action:'loginRider',...rider})
  assert.equal(restored.token,f.r.token)
  const {ride:{id}}=await f.book(restored)
  assert.equal((await f.drive('list')).rides[0].id,id)
  await f.office(f.change('driver'))
  await f.drive('list',{suspended:false},403)
  await f.drive('accept',{id,suspended:false},403)
  await f.drive('resumeDriver',{},403)
  await f.drive('updateDriver',{driver:car},403)
  await f.send({action:'loginDriver',...driver},403)
  await f.send({action:'loginDriver',...driver,password:secret()},401)
  await f.office(f.change('driver',false))
  const fresh=await f.send({action:'loginDriver',...driver})
  assert.equal(fresh.token,f.d.token)
  assert.equal((await f.send({action:'accept',...auth(fresh),id})).ride.status,'accepted')
  assert.ok((await f.list()).every(a=>!a.suspended && a.reason===undefined))
})

test('suspending both parties does not strand an assigned trip or prevent secure completion',async()=>{
  const f=await fixture()
  const token=secret()
  const {ride:{id,quoteCents}}=await f.book(f.r,token)
  await f.drive('accept',{id})
  await Promise.all(['rider','driver'].map(role=>f.office(f.change(role))))
  f.restart()
  assert.ok((await f.list()).every(a=>a.suspended))
  const {rides:[trip]}=await f.office({action:'adminOverview'})
  assert.equal(trip.riderId,f.initial.find(a=>a.role==='rider').id)
  assert.equal(trip.driverId,f.initial.find(a=>a.role==='driver').id)
  const riderRequest=action=>f.send({action,id,token,...riderAuth(f.r)})
  assert.equal((await riderRequest('status')).ride.status,'accepted')
  const assigned=await f.drive('list')
  assert.equal(assigned.ride.id,id)
  assert.deepEqual(assigned.rides,[])
  await f.drive('arrive',{id})
  await f.drive('start',{id})
  await f.drive('finish',{id},400)
  const {otp}=await riderRequest('endOtp')
  await f.drive('finish',{id,otp})
  const {ride}=await f.drive('collect',{id,method:'cash',cashReceivedCents:quoteCents})
  assert.equal(ride.status,'completed')
  assert.equal(ride.fare.totalCents,quoteCents)
  assert.ok(ride.fare.paidAt)
  await f.book(f.r,secret(),403)
  await f.drive('list',{},403)
})

test('preset and custom deadlines take effect on the server and restore every permission at the exact deadline',async()=>{
  const f=await fixture(true)
  const until=f.now()+60_000
  const driverUntil=f.now()+90_000
  const {profile}=(await f.storage.read()).data.riders[0]
  const code=referralCode(profile)
  const wallet={action:'adminWallet',accountId:f.change('rider').accountId,key:f.key}
  const dispatchers=()=>f.accounts.dispatchDrivers({key:f.key})
  const before=await dispatchers()
  assert.equal(before.length,1)
  assert.equal(before[0].driverId,f.change('driver').accountId)
  assert.deepEqual(before[0].driver,car)
  assert.equal((await f.accounts.dispatchDrivers(auth(f.d))).status,401)
  const riderChange={...f.change('rider'),durationMinutes:1,expectedChangedAt:null}
  const {now,accounts}=await f.office(riderChange)
  assert.equal(now,f.now())
  assert.equal(accounts.find(a=>a.role==='rider').suspendedUntil,until)
  await f.office({...f.change('driver'),suspendedUntil:driverUntil})
  f.restart()
  f.advance(59_999)
  assert.ok((await f.list()).every(a=>a.suspended))
  assert.equal(await f.accounts.activeRider(profile),false)
  assert.equal(await f.accounts.repeatAccess(profile),'paused')
  assert.equal(await f.accounts.referrer(code),undefined)
  assert.equal((await f.accounts.walletRecipient(wallet)).status,409)
  await f.book(f.r,secret(),403)
  assert.deepEqual(await dispatchers(),[])
  const vehicle={expectedPlate:car.plate,driver:{car:'Green Mini',plate:'ABC 440',vehicle:0}}
  const doc={kind:'cnic',files:[{type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQAAAABazTCJAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC'}]}
  await f.drive('addVehicle',vehicle,403)
  await f.drive('uploadDocument',doc,403)
  f.advance(1)
  assert.equal(await f.accounts.activeRider(profile),true)
  assert.equal(await f.accounts.repeatAccess(profile),true)
  assert.equal(await f.accounts.referrer(code),profile)
  assert.equal((await f.accounts.walletRecipient(wallet)).profile,profile)
  const row=(await f.list()).find(a=>a.role==='rider')
  assert.equal(row.suspended,false)
  assert.equal(row.changedAt,until)
  assert.equal(row.autoRestored,true)
  assert.equal(row.reason,undefined)
  assert.equal(row.suspendedUntil,undefined)
  await f.office(riderChange,409)
  await f.office(f.change('rider',false),409)
  await f.send({action:'resumeRider',...auth(f.r)})
  await f.send({action:'updateRider',...auth(f.r),name:'New name'})
  const {ride}=await f.book()
  await f.drive('list',{},403)
  f.advance(30_000)
  assert.deepEqual(await dispatchers(),before)
  await f.drive('resumeDriver')
  await f.drive('addVehicle',vehicle)
  await f.drive('uploadDocument',doc)
  await f.drive('list')
  await f.drive('accept',{id:ride.id})
  assert.ok((await f.list()).every(a=>!a.suspended && a.autoRestored))
})

test('invalid expiry settings are rejected and an expired suspension cannot alter its replacement',async()=>{
  const f=await fixture()
  const change=f.change('driver')
  const end=f.now()+120_000
  for(const fields of [
    {suspendedUntil:null},{suspendedUntil:'tomorrow'},{suspendedUntil:f.now()},{suspendedUntil:f.now()-1},
    {suspendedUntil:end+0.5},{suspendedUntil:Number.MAX_SAFE_INTEGER},{durationMinutes:0},
    {durationMinutes:-1},{durationMinutes:1.5},{durationMinutes:'15'},{durationMinutes:null},
    {durationMinutes:1,suspendedUntil:end},{durationMinutes:Number.MAX_SAFE_INTEGER},
  ]) {
    await f.send({...change,...fields,key:f.key},400)
    await f.office({...change,...fields},400)
  }
  assert.deepEqual(await f.list(),f.initial)
  await f.office({...change,suspendedUntil:end})
  const restore={...f.change('driver',false),expectedChangedAt:f.now()}
  await f.office({...restore,durationMinutes:10},400)
  f.advance(10_000)
  await f.office(restore)
  f.advance(10_000)
  await f.office({...change,expectedChangedAt:f.now()-10_000})
  await f.office(restore,409)
  f.advance(120_000)
  const row=(await f.list()).find(a=>a.role==='driver')
  assert.equal(row.suspended,true)
  assert.equal(row.suspendedUntil,undefined)
  await f.send({action:'loginDriver',...driver},403)
  await f.office({...f.change('driver',false),expectedChangedAt:row.changedAt})
  assert.equal((await f.send({action:'loginDriver',...driver})).token,f.d.token)
})

test('dispatch directory excludes signed-out drivers and rechecks admin authorization',async()=>{
  const f=await fixture()
  const list=()=>f.accounts.dispatchDrivers({key:f.key})
  const [first]=await list()
  const {sessionHash}=await f.accounts.authorize('driver',auth(f.d))
  assert.match(sessionHash,/^[a-f0-9]{64}$/)
  assert.notEqual(sessionHash,f.d.key.slice(3))
  assert.deepEqual(first.sessions,[sessionHash])
  const next=await f.send({action:'loginDriver',...driver})
  assert.equal((await list())[0].sessions.length,2)
  await f.drive('logoutDriver')
  const [remaining]=await list()
  assert.equal(remaining.sessions.length,1)
  assert.ok(!remaining.sessions.includes(sessionHash))
  await f.send({action:'logoutDriver',...auth(next)})
  assert.deepEqual(await list(),[])
  await f.office({action:'logoutAdmin'})
  assert.equal((await list()).status,401)
})

test('reporting a passenger is private, requires an assignment and leaves access unchanged until an owner acts',async()=>{
  const f=await fixture()
  const token=secret(),{ride:{id}}=await f.book(f.r,token)
  const fields={id,topic:'conduct',description:'The passenger left rubbish in the vehicle.'}
  await f.drive('reportPassenger',fields,404)
  await f.drive('accept',{id})
  await f.drive('reportPassenger',{...fields,description:'Contact me at 0300 0000000'},400)
  await f.drive('reportPassenger',{...fields,topic:'other',description:'CNIC ۱۲۳۴۵-۱۲۳۴۵۶۷-۱'},400)
  await f.drive('reportPassenger',{...fields,topic:'unknown'},400)
  const {report}=await f.drive('reportPassenger',{...fields,riderId:secret(),profile:secret()})
  assert.equal(report.status,'pending')
  assert.equal(report.rideId,id)
  assert.equal(report.riderId,undefined)
  await f.drive('reportPassenger',fields,409)
  assert.deepEqual((await f.drive('passengerReports')).reports,[report])
  const {key,token:other}=await f.send({action:'registerDriver',email:'second@example.test',password:secret(),
    driver:{...car,name:'Alex',plate:'KHI-121'},cnic:'12345-7654321-0'})
  await f.send({action:'reportPassenger',...fields,key,token:other},404)
  assert.deepEqual((await f.send({action:'passengerReports',key,token:other})).reports,[])
  const customer=action=>f.send({action,id,token,...riderAuth(f.r)})
  assert.ok(!JSON.stringify(await customer('status')).includes(fields.description))
  const target=f.initial.find(a=>a.role==='rider')
  const {passengerReports:[item]}=await f.office({action:'adminOverview'})
  assert.equal(item.riderId,target.id)
  assert.equal(item.driverId,f.initial.find(a=>a.role==='driver').id)
  assert.equal(item.plate,car.plate)
  assert.ok((await f.list()).every(a=>!a.suspended))
  const review={action:'reviewPassengerReport',id:item.id,decision:'resolved',resolution:'Our fleet has reviewed your report.'}
  await f.office({...review,key:f.d.key},'denied')
  await f.office({...review,resolution:'Please call 0300 5555555'},400)
  await f.office({action:'setGuestBlock',id:item.id,blocked:true,reason:'Report reviewed'},409)
  await f.office({action:'setSuspension',role:'rider',accountId:item.riderId,suspended:true,reason})
  await f.office(review)
  await f.office(review,409)
  f.restart()
  const {reports:[reviewed]}=await f.drive('passengerReports',{id})
  assert.equal(reviewed.resolution,review.resolution)
  assert.equal(reviewed.status,'resolved')
  await f.drive('arrive',{id})
  await f.drive('start',{id})
  const {otp}=await customer('endOtp')
  await f.drive('finish',{id,otp})
  await f.drive('collect',{id,method:'cash'})
  await f.book(f.r,secret(),403)
  await f.office(f.change('rider',false))
  const history=await f.send({action:'riderHistory',token:f.r.token,...riderAuth(f.r)})
  assert.ok(!JSON.stringify(history).includes(fields.description))
  assert.equal((await f.book()).ride.status,'searching')
})

test('owner can block and restore a guest booking profile without changing existing trips or other guests',async()=>{
  const f=await fixture()
  const token=secret(),historyToken=secret()
  const create={action:'create',plan,token,historyToken,guest:{name:'Ali'}}
  const {ride:{id}}=await f.send(create)
  await f.drive('accept',{id})
  await f.send({action:'cancel',token})
  const submitted={id,topic:'damage',description:'Damage to the back seat.'}
  const {report}=await f.drive('reportPassenger',submitted)
  const {passengerReports:[row]}=await f.office({action:'adminOverview'})
  assert.equal(row.guest,true)
  const block={action:'setGuestBlock',id:report.id,blocked:true,reason:'Guest booking under review'}
  await f.office({...block,key:f.d.key},'denied')
  await f.office({...block,reason:'x'},400)
  await f.office(block)
  await f.office(block,409)
  assert.equal((await f.office({action:'adminOverview'})).passengerReports[0].guestBlocked,true)
  f.restart()
  await f.send({...create,token:secret()},403)
  assert.equal((await f.send({...create,token:secret(),historyToken:secret()})).ride.status,'searching')
  const result=await f.send({action:'registerRider',email:'linked@example.test',password:secret(),legacyToken:historyToken})
  await f.book(result,secret(),403)
  await f.office({...block,blocked:false})
  assert.equal((await f.book(result)).ride.status,'searching')
  assert.equal((await f.office({action:'adminOverview'})).passengerReports[0].guestBlocked,false)
})
