import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'

const hour=3_600_000, day=24*hour
const origin='https://rides.example.test'
const secret=()=>randomBytes(32).toString('hex')
const admin={email:'office@example.test',password:secret()}
const adminRecord=passwordRecord(admin.password)
const rider={email:'sam@example.test',password:secret(),name:'Sam'}
const driver={email:rider.email,password:secret(),driver:{name:'Sam',car:'Silver Alto',plate:'LHR-104',vehicle:0}}
const driverRegistration={...driver,cnic:'12345-1234567-1'}
const plan={pickup:{name:'Park',lat:31.77,lon:74.41},dropoff:{name:'Library',lat:31.80,lon:74.40},when:null,riders:1,vehicle:0}
const auth=({token,key})=>({token,key})
const riderAuth=({token,key})=>({riderId:token,riderKey:key})

// A fresh dispatch instance shares only the two in-memory stores and clock.
async function fixture() {
  const storage=memoryAccounts()
  const adminPassword=await adminRecord
  let time=Date.UTC(2026,10,1),version=0,rides=[],post
  const now=()=>time
  function restart() {
    post=makeDispatch({
      accounts:makeAccounts({storage,adminEmail:admin.email,adminPassword,now}),now,
      read:async()=>structuredClone({rides,version,archives:[]}),
      write:async(next,expected)=>{
        if(expected!==version) return false
        rides=structuredClone(next)
        version++
        return true
      },
    })
  }
  restart()
  async function send(body,cookie='',expected=200,headers={}) {
    const response=await post(new Request(origin+'/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json',origin,'Sec-Fetch-Site':'same-origin',cookie,...headers},
      body:JSON.stringify(body),
    }))
    const raw=await response.text()
    const result=JSON.parse(raw)
    assert.equal(response.status,expected,body.action+' '+(result.error??''))
    assert.match(response.headers.get('cache-control'),/no-store/)
    assert.doesNotMatch(raw,/"(?:password|passwordHash|salt|cookie|secret|sessionHash)":/i)
    if(!response.ok) assert.deepEqual(Object.keys(result),['error'])
    const cookies=response.headers.getSetCookie()
    for(const pair of [...cookies,...cookie.split('; ')]) {
      const value=pair.split(';')[0].split('=')[1]
      if(value) assert.ok(!raw.includes(value),'cookie leaked into response body')
    }
    return {result,cookies}
  }
  async function remember(action,fields,cookie='') {
    const {result,cookies}=await send({action,...fields,...(!action.startsWith('resume') && {remember:true})},cookie)
    assert.equal(result.persistent,true)
    assert.equal(result.now,now())
    assert.equal(result.expiresAt,result.now+400*day)
    assert.equal(cookies.length,1)
    const [pair,...flags]=cookies[0].split(/;\s*/)
    const [name,value]=pair.split('=')
    assert.equal(name,'__Host-roam-'+(action.endsWith('Rider')?'rider':'driver'))
    assert.ok(value.length>=32)
    for(const attr of ['secure','httponly','samesite=strict','path=/','max-age='+400*day/1000]) {
      assert.ok(flags.some(s=>s.toLowerCase()===attr),'missing cookie attribute '+attr)
    }
    assert.ok(!flags.some(s=>/^domain=/i.test(s)))
    const state=JSON.stringify({accounts:(await storage.read()).data,rides})
    for(const sensitive of [value,result.key,rider.password,driver.password,admin.password]) {
      assert.ok(!state.includes(sensitive),'secret persisted in cleartext')
    }
    return {...result,cookie:pair}
  }
  return {send,remember,restart,advance:ms=>{time+=ms},version:async()=>(await storage.read()).version}
}

test('remembered accounts require the matching role cookie and session handle, with independent logout',async()=>{
  const f=await fixture()
  const r=await f.remember('registerRider',rider)
  const d=await f.remember('registerDriver',driverRegistration,r.cookie)
  const both=d.cookie+'; '+r.cookie
  const wallet={action:'wallet',...riderAuth(r),token:r.token}
  const list={action:'list',...auth(d)}
  for(const [role,s,other,request] of [['Rider',r,d,wallet],['Driver',d,r,list]]) {
    const action='resume'+role
    await f.send({action},both,401)
    await f.send({action,key:s.key},both,401)
    await f.send({action,...auth(s)},'',401)
    await f.send({action,...auth(s)},other.cookie,401)
    await f.send(request,'',401)
    await f.send(request,other.cookie,401)
    await f.send({action:'logout'+role,...auth(s)},'',401)
    await f.send(request,both)
  }
  const {cookies}=await f.send({action:'logoutRider',...auth(r)},both)
  assert.equal(cookies.length,1)
  assert.match(cookies[0],/^__Host-roam-rider=.*;\s*Max-Age=0/i)
  f.restart()
  await f.send({action:'resumeRider',...auth(r)},both,401)
  await f.send(wallet,both,401)
  await f.send(list,both)
  await f.send({action:'logoutDriver',...auth(d)},both)
  await f.send(list,both,401)
})

