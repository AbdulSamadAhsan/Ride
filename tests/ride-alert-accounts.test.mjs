import assert from 'node:assert/strict'
import {createECDH,createHash,randomBytes} from 'node:crypto'
import test from 'node:test'
import {makeAccounts,memoryAccounts} from '../shared/accounts.mjs'

const random=()=>randomBytes(32).toString('hex')
const digest=value=>createHash('sha256').update(value).digest('hex')
const request=cookie=>new Request('https://roam.invalid/api/dispatch',{headers:{cookie}})
const push=(endpoint='https://fcm.googleapis.com/fcm/send/'+random())=>({
  endpoint,keys:{auth:randomBytes(16).toString('base64url'),p256dh:createECDH('prime256v1').generateKeys('base64url')},
})
const off={enabled:false,muted:false}
const on={enabled:true,muted:false}
const muted={enabled:true,muted:true}

async function fixture() {
  const storage=memoryAccounts()
  let time=Date.UTC(2026,11,17),conflict
  const user=name=>({id:random(),owner:random(),driver:{name,car:'Sedan',plate:'TEST-'+name,vehicle:0}})
  const [first,second]=[user('A'),user('B')]
  const {data,version}=await storage.read()
  data.users.push(first,second)
  function login(user,remember=false) {
    const key='ds_'+random(),secret=random()
    const hash=digest(remember?'remembered:'+key:key)
    data.sessions.push({id:user.id,role:'driver',hash,until:time+60_000,
      ...(remember && {cookieHash:digest(secret)})})
    return {key,token:user.id,cookie:remember?'__Host-roam-driver='+secret:''}
  }
  const a=login(first,true),b=login(first),c=login(second)
  await storage.write(data,version)
  const accounts=makeAccounts({now:()=>time,storage:{...storage,async write(next,expected) {
    const before=conflict
    conflict=undefined
    if(before)await before()
    return storage.write(next,expected)
  }}})
  async function edit(change) {
    const {data,version}=await storage.read()
    change(data)
    assert.ok(await storage.write(data,version))
  }
  async function alert({key,token,cookie=''},fields={},status=200,configured=true) {
    const response=await accounts.rideAlerts({action:'rideAlerts',key,token,...fields},request(cookie),configured)
    assert.equal(response.status,status)
    assert.equal(response.headers.get('cache-control'),'private, no-store')
    const body=await response.json()
    assert.deepEqual(Object.keys(body).sort(),status===200?['enabled','muted']:['error'])
    assert.doesNotMatch(JSON.stringify(body),/https?:|[a-f0-9]{64}|p256dh/)
    return body
  }
  const logout=async({key,token,cookie})=>{
    const result=await accounts.handle({action:'logoutDriver',key,token},'',null,null,request(cookie))
    assert.equal(result.status,200)
  }
  return {accounts,a,b,c,alert,edit,logout,first,storage,advance:ms=>time+=ms,
    version:async()=>(await storage.read()).version,before:fn=>{conflict=fn}}
}

test('ride alerts require an authenticated driver, opt-in and valid browser push credentials',async()=>{
  const {a,b,c,alert,version}=await fixture()
  const before=await version()
  const subscription=push()
  for(const auth of [{},{...a,key:'rs_'+random()},{...a,token:c.token},{...a,cookie:''},{...b,key:a.key}])
    await alert(auth,{subscription},401)
  for(const bad of [false,{},undefined,{...subscription,endpoint:'https://example.invalid/test'},
    {...subscription,keys:{...subscription.keys,auth:'bad'}}])await alert(a,{subscription:bad},400)
  await alert(a,{subscription,muted:'false'},400)
  await alert(a,{subscription},503,false)
  await alert(a,{muted:true},409)
  assert.deepEqual(await alert(a),off)
  assert.equal(await version(),before)
})

