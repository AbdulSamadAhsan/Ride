import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {normalizeCNIC} from '../shared/cnic.mjs'
import {adminGateway} from '../admin/api/admin.mjs'

const secret=()=>randomBytes(32).toString('hex')
const owner={email:'owner@example.test',password:secret()}
const hash=passwordRecord(owner.password)
const driver={name:'Sana',car:'White Suzuki Alto',plate:'KHI-710',vehicle:0}
const signup={action:'adminRegisterDriver',cnic:'12345-1234567-1',driver,email:'Sana@Example.test',password:secret().slice(0,6)}
const custom={...defaultCatalog.categories[0],id:defaultCatalog.categories.length,title:'Custom'}
const catalog={revision:3,categories:[...defaultCatalog.categories,custom]}

async function fixture() {
  const storage=memoryAccounts()
  const accounts=makeAccounts({storage,adminEmail:owner.email,adminPassword:await hash})
  // Registration never touches the queue. Later profile changes and
  // suspensions may only reserve and release the driver during their save.
  let queue={catalog,rides:[],version:0}
  const post=makeDispatch({accounts,
    read:async()=>structuredClone(queue),
    write:async(rides,version,{office,catalog:next})=>{
      if(version!==queue.version)return false
      assert.deepEqual(rides,[])
      assert.deepEqual(next,catalog)
      const {fleetReservations,...rest}=office
      assert.deepEqual(rest,{payments:[],cases:[]})
      assert.ok(fleetReservations?.length===1 || queue.office?.fleetReservations?.length===1)
      queue=structuredClone({office,rides,catalog,version:version+1})
      return true
    }})
  const gateway=adminGateway((url,init)=>post(new Request(url,init)))
  async function send(body,status=200,endpoint=post) {
    const before=queue.version
    const response=await endpoint(new Request('https://test.invalid/api',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
    const result=await response.json()
    assert.ok([status].flat().includes(response.status),body.action+' '+response.status+' '+(result.error??''))
    assert.match(response.headers.get('cache-control'),/no-store/)
    assert.doesNotMatch(JSON.stringify(result),/"(?:cnic|cnicHash|gender|passwordHash|password|owner|cookieHash|legacyToken)":/)
    if (body.action==='adminRegisterDriver') {
      assert.equal(queue.version,before)
      assert.equal(response.headers.get('set-cookie'),null)
      assert.doesNotMatch(JSON.stringify(result),/"(?:token|key|driverHash|profile|session|activeToken)":/)
    }
    return result
  }
  const {key}=await send({action:'loginAdmin',...owner},200,gateway)
  const admin=(body,status)=>send({key,...body},status,gateway)
  return {admin,send,key,state:async()=>(await storage.read()).data}
}

test('CNIC normalization accepts Pakistani formatting and Urdu or Arabic digits without repairing malformed input',()=>{
  for(const value of [signup.cnic,'1234512345671',' ۱۲۳۴۵-۱۲۳۴۵۶۷-۱ ','١٢٣٤٥١٢٣٤٥٦٧١']) {
    assert.equal(normalizeCNIC(value),'1234512345671')
  }
  for(const value of [undefined,null,1234512345671,[signup.cnic],{},'','123451234567','12345123456710',
    '1234-51234567-1','12345-12345671','123451234567-1','12345 1234567 1','00000-0000000-0',
    '۹۹۹۹۹۹۹۹۹۹۹۹۹','12345-1234567-A'])assert.equal(normalizeCNIC(value),'')
})

test('new public, fleet and dedicated bus driver accounts require CNIC before saving a user or session',async()=>{
  const f=await fixture()
  const before=await f.state()
  for(const cnic of [undefined,'1234-51234567-1','11111-1111111-1',1234512345671]) {
    const fields={...signup,cnic}
    const errors=[
      await f.send({...fields,action:'registerDriver'},400),
      await f.admin(fields,400),
      await f.admin({...fields,driver:{name:'Aisha',busOnly:true}},400),
    ]
    for(const response of errors)assert.match(response.error,/CNIC/)
  }
  assert.deepEqual(await f.state(),before)
  await f.send({action:'registerRider',email:signup.email,password:signup.password})
  assert.equal((await f.state()).riders.length,1)
})

test('registration saves separately salted CNIC hashes and omits CNIC from sessions and fleet listings',async()=>{
  const f=await fixture()
  const raw='۱۲۳۴۵-۱۲۳۴۵۶۷-۱'
  const publicSignup=await f.send({...signup,action:'registerDriver',cnic:raw,driver:{...driver,cnic:raw}})
  const adminSignup=await f.admin({...signup,email:'fleet@example.test',driver:{...driver,plate:'KHI-711'}})
  const busSignup=await f.admin({...signup,email:'bus@example.test',driver:{name:'Aisha',busOnly:true}})
  const directory=await f.admin({action:'adminAccounts'})
  const state=await f.state()
  const hashes=state.users.map(user=>user.cnicHash)
  assert.equal(new Set(hashes).size,3)
  const responses=JSON.stringify([publicSignup,adminSignup,busSignup,directory])
  for(const record of hashes){
    assert.match(record,/^s1:[a-f0-9]{32}:[a-f0-9]{64}$/)
    assert.ok(!responses.includes(record))
  }
  const stored=JSON.stringify(state)
  for(const number of [raw,signup.cnic,normalizeCNIC(raw)]) {
    assert.ok(!stored.includes(number))
    assert.ok(!responses.includes(number))
  }
  assert.deepEqual(publicSignup.driver,driver)
  assert.ok(!JSON.stringify(state.audit).includes('cnic'))
})

test('owner registers a custom category driver without signing in as the driver or claiming past rides',async()=>{
  const f=await fixture()
  const before=await f.state()
  const vehicle={...driver,vehicle:custom.id}
  const {accounts}=await f.admin({...signup,gender:'female',driver:{...vehicle,women:true},legacyToken:secret(),remember:true})
  assert.equal(accounts.length,1)
  assert.equal(accounts[0].email,'sana@example.test')
  assert.equal(accounts[0].plate,driver.plate)
  assert.equal(accounts[0].role,'driver')
  assert.equal(accounts[0].suspended,false)
  const state=await f.state()
  assert.deepEqual(state.sessions,before.sessions)
  assert.equal(state.users[0].gender,'female')
  assert.deepEqual(state.users[0].driver,vehicle)
  assert.equal(Object.hasOwn(state.users[0],'documents'),false)
  assert.match(state.users[0].passwordHash,/^s1:/)
  const {at,...entry}=state.audit[0]
  assert.deepEqual(entry,{role:'admin',action:signup.action,ref:accounts[0].id.slice(-8)})
  assert.deepEqual((await f.admin({action:'adminAccounts'})).accounts,accounts)
  const login={action:'loginDriver',email:signup.email,password:signup.password}
  const {token,key,driver:profile}=await f.send(login)
  assert.deepEqual(profile,vehicle)
  assert.deepEqual((await f.send({action:'list',key,token,vehicle:custom.id})).rides,[])
  await f.admin({action:'setSuspension',accountId:accounts[0].id,role:'driver',suspended:true,reason:'Manual review'})
  await f.send(login,403)
})

test('driver creation requires a current owner session and enforces public registration rules',async()=>{
  const f=await fixture()
  await f.admin({...signup,key:undefined},401)
  await f.send({...signup,key:'ds_'+secret()},401)
  for(const fields of [{email:'not an email'},{password:'12345'},{gender:'unrecognized'},{gender:['female']},
    ...[{name:' '},{plate:'...'},{car:''},{vehicle:'0'},{vehicle:custom.id+1}].map(part=>({driver:{...driver,...part}}))]) {
    await f.admin({...signup,...fields},400)
  }
  await f.admin({...signup,email:owner.email},409)
  assert.equal((await f.state()).users.length,0)
  await f.admin({action:'logoutAdmin'})
  await f.admin(signup,401)
  assert.equal((await f.state()).users.length,0)
})

test('driver registrations cannot race to reuse a plate or overwrite a login',async()=>{
  const f=await fixture()
  const results=await Promise.all([signup,{...signup,email:'another@example.test',driver:{...driver,plate:'khi 710'}}]
    .map(body=>f.admin(body,[200,409])))
  assert.equal(results.filter(r=>r.accounts).length,1)
  const {users,audit}=await f.state()
  assert.equal(users.length,1)
  assert.equal(Object.hasOwn(users[0],'gender'),false)
  assert.equal(audit.filter(a=>a.action===signup.action).length,1)
  await f.send({...signup,action:'registerDriver',email:'other@example.test'},409)
  await f.admin({...signup,email:users[0].email.toUpperCase(),driver:{...driver,plate:'ABC-123'}},409)
})

test('gender is optional for public registration and stays private when a profile changes',async()=>{
  const f=await fixture()
  for(const action of ['registerRider','registerDriver']) {
    await f.send({...signup,action,gender:{value:'other'}},400)
  }
  const rider=await f.send({...signup,action:'registerRider',gender:'other'})
  const signed=await f.send({...signup,action:'registerDriver',gender:'male'})
  await f.send({action:'updateDriver',key:signed.key,token:signed.token,driver:{...driver,car:'Grey Honda City'}})
  await f.send({action:'updateRider',key:rider.key,token:rider.token,name:'Sana'})
  const {users,riders}=await f.state()
  assert.equal(users[0].gender,'male')
  assert.equal(riders[0].gender,'other')
  assert.equal(Object.hasOwn(users[0].driver,'gender'),false)
  assert.equal((await f.admin({action:'adminAccounts'})).accounts.length,2)
  await f.send({...signup,action:'registerRider',email:'blank@example.test',gender:''})
  assert.equal(Object.hasOwn((await f.state()).riders[1],'gender'),false)
})

test('admin gateway forwards only the registration fields to dispatch',async()=>{
  let sent
  const gateway=adminGateway(async(url,init)=>{
    sent=JSON.parse(init.body)
    return Response.json({accounts:[]})
  })
  const payload={...signup,key:'as_'+secret(),gender:'other'}
  await gateway(new Request('https://test.invalid/api',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({...payload,role:'admin',legacyToken:secret(),remember:true,owner:'admin',
      driver:{...driver,women:true,verified:true}})}))
  assert.deepEqual(sent,payload)
})
