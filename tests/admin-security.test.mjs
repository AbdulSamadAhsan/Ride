import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'

const email='admin@example.test'
const password='bootstrap-password'
const initial=passwordRecord(password)
const login={action:'loginAdmin',email,password}
const start=Date.UTC(2026,11,17,8,0,0)

function code(secret,time) {
  const bits=Array.from(secret,letter=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5,'0')).join('')
  const key=Buffer.from(bits.match(/.{8}/g).map(s=>parseInt(s,2)))
  const step=Buffer.alloc(8)
  step.writeBigUInt64BE(BigInt(Math.floor(time/30000)))
  const mac=createHmac('sha1',key).update(step).digest()
  return String((mac.readUInt32BE(mac[19]&15)&0x7fffffff)%1000000).padStart(6,'0')
}

async function fixture() {
  const storage=memoryAccounts()
  let time=start, gateway
  const now=()=>time
  const hash=await initial
  function restart() {
    const accounts=makeAccounts({storage,adminEmail:email,adminPassword:hash,now})
    const dispatch=makeDispatch({accounts,now,read:async()=>({rides:[],version:0})})
    gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  }
  restart()
  async function post(body,status=200) {
    const res=await gateway(new Request('https://admin.example.test/api/admin',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const text=await res.text()
    assert.ok([].concat(status).includes(res.status),body.action+' HTTP '+res.status)
    assert.match(res.headers.get('Cache-Control'),/no-store/)
    assert.doesNotMatch(text,/passwordHash|sessionHash|sealed|adminSecurity|bootstrap-password/)
    if (body.action!=='startAdminTotp') assert.doesNotMatch(text,/"secret"/)
    return JSON.parse(text)
  }
  return {post,now,restart,storage,advance:ms=>time+=ms,stored:async()=>JSON.stringify((await storage.read()).data)}
}

test('owner session scope accepts legacy sessions until security changes, then rejects stale sessions even if written back',async()=>{
  const f=await fixture()
  const {key}=await f.post(login)
  const legacy=(await f.storage.read()).data.sessions[0]
  assert.equal((await f.storage.read()).data.adminSecurity,undefined)
  f.restart()
  assert.deepEqual(await f.post({action:'adminSecurity',key}),{enabled:false})
  const next={...login,password:'owner-password-two'}
  await f.post({action:'changeAdminPassword',key,password,newPassword:next.password})
  async function restore(...sessions) {
    const {data,version}=await f.storage.read()
    data.sessions.push(...sessions)
    assert.ok(await f.storage.write(data,version))
    f.restart()
  }
  await restore(legacy)
  await f.post({action:'adminSecurity',key},401)
  const changed=await f.post(next)
  const renewed=(await f.storage.read()).data.sessions.at(-1)
  assert.notEqual(renewed.id,legacy.id)
  const {secret}=await f.post({action:'startAdminTotp',key:changed.key,password:next.password})
  await f.post({action:'confirmAdminTotp',key:changed.key,code:code(secret,f.now())})
  await restore(legacy,renewed)
  await f.post({action:'adminSecurity',key},401)
  await f.post({action:'adminSecurity',key:changed.key},401)
  f.advance(30000)
  const fresh=await f.post({...next,code:code(secret,f.now())})
  assert.deepEqual(await f.post({action:'adminSecurity',key:fresh.key}),{enabled:true})
})

test('existing password login is unchanged until deliberate opt-in, setup requires authenticated password, fresh session and code',async()=>{
  const f=await fixture()
  const {key}=await f.post(login)
  assert.deepEqual(await f.post({action:'adminSecurity',key}),{enabled:false})
  await f.post({action:'startAdminTotp',key:'ds_'+'a'.repeat(64),password},401)
  await f.post({action:'startAdminTotp',key,password:'wrong-password'},400)
  const {secret}=await f.post({action:'startAdminTotp',key,password})
  assert.match(secret,/^[A-Z2-7]{32}$/)
  assert.ok(!(await f.stored()).includes(secret))
  const other=await f.post(login)
  await f.post({action:'confirmAdminTotp',key:other.key,code:code(secret,f.now())},409)
  await f.post({action:'confirmAdminTotp',key,code:'invalid'},400)
  assert.equal((await f.post({action:'adminSecurity',key})).enabled,false)
  f.advance(600001)
  await f.post({action:'confirmAdminTotp',key,code:code(secret,f.now())},409)
  assert.equal((await f.post({action:'adminSecurity',key})).enabled,false)
})

test('authenticator activation, concurrent single-use login and deactivation enforce fresh codes and revoke sessions',async()=>{
  const f=await fixture()
  const {key}=await f.post(login)
  const {secret}=await f.post({action:'startAdminTotp',key,password})
  const first=code(secret,f.now())
  assert.equal((await f.post({action:'confirmAdminTotp',key,code:first})).enabled,true)
  await f.post({action:'adminSecurity',key},401)
  f.restart()
  await f.post({...login,password:'wrong-password'},401)
  assert.deepEqual(await f.post(login),{requiresCode:true})
  await f.post({...login,code:first},401)
  f.advance(30000)
  const current=code(secret,f.now())
  const sessions=await Promise.all([f.post({...login,code:current},[200,401]),f.post({...login,code:current},[200,401])])
  const successful=sessions.filter(s=>s.key)
  assert.equal(successful.length,1)
  const access=successful[0].key
  const disable={action:'disableAdminTotp',key:access,password}
  await f.post(disable,400)
  await f.post({...disable,code:current},400)
  f.advance(30000)
  const fresh=code(secret,f.now())
  await f.post({...disable,password:'wrong-password',code:fresh},400)
  assert.equal((await f.post({...disable,code:fresh})).enabled,false)
  await f.post({action:'adminSecurity',key:access},401)
  assert.ok((await f.post(login)).key)
  assert.ok(!(await f.stored()).includes(secret))
})

test('changing password enforces the six-character minimum, invalidates other sessions, and persists across restarts',async()=>{
  const f=await fixture()
  const {key}=await f.post(login)
  const second=await f.post(login)
  const body={action:'changeAdminPassword',key,password,newPassword:'new-QA'}
  await f.post({...body,newPassword:'short'},400)
  await f.post({...body,password:'invalid'},400)
  await f.post({...body,newPassword:password},400)
  assert.equal((await f.post(body)).ok,true)
  f.restart()
  await f.post({action:'adminSecurity',key},401)
  await f.post({action:'adminSecurity',key:second.key},401)
  await f.post(login,401)
  assert.ok((await f.post({...login,password:body.newPassword})).key)
  assert.ok(!(await f.stored()).includes(body.newPassword))
})

test('password changes preserve an enabled authenticator, and failures cannot be cleared by password alone',async()=>{
  const f=await fixture()
  const {key}=await f.post(login)
  const {secret}=await f.post({action:'startAdminTotp',key,password})
  await f.post({action:'confirmAdminTotp',key,code:code(secret,f.now())})
  f.advance(30000)
  const session=await f.post({...login,code:code(secret,f.now())})
  const change={action:'changeAdminPassword',key:session.key,password,newPassword:'new-QA'}
  await f.post(change,400)
  f.advance(30000)
  assert.equal((await f.post({...change,code:code(secret,f.now())})).enabled,true)
  f.restart()
  const updated={...login,password:change.newPassword}
  for(let i=0;i<8;i++) {
    if(i===5)assert.deepEqual(await f.post(updated),{requiresCode:true})
    await f.post({...updated,code:'invalid'},401)
  }
  await f.post(updated,429)
  f.advance(300001)
  assert.ok((await f.post({...updated,code:code(secret,f.now())})).key)
})

test('creating and revoking staff requires owner reauthentication with fresh codes while two-step sign-in is on',async()=>{
  const f=await fixture()
  const original=await f.post(login)
  const {secret}=await f.post({action:'startAdminTotp',key:original.key,password})
  await f.post({action:'confirmAdminTotp',key:original.key,code:code(secret,f.now())})
  f.advance(30000)
  const {key}=await f.post({...login,code:code(secret,f.now())})
  const create={action:'createStaff',key,password,email:'document@example.test',name:'Document reviewer',role:'verification',newPassword:'QA-team-password'}
  await f.post(create,400)
  f.advance(30000)
  const {staff}=await f.post({...create,code:code(secret,f.now())})
  assert.equal(staff.length,1)
  assert.ok(!JSON.stringify(staff).includes(secret))
  const revoke={action:'revokeStaff',key,password,id:staff[0].id}
  await f.post(revoke,400)
  f.advance(30000)
  assert.equal((await f.post({...revoke,code:code(secret,f.now())})).staff.length,0)
})

test('only the owner with a fresh second factor can change a dedicated bus driver password',async()=>{
  const f=await fixture()
  const {key}=await f.post(login)
  const registration={action:'adminRegisterDriver',key,cnic:'12345-1234567-1',password:'Test-driver-setup'}
  const {accounts:[bus]}=await f.post({...registration,email:'bus@example.test',driver:{name:'Ali',busOnly:true}})
  const ride=(await f.post({...registration,email:'car@example.test',
    driver:{name:'Car Driver',vehicle:0,plate:'QA-112',car:'Test Car'}})).accounts.find(a=>a.email==='car@example.test')
  const update={action:'changeBusDriverPassword',key,accountId:bus.id,revision:0,password,newPassword:'New-bus-test-password'}
  await f.post({...update,accountId:ride.id},404)
  const {secret}=await f.post({action:'startAdminTotp',password,key})
  await f.post({action:'confirmAdminTotp',key,code:code(secret,f.now())})
  f.advance(30000)
  const current=code(secret,f.now())
  update.key=(await f.post({...login,code:current})).key
  await f.post(update,400)
  await f.post({...update,code:current},400)
  f.advance(30000)
  const fresh=code(secret,f.now())
  assert.deepEqual(await f.post({...update,code:fresh}),{ok:true,enabled:true})
  await f.post({...update,revision:1,code:fresh,newPassword:'Another-password'},400)
  assert.equal((await f.post({action:'adminSecurity',key:update.key})).enabled,true)
  assert.equal((await f.stored()).includes(update.newPassword),false)
})