test('only sanitized session data is stored, with independent mute, removal and logout',async()=>{
  const {a,b,first,alert,accounts,storage,logout,version}=await fixture()
  const subscription=push()
  const raw={...subscription,expiry:'ignored',keys:{...subscription.keys,extra:'ignored'}}
  assert.deepEqual(await alert(a,{subscription:raw}),on)
  assert.deepEqual(await alert(b),off)
  assert.deepEqual(await alert(a,{muted:true}),muted)
  const saved=await version()
  assert.deepEqual(await alert(a,{subscription}),muted)
  assert.deepEqual(await alert(a),muted)
  assert.equal(await version(),saved)
  const identity=await accounts.authorize('driver',{key:a.key,token:a.token},request(a.cookie))
  assert.doesNotMatch(JSON.stringify(identity),/endpoint|rideAlerts|p256dh/)
  assert.deepEqual(await accounts.rideRecipients(),[{owner:first.owner,driver:first.driver,sessionHash:identity.sessionHash,
    subscription,muted:true}])
  const records=JSON.stringify((await storage.read()).data)
  for(const value of ['ignored',a.key,a.cookie.split('=')[1]])assert.ok(!records.includes(value))
  assert.deepEqual(await alert(a,{muted:false}),on)
  assert.deepEqual(await alert(a,{subscription:null},200,false),off)
  assert.deepEqual(await accounts.rideRecipients(),[])
  await alert(a,{subscription})
  await alert(b,{subscription:push()})
  await logout(a)
  await alert(a,{},401)
  assert.equal((await accounts.rideRecipients()).length,1)
  assert.ok(!JSON.stringify((await storage.read()).data).includes(subscription.endpoint))
  assert.deepEqual(await alert(b),on)
})

test('binding a browser to another driver session moves only ride alerts, leaving other roles untouched',async()=>{
  const {a,b,c,alert,accounts,storage,edit}=await fixture()
  const subscription=push()
  await alert(a,{subscription})
  const stale=await accounts.rideRecipients()
  await alert(b,{subscription})
  assert.deepEqual(await alert(a),off)
  const rider={id:random(),role:'rider',hash:random(),until:Number.MAX_SAFE_INTEGER,alerts:{subscription}}
  await edit(data=>data.sessions.push(rider))
  await alert(c,{subscription:{...subscription,endpoint:subscription.endpoint.replace('.com/','.com:443/')}})
  await accounts.retireRideAlerts(stale)
  assert.deepEqual(await alert(b),off)
  assert.deepEqual(await alert(c),on)
  const recipients=await accounts.rideRecipients()
  assert.deepEqual(recipients.map(r=>r.driver.name),['B'])
  assert.deepEqual((await storage.read()).data.sessions.at(-1),rider)
})

test('delivery checks current vehicle, suspension expiry and driver session lifetime',async()=>{
  const {a,b,alert,edit,accounts,advance}=await fixture()
  await alert(a,{subscription:push()})
  await edit(data=>Object.assign(data.users[0],{suspended:true,suspendedUntil:Date.UTC(2026,11,17)+5000}))
  await alert(b,{subscription:push()},403)
  assert.deepEqual(await accounts.rideRecipients(),[])
  advance(5000)
  await edit(data=>{data.users[0].driver.vehicle=2})
  assert.equal((await accounts.rideRecipients())[0].driver.vehicle,2)
  advance(55_000)
  assert.deepEqual(await accounts.rideRecipients(),[])
  await alert(a,{},401)
})

test('a failed delivery retires a whole batch once without deleting a concurrent key rotation',async()=>{
  const {a,b,c,alert,accounts,before,version}=await fixture()
  const subscription=push(),rotated=push(subscription.endpoint)
  await alert(a,{subscription})
  await alert(b,{subscription:push()})
  await alert(c,{subscription:push()})
  const batch=await accounts.rideRecipients()
  const start=await version()
  before(()=>alert(a,{subscription:rotated}))
  await accounts.retireRideAlerts(batch)
  assert.equal(await version(),start+2)
  assert.deepEqual((await accounts.rideRecipients()).map(r=>r.subscription),[rotated])
  await accounts.retireRideAlerts(batch)
  assert.equal(await version(),start+2)
})

test('a racing mute update cannot resurrect a removed opt-in or a logged-out session',async()=>{
  const {a,b,alert,accounts,before,logout}=await fixture()
  await alert(a,{subscription:push()})
  before(()=>alert(a,{subscription:null}))
  await alert(a,{muted:true},409)
  assert.deepEqual(await alert(a),off)
  before(()=>logout(b))
  await alert(b,{subscription:push()},401)
  assert.deepEqual(await accounts.rideRecipients(),[])
})

test('a stale retry cannot take an endpoint from a newer browser sign-in',async()=>{
  const {a,c,alert,accounts,before}=await fixture()
  const subscription=push()
  before(()=>alert(c,{subscription}))
  await alert(a,{subscription},409)
  assert.deepEqual(await alert(a),off)
  assert.deepEqual((await accounts.rideRecipients()).map(r=>r.driver.name),['B'])
})