test('signing in again replaces only that browser’s session and never pairs credentials across devices',async()=>{
  const f=await fixture()
  const first=await f.remember('registerRider',rider)
  const second=await f.remember('loginRider',rider)
  const resume=s=>({action:'resumeRider',...auth(s)})
  await f.send(resume(first),second.cookie,401)
  await f.send(resume(second),first.cookie,401)
  await f.send(resume(first),first.cookie+'; '+second.cookie,401)
  await f.send({action:'loginRider',...rider,remember:true,password:secret()},first.cookie,401)
  await f.send(resume(first),first.cookie)
  const replacement=await f.remember('loginRider',rider,first.cookie)
  assert.notEqual(first.cookie,replacement.cookie)
  await f.send(resume(first),first.cookie,401)
  await f.send(resume(replacement),replacement.cookie)
  await f.send({action:'logoutRider',...auth(replacement)},replacement.cookie)
  await f.send(resume(second),second.cookie)
})

test('remembered login survives restarts and renews after months, then expires after inactivity',async()=>{
  const f=await fixture()
  for(const [role,user] of [['Rider',rider],['Driver',driver]]) {
    const {result:initial}=await f.send({action:'register'+role,...(role==='Driver'?driverRegistration:user)})
    const s=await f.remember('login'+role,user)
    assert.equal(s.token,initial.token)
    const action='resume'+role
    const version=await f.version()
    const early=await f.send({action,...auth(s)},s.cookie)
    assert.equal(early.result.key,s.key)
    assert.equal(await f.version(),version)
    f.advance(300*day)
    f.restart()
    const next=await f.remember(action,auth(s),s.cookie)
    assert.deepEqual(auth(next),auth(s))
    assert.equal(next.expiresAt,s.expiresAt+300*day)
    f.advance(101*day)
    const extended=await f.remember(action,auth(next),next.cookie)
    assert.deepEqual(auth(extended),auth(s))
    f.advance(400*day)
    await f.send({action,...auth(extended)},extended.cookie,401)
  }
})

test('legacy sessions can upgrade once, cross-site calls fail, and admin access still expires at eight hours',async()=>{
  const f=await fixture()
  const {result:a,cookies}=await f.send({action:'loginAdmin',...admin,remember:true})
  assert.equal(cookies.length,0)
  assert.equal(a.expiresAt-a.now,8*hour)
  const cross={'Sec-Fetch-Site':'cross-site',origin:'https://unrelated.invalid'}
  await f.send({action:'registerRider',...rider,remember:true},'',403,cross)
  for(const [role,user] of [['Rider',rider],['Driver',driver]]) {
    const legacy=await f.send({action:'register'+role,...(role==='Driver'?driverRegistration:user)})
    assert.equal(legacy.cookies.length,0)
    assert.equal(legacy.result.expiresAt-legacy.result.now,day)
    const action='resume'+role
    const old=auth(legacy.result)
    const s=await f.remember(action,old)
    assert.notEqual(s.key,old.key)
    assert.equal(s.token,old.token)
    await f.send({action,...old},s.cookie,401)
    await f.send({action,...auth(s)},'',401)
    await f.send({action,...auth(s)},s.cookie,403,cross)
    await f.send({action,...auth(s)},s.cookie)
  }
  f.advance(8*hour)
  await f.send({action:'adminOverview',key:a.key},'',401)
})

test('returning riders recover their trip and offline drivers see the assigned ride without new offers',async()=>{
  const f=await fixture()
  const r=await f.remember('registerRider',rider)
  const d=await f.remember('registerDriver',driverRegistration)
  f.advance(2*day)
  const token=secret()
  const {result:{ride:{id}}}=await f.send({action:'create',token,...riderAuth(r),historyToken:r.token,plan},r.cookie)
  const list={action:'list',...auth(d)}
  const offline={...list,tripOnly:true}
  assert.deepEqual((await f.send(offline,d.cookie)).result.rides,[])
  assert.deepEqual((await f.send(list,d.cookie)).result.rides.map(r=>r.id),[id])
  await f.send({action:'accept',...auth(d),id},d.cookie)
  f.restart()
  const restored=await f.remember('resumeRider',auth(r),r.cookie)
  assert.equal(restored.activeToken,token)
  const {result}=await f.send({action:'status',...riderAuth(restored),token},restored.cookie)
  assert.equal(result.ride.id,id)
  assert.equal(result.ride.status,'accepted')
  const returning=await f.remember('resumeDriver',auth(d),d.cookie)
  assert.deepEqual(returning.driver,driver.driver)
  assert.equal((await f.send(offline,returning.cookie)).result.ride.id,id)
})
