import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {maxDocumentBody} from '../shared/documents.mjs'

const secret=()=>randomBytes(32).toString('hex')
const admin={email:'review@example.test',password:secret()}
const adminPassword=passwordRecord(admin.password)
const email='driver@example.test'
const driver={name:'Anam',plate:'LHR-TEST',car:'Blue Alto',vehicle:0}
const plan={
  pickup:{name:'Park',lat:31.77,lon:74.41},dropoff:{name:'Library',lat:31.80,lon:74.40},
  when:null,riders:1,vehicle:0,
}
const now=Date.UTC(2026,11,18,12)
const empty={documents:[],verified:false}
// Tiny solid-colour fixtures and a blank one-page PDF, never identity data.
const png={type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQAAAABazTCJAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC'}
const jpeg={type:'image/jpeg',data:'/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='}
const encode=(type,bytes)=>({type,data:Buffer.from(bytes).toString('base64')})
function blankPdf() {
  let text='%PDF-1.4\n'
  const objects=[
    '/Type /Catalog /Pages 2 0 R',
    '/Type /Pages /Kids [3 0 R] /Count 1',
    '/Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources <<>>',
  ]
  const offsets=objects.map((body,i)=>{
    const offset=text.length
    text+=(i+1)+' 0 obj\n<< '+body+' >>\nendobj\n'
    return String(offset).padStart(10,'0')+' 00000 n \n'
  })
  const start=text.length
  text+='xref\n0 4\n0000000000 65535 f \n'+offsets.join('')
  return encode('application/pdf',text+'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n')
}
const pdf=blankPdf()
const bytes=file=>Buffer.from(file.data,'base64')
const metadata=files=>files.map(file=>({type:file.type,size:bytes(file).length}))
const credentials=({token,key})=>({token,key})

async function fixture(remember=false) {
  const memory=memoryAccounts()
  let cookie='',beforeWrite,afterWrite,version=0,rides=[]
  const saved=[],removed=[]
  const archive={
    ...memory.archive,
    async save(id,data) {saved.push(id);await memory.archive.save(id,data)},
    async remove(id) {removed.push(id);await memory.archive.remove(id)},
  }
  const storage={
    ...memory,archive,
    async write(data,version) {
      if (beforeWrite) {
        const compete=beforeWrite
        beforeWrite=undefined
        await compete()
      }
      const committed=await memory.write(data,version)
      if (afterWrite) {
        const interrupt=afterWrite
        afterWrite=undefined
        interrupt()
      }
      return committed
    },
  }
  const dispatch=makeDispatch({
    now:()=>now,
    accounts:makeAccounts({storage,adminEmail:admin.email,adminPassword:await adminPassword,now:()=>now}),
    read:async()=>structuredClone({rides,version,archives:[]}),
    write:async(next,expected)=>{
      if (expected!==version) return false
      rides=structuredClone(next)
      version++
      return true
    },
  })
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  async function send(body,expected=200,post=dispatch,sessionCookie=cookie) {
    const response=await post(new Request('https://roam.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json',cookie:post===gateway?'':sessionCookie},
      body:JSON.stringify(body),
    }))
    for (const value of response.headers.getSetCookie()) cookie=value.split(';')[0]
    const raw=await response.text()
    assert.match(response.headers.get('cache-control'),/no-store/)
    assert.doesNotMatch(raw,/"(?:passwordHash|owner|profile|cookieHash|sessions|archive|ciphertext|path|iv|authTag)"\s*:/)
    if (!/^(login|register)/.test(body.action)) assert.doesNotMatch(raw,/"(?:token|key)"\s*:/)
    if (body.action!=='viewDocument' || !response.ok) {
      assert.doesNotMatch(raw,/"data"\s*:/)
      for (const sample of [png,jpeg,pdf]) assert.ok(!raw.includes(sample.data),'file leaked through '+body.action)
    }
    for (const user of (await memory.read()).data.users) {
      for (const doc of Object.values(user.documents??{})) assert.ok(!raw.includes(doc.key),'document key leaked')
    }
    const result=JSON.parse(raw)
    assert.equal(response.status,expected,body.action+' '+(result.error??''))
    if (!response.ok) assert.deepEqual(Object.keys(result),['error'])
    return result
  }
  const {key}=await send({action:'loginAdmin',...admin},200,gateway)
  const auth=credentials(await send({action:'registerDriver',cnic:'12345-1234567-1',driver,email,password:secret(),remember}))
  const office=(fields,expected)=>send({key,...fields},expected,gateway)
  const [{id:driverId}]=(await office({action:'adminAccounts'})).accounts
  const documents=()=>send({action:'driverDocuments',...auth})
  const queue=async()=>(await office({action:'adminDocuments'})).documents
  const upload=(kind,files=[pdf],expected)=>send({action:'uploadDocument',...auth,kind,files},expected)
  const view=(id,index=0,expected)=>office({action:'viewDocument',id,index},expected)
  const review=(id,decision='approved',reason,expected)=>office({action:'reviewDocument',id,decision,reason},expected)
  const update=fields=>send({action:'updateDriver',...auth,driver:{...driver,...fields}})
  const suspend=suspended=>office({action:'setSuspension',role:'driver',accountId:driverId,suspended,reason:'Test suspension'})
  return {send,auth,office,key,driverId,documents,queue,upload,view,review,update,suspend,
    memory,saved,removed,interrupt:fn=>{beforeWrite=fn},after:fn=>{afterWrite=fn}}
}

