import assert from 'node:assert/strict'
import { createECDH, createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { makeDispatch } from './dispatch-fixture.mjs'

const token = () => randomBytes(32).toString('hex')
const publicKey = () => createECDH('prime256v1').generateKeys().toString('base64url')
const car = {name:'Sana',car:'Blue sedan',plate:'TEST',vehicle:0}
const plan = {
  pickup:{name:'Park',lat:31.77,lon:74.41}, dropoff:{name:'Pier',lat:31.80,lon:74.40},
  when:null,riders:1,vehicle:0,
}
const sdp = [
  'v=0','o=- 10 1 IN IP4 127.0.0.1','s=-','t=0 0','m=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=ice-ufrag:Roam','a=ice-pwd:ExampleVoicePassword000001',
  'a=fingerprint:sha-256 ' + Array(32).fill('AA').join(':'),'',
].join('\r\n')
const answer = sdp.replace('000001','000002')

// Use real dispatch and versioned snapshots, but never send a browser notification.
async function fixture({assigned=true,offline=false,failPush=false}={}) {
  let rides = [], version = 0, now = Date.now(), conflicts = 0
  const rider = {token:token()}, driver = {key:token(),token:token()}
  const tasks = [], deliveries = []
  const push = {
    publicKey:publicKey(),
    async send(subscription,payload) {
      deliveries.push({subscription,payload,committed:rides[0].call?.notice})
      if (failPush) throw new Error('Simulated outage')
      return 'sent'
    },
  }
  const post = makeDispatch({
    now:()=>now, keyHash:createHash('sha256').update(driver.key).digest('hex'),
    push:offline ? undefined : push, background:task=>tasks.push(task),
    read:async writable=>({rides:structuredClone(rides),version,writable}),
    write:async(next,expected,snapshot)=>{
      if (conflicts) { conflicts--; return false }
      if (!snapshot.writable || expected !== version) return false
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
    assert.doesNotMatch(JSON.stringify(data),/"(device|deviceHash|alerts|subscription|endpoint|p256dh|token|key|owner|driverHash)":/)
    if (expected === 'denied') assert.ok(response.status>=400 && response.status<500,body.action)
    else assert.equal(response.status,expected,body.action+' '+(data.error ?? ''))
    if (!response.ok) assert.deepEqual(Object.keys(data),['error'])
    return data
  }
  const {ride:{id}} = await send({action:'create',...rider,plan,riderName:'Ali'})
  const accept = ()=>send({action:'accept',id,...driver,driver:car})
  if (assigned) await accept()
  function party(role,credentials,suffix) {
    const subscription = {endpoint:'https://fcm.googleapis.com/fcm/send/test-'+role,
      keys:{p256dh:publicKey(),auth:randomBytes(16).toString('base64url')}}
    return {
      register:{action:'alerts'+suffix,...credentials,id,device:token(),subscription},
      offer:{action:'call'+suffix,...credentials,id,op:'offer',callId:token(),sdp},
      status:async()=> (await send({action:role==='rider'?'status':'list',...credentials,vehicle:0})).ride,
    }
  }
  const parties = {rider:party('rider',rider,'Rider'),driver:party('driver',driver,'Driver')}
  const state = role=>({action:'alertState',id,role,notice:deliveries.at(-1).payload.notice})
  const open = role=>({...state(role),action:'alertCall',token:parties[role].register.device,op:'read',instance:token()})
  return {id,send,accept,driver,rider,parties,deliveries,state,open,publicKey:push.publicKey,
    flush:()=>Promise.all(tasks), stored:()=>JSON.stringify(rides), writes:()=>version,
    advance:ms=>{now+=ms}, loseWrites:n=>{conflicts=n}}
}

test('a searching rider can enroll early, but only an assigned driver may enroll or call',async()=>{
  const f = await fixture({assigned:false})
  const {driver,rider} = f.parties
  await f.send(driver.register,'denied')
  await f.send(driver.offer,'denied')
  await f.send(rider.offer,'denied')
  await f.send({...rider.register,token:token()},'denied')
  assert.deepEqual(await f.send(rider.register),{enabled:true})
  await f.accept()
  await f.send(driver.offer)
  await f.flush()
  assert.equal(f.deliveries.length,1)
  assert.equal(f.deliveries[0].payload.role,'rider')
})

test('only participants can enroll a valid, independent device for this ride',async()=>{
  const f = await fixture({assigned:false})
  const {driver,rider} = f.parties
  assert.deepEqual(await f.send({action:'pushKey'}),{publicKey:f.publicKey})
  await f.send(driver.register,'denied')
  await f.accept()
  const before = f.writes()
  for (const {register} of [driver,rider]) {
    for (const invalid of [
      {id:undefined},{id:token().slice(0,24)},{token:token()},{device:register.token},{device:'test'},
      {subscription:{...register.subscription,endpoint:'https://example.invalid/push'}},
    ]) await f.send({...register,...invalid},'denied')
  }
  await f.send({...driver.register,key:undefined},'denied')
  await f.send({...driver.register,device:driver.register.key},'denied')
  assert.equal(f.writes(),before)
  for (const {register} of [driver,rider]) {
    assert.deepEqual(await f.send(register),{enabled:true})
    assert.ok(!f.stored().includes(register.device))
  }
  await f.send({action:'cancel',...f.rider})
  assert.doesNotMatch(f.stored(),/deviceHash|endpoint|p256dh/)
  await f.send(driver.register,'denied')
  await f.send(rider.register,'denied')
})

for (const role of ['rider','driver']) test('a '+role+' can answer only their own live alert after closing Roam',async()=>{
  const f = await fixture()
  const caller = f.parties[role==='rider'?'driver':'rider']
  const recipient = f.parties[role]
  await f.send(caller.register)
  await f.send(recipient.register)
  f.loseWrites(1)
  const {call} = await f.send(caller.offer)
  await f.send(caller.offer)
  await f.flush()
  assert.equal(f.deliveries.length,1)
  const {subscription,payload,committed} = f.deliveries[0]
  assert.deepEqual(subscription,recipient.register.subscription)
  assert.match(payload.notice,/^[a-f0-9]{32}$/)
  assert.equal(committed,payload.notice)
  assert.deepEqual(payload,{type:'roam-call',role,rideId:f.id,notice:payload.notice,expiresAt:call.expiresAt})
  assert.equal(call.notice,undefined)
  assert.equal((await caller.status()).call.notice,undefined)
  const incoming = (await recipient.status()).call
  assert.equal(incoming.notice,payload.notice)
  const state = f.state(role), read = f.open(role)
  const before = f.writes()
  assert.deepEqual(await f.send(state),{ringing:true})
  assert.deepEqual(await f.send({...state,notice:token().slice(0,32)}),{ringing:false})
  assert.deepEqual(await f.send(read),{call:incoming,name:role==='driver'?'Ali':'Sana'})
  const callId = call.id
  for (const invalid of [
    {notice:undefined},{notice:token().slice(0,32)},{id:token().slice(0,24)},{role:call.from},
    {token:undefined},{token:recipient.register.token},{token:caller.register.device},
    {op:'offer',callId,sdp},{op:'keep',callId},{op:'answer',callId,sdp:'invalid'},{op:'end',callId:token()},
  ]) await f.send({...read,...invalid},'denied')
  assert.equal(f.writes(),before)
  const reply = await f.send({...read,op:'answer',callId,sdp:answer})
  assert.equal(reply.call.answered,true)
  await f.send({...f.open(role),op:'end',callId},'denied')
  assert.equal((await caller.status()).call.sdp,answer)
  assert.deepEqual(await f.send(state),{ringing:false})
  assert.equal((await f.send({...read,op:'keep',callId})).call.answered,true)
  await f.send({...read,op:'end',callId})
  assert.equal((await caller.status()).call,undefined)
  await f.send(read,'denied')
})

test('uncommitted calls, expired offers and disabled subscriptions cannot ring again',async()=>{
  const f = await fixture()
  const {rider,driver} = f.parties
  await f.send(driver.register)
  f.loseWrites(6)
  await f.send(rider.offer,409)
  await f.flush()
  assert.equal(f.deliveries.length,0)
  await f.send(rider.offer)
  await f.flush()
  const stale = f.open('driver'), state = f.state('driver')
  f.advance(45_001)
  assert.deepEqual(await f.send(state),{ringing:false})
  await f.send(stale,'denied')
  await f.send({...rider.offer,callId:token()})
  await f.flush()
  assert.notEqual(f.state('driver').notice,state.notice)
  await f.send(stale,'denied')
  const active = f.open('driver')
  assert.deepEqual(await f.send({...driver.register,subscription:null}),{enabled:false})
  await f.send(active,'denied')
  assert.deepEqual(await f.send(f.state('driver')),{ringing:false})
  f.advance(45_001)
  await f.send({...rider.offer,callId:token()})
  await f.flush()
  assert.equal(f.deliveries.length,2)
  assert.equal((await driver.status()).call.sdp,sdp)
})

test('missing configuration or push provider failure leaves foreground calling intact',async()=>{
  for (const offline of [true,false]) {
    const f = await fixture({offline,failPush:true})
    const {rider,driver} = f.parties
    if (offline) assert.deepEqual(await f.send({action:'pushKey'}),{publicKey:null})
    else await f.send(rider.register)
    const {call} = await f.send(driver.offer)
    await f.flush()
    assert.equal(f.deliveries.length,offline ? 0 : 1)
    assert.equal((await rider.status()).call.sdp,sdp)
    await f.send({...rider.offer,op:'answer',callId:call.id,sdp:answer})
    assert.equal((await driver.status()).call.sdp,answer)
  }
})

test('an alert cannot interrupt a call already answered in a regular tab',async()=>{
  const f = await fixture()
  const {rider,driver} = f.parties
  await f.send(rider.register)
  await f.send(driver.offer)
  await f.flush()
  const read = f.open('rider'), {callId} = driver.offer
  await f.send(read)
  await f.send({...rider.offer,op:'answer',callId,sdp:answer})
  assert.deepEqual(await f.send(f.state('rider')),{ringing:false})
  await f.send(read,'denied')
  await f.send({...read,op:'end',callId},'denied')
  assert.equal((await driver.status()).call.sdp,answer)
})

test('changing the enrolled device transfers only future calls',async()=>{
  const f = await fixture()
  const {rider,driver} = f.parties
  await f.send(rider.register)
  await f.send(driver.offer)
  await f.flush()
  const old = f.open('rider')
  const next = {...rider.register,device:token(),subscription:driver.register.subscription}
  await f.send(next)
  await f.send(old,'denied')
  await f.send({...old,token:next.device},'denied')
  await f.send({...rider.register,subscription:null})
  f.advance(45_001)
  await f.send({...driver.offer,callId:token()})
  await f.flush()
  assert.equal(f.deliveries.length,2)
  assert.deepEqual(f.deliveries[1].subscription,next.subscription)
  await f.send(f.open('rider'),'denied')
  await f.send({...f.open('rider'),token:next.device})
})

test('trip start retains alerts and completion removes devices and invalidates open links',async()=>{
  const f = await fixture()
  const {driver,rider} = f.parties
  await f.send(driver.register)
  await f.send(rider.register)
  for (const action of ['arrive','start']) await f.send({action,id:f.id,...f.driver})
  await f.send(driver.offer)
  await f.flush()
  assert.equal(f.deliveries.length,1)
  const {otp} = await f.send({action:'endOtp',id:f.id,...f.rider})
  await f.send({action:'finish',id:f.id,...f.driver,otp})
  assert.deepEqual(await f.send(f.state('rider')),{ringing:false})
  await f.send(f.open('rider'),'denied')
  assert.doesNotMatch(f.stored(),/deviceHash|endpoint|p256dh|notice/)
})
