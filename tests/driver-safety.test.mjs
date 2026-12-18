import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {test} from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeStore} from '../shared/store.mjs'
import {isDriverFavourite} from '../shared/office.mjs'

const secret=()=>randomBytes(32).toString('hex')
const hash=s=>createHash('sha256').update(s).digest('hex')
function registered() {
  const token=secret()
  return {token,riderId:token,riderKey:secret()}
}
const rider=registered(),other=registered(),guest={token:secret()},admin={key:secret()}
const first={token:secret(),key:secret()},second={token:secret(),key:secret()}
const car={name:'Ali',plate:'TEST-A',vehicle:0,car:'Red car'}
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:null,riders:1,vehicle:0,
}
const topic='safety',description='The driver ran a red light.'
const resolution='We reviewed your report with the fleet.'
const empty={blockedDrivers:[],favouriteDrivers:[],reports:[]}
const now=Date.UTC(2026,11,18,12)
const root='dispatch/pk/active-v1.json'

function fixture() {
  let beforeWrite
  const files=new Map([[root,JSON.stringify({rides:[],archives:[]})]])
  const state=()=>JSON.parse(files.get(root))
  const store=makeStore({
    now:()=>now,
    head:async path=>({etag:hash(files.get(path))}),
    get:async path=>({stream:new Response(files.get(path)).body}),
    put:async(path,body,options)=>{
      assert.equal(options.ifMatch,hash(files.get(path)))
      files.set(path,body)
    },
  })
  const post=makeDispatch({
    ...store,now:()=>now,
    async write(rides,version,snapshot) {
      if (beforeWrite) {
        const compete=beforeWrite
        beforeWrite=undefined
        await compete()
      }
      if (version!==hash(files.get(snapshot.path))) return false
      return store.write(rides,version,snapshot)
    },
    accounts:{
      async authorize(role,{key,token}) {
        if (role==='admin' && key===admin.key) return {pendingDocuments:2}
        if (role==='rider' && [rider,other].some(r=>r.token===token && r.riderKey===key)) {
          return {owner:hash('owner:'+token),profile:hash('profile:'+token),name:'Sana Khan'}
        }
        if (role==='driver' && [first,second].some(d=>d.token===token && d.key===key)) {
          return {owner:hash('driver:'+token),driver:token===first.token?car:{...car,name:'Sara',plate:'TEST-B'}}
        }
        return Response.json({error:'Signed out.'},{status:403,headers:{'Cache-Control':'no-store'}})
      },
    },
  })
  const gateway=adminGateway((url,init)=>post(new Request(url,init)))
  async function send(body,expected=200,viaGateway=false) {
    const response=await (viaGateway?gateway:post)(new Request('https://roam.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    assert.match(response.headers.get('cache-control'),/no-store/)
    const raw=await response.text()
    const data=JSON.parse(raw)
    assert.equal(response.status,expected,body.action+' '+(data.error??''))
    assert.doesNotMatch(raw,/"(?:owner|historyOwner|driverHash|profile|key|token|riderKey|driverBlocks|driverFavourites)"\s*:/)
    for (const value of [admin.key,rider.token,rider.riderKey,guest.token,first.key,hash('profile:'+rider.token),hash('driver:'+first.token)]) {
      assert.ok(!raw.includes(value),body.action+' exposed a credential or private ID')
    }
    if (body.key===first.key || body.key===second.key) {
      assert.doesNotMatch(raw,/"(?:driverReports|reports|blockedDrivers|favouriteDrivers)"\s*:/)
      for (const value of [description,resolution]) assert.ok(!raw.includes(value))
    }
    return data
  }
  const overview=()=>send({action:'adminOverview',...admin},200,true)
  const safety=(user=rider,id)=>send({action:'driverSafety',...user,id})
  const list=(who=first,fields={})=>send({action:'list',...who,vehicle:0,...fields})
  async function book(user=rider) {
    const {token:historyToken,riderId,riderKey}=user
    const token=secret()
    const {ride:{id}}=await send({action:'create',plan,token,riderId,riderKey,historyToken})
    const drive=(action,who=first,fields={},expected)=>send({action,...who,id,...fields},expected)
    const rideAction=action=>send({action,token,riderId,riderKey,id})
    async function accept() {
      await drive('accept')
      const {driver:{driverId}}=await safety(user,id)
      const request={...user,id,driverId}
      return {
        driverId,
        report:{...request,action:'reportDriver',topic,description},
        block:{...request,action:'setDriverBlock',blocked:true},
        favourite:{...request,action:'setDriverFavourite',favourite:true},
      }
    }
    async function finish() {
      await drive('arrive')
      await drive('start')
      const {otp}=await rideAction('endOtp')
      await drive('finish',first,{otp})
      await drive('collect',first,{method:'cash'})
    }
    return {id,drive,accept,finish,cancel:()=>rideAction('cancel')}
  }
  function archive() {
    const snapshot=state()
    const ride=snapshot.rides.shift()
    const page={path:'archive.json',ids:[ride.id],riders:[ride.historyOwner.slice(0,8)],drivers:[ride.driverHash.slice(0,8)]}
    files.set(page.path,JSON.stringify({rides:[ride]}))
    snapshot.archives.push(page)
    files.set(root,JSON.stringify(snapshot))
    return ()=>files.get(page.path)
  }
  return {send,safety,list,book,state,overview,archive,interrupt:fn=>{beforeWrite=fn}}
}

test('blocking keeps the current trip intact, then excludes only that rider from offers and stale decisions',async()=>{
  const f=fixture()
  const trip=await f.book()
  const {block,driverId}=await trip.accept()
  const result=await f.send(block)
  assert.deepEqual(result.blockedDrivers,[{driverId,name:car.name,plate:car.plate,blockedAt:now}])
  assert.equal(result.driver.blocked,true)
  assert.deepEqual(await f.send(block),result)
  assert.equal((await f.list()).ride.id,trip.id)
  await trip.finish()
  const next=await f.book()
  const unrelated=await f.book(other)
  assert.deepEqual((await f.list()).rides.map(r=>r.id),[unrelated.id])
  assert.equal((await f.list(first,{countOnly:true})).offerCount,1)
  assert.equal((await f.list(second,{countOnly:true})).offerCount,2)
  await next.drive('reject',first,{},409)
  await next.drive('accept',first,{},409)
  assert.deepEqual(await f.safety(other),empty)
  const unblock={...block,id:undefined,blocked:false}
  await f.send({...unblock,...other})
  assert.equal((await f.safety()).blockedDrivers.length,1)
  assert.deepEqual(await f.send(unblock),empty)
  const offer=(await f.list()).rides.find(r=>r.id===next.id)
  assert.ok(offer)
  // The request is still on screen when the rider's block wins the queue write.
  f.interrupt(()=>f.send(block))
  await next.drive('accept',first,{offerRound:offer.offerRound},409)
  assert.deepEqual((await f.list()).rides.map(r=>r.id),[unrelated.id])
  await next.drive('accept',second)
  await unrelated.drive('accept')
})

test('favourites follow the authenticated history, and blocking takes precedence without restoring a favourite on unblock',async()=>{
  const f=fixture()
  const trip=await f.book()
  const {driverId,favourite,block}=await trip.accept()
  await trip.cancel()
  const result=await f.send(favourite)
  assert.deepEqual(result.favouriteDrivers,[{driverId,name:car.name,plate:car.plate,favouriteAt:now}])
  assert.equal(result.driver.favourite,true)
  assert.deepEqual(await f.send(favourite),result)
  assert.deepEqual(await f.safety(other),empty)
  const {office,rides}=f.state()
  assert.equal(isDriverFavourite(office,rides[0],hash('driver:'+first.token)),true)
  assert.equal(isDriverFavourite(office,rides[0],hash('driver:'+second.token)),false)
  assert.deepEqual(await f.send({...favourite,favourite:false,id:undefined}),empty)
  f.interrupt(()=>f.send(favourite))
  const blocked=await f.send(block)
  assert.deepEqual(blocked.favouriteDrivers,[])
  assert.equal(blocked.driver.favourite,false)
  await f.send(favourite,409)
  assert.deepEqual(await f.send({...block,blocked:false,id:undefined}),empty)
})

test('only a passenger with the matching assignment can change preferences or submit a report',async()=>{
  const f=fixture()
  const trip=await f.book()
  assert.deepEqual(await f.safety(rider,trip.id),empty)
  const {report,block,favourite}=await trip.accept()
  await f.send({action:'driverSafety',...other,id:trip.id},404)
  await f.send({action:'driverSafety',...rider,token:other.token},403)
  for (const request of [report,block,favourite]) {
    await f.send({...request,id:undefined},400)
    await f.send({...request,driverId:undefined},400)
    await f.send({...request,driverId:secret().slice(0,16)},409)
    await f.send({...request,...other},404)
    await f.send({...request,riderKey:first.key},403)
  }
  await f.send({...block,blocked:'yes'},400)
  await f.send({...favourite,favourite:0},400)
  for (const invalid of [{topic:'lost'},{topic:'constructor'},{description:'   no  '},{description:'A '.repeat(251)},
    {description:'Send to name@example.invalid'},{description:'Use code 1234'},{description:null}]) {
    await f.send({...report,...invalid},400)
  }
  assert.deepEqual(await f.safety(),empty)
  // A new assignment wins while the first report is waiting to save.
  f.interrupt(async()=>{
    await trip.drive('cancelDriver')
    await trip.drive('accept',second)
  })
  for (const request of [report,block,favourite]) await f.send(request,409)
  const current=await f.safety(rider,trip.id)
  assert.equal(current.driver.name,'Sara')
  assert.deepEqual(current.reports,[])
  assert.deepEqual(await f.safety(),empty)
})

test('reports remain private to the rider and admin, including after rematching and concurrent reviews',async()=>{
  const f=fixture()
  const trip=await f.book()
  const {driverId,report}=await trip.accept()
  const firstReport=await f.send({...report,status:'resolved',resolution,driver:'Fake',plate:'Fake'})
  const [entry]=firstReport.reports
  assert.match(entry.id,/^[0-9a-f]{32}$/)
  assert.deepEqual(entry,{id:entry.id,rideId:trip.id,driverId,driver:car.name,plate:car.plate,
    topic,description,createdAt:now,status:'pending'})
  await f.send(report,409)
  assert.deepEqual(await f.safety(other),empty)
  const {driverReports,rides,pendingDocuments}=await f.overview()
  assert.equal(pendingDocuments,2)
  assert.equal(rides[0].driverId,driverId)
  assert.deepEqual(driverReports,[{...entry,rider:'Sana',riderId:rides[0].riderId}])
  await trip.drive('cancelDriver')
  await trip.drive('accept',second)
  const replacement=await f.safety(rider,trip.id)
  assert.notEqual(replacement.driver.driverId,driverId)
  assert.deepEqual(replacement.reports,[entry])
  await f.send({...report,driverId:replacement.driver.driverId,topic:'vehicle'})
  const review={action:'reviewDriverReport',...admin,id:entry.id,decision:'resolved',resolution}
  await f.send({...review,key:first.key},403)
  await f.send({...review,key:rider.riderKey},403,true)
  await f.send({...review,id:secret()},404)
  for (const invalid of [{decision:'pending'},{resolution:'Okay'},{resolution:'A '.repeat(151)},{resolution:'Call 03001234567'}]) {
    await f.send({...review,...invalid},400)
  }
  f.interrupt(async()=>assert.deepEqual(await f.send(review,200,true),{ok:true}))
  await f.send({...review,decision:'dismissed'},409)
  const [pending,resolved]=(await f.safety()).reports
  assert.deepEqual(resolved,{...entry,status:'resolved',resolution,reviewedAt:now})
  assert.equal(pending.status,'pending')
  assert.equal((await f.overview()).driverReports[1].driverId,driverId)
  await f.send({...review,id:pending.id,decision:'dismissed'},200,true)
  assert.equal((await f.safety()).reports[0].status,'dismissed')
  assert.equal((await f.overview()).cases.length,0)
  await trip.cancel()
  for (const who of [first,second]) {
    assert.deepEqual(await f.send({action:'driverCases',...who}),{cases:[]})
    await f.send({action:'driverHistory',...who})
    await f.send({action:'driverFunds',...who})
  }
  assert.deepEqual(await f.safety(other),empty)
  assert.deepEqual(await f.send({action:'wallet',...rider}),{walletBalanceCents:0,walletReservedCents:0})
})

test('archived guest receipts support safety actions without modifying payment or sharing a guest identity',async()=>{
  const f=fixture()
  const trip=await f.book(guest)
  const {report,block,driverId}=await trip.accept()
  await trip.finish()
  const archived=f.archive()
  const receipt=archived()
  assert.equal((await f.safety(guest,trip.id)).driver.driverId,driverId)
  f.interrupt(()=>f.send(report))
  await f.send(report,409)
  const result=await f.send(block)
  assert.equal(result.reports.length,1)
  assert.equal((await f.overview()).driverReports.length,1)
  assert.deepEqual(await f.safety(),empty)
  await f.send({...block,...rider},404)
  await f.book(guest)
  assert.equal((await f.list()).rides.length,0)
  assert.equal((await f.list(second)).rides.length,1)
  await f.send({...block,blocked:false,id:undefined})
  assert.equal((await f.list()).rides.length,1)
  assert.equal(archived(),receipt)
})

test('an archived passenger report preserves the paid receipt and a concurrent retry cannot submit it twice',async()=>{
  const f=fixture()
  const trip=await f.book()
  await trip.accept()
  await trip.finish()
  const archived=f.archive()
  const before=archived()
  const fields={topic:'payment',description:'The passenger disputed the cash change.'}
  f.interrupt(()=>trip.drive('reportPassenger',first,fields))
  await trip.drive('reportPassenger',first,fields,409)
  await trip.drive('reportPassenger',second,fields,404)
  const {passengerReports:reports,rides}=await f.overview()
  assert.equal(reports.length,1)
  assert.equal(reports[0].riderId,rides[0].riderId)
  assert.equal(reports[0].driverId,rides[0].driverId)
  assert.equal(archived(),before)
})

test('a reassigned ride keeps the reporting driver on each report',async()=>{
  const f=fixture()
  const trip=await f.book()
  await trip.accept()
  await trip.drive('cancelDriver')
  await trip.drive('accept',second,{matchRound:1})
  const fields={topic:'conduct',description:'Passenger requested an unsafe stop.'}
  await trip.drive('reportPassenger',first,fields)
  await trip.drive('reportPassenger',second,fields)
  const {passengerReports}=await f.overview()
  assert.deepEqual(passengerReports.map(r=>r.plate),['TEST-B','TEST-A'])
  assert.equal(passengerReports[0].riderId,passengerReports[1].riderId)
  assert.notEqual(passengerReports[0].driverId,passengerReports[1].driverId)
})