test('a driver sees only their own metadata, uploads require a valid session, and only an admin can inspect or decide',async()=>{
  const f=await fixture(true)
  const rider=credentials(await f.send({action:'registerRider',email,password:secret()}))
  const other=credentials(await f.send({action:'registerDriver',cnic:'12345-1234567-1',driver:{...driver,plate:'TEST-B'},email:'other@example.test',password:secret()}))
  assert.deepEqual(await f.documents(),empty)
  assert.deepEqual(await f.queue(),[])
  for (const action of ['uploadDocument','driverDocuments']) {
    const request={action,...f.auth,kind:'cnic',files:[png]}
    await f.send(request,401,undefined,'')
    for (const invalid of [rider,{key:f.key},{token:other.token},{key:other.key},{key:undefined}]) {
      await f.send({...request,...invalid},401)
    }
  }
  const {documents:[{id}]}=await f.upload('cnic',[png])
  assert.deepEqual(await f.send({action:'driverDocuments',...other,id}),empty)
  for (const action of ['adminDocuments','viewDocument','reviewDocument']) {
    const request={action,id,index:0,decision:'approved'}
    for (const auth of [{key:undefined},rider,f.auth,other]) {
      await f.send({...request,...auth},401)
      await f.office({...request,...auth},401)
    }
  }
  await f.suspend(true)
  await f.upload('licence',[pdf],403)
  assert.equal(f.saved.length,1)
  assert.equal((await f.documents()).documents[0].status,'pending')
  await f.suspend(false)
  await f.upload('licence')
  await f.office({action:'logoutAdmin'})
  await f.view(id,0,401)
  await f.review(id,'approved',undefined,401)
  await f.send({action:'logoutDriver',...f.auth})
  await f.upload('vehicle',[pdf],401)
})

test('invalid formats, mixed or oversized pages and large non-upload payloads never stage a document',async()=>{
  const f=await fixture()
  const oversized=bytes(png)
  oversized.writeUInt32BE(16001,16)
  const large=encode(png.type,Buffer.concat([bytes(png).subarray(0,24),Buffer.alloc(1_310_720),bytes(png).subarray(24)]))
  for (const files of [
    [],null,[null],[{}],[{type:png.type,data:1}],[{...jpeg,data:jpeg.data+'\n'}],
    [png,jpeg,png],[pdf,png],[jpeg,pdf],[pdf,pdf],[{...png,type:'image/svg+xml'}],
    [{...png,type:jpeg.type}],[{...jpeg,type:png.type}],[encode(png.type,oversized)],
    [encode(jpeg.type,bytes(jpeg).subarray(0,-2))],[encode(pdf.type,'<html>preview</html>')],
    [encode(pdf.type,'%PDF-1.7\nNo end marker')],[large,large],
  ]) await f.upload('cnic',files,400)
  for (const kind of ['license','photo','constructor',null]) await f.upload(kind,[png],400)
  await f.upload('vehicle',[{type:png.type,data:'a'.repeat(maxDocumentBody)}],413)
  await f.send({action:'driverDocuments',...f.auth,extra:'x'.repeat(6100)},413)
  assert.deepEqual(await f.documents(),empty)
  assert.deepEqual(f.saved,[])
})

test('two encrypted image sides preview independently, pending uploads leave ride acceptance and rider data intact',async()=>{
  const f=await fixture()
  const files=[png,jpeg]
  const state=await f.upload('cnic',files)
  const [document]=state.documents
  const {id}=document
  assert.match(id,/^[a-f0-9]{32}$/)
  assert.deepEqual(document,{id,kind:'cnic',status:'pending',files:metadata(files),createdAt:now})
  assert.deepEqual(await f.documents(),state)
  assert.equal(state.verified,false)
  const {vehicle,...details}=driver
  assert.deepEqual(await f.queue(),[{...document,driverId:f.driverId,...details,email}])
  const sealed=await f.memory.archive.load(id)
  const account=(await f.memory.read()).data.users[0]
  assert.equal(Buffer.from(account.documents.cnic.key,'base64').length,32)
  for (const file of files) {
    assert.ok(!sealed.includes(bytes(file)))
    assert.ok(!JSON.stringify(account).includes(file.data))
  }
  assert.deepEqual(await f.view(id,0),png)
  assert.deepEqual(await f.view(id,1),jpeg)
  for (const index of [-1,2,'0',null,0.5]) await f.view(id,index,400)
  await f.view('invalid',0,400)
  await f.view(secret().slice(0,32),0,404)
  const corrupted=Buffer.from(sealed)
  corrupted[corrupted.length-1]^=1
  await f.memory.archive.save(id,corrupted)
  await f.view(id,0,503)
  await f.memory.archive.save(id,sealed)
  const token=secret()
  const {ride}=await f.send({action:'create',plan,token})
  const accepted=await f.send({action:'accept',id:ride.id,...f.auth})
  assert.equal(accepted.ride.status,'accepted')
  const overview=await f.office({action:'adminOverview'})
  assert.equal(overview.pendingDocuments,1)
  const customer=await f.send({action:'status',token})
  for (const record of [accepted,customer,overview,await f.office({action:'adminAccounts'})]) {
    assert.ok(!JSON.stringify(record).includes(id))
    assert.equal(record.documents,undefined)
  }
})

