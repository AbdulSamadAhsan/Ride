import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import test from 'node:test'
import {BlobNotFoundError,BlobPreconditionFailedError} from '@vercel/blob'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,blobAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {adminGateway} from '../admin/api/admin.mjs'

const secret=()=>randomBytes(32).toString('hex')
const digest=value=>createHash('sha256').update(value).digest('hex')
const admin={email:'office@example.com',password:secret()}
const adminPassword=passwordRecord(admin.password)
const driver={name:'Amal',car:'Blue Suzuki Alto',plate:'LHR-123',vehicle:0}
const user={email:'amal@example.com',password:secret()}
const second={email:'sam@example.com',password:secret(),driver:{...driver,name:'Sam',plate:'LHR-456'}}
const plan={pickup:{name:'Park',lat:31.77,lon:74.41},dropoff:{name:'Library',lat:31.80,lon:74.40},when:null,riders:1,vehicle:0}
const auth=({token,key})=>({token,key})
const hour=3600_000

// Real JSON requests through dispatch and the admin proxy. Use separate,
// isolated stores so a login or profile edit cannot overwrite the ride queue.
async function fixture(rides=[],storage=memoryAccounts()) {
  const password=await adminPassword
  let time=Date.UTC(2026,10,1),version=0,dispatch
  const now=()=>time
  function restart(adminRecord=password) {
    const accounts=makeAccounts({storage,adminEmail:admin.email,adminPassword:adminRecord,now})
    dispatch=makeDispatch({
      accounts,now,
      read:async()=>({rides:structuredClone(rides),archives:[],version}),
      write:async (next,expected)=>{
        if(expected!==version) return false
        rides=structuredClone(next)
        version++
        return true
      },
    })
  }
  restart()
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  async function send(body,expected=200,post=dispatch) {
    const response=await post(new Request('https://example.invalid/api',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const raw=await response.text()
    assert.match(response.headers.get('cache-control'),/no-store/)
    assert.doesNotMatch(raw,/"(?:password|salt|passwordHash|driverHash|legacyToken|sessionHash|adminPassword)":/i)
    for(const value of [admin.password,user.password,second.password]) assert.ok(!raw.includes(value))
    const data=JSON.parse(raw)
    if(expected==='denied') assert.ok(response.status>=400 && response.status<500,body.action)
    else if(expected!=='race') assert.equal(response.status,expected,body.action+' '+(data.error??''))
    if(!response.ok) {
      assert.ok(data.error)
      assert.equal(data.key,undefined)
      assert.equal(data.token,undefined)
    }
    return expected==='race'?response.status:data
  }
  const office=(body,expected)=>send(body,expected,gateway)
  const register=(extra={},expected)=>send({action:'registerDriver',cnic:'12345-1234567-1',...user,driver,...extra},expected)
  const login=(extra={},expected)=>send({action:'loginDriver',...user,...extra},expected)
  const list=(session,expected)=>send({action:'list',...auth(session),vehicle:session.driver?.vehicle??0},expected)
  return {send,office,register,login,list,now,advance:ms=>{time+=ms},restart,rides:()=>structuredClone(rides)}
}

test('driver signup validates credentials and the complete vehicle before creating a session',async()=>{
  const f=await fixture()
  for (const extra of [{email:'no domain'},{email:null},{password:'short'},{password:'z'.repeat(129)},{password:[user.password]},
    {driver:null},...[{name:' '},{plate:'  '},{car:''},{vehicle:-1},{vehicle:6},{vehicle:'0'}].map(part=>({driver:{...driver,...part}}))]) {
    await f.register(extra,400)
  }
  const signed=await f.register({email:user.email.toUpperCase(),driver:{...driver,phone:'private',email:'contact@example.com'}})
  assert.equal(signed.email,user.email)
  assert.deepEqual(signed.driver,driver)
  assert.match(signed.token,/^[a-f0-9]{64}$/)
  assert.match(signed.key,/^ds_[a-f0-9]{64}$/)
  assert.equal(signed.now,f.now())
  assert.ok(signed.expiresAt>signed.now && signed.expiresAt<=signed.now+24*hour)
  assert.deepEqual((await f.list(signed)).rides,[])
  assert.deepEqual(f.rides(),[])
})

test('email and plate uniqueness survive concurrent signup and edits',async()=>{
  const f=await fixture()
  const attempts=await Promise.all([f.register({},'race'),f.register({},'race')])
  assert.deepEqual(attempts.sort(),[200,409])
  await f.register({...second,email:admin.email},409)
  await f.register({...second,email:user.email.toUpperCase()},409)
  await f.register({...second,driver:{...second.driver,plate:'lhr 123'}},409)
  const other=await f.register(second)
  await f.send({action:'updateDriver',...auth(other),driver},409)
  assert.deepEqual((await f.login({email:second.email,password:second.password})).driver,second.driver)
})

test('drivers registered before the CNIC requirement keep their sessions, login and profile access',async()=>{
  const storage=memoryAccounts()
  const f=await fixture([],storage)
  const original=await f.register()
  // Reproduce a pre-CNIC account in an isolated directory.
  const {data,version}=await storage.read()
  delete data.users[0].cnicHash
  assert.equal(await storage.write(data,version),true)
  f.restart()
  await f.list(original)
  const signed=await f.login()
  assert.equal(signed.token,original.token)
  const changed={...driver,car:'Green Suzuki Alto'}
  assert.deepEqual((await f.send({action:'updateDriver',...auth(signed),driver:changed})).driver,changed)
  const account=(await storage.read()).data.users[0]
  assert.equal(Object.hasOwn(account,'cnicHash'),false)
  assert.deepEqual(account.driver,changed)
})

test('driver sign-in preserves the account and vehicle across devices, with revocable sessions',async()=>{
  const f=await fixture()
  const first=await f.register()
  await f.login({password:secret()},401)
  const updated={...driver,name:'Mina',vehicle:3,car:'Silver EV',plate:'EV-001'}
  assert.deepEqual((await f.send({action:'updateDriver',...auth(first),driver:updated})).driver,updated)
  assert.equal((await f.send({action:'logoutDriver',...auth(first)})).ok,true)
  f.restart()
  await f.list(first,'denied')
  const next=await f.login({email:user.email.toUpperCase()})
  assert.equal(next.token,first.token)
  assert.notEqual(next.key,first.key)
  assert.deepEqual(next.driver,updated)
  await f.list(next)
  await f.list({...next,token:secret()},'denied')
  f.advance(next.expiresAt-f.now())
  await f.list(next,'denied')
  await f.send({action:'updateDriver',...auth(next),driver},'denied')
})

test('only an authenticated admin can access fleet operations, and logout and timeout revoke access',async()=>{
  const f=await fixture()
  const d=await f.register()
  await f.office({action:'loginAdmin',...user},401)
  await f.login(admin,401)
  const session=await f.office({action:'loginAdmin',...admin})
  assert.match(session.key,/^as_[a-f0-9]{64}$/)
  assert.equal(session.now,f.now())
  assert.ok(session.expiresAt>session.now && session.expiresAt<=session.now+8*hour)
  await f.list({...d,key:session.key},'denied')
  for(const key of [d.key,admin.password,secret()]) {
    await f.office({action:'adminOverview',key},'denied')
    await f.send({action:'office',key},'denied')
  }
  const overview=key=>({action:'adminOverview',key})
  assert.deepEqual((await f.office(overview(session.key))).rides,[])
  assert.deepEqual((await f.send({action:'office',key:session.key})).payments,[])
  assert.equal((await f.office({action:'logoutAdmin',key:session.key})).ok,true)
  await f.office(overview(session.key),'denied')
  const next=await f.office({action:'loginAdmin',...admin})
  assert.notEqual(next.key,session.key)
  f.advance(next.expiresAt-f.now())
  await f.office(overview(next.key),'denied')
  await f.list(d)
})

test('same-browser registration carries legacy rides forward once and keeps unrelated records separate',async()=>{
  const legacyToken=secret()
  const old={id:secret().slice(0,24),owner:secret(),driverHash:digest('driver:'+legacyToken),status:'completed',
    plan,driver,createdAt:1000,expiresAt:5000,fare:{totalCents:15000,paidAt:5500,method:'cash'},rating:4}
  const f=await fixture([old,{...old,id:secret().slice(0,24),driverHash:secret()}])
  const first=await f.register({legacyToken})
  const history=session=>f.send({action:'driverHistory',...auth(session)})
  assert.deepEqual((await history(first)).rides.map(r=>r.id),[old.id])
  await f.register({...second,legacyToken},'denied')
  await f.send({action:'logoutDriver',...auth(first)})
  f.restart()
  const next=await f.login()
  assert.deepEqual((await history(next)).ratingSummary,{count:1,average:4})
  assert.equal((await f.send({action:'driverFunds',...auth(next)})).heldCents,old.fare.totalCents)
  const other=await f.register(second)
  assert.deepEqual((await history(other)).rides,[])
  assert.equal(f.rides().length,2)
})

test('a new driver can accept immediately, resume the same trip after login and settle the original fare',async()=>{
  const f=await fixture()
  const token=secret(),historyToken=secret()
  const {ride:{id,quoteCents}}=await f.send({action:'create',plan,token,historyToken})
  const first=await f.register()
  assert.deepEqual((await f.list(first)).rides.map(r=>r.id),[id])
  // A tab still showing a previous profile cannot substitute its vehicle.
  const stale=await f.send({action:'list',...auth(first),vehicle:3})
  assert.deepEqual(stale.driver,driver)
  assert.deepEqual(stale.rides.map(r=>r.id),[id])
  const {ride}=await f.send({action:'accept',...auth(first),id,driver:second.driver})
  assert.deepEqual(ride.driver,driver)
  assert.ok(!JSON.stringify(ride).includes(user.email))
  await f.send({action:'arrive',...auth(first),id})
  await f.send({action:'start',...auth(first),id})
  await f.send({action:'updateDriver',...auth(first),driver:{...driver,plate:'ABC-291'}},409)
  await f.send({action:'logoutDriver',...auth(first)})
  f.restart()
  const next=await f.login()
  assert.equal((await f.list(next)).ride.id,id)
  const {otp}=await f.send({action:'endOtp',token,id})
  const {ride:finished}=await f.send({action:'finish',...auth(next),id,otp})
  assert.equal(finished.fare.totalCents,quoteCents)
  assert.equal(finished.fare.paidAt,undefined)
  const other=await f.register(second)
  await f.send({action:'collect',...auth(other),id,method:'cash'},'denied')
  await f.send({action:'collect',...auth(next),id,method:'cash'})
  const {rides}=await f.send({action:'riderHistory',token:historyToken})
  assert.equal(rides[0].fare.method,'cash')
  assert.equal(rides[0].fare.totalCents,quoteCents)
  const funds=await f.send({action:'driverFunds',...auth(next)})
  assert.equal(funds.heldCents,quoteCents)
  assert.equal(funds.netCents,finished.earnings.netCents)
  const raw=JSON.stringify(f.rides())
  for (const value of [first.key,next.key,user.password,user.email]) assert.ok(!raw.includes(value))
})

test('private account storage uses conditional writes and retains no plaintext passwords or session secrets',async()=>{
  let contents
  const storage=blobAccounts({
    async head() {
      if(!contents) throw new BlobNotFoundError()
      return {etag:digest(contents)}
    },
    async get(_,options) {
      assert.equal(options.access,'private')
      assert.equal(options.useCache,false)
      return contents?{stream:new Response(contents).body}:null
    },
    async put(_,body,options) {
      assert.equal(options.access,'private')
      assert.equal(options.addRandomSuffix,false)
      if(contents) {
        if(options.ifMatch!==digest(contents)) throw new BlobPreconditionFailedError()
      } else assert.equal(options.allowOverwrite,false)
      contents=body
    },
  })
  const f=await fixture([],storage)
  const driverSession=await f.register()
  const stale=await storage.read(true)
  const other=await f.register({...second,password:user.password})
  assert.equal(await storage.write(stale.data,stale.version),false)
  const office=await f.office({action:'loginAdmin',...admin})
  const {users}=JSON.parse(contents)
  assert.equal(users.length,2)
  assert.ok(users.every(u=>u.passwordHash))
  assert.notEqual(users[0].passwordHash,users[1].passwordHash)
  for(const value of [user.password,admin.password,office.key,driverSession.key,other.key]) {
    assert.ok(!contents.includes(value))
  }
  f.restart(await passwordRecord(secret()))
  await f.office({action:'adminOverview',key:office.key},'denied')
  await f.list(driverSession)
  await f.list(other)
})

test('the admin email is reserved and cannot be registered as a public driver',async()=>{
  const f=await fixture()
  await f.register({email:admin.email.toUpperCase()},409)
  await f.send({action:'registerAdmin',...admin},'denied')
  const driverSession=await f.register({role:'admin',isAdmin:true})
  await f.send({action:'adminOverview',key:driverSession.key},'denied')
  await f.send({action:'adminEndOtp',id:secret().slice(0,24),key:driverSession.key},'denied')
  await f.send({action:'driverFunds',key:secret(),token:driverSession.token},'denied')
  await f.send({action:'driverHistory',key:driverSession.key,token:secret()},'denied')
})

test('password retry limits persist across function restarts, expire and leave other roles available',async()=>{
  const f=await fixture()
  await f.register()
  for (let i=0;i<8;i++) await f.login({password:secret()},401)
  f.restart()
  await f.login({},429)
  const signed=await f.office({action:'loginAdmin',...admin})
  assert.ok(signed.key)
  f.advance(5*60_000)
  await f.list(await f.login())
})
