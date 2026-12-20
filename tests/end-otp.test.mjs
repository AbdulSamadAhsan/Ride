import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { makeDispatch } from './dispatch-fixture.mjs'

const secret = () => randomBytes(32).toString('hex')
const wrong = otp => (otp[0]==='0' ? '1' : '0') + otp.slice(1)
const privateFields = /"(?:[^"]*otp[^"]*|endChallenge|endFailures|endLockedUntil)":/i
const driver = {name:'Jo',car:'Blue car',plate:'TEST',vehicle:0}
const plan = {
  pickup:{name:'Park',lat:31.77,lon:74.41},
  dropoff:{name:'Pier',lat:31.80,lon:74.40},
  when:null,riders:1,vehicle:0,
}

// Run real requests with an isolated clock and optimistic queue writes.
function fixture() {
  const auth = {key:secret(),token:secret()}
  const historyToken = secret()
  let now = Date.UTC(2026,10,1), version = 0, rides = []
  const post = makeDispatch({
    keyHash:createHash('sha256').update(auth.key).digest('hex'),
    now:()=>now,
    read:async()=>({rides:structuredClone(rides),version}),
    write:async(next,expected)=>{
      if (expected !== version) return false
      rides = structuredClone(next)
      version++
      return true
    },
  })
  async function send(body,expected=200) {
    const response = await post(new Request('https://dispatch.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const data = await response.json()
    assert.equal(response.headers.get('cache-control'),'no-store')
    if (expected==='denied') assert.ok(response.status>=400 && response.status<500,body.action)
    else assert.equal(response.status,expected,body.action+' '+(data.error ?? ''))
    if (!response.ok) assert.deepEqual(Object.keys(data),['error'])
    if (body.action!=='endOtp') assert.doesNotMatch(JSON.stringify(data),privateFields)
    return expected==='denied' ? response.status : data
  }
  async function book(options={}) {
    const token = secret()
    const {ride:{id,quoteCents}} = await send({action:'create',plan,token,historyToken,...options})
    const drive = (action,fields={},expected)=>send({action,...auth,id,driver,...fields},expected)
    const issue = (expected,fields={})=>send({action:'endOtp',id,token,...fields},expected)
    const finish = (otp,expected)=>drive('finish',{otp},expected)
    const status = async()=>(await send({action:'status',token})).ride
    async function start() {
      await drive('accept')
      await drive('arrive')
      await drive('start')
    }
    return {id,quoteCents,issue,drive,finish,status,start}
  }
  return {auth,historyToken,send,book,now:()=>now,advance:ms=>{now+=ms},
    legacyDeadline(id,at){rides.find(r=>r.id===id).expiresAt=at;version++},
    writes:()=>version,stored:()=>JSON.stringify(rides)}
}

test('only the active rider can request the end OTP, independently of the pickup PIN',async()=>{
  const f = fixture()
  const r = await f.book({requirePin:true})
  await r.issue('denied')
  await r.drive('accept')
  await r.issue('denied')
  await r.drive('arrive')
  await r.issue('denied')
  const {startPin} = await r.status()
  await r.drive('start',{pin:startPin})
  for (const other of [f.auth,{token:f.historyToken},{token:secret()},{id:secret()},{id:undefined}]) {
    await r.issue('denied',other)
  }
  await r.finish('000000',409)
  const [first,second] = await Promise.all([r.issue(),r.issue()])
  assert.match(first.otp,/^[0-9]{6}$/)
  assert.deepEqual(first,{otp:first.otp,now:f.now(),expiresAt:f.now()+300_000})
  assert.deepEqual(second,first)
  assert.ok(!f.stored().includes(JSON.stringify(first.otp)))
  await r.finish(startPin,400)
  await r.drive('finish',{pin:first.otp},400)
  await r.drive('finish',{token:secret(),otp:first.otp},403)
  const current = await r.status()
  assert.equal(current.status,'riding')
  const listed = await r.drive('list',{vehicle:0})
  for (const view of [current,listed]) assert.ok(!JSON.stringify(view).includes(JSON.stringify(first.otp)))
  await r.finish(first.otp)
  await r.issue('denied')
  assert.doesNotMatch(f.stored(),privateFields)
  await f.send({action:'driverHistory',...f.auth})
  await f.send({action:'riderHistory',token:f.historyToken})
})

test('no pickup PIN still requires a valid drop-off OTP before collecting cash',async()=>{
  const r = await fixture().book()
  await r.start()
  await r.finish('123456',409)
  const {otp} = await r.issue()
  for (const malformed of [undefined,null,123456,[otp],'','12345','1234567','00000a',' '+otp]) {
    await r.finish(malformed,400)
  }
  await r.finish(wrong(otp),403)
  await r.drive('collect',{method:'cash'},409)
  const pending = await r.status()
  assert.equal(pending.status,'riding')
  assert.equal(pending.fare,undefined)
  const {ride} = await r.finish(otp)
  assert.equal(ride.status,'completed')
  assert.equal(ride.fare.totalCents,r.quoteCents)
  assert.equal(ride.fare.paidAt,undefined)
  const paid = await r.drive('collect',{method:'cash'})
  assert.equal(paid.ride.fare.method,'cash')
})

test('driver polling can recover only its own just-completed receipt without blocking new offers',async()=>{
  const f = fixture()
  const r = await f.book()
  await r.start()
  const poll = (options={})=>r.drive('list',{vehicle:0,previousId:r.id,...options})
  const active = await poll()
  assert.equal(active.ride.id,r.id)
  assert.equal(active.completedRide,undefined)
  const {ride} = await r.finish((await r.issue()).otp)
  const next = await f.book()
  const before = f.writes()
  const result = await poll()
  assert.equal(result.ride,undefined)
  assert.deepEqual(result.completedRide,ride)
  assert.equal(result.completedRide.fare.paidAt,undefined)
  assert.deepEqual(result.rides.map(o=>o.id),[next.id])
  assert.equal(result.rides[0].acceptBy,f.now()+30_000)
  assert.equal(f.writes(),before+1,'Save the first driver’s deadline once')
  const other={token:secret()}
  assert.equal((await poll(other)).completedRide,undefined)
  assert.equal(f.writes(),before+2,'A different driver gets a separate deadline')
  for (const options of [other,{previousId:undefined},{previousId:next.id}]) {
    assert.equal((await poll(options)).completedRide,undefined)
  }
  assert.equal(f.writes(),before+2,'Receipt and repeated offer polls stay read-only')
  await r.drive('collect',{method:'cash'})
  assert.equal((await poll()).completedRide.fare.method,'cash')
  await next.drive('accept')
  assert.equal((await poll()).completedRide,undefined)
  await next.drive('cancelDriver')
  assert.equal((await poll({previousId:next.id})).completedRide,undefined)
})

test('showing the same OTP does not extend its five-minute lifetime',async()=>{
  const f = fixture()
  const r = await f.book()
  await r.start()
  const issued = await r.issue()
  f.advance(299_999)
  assert.deepEqual(await r.issue(),{...issued,now:f.now()})
  f.advance(1)
  await r.finish(issued.otp,409)
  assert.equal((await r.status()).status,'riding')
  const fresh = await r.issue()
  assert.equal(fresh.expiresAt,f.now()+300_000)
  assert.notEqual(issued.otp,fresh.otp)
  await r.finish(issued.otp,403)
  await r.finish(fresh.otp)
})

test('a valid end code cannot finish an already expired legacy ride',async()=>{
  const f = fixture()
  const r = await f.book()
  await r.start()
  f.advance(10*3600000-1000)
  const issued = await r.issue()
  assert.equal(issued.expiresAt,f.now()+300_000)
  f.legacyDeadline(r.id,f.now()+1000)
  f.advance(1000)
  await r.finish(issued.otp,409)
  await r.issue(409)
  assert.equal((await r.status()).status,'expired')
  await r.drive('collect',{method:'cash'},409)
})

test('five concurrent failures lock verification for one minute, even across OTP renewal',async()=>{
  const f = fixture()
  const r = await f.book()
  await r.start()
  const {otp} = await r.issue()
  f.advance(270_000)
  const attempts = await Promise.all(Array.from({length:5},()=>r.finish(wrong(otp),'denied')))
  assert.deepEqual(attempts.sort(),[403,403,403,403,429])
  await r.finish(otp,429)
  f.advance(30_000)
  const fresh = await r.issue()
  f.advance(29_999)
  await r.finish(fresh.otp,429)
  assert.equal((await r.status()).status,'riding')
  f.advance(1)
  await r.finish(fresh.otp)
  assert.doesNotMatch(f.stored(),privateFields)
})

test('wallet payment waits for verification and simultaneous valid submissions charge once',async()=>{
  const f = fixture()
  const cash = await f.book()
  await cash.start()
  await cash.finish((await cash.issue()).otp)
  await cash.drive('collect',{method:'cash',cashReceivedCents:2*cash.quoteCents})
  const r = await f.book({useWallet:true})
  await r.start()
  const {otp} = await r.issue()
  await r.finish(wrong(otp),403)
  assert.equal((await r.status()).walletReservedCents,r.quoteCents)
  const wallet = ()=>f.send({action:'wallet',token:f.historyToken})
  assert.equal((await wallet()).walletReservedCents,r.quoteCents)
  const before = f.writes()
  const [first,second] = await Promise.all([r.finish(otp),r.finish(otp)])
  assert.equal(first.ride.fare.method,'wallet')
  assert.equal(first.ride.fare.walletPaidCents,r.quoteCents)
  assert.deepEqual(second,first)
  f.advance(1000)
  assert.deepEqual(await r.finish(otp),first)
  assert.equal(f.writes(),before+1)
  assert.deepEqual(await wallet(),{walletBalanceCents:0,walletReservedCents:0})
})
