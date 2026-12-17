import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash,randomBytes} from 'node:crypto'
import {makeDispatch} from './dispatch-fixture.mjs'

const token=()=>randomBytes(32).toString('hex')
const hash=s=>createHash('sha256').update(s).digest('hex')
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:null,riders:2,vehicle:0,
}
async function setup(){
  let now=Date.now(),version=0,records=[]
  const key=token(),customer=token(),profile=token()
  const post=makeDispatch({
    keyHash:hash(key),now:()=>now,
    read:async()=>({rides:structuredClone(records),version}),
    write:async(rides,expected)=>{
      if(version!==expected) return false
      records=structuredClone(rides)
      version++
      return true
    },
  })
  async function send(body,expected=200){
    const result=await post(new Request('https://example.org/api/dispatch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}))
    const data=await result.json()
    assert.equal(result.status,expected,body.action+' '+(data.error??''))
    assert.doesNotMatch(JSON.stringify(data),/"(?:previousDrivers|driverHash|pinNonce|rejectedBy|historyOwner)"\s*:/)
    return data
  }
  const {ride}=await send({action:'create',token:customer,historyToken:profile,requirePin:true,plan,
    pickupNote:'Gate B',guest:{name:'Guest',phone:'+923001234567'},promoCode:'WELCOME20'})
  const id=ride.id
  const rider=(action,params={},status)=>send({action,token:customer,id,...params},status)
  function driver(name,vehicle=0){
    const auth={key,token:token()}
    const driver={name,plate:'PK'+name,vehicle,car:'Compact'}
    return (action,params={},status)=>send({action,id,...auth,vehicle,driver,...params},status)
  }
  return {rider,id,driver,advance:ms=>{now+=ms},now:()=>now,records:()=>records,
    status:async()=>(await rider('status')).ride,
    history:async()=>send({action:'riderHistory',token:profile})}
}

test('rejected and former drivers stay excluded through multiple searches and cannot access a replacement',async()=>{
  const f=await setup()
  const [a,b,c,d]=['A','B','C','D'].map(n=>f.driver(n))
  const first=await f.status()
  await a('reject')
  await b('accept')
  const before=await f.status()
  await b('messageDriver',{messageId:token(),text:'Old private message'})
  await f.rider('contactRider',{phone:'+923009998888'})
  await f.rider('shareTrip',{op:'start',version:0})
  await b('arrive')
  f.advance(7*60_000)
  const result=await b('cancelDriver')
  assert.equal(result.rematching,true)
  assert.equal(result.ride.status,'cancelled')
  const rematch=await f.status()
  assert.equal(rematch.searchStartedAt,f.now())
  assert.equal(rematch.expiresAt,undefined)
  assert.equal(rematch.matchRound,1)
  assert.equal(rematch.status,'searching')
  assert.equal(rematch.quoteCents,first.quoteCents)
  assert.equal(rematch.quotePromoCode,'WELCOME20')
  assert.equal(rematch.guest.phone,first.guest.phone)
  assert.equal(rematch.pickupNote,'Gate B')
  assert.equal(f.records().length,1)
  assert.equal((await f.history()).rides.length,0)
  for(const key of ['driver','arrivedAt','messages','phones','tripShare','call','feeStartsAt','startPin']) assert.equal(rematch[key],undefined,key)
  for(const previous of [a,b]){
    assert.deepEqual((await previous('list')).rides,[])
    await previous('accept',{},409)
  }
  assert.deepEqual((await f.driver('Other',1)('list')).rides,[])
  assert.deepEqual((await c('list',{tripOnly:true})).rides,[])
  const offer=(await c('list')).rides[0]
  assert.equal(offer.id,f.id)
  assert.equal(offer.matchRound,1)
  assert.equal(offer.guest,undefined)
  assert.equal(offer.pickupNote,undefined)
  await c('accept')
  const replacement=await f.status()
  assert.equal(replacement.driver.name,'C')
  assert.equal(replacement.feeStartsAt,f.now()+120000)
  assert.notEqual(replacement.startPin,before.startPin)
  await b('start',{pin:replacement.startPin},403)
  await b('messageDriver',{messageId:token(),text:'Still here'},403)
  await b('cancelDriver',{},403)
  await f.rider('messageRider',{messageId:token(),text:'Old draft'},409)
  await f.rider('contactRider',{phone:'+923009998888'},409)
  await f.rider('callRider',{op:'offer',callId:token()},409)
  await f.rider('messageRider',{matchRound:1,messageId:token(),text:'New chat'})
  assert.deepEqual((await c('list')).ride.messages.map(m=>m.text),['New chat'])
  await c('arrive')
  await c('start',{pin:before.startPin},403)
  await c('cancelDriver')
  for(const previous of [a,b,c])assert.equal((await previous('list')).rides.length,0)
  await d('accept')
  await d('arrive')
  const last=await f.status()
  assert.equal(last.matchRound,2)
  await d('start',{pin:last.startPin})
  await d('cancelDriver',{},409)
  const {otp}=await f.rider('endOtp')
  const {ride:finished}=await d('finish',{otp})
  assert.equal(finished.fare.totalCents,first.quoteCents)
  assert.equal(finished.fare.waitingCents,undefined)
  assert.equal((await f.history()).rides.length,1)
  for(const previous of [b,c]){
    const history=(await previous('driverHistory')).rides
    assert.equal(history.length,1)
    assert.equal(history[0].status,'cancelled')
    assert.equal(history[0].fare,undefined)
    assert.equal(history[0].guest.phone,undefined)
    assert.notEqual(history[0].driver.name,'D')
  }
})

test('simultaneous replacement acceptances yield one assignment and a rider can still cancel',async()=>{
  const f=await setup()
  const a=f.driver('First')
  await a('accept')
  await a('cancelDriver')
  const next=['B','C'].map(n=>f.driver(n))
  const attempts=await Promise.allSettled(next.map(driver=>driver('accept')))
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1)
  assert.match(attempts.find(r=>r.status==='rejected').reason.message,/no longer available/)
  assert.equal((await f.status()).status,'accepted')
  assert.equal(f.records().length,1)
  const {ride}=await f.rider('cancel')
  assert.equal(ride.status,'cancelled')
  assert.equal(ride.cancellation.chargeCents,0)
  assert.equal((await f.history()).rides.length,1)
})
