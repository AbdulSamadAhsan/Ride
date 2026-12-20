import assert from 'node:assert/strict'
import {createHash, randomBytes} from 'node:crypto'
import test from 'node:test'
import {makeDispatch} from './dispatch-fixture.mjs'
import {adminGateway} from '../admin/api/admin.mjs'

const secret = () => randomBytes(32).toString('hex')
const hash = text => createHash('sha256').update(text).digest('hex')
const wrong = otp => (otp[0]==='0'?'1':'0')+otp.slice(1)
const privateFields = /"(?:[^"]*(?:otp|challenge|lockedUntil|failures)|adminEnd|salt|owner|driverHash|historyOwner|key)":/i
const privateFieldsForClosedRide = /"(?:[^"]*(?:challenge|failures|lockedUntil)|adminEnd|salt|otp|tripShare|shareVersion|phones|messages|walletReservedCents)":/i
const driver = {name:'Jo',car:'Blue car',plate:'TEST',vehicle:0}
const plan = {
  pickup:{name:'Park',lat:31.77,lon:74.41},dropoff:{name:'Pier',lat:31.80,lon:74.40},
  when:null,riders:1,vehicle:0,
}

// Exercise both HTTP handlers with the same isolated queue and conditional writes.
function fixture() {
  const key=secret(), auth={key:secret(),token:secret()}, historyToken=secret()
  let time=Date.UTC(2026,10,1),version=0,reads=0,rides=[]
  const dispatch=makeDispatch({
    keyHash:hash(auth.key),officeHash:hash(key),now:()=>time,
    read:async()=>{reads++;return {rides:structuredClone(rides),version,archives:[]}},
    write:async(next,expected)=>{
      if(expected!==version) return false
      rides=structuredClone(next)
      version++
      return true
    },
  })
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  async function send(body,expected=200,post=dispatch) {
    const response=await post(new Request('https://roam.invalid/api',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    assert.match(response.headers.get('cache-control'),/no-store/)
    const result=await response.json()
    if(expected==='denied') assert.ok(response.status>=400 && response.status<500,body.action)
    else if(expected!=='race') assert.equal(response.status,expected,body.action+' '+(result.error??''))
    if(!response.ok) assert.deepEqual(Object.keys(result),['error'])
    if(!['endOtp','adminEndOtp'].includes(body.action)) assert.doesNotMatch(JSON.stringify(result),privateFields)
    return expected==='race'?response.status:result
  }
  const admin=(action,fields={},expected)=>send({action,key,...fields},expected,gateway)
  async function book(options={}) {
    const token=secret()
    const {ride:{id,quoteCents}}=await send({action:'create',plan,token,historyToken,...options})
    const drive=(action,fields={},expected)=>send({action,...auth,id,driver,...fields},expected)
    const start=async()=>{await drive('accept');await drive('arrive');await drive('start')}
    const issue=expected=>admin('adminEndOtp',{id},expected)
    const finish=(otp,expected)=>admin('adminFinish',{id,otp},expected)
    const riderCode=()=>send({action:'endOtp',id,token})
    const status=async()=>(await send({action:'status',token})).ride
    return {id,token,quoteCents,drive,start,issue,finish,riderCode,status}
  }
  return {auth,historyToken,admin,send,book,now:()=>time,advance:ms=>{time+=ms},
    legacyDeadline(id,at){rides.find(r=>r.id===id).expiresAt=at;version++},
    reads:()=>reads,writes:()=>version,stored:()=>JSON.stringify(rides)}
}

test('only office credentials can regenerate an admin code or finalize a ride',async()=>{
  const f=fixture(),r=await f.book()
  await r.start()
  const before=f.reads()
  for(const action of ['adminEndOtp','adminFinish']) {
    for(const auth of [f.auth,{token:r.token},{key:secret()}]) {
      await f.send({action,id:r.id,otp:'123456',...auth},403)
    }
    await f.admin(action,{...f.auth,id:r.id,otp:'123456'},403)
  }
  assert.equal(f.reads(),before)
  await r.finish('123456','denied')
  const {otp}=await r.issue()
  for(const bad of [undefined,null,Number(otp),[otp],otp.slice(1),' '+otp]) await r.finish(bad,'denied')
  await f.admin('adminFinish',{id:secret().slice(0,24),otp},'denied')
  assert.equal((await r.status()).status,'riding')
})

test('admin OTP rotation leaves rider verification independent and keeps codes out of records',async()=>{
  const f=fixture(),r=await f.book()
  await r.start()
  const rider=await r.riderCode()
  const first=await r.issue(),fresh=await r.issue()
  assert.match(fresh.otp,/^\d{6}$/)
  assert.equal(fresh.now,f.now())
  assert.equal(fresh.expiresAt,f.now()+300_000)
  assert.notEqual(first.otp,fresh.otp)
  assert.deepEqual(await r.riderCode(),rider)
  assert.ok(!f.stored().includes(JSON.stringify(fresh.otp)))
  await r.finish(first.otp,'denied')
  assert.notEqual(fresh.otp,rider.otp)
  await r.finish(rider.otp,409)
  await r.drive('finish',{otp:fresh.otp},403)
  await f.admin('adminOverview')
  await r.drive('list',{vehicle:0})
  assert.equal((await r.status()).status,'riding')
  await r.drive('finish',{otp:rider.otp})
  await r.finish(fresh.otp,'denied')
  assert.doesNotMatch(f.stored(),privateFieldsForClosedRide)
  assert.equal((await f.admin('adminOverview')).rides[0].adminCompletedAt,undefined)
})

test('admin codes expire at five minutes and never reopen an expired legacy trip',async()=>{
  const f=fixture(),r=await f.book()
  await r.start()
  const {otp}=await r.issue()
  f.advance(300_000)
  await r.finish(otp,'denied')
  f.advance(10*3600000)
  const last=await r.issue()
  assert.equal(last.expiresAt,f.now()+300_000)
  assert.equal((await r.status()).status,'riding')
  f.legacyDeadline(r.id,f.now()+1000)
  f.advance(1000)
  await r.finish(last.otp,'denied')
  await r.issue('denied')
  assert.equal((await r.status()).status,'expired')
})

test('admin failures survive regeneration and lock verification for one minute',async()=>{
  const f=fixture(),r=await f.book()
  await r.start()
  const first=await r.issue()
  await r.finish(wrong(first.otp),'denied')
  const fresh=await r.issue()
  const attempts=await Promise.all(Array.from({length:4},()=>r.finish(wrong(fresh.otp),'race')))
  assert.deepEqual(attempts.sort(),[409,409,409,429])
  f.advance(59_999)
  await r.finish(fresh.otp,429)
  await r.issue(429)
  assert.equal((await r.status()).status,'riding')
  f.advance(1)
  await r.finish(fresh.otp)
})

test('locking either completion flow cannot lock out the other',async()=>{
  for(const blockDriver of [true,false]) {
    const f=fixture(),r=await f.book()
    await r.start()
    const admin=await r.issue(),rider=await r.riderCode()
    assert.notEqual(admin.otp,rider.otp)
    for(let i=1;i<=5;i++) {
      if(blockDriver) await r.drive('finish',{otp:admin.otp},i===5?429:403)
      else await r.finish(rider.otp,i===5?429:409)
    }
    if(blockDriver) await r.finish(admin.otp)
    else await r.drive('finish',{otp:rider.otp})
    assert.equal((await r.status()).status,'completed')
    assert.doesNotMatch(f.stored(),privateFieldsForClosedRide)
  }
})

test('searches, unstarted assignments and cancelled rides cannot become paid rides',async()=>{
  const f=fixture(),r=await f.book()
  for(const action of [null,'accept','arrive','cancelDriver']) {
    if(action) await r.drive(action)
    await r.issue('denied')
    await r.finish('123456','denied')
  }
  assert.equal((await r.status()).status,'searching')
  await f.send({action:'cancel',token:r.token})
  assert.equal((await r.status()).status,'cancelled')
  await r.issue('denied')
  await r.finish('123456','denied')
})

test('admin completion closes sharing, preserves both receipts and leaves cash for collection',async()=>{
  const f=fixture(),r=await f.book()
  await r.start()
  const {tripShare}=await f.send({action:'shareTrip',token:r.token,id:r.id,op:'start',version:0})
  await r.riderCode()
  const {otp}=await r.issue()
  const result=await r.finish(otp)
  assert.equal(result.id,r.id)
  assert.equal(result.status,'completed')
  assert.equal(result.completedAt,f.now())
  assert.doesNotMatch(f.stored(),privateFieldsForClosedRide)
  await f.send({action:'followTrip',token:tripShare.code},404)
  await r.issue('denied')
  await r.finish(otp,'denied')
  for(const body of [{action:'driverHistory',...f.auth},{action:'riderHistory',token:f.historyToken}]) {
    const {rides}=await f.send(body)
    assert.equal(rides.length,1)
    assert.equal(rides[0].status,'completed')
    assert.equal(rides[0].fare.totalCents,r.quoteCents)
    assert.equal(rides[0].fare.paidAt,undefined)
  }
  f.advance(1000)
  const {ride}=await r.drive('collect',{method:'cash'})
  assert.equal(ride.fare.paidAt,f.now())
  const overview=await f.admin('adminOverview')
  assert.equal(overview.rides[0].adminCompletedAt,result.completedAt)
  assert.equal(overview.rides[0].method,'cash')
})

for(const full of [true,false]) test('concurrent admin submissions apply '+(full?'full':'partial')+' wallet credit once',async()=>{
  const f=fixture(),cash=await f.book()
  await cash.start()
  await cash.drive('finish',{otp:(await cash.riderCode()).otp})
  const credit=full?cash.quoteCents:1000
  await cash.drive('collect',{method:'cash',cashReceivedCents:cash.quoteCents+credit})
  const r=await f.book({useWallet:full})
  await r.start()
  const {otp}=await r.issue()
  await r.finish(wrong(otp),'denied')
  assert.equal((await r.status()).walletReservedCents,credit)
  const before=f.writes()
  const results=await Promise.all([r.finish(otp,'race'),r.finish(otp,'race')])
  assert.deepEqual(results.sort(),[200,409])
  assert.equal(f.writes(),before+1)
  const {fare}=await r.status()
  assert.equal(fare.walletPaidCents,credit)
  assert.equal(fare.method,full?'wallet':undefined)
  assert.equal(fare.paidAt,full?f.now():undefined)
  assert.deepEqual(await f.send({action:'wallet',token:f.historyToken}),{walletBalanceCents:0,walletReservedCents:0})
  if(!full) {
    const due=r.quoteCents-credit
    await r.drive('collect',{method:'cash',cashReceivedCents:due-1},400)
    await r.drive('collect',{method:'cash',cashReceivedCents:due})
    assert.equal((await r.status()).fare.method,'cash')
  }
})
