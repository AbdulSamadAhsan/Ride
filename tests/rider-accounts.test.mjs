import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'

const secret=()=>randomBytes(32).toString('hex')
const six=()=>randomBytes(4).toString('base64url')
const admin={email:'office@example.test',password:six()}
const adminRecord=passwordRecord(admin.password)
const customer={email:'sam@example.test',password:six()}
const driver={email:customer.email,password:six(),driver:{name:'Sam',car:'Silver Alto',plate:'LHR-104',vehicle:0}}
const other={email:'ali@example.test',password:secret()}
const plan={pickup:{name:'Park',lat:31.77,lon:74.41},dropoff:{name:'Library',lat:31.80,lon:74.40},when:null,riders:1,vehicle:0}
const auth=({token,key})=>({token,key})
const rider=({token,key})=>({riderId:token,riderKey:key})
const account=session=>({...rider(session),token:session.token})
const hour=3_600_000

// Exercise the real dispatch and account services together. An isolated clock,
// account store and conditional ride writes let us simulate another device.
async function fixture() {
  const storage=memoryAccounts()
  const adminPassword=await adminRecord
  let time=Date.UTC(2026,10,1),version=0,rides=[],office,post
  const now=()=>time
  function restart() {
    post=makeDispatch({
      accounts:makeAccounts({storage,adminEmail:admin.email,adminPassword,now}),
      now,reviewEnv:{},
      read:async()=>structuredClone({rides,office,version,archives:[]}),
      write:async(next,expected,snapshot)=>{
        if(expected!==version) return false
        rides=structuredClone(next)
        office=structuredClone(snapshot.office)
        version++
        return true
      },
    })
  }
  restart()
  async function send(body,expected=200) {
    const response=await post(new Request('https://dispatch.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const raw=await response.text()
    assert.match(response.headers.get('cache-control'),/no-store/)
    assert.doesNotMatch(raw,/"(?:password|passwordHash|legacyToken|riderKey|driverHash|historyOwner|owner|accountRequest|salt)":/i)
    const recovering=body.action==='create' && response.status===409 && expected===409
    if(!/^(login|register)/.test(body.action)) {
      assert.doesNotMatch(raw,/"(?:key|token|email)":/)
      if(!recovering) assert.doesNotMatch(raw,/"activeToken":/)
      for(const value of [body.riderKey,body.key,customer.email,other.email]) {
        if(value) assert.ok(!raw.includes(value),body.action+' returned private account data')
      }
    }
    const result=JSON.parse(raw)
    if(expected==='denied') assert.ok(response.status>=400 && response.status<500,body.action+' returned '+response.status)
    else assert.equal(response.status,expected,body.action+' '+(result.error??''))
    if(!response.ok) assert.deepEqual(Object.keys(result).sort(),recovering ? ['activeToken','error'] : ['error'])
    return result
  }
  const register=(fields={},status)=>send({action:'registerRider',...customer,...fields},status)
  const login=(fields={},status)=>send({action:'loginRider',...customer,...fields},status)
  const history=(s,status)=>send({action:'riderHistory',...account(s)},status)
  const wallet=(s,status)=>send({action:'wallet',...account(s)},status)
  const logout=s=>send({action:'logoutRider',...auth(s)})
  const book=(s,token,extra={})=>send({action:'create',plan,...rider(s),token,historyToken:s.token,...extra})
  return {send,register,login,history,wallet,logout,book,restart,now,advance:ms=>{time+=ms},
    state:async()=>JSON.stringify({rides,office,accounts:(await storage.read(false)).data})}
}

test('rider, driver and admin sign in with six characters and keep separate permissions',async()=>{
  await assert.rejects(passwordRecord('short'))
  const f=await fixture()
  for(const credentials of [{password:'short'},{password:'short '},{password:'q'.repeat(129)},{password:[]},{email:'missing-domain'}]) {
    await f.register(credentials,400)
  }
  await f.register({email:admin.email.toUpperCase()},409)
  await f.send({action:'registerDriver',cnic:'12345-1234567-1',...driver,password:'short'},400)
  const r=await f.register({email:customer.email.toUpperCase(),name:'Sana',role:'admin'})
  assert.equal(r.email,customer.email)
  assert.equal(r.name,'Sana')
  assert.match(r.token,/^[a-f0-9]{64}$/)
  assert.match(r.key,/^rs_[a-f0-9]{64}$/)
  assert.ok(r.expiresAt>r.now && r.expiresAt<=r.now+24*hour)
  await f.register({},409)
  const d=await f.send({action:'registerDriver',cnic:'12345-1234567-1',...driver})
  const a=await f.send({action:'loginAdmin',...admin})
  const returning=await f.send({action:'loginDriver',email:driver.email,password:driver.password})
  assert.equal(returning.token,d.token)
  assert.notEqual(d.token,r.token)
  await f.login({password:driver.password},401)
  await f.send({action:'loginDriver',...customer},401)
  await f.send({action:'adminOverview',key:r.key},'denied')
  await f.send({action:'list',...auth(r),vehicle:0},'denied')
  await f.send({action:'updateDriver',...auth(r),driver:driver.driver},'denied')
  for(const key of [a.key,d.key]) {
    await f.wallet({...r,key},'denied')
    await f.send({action:'updateRider',token:r.token,key,name:'Changed'},'denied')
  }
  assert.equal((await f.login()).name,'Sana')
  assert.deepEqual((await f.send({action:'adminOverview',key:a.key})).rides,[])
})

test('rider changes survive a new session and logout or expiry blocks further account access',async()=>{
  const f=await fixture()
  const first=await f.register()
  assert.equal((await f.send({action:'updateRider',...auth(first),name:'Amna'})).ok,true)
  const second=await f.login({email:customer.email.toUpperCase()})
  assert.equal(second.name,'Amna')
  assert.equal(second.token,first.token)
  assert.notEqual(second.key,first.key)
  assert.equal((await f.logout(first)).ok,true)
  f.restart()
  await f.history(first,'denied')
  await f.send({action:'updateRider',...auth(first),name:'Stale'},'denied')
  assert.deepEqual((await f.history(second)).rides,[])
  await f.wallet({...second,token:secret()},'denied')
  f.advance(second.expiresAt-f.now())
  await f.wallet(second,'denied')
  await f.send({action:'create',plan,...rider(second),token:secret(),historyToken:second.token},'denied')
  assert.equal((await f.login()).name,'Amna')
  const data=await f.state()
  for(const value of [first.key,second.key,customer.password]) assert.ok(!data.includes(JSON.stringify(value)))
})

test('a returning rider can recover and cancel the same long-running search',async()=>{
  const f=await fixture()
  const user=await f.register()
  const token=secret()
  const {ride}=await f.book(user,token,{promoCode:'WELCOME20'})
  await f.logout(user)
  f.advance(25*hour)
  f.restart()
  const next=await f.login()
  assert.equal(next.activeToken,token)
  const status=await f.send({action:'status',...rider(next),token})
  assert.deepEqual(status.ride,ride)
  assert.equal(status.now,f.now())
  assert.equal((await f.history(next)).rides.length,0)
  const duplicate=await f.send({action:'create',plan,...rider(next),token:secret(),historyToken:next.token},409)
  assert.equal(duplicate.activeToken,token)
  const closed=await f.send({action:'cancel',...rider(next),token})
  assert.equal(closed.ride.cancellation.chargeCents,0)
  assert.deepEqual((await f.history(next)).rides.map(r=>r.id),[ride.id])
  assert.equal((await f.login()).activeToken,undefined)
})

test('only the booking account can resume a ride, verify arrival and use the resulting wallet credit',async()=>{
  const f=await fixture()
  const first=await f.register({name:'Sana'})
  const stranger=await f.register(other)
  const d=await f.send({action:'registerDriver',cnic:'12345-1234567-1',...driver})
  const token=secret()
  const {ride:{id,quoteCents}}=await f.book(first,token,{riderName:'Spoofed'})
  assert.equal((await f.book(first,token)).ride.id,id)
  const duplicate={action:'create',plan,...rider(first),token:secret(),historyToken:first.token}
  assert.equal((await f.send(duplicate,409)).activeToken,token)
  await f.send({...duplicate,...rider(stranger)},'denied')
  const drive=(action,extra={})=>f.send({action,...auth(d),id,...extra})
  assert.equal((await drive('accept')).ride.riderName,'Sana')
  await f.send({action:'messageRider',...rider(first),token,id,messageId:secret(),text:'At the gate'})
  await drive('arrive')
  await drive('start')
  await f.logout(first)
  f.restart()
  for(const identity of [{},rider(first),rider(stranger)]) {
    await f.send({action:'status',...identity,token},'denied')
    await f.send({action:'endOtp',...identity,token,id},'denied')
  }
  const next=await f.login()
  assert.equal(next.activeToken,token)
  const current=await f.send({action:'status',...rider(next),token:next.activeToken})
  assert.equal(current.ride.id,id)
  assert.equal(current.ride.status,'riding')
  assert.equal(current.ride.messages[0].text,'At the gate')
  const {otp}=await f.send({action:'endOtp',...rider(next),token,id})
  await drive('finish',{otp})
  const credit=1234
  await drive('collect',{method:'cash',cashReceivedCents:quoteCents+credit})
  await f.send({action:'rate',...account(stranger),id,rating:1},'denied')
  await f.send({action:'rate',...account(next),id,rating:5})
  const claim={action:'reportRide',type:'lost',topic:'item',description:'Blue umbrella',consent:true,id}
  await f.send({...claim,...account(stranger)},'denied')
  const {report}=await f.send({...claim,...account(next)})
  await f.send({action:'resolveItem',...account(next),id:report.id,result:'returned'})
  const returning=await f.login()
  assert.ok(!returning.activeToken)
  const receipt=await f.history(returning)
  assert.equal(receipt.rides.length,1)
  assert.equal(receipt.rides[0].rating,5)
  assert.equal(receipt.rides[0].cases[0].status,'returned')
  assert.equal((await f.wallet(returning)).walletBalanceCents,credit)
  assert.deepEqual((await f.history(stranger)).rides,[])
  assert.equal((await f.wallet(stranger)).walletBalanceCents,0)
  const nextToken=secret()
  const pending=await f.book(returning,nextToken,{expectedWalletCents:credit})
  assert.equal(pending.ride.walletReservedCents,credit)
  assert.equal((await f.wallet(next)).walletReservedCents,credit)
  await f.send({action:'cancel',...rider(next),token:nextToken})
  assert.equal((await f.wallet(returning)).walletBalanceCents,credit)
})

test('only the booker can cancel a passenger ride after arrival and the fee follows that account',async()=>{
  const f=await fixture()
  const booker=await f.register()
  const stranger=await f.register(other)
  const d=await f.send({action:'registerDriver',cnic:'12345-1234567-1',...driver})
  const token=secret()
  const {ride:{id,quoteCents}}=await f.book(booker,token,{guest:{name:'Noor'},requirePin:true})
  await f.send({action:'accept',id,...auth(d)})
  const {tripShare}=await f.send({action:'shareTrip',id,token,...rider(booker),op:'start',version:0})
  await f.send({action:'arrive',id,...auth(d)})
  const second=await f.login()
  assert.equal(second.activeToken,token)
  const query={action:'cancelQuote',token}
  await f.send({...query,...rider(stranger)},'denied')
  const quote=await f.send({...query,...rider(second)})
  assert.equal(quote.feeStartsAt,undefined)
  const charge=Math.round(quoteCents/10)
  assert.equal(quote.cancellation.deferredCents,charge)
  const confirm={action:'cancel',token,expectedChargeCents:charge,expectedWalletPaidCents:0}
  await f.send({...confirm,...rider(stranger)},'denied')
  const {ride}=await f.send({...confirm,...rider(second)})
  assert.equal(ride.status,'cancelled')
  assert.equal(ride.startPin,undefined)
  await f.send({action:'followTrip',token:tripShare.code},404)
  assert.equal((await f.wallet(booker)).pendingFeeCents,charge)
  assert.equal((await f.wallet(stranger)).pendingFeeCents,undefined)
  assert.deepEqual((await f.history(booker)).rides[0].cancellation,quote.cancellation)
  const next=await f.book(booker,secret(),{expectedPriorFeeCents:charge})
  assert.equal(next.ride.quoteCents,quoteCents+charge)
})

test('guest rides stay separate until explicitly linked once, then follow the account',async()=>{
  const f=await fixture()
  const legacyToken=secret(),token=secret()
  const {ride:{id,quoteCents}}=await f.send({action:'create',token,historyToken:legacyToken,plan})
  await f.register({legacyToken},409)
  assert.equal((await f.send({action:'status',token})).ride.status,'searching')
  const d=await f.send({action:'registerDriver',cnic:'12345-1234567-1',...driver})
  const drive=(action,extra={})=>f.send({action,...auth(d),id,...extra})
  await drive('accept')
  await drive('arrive')
  await drive('start')
  const {otp}=await f.send({action:'endOtp',id,token})
  await drive('finish',{otp})
  await drive('collect',{method:'cash',cashReceivedCents:quoteCents+900})
  const unrelated=await f.register(other)
  assert.deepEqual((await f.history(unrelated)).rides,[])
  assert.equal((await f.send({action:'wallet',token:legacyToken})).walletBalanceCents,900)
  const linked=await f.register({legacyToken})
  await f.logout(linked)
  f.restart()
  for(const action of ['riderHistory','wallet','rate']) {
    await f.send({action,token:legacyToken,id,rating:1},'denied')
  }
  await f.send({action:'create',token:secret(),historyToken:legacyToken,plan},'denied')
  await f.register({legacyToken,email:'separate@example.test'},'denied')
  const next=await f.login()
  assert.equal((await f.wallet(next)).walletBalanceCents,900)
  assert.deepEqual((await f.history(next)).rides.map(r=>r.id),[id])
  const newGuest=secret()
  assert.deepEqual((await f.send({action:'riderHistory',token:newGuest})).rides,[])
  const fresh=await f.send({action:'create',token:secret(),plan,historyToken:newGuest})
  assert.equal(fresh.ride.status,'searching')
  assert.equal((await f.wallet(next)).walletBalanceCents,900)
})
