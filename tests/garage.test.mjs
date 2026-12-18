import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomBytes} from 'node:crypto'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {adminGateway} from '../admin/api/admin.mjs'

const secret=()=>randomBytes(32).toString('hex')
const admin={email:'owner@example.test',password:secret()}
const ownerHash=passwordRecord(admin.password)
const credentials={email:'a@example.test',password:secret()}
const driver={name:'Sana',plate:'LHR-101',car:'Red Alto',vehicle:0}
const second={car:'Teal Honda City',vehicle:1,plate:'KHI-222'}
const extra={...defaultCatalog.categories[0],id:defaultCatalog.categories.length,title:'Extra'}
const catalog={revision:0,categories:[...defaultCatalog.categories,extra]}
const proof={type:'application/pdf',data:Buffer.from('%PDF-1.7\nBlank test\n%%EOF').toString('base64')}
const session=({token,key})=>({token,key})

async function fleet() {
  const storage=memoryAccounts()
  const accounts=makeAccounts({storage,adminEmail:admin.email,adminPassword:await ownerHash})
  let rides=[],version=0
  const dispatch=makeDispatch({accounts,
    read:async()=>structuredClone({catalog,rides,version,archives:[]}),
    write:async(next,expected)=>{
      if(version!==expected) return false
      rides=structuredClone(next)
      version++
      return true
    }})
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  async function send(body,status=200,endpoint=dispatch) {
    const result=await endpoint(new Request('https://example.invalid/api',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const raw=await result.text()
    assert.match(result.headers.get('cache-control'),/no-store/)
    assert.doesNotMatch(raw,/"(?:owner|password|driverHash|otherVehicles|cookieHash|passwordHash)":/)
    if(!/^(register|login)/.test(body.action)) assert.doesNotMatch(raw,/"(?:key|token)":/)
    const data=JSON.parse(raw)
    assert.ok([status].flat().includes(result.status),body.action+' '+result.status+' '+(data.error??''))
    return data
  }
  const user=session(await send({action:'registerDriver',cnic:'12345-1234567-1',...credentials,driver}))
  const {key}=await send({action:'loginAdmin',...admin},200,gateway)
  const office=(action,fields={},status)=>send({action,key,...fields},status,gateway)
  const request=(action,fields={},status)=>send({action,...user,...fields},status)
  const change=(action,fields={},status)=>request(action,{expectedPlate:driver.plate,...fields},status)
  const add=(vehicle=second,status)=>change('addVehicle',{driver:vehicle},status)
  const select=(plate=second.plate,expectedPlate=driver.plate,status)=>change('switchVehicle',{plate,expectedPlate},status)
  return {storage,send,office,request,change,add,select,user}
}

test('only the owner can manage the garage, with the same validation for default and custom categories',async()=>{
  const f=await fleet()
  const {name,...vehicle}=driver
  const current={...vehicle,active:true,documentStatus:'missing'}
  assert.deepEqual(await f.request('driverVehicles'),{driver,vehicles:[current]})
  const rider=session(await f.send({action:'registerRider',...credentials}))
  for(const action of ['driverVehicles','addVehicle','switchVehicle','removeVehicle']) {
    await f.change(action,{...rider,driver:second},401)
    await f.change(action,{key:'ds_'+secret()},401)
    await f.change(action,{token:secret()},401)
  }
  for(const part of [{car:' '},{plate:'--'},{vehicle:-1},{vehicle:extra.id+1},{plate:'ABC!'},{vehicle:'1'}]) {
    await f.add({...second,...part},400)
  }
  await f.change('removeVehicle',{plate:driver.plate},409)
  await f.select('UNKNOWN-111',driver.plate,409)
  await f.add({...second,plate:'lhr 101'},409)
  const custom={...second,vehicle:extra.id}
  const result=await f.add({...custom,verified:true,name:'Fake',owner:'Fake',documentStatus:'approved'})
  assert.deepEqual(result,{driver,vehicles:[current,{...custom,active:false,documentStatus:'missing'}]})
  const switched=await f.select()
  assert.deepEqual(switched.driver,{name,...custom})
  assert.equal(switched.vehicles[0].active,true)
  const login=await f.send({action:'loginDriver',...credentials})
  assert.deepEqual(login.driver,switched.driver)
  assert.equal(login.token,f.user.token)
  await f.change('updateDriver',{driver},409)
  await f.request('updateDriver',{driver},409)
  await f.change('removeVehicle',{plate:driver.plate},409)
  await f.change('updateDriver',{expectedPlate:second.plate,driver:{...switched.driver,name:'New name'}})
  assert.equal((await f.select(driver.plate,second.plate)).driver.name,'New name')
  const owner=(await f.office('adminAccounts')).accounts.find(a=>a.role==='driver')
  await f.office('setSuspension',{role:'driver',accountId:owner.id,suspended:true,reason:'Testing access'})
  await f.select(second.plate,driver.plate,403)
  await f.change('removeVehicle',{plate:second.plate},403)
  await f.add({...second,plate:'AAA-333'},403)
})

test('inactive plates are unique across registrations, concurrent adds, switches and profile edits',async()=>{
  const f=await fleet()
  const other={...driver,plate:'ISB-333'}
  const account={email:'b@example.test',password:secret(),driver:other}
  const auth=session(await f.send({action:'registerDriver',cnic:'12345-1234567-1',...account}))
  const attempts=await Promise.all([f.add(second,[200,409]),f.add({...second,plate:'khi 222'},[200,409])])
  assert.equal(attempts.filter(r=>r.vehicles).length,1)
  const reserved={...driver,plate:'ＫＨＩ-２２２'}
  const next={cnic:'12345-1234567-1',email:'c@example.test',password:secret(),driver:reserved}
  await f.send({action:'registerDriver',...next},409)
  await f.office('adminRegisterDriver',next,409)
  await f.send({action:'updateDriver',driver:reserved,...auth},409)
  await f.send({action:'addVehicle',expectedPlate:other.plate,driver:reserved,...auth},409)
  await f.send({action:'switchVehicle',expectedPlate:other.plate,plate:second.plate,...auth},409)
  await f.send({action:'removeVehicle',expectedPlate:other.plate,plate:second.plate,...auth},409)
  await f.change('updateDriver',{driver:reserved},409)
  const active=await f.request('driverVehicles')
  await f.change('removeVehicle',{plate:active.vehicles[1].plate})
  await f.office('adminRegisterDriver',next)
  assert.equal((await f.request('driverVehicles')).vehicles.length,1)
})

test('registration proofs follow their plate through switches, staff decisions, resubmission and removal',async()=>{
  const f=await fleet()
  const upload=(kind,expectedPlate,status)=>f.request('uploadDocument',{kind,files:[proof],expectedPlate},status)
  const approve=id=>f.office('reviewDocument',{id,decision:'approved'})
  for(const kind of ['cnic','licence']) {
    const {documents}=await upload(kind)
    await approve(documents.find(d=>d.kind===kind).id)
  }
  const {documents}=await upload('vehicle')
  const first=documents.find(d=>d.kind==='vehicle')
  await f.add()
  const {vehicles}=await f.select()
  assert.deepEqual(vehicles.map(v=>v.documentStatus),['missing','pending'])
  const status=await f.request('driverDocuments')
  assert.equal(status.verified,false)
  assert.equal(status.plate,second.plate)
  assert.deepEqual(status.documents.map(d=>d.kind),['cnic','licence'])
  await upload('vehicle',driver.plate,409)
  await upload('vehicle',undefined,409)
  const next=(await upload('vehicle',second.plate)).documents.find(d=>d.kind==='vehicle')
  const queue=(await f.office('adminDocuments')).documents.filter(d=>d.kind==='vehicle')
  assert.equal(queue.length,2)
  assert.equal(queue.find(d=>d.id===first.id).plate,driver.plate)
  assert.equal(queue.find(d=>d.id===next.id).car,second.car)
  assert.equal((await f.office('adminOverview')).pendingDocuments,2)
  await approve(first.id)
  await f.office('reviewDocument',{id:next.id,decision:'rejected',reason:'Send a clear image'})
  assert.equal((await f.request('driverDocuments')).verified,false)
  await f.select(driver.plate,second.plate)
  const verified=await f.request('driverDocuments')
  assert.equal(verified.verified,true)
  assert.ok(verified.documents.every(d=>d.id!==next.id))
  assert.equal((await f.request('driverVehicles')).vehicles[1].documentStatus,'rejected')
  await f.select()
  const fresh=(await upload('vehicle',second.plate)).documents.find(d=>d.kind==='vehicle')
  assert.equal(await f.storage.archive.load(next.id),undefined)
  await f.select(driver.plate,second.plate)
  await f.change('removeVehicle',{plate:second.plate})
  assert.equal(await f.storage.archive.load(fresh.id),undefined)
  await f.office('viewDocument',{id:fresh.id,index:0},404)
  assert.deepEqual(await f.office('viewDocument',{id:first.id,index:0}),proof)
  assert.equal((await f.request('driverDocuments')).verified,true)
})

test('matching follows the active category, trips lock changes and historical receipts keep the original vehicle',async()=>{
  const f=await fleet()
  const plan={pickup:{name:'Park',lat:31.77,lon:74.41},dropoff:{name:'Library',lat:31.80,lon:74.40},
    when:null,riders:1,vehicle:second.vehicle}
  const token=secret()
  const {ride:{id}}=await f.send({action:'create',plan,token})
  await f.add()
  assert.deepEqual((await f.request('list')).rides,[])
  await f.select()
  assert.deepEqual((await f.request('list')).rides.map(r=>r.id),[id])
  await f.request('accept',{id,expectedPlate:driver.plate},409)
  const {ride}=await f.request('accept',{id,expectedPlate:second.plate})
  assert.deepEqual(ride.driver,{name:driver.name,...second})
  assert.ok(!JSON.stringify(await f.send({action:'status',token})).includes(driver.plate))
  await f.select(driver.plate,second.plate,409)
  await f.request('arrive',{id})
  await f.change('addVehicle',{driver:{...driver,plate:'TY-888'},expectedPlate:second.plate},409)
  await f.request('start',{id})
  await f.change('removeVehicle',{plate:driver.plate,expectedPlate:second.plate},409)
  const {otp}=await f.send({action:'endOtp',id,token})
  const finished=await f.request('finish',{id,otp})
  await f.select(driver.plate,second.plate)
  await f.request('collect',{id,method:'cash'})
  assert.deepEqual((await f.request('driverHistory')).rides[0].driver,ride.driver)
  assert.equal((await f.request('driverFunds')).netCents,finished.ride.earnings.netCents)
})