test('rejection, PDF replacement and approval of every kind keep verification tied to the registered vehicle',async()=>{
  const f=await fixture()
  const {documents:[old]}=await f.upload('cnic',[png])
  await f.upload('cnic',[jpeg],409)
  await f.review(old.id,'pending',undefined,400)
  for (const reason of [undefined,'  no  ','x'.repeat(201),'Line\nbreak',123]) {
    await f.review(old.id,'rejected',reason,400)
  }
  const explanation='Please upload a clear copy.'
  assert.deepEqual(await f.review(old.id,'rejected','  '+explanation+'  '),{ok:true})
  await f.review(old.id,'approved',undefined,409)
  assert.deepEqual((await f.documents()).documents[0],{...old,status:'rejected',reason:explanation,reviewedAt:now})
  const {documents:[replacement]}=await f.upload('cnic')
  assert.notEqual(replacement.id,old.id)
  assert.equal(replacement.reason,undefined)
  assert.equal(replacement.status,'pending')
  assert.deepEqual(await f.view(replacement.id),pdf)
  await f.view(replacement.id,1,400)
  await f.view(old.id,0,404)
  await f.review(old.id,'approved',undefined,404)
  assert.equal(await f.memory.archive.load(old.id),undefined)
  await f.upload('licence',[jpeg])
  await f.upload('vehicle',[png,jpeg])
  const queue=await f.queue()
  assert.equal(queue.length,3)
  assert.equal((await f.office({action:'adminOverview'})).pendingDocuments,3)
  for (const doc of queue) {
    assert.equal((await f.documents()).verified,false)
    assert.deepEqual(await f.review(doc.id),{ok:true})
    await f.upload(doc.kind,[pdf],409)
  }
  assert.equal((await f.documents()).verified,true)
  assert.equal((await f.office({action:'adminOverview'})).pendingDocuments,undefined)
  await f.update({name:'Anam Khan',plate:'lhr test'})
  assert.equal((await f.documents()).verified,true)
  const vehicle=queue.find(d=>d.kind==='vehicle')
  await f.update({plate:'LHR-NEW'})
  const after=await f.documents()
  assert.equal(after.verified,false)
  assert.deepEqual(after.documents.map(d=>d.kind).sort(),['cnic','licence'])
  assert.ok(after.documents.every(d=>d.status==='approved'))
  assert.equal(await f.memory.archive.load(vehicle.id),undefined)
  await f.view(vehicle.id,0,404)
  await f.upload('vehicle')
  await f.update({plate:'LHR-NEW',car:'Silver Corolla'})
  assert.equal((await f.queue()).length,2)
})

test('conditional writes recheck authorization, the current vehicle and competing decisions, removing only unused files',async()=>{
  const f=await fixture()
  f.interrupt(()=>f.suspend(true))
  await f.upload('cnic',[pdf],403)
  await f.suspend(false)
  f.interrupt(()=>f.update({plate:'NEW-PLATE'}))
  await f.upload('vehicle',[pdf],409)
  assert.deepEqual(f.saved,f.removed)
  assert.deepEqual(await f.documents(),empty)
  f.interrupt(()=>f.upload('cnic',[jpeg]))
  await f.upload('cnic',[png],409)
  const [winner]=await f.queue()
  assert.deepEqual(await f.view(winner.id),jpeg)
  assert.deepEqual(f.saved.filter(id=>id!==winner.id),f.removed)
  for (const id of f.removed) assert.equal(await f.memory.archive.load(id),undefined)
  f.interrupt(()=>f.review(winner.id,'rejected','Blurry scan'))
  await f.review(winner.id,'approved',undefined,409)
  assert.equal((await f.documents()).documents[0].status,'rejected')
  // A failed response after a successful write must preserve the new original.
  f.after(()=>{throw new Error('Lost acknowledgement')})
  await f.upload('cnic',[pdf],503)
  const [current]=await f.queue()
  assert.notEqual(current.id,winner.id)
  assert.deepEqual(await f.view(current.id),pdf)
  await f.upload('cnic',[pdf],409)
})
