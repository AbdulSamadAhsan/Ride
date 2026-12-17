import assert from 'node:assert/strict'
import test from 'node:test'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminGateway} from '../admin/api/admin.mjs'
import {adminOverview} from '../shared/admin.mjs'
import {maxDocumentBody} from '../shared/documents.mjs'

const now=Date.UTC(2026,11,20)
const id=n=>randomBytes(n).toString('hex')
const driver={token:id(32),key:'ds_'+id(32)},other={token:id(32),key:'ds_'+id(32)},bus={token:id(32),key:'ds_'+id(32)}
const admin={key:'as_'+id(32)}
const owner=id(32),busOwner=id(32),otherOwner=id(32)
const identities=[
  [driver,{owner,driver:{name:'Ali',plate:'TEST-1'}}],
  [other,{owner:otherOwner,driver:{name:'Sara',plate:'TEST-2'}}],
  [bus,{owner:busOwner,driver:{name:'Asif',busOnly:true}}],
]
const ride={id:id(12),status:'riding',driverHash:owner,driver:{name:'Ali',plate:'TEST-3'},acceptedAt:now-1000,
  createdAt:now-2000,expiresAt:now+50000}
const past={...ride,id:id(12),status:'completed',acceptedAt:now-300000,createdAt:now-400000}
const trip={id:id(12),name:'Bus test',plate:'BUS-24',driverHash:busOwner,departsAt:now-1000,status:'boarding'}
// Synthetic two-pixel test files, with no personal data.
const png={type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQAAAABazTCJAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC'}
const jpeg={type:'image/jpeg',data:'/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='}
const report=(fields={})=>({action:'reportIncident',id:id(16),occurredAt:now-300,location:'Test road',
  description:'Minor damage to the side mirror.',files:[png,jpeg],...fields})

function fixture() {
  const state={version:0,archives:[{ids:[past.id]}],rides:[ride],office:{busTrips:[trip],payments:[],cases:[]}}
  const files=new Map(),saved=[],removed=[]
  const options={conflicts:0}
  const request=makeDispatch({now:()=>now,accounts:{
    async authorize(role,body){
      if(role==='admin') {
        if(body.key===admin.key)return {}
        if(body.key==='staff')return {staffRole:'verification'}
      }
      if(role==='driver')return identities.find(([d])=>d.key===body.key&&d.token===body.token)?.[1]
    },
  },incidentArchive:{
    async save(id,bytes){saved.push(id);files.set(id,bytes)},
    async load(id){return files.get(id)},
    async remove(id){removed.push(id);files.delete(id)},
  },async read(mutating,{action,id}) {
    if(action==='driverHistory')return structuredClone({...state,rides:[past,...state.rides]})
    if(action==='incidentTrip'&&id===past.id) {
      assert.equal(mutating,false)
      return {rides:[structuredClone(past)]}
    }
    return structuredClone(state)
  },async write(rides,version,snapshot) {
    assert.deepEqual(rides,state.rides)
    if(options.conflicts-->0 || version!==state.version)return false
    state.office=structuredClone(snapshot.office)
    state.version++
    if(options.lost)throw new Error('Lost response')
    return true
  }})
  const gateway=adminGateway((url,init)=>request(new Request(url,init)))
  async function send(fields,expected=200,post=request) {
    const result=await post(new Request('https://isolated.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(fields),
    }))
    assert.match(result.headers.get('cache-control'),/no-store/)
    const raw=await result.text()
    const data=JSON.parse(raw)
    assert.equal(result.status,expected,fields.action+' '+(data.error??''))
    assert.doesNotMatch(raw,/"(?:owner|driverHash|evidence|fingerprint|key|token|sessionHash|files)"\s*:/)
    if(fields.action!=='viewIncidentPhoto'||!result.ok)assert.doesNotMatch(raw,/"data"\s*:/)
    if(!result.ok)assert.deepEqual(Object.keys(data),['error'])
    return data
  }
  const office=(fields,expected)=>send({...admin,...fields},expected,gateway)
  const driverView=credentials=>send({...credentials,action:'driverIncidents'})
  return {send,office,driverView,files,saved,removed,state,options}
}

test('accident photos remain private, encrypted and separately viewable only through owner review',async()=>{
  const f=fixture()
  const body=report({trip:{kind:'ride',id:ride.id},driverHash:otherOwner,driver:{name:'Wrong'},plate:'Wrong',status:'resolved'})
  const {id}=body
  await f.send(body,401)
  await f.send({...body,...driver,key:other.key},401)
  await f.send({...body,...admin},400,adminGateway(()=>assert.fail()))
  await f.send({...body,...other},409)
  const {report:item}=await f.send({...driver,...body})
  assert.equal(item.photoCount,2)
  assert.equal(item.status,'pending')
  assert.equal(item.plate,ride.driver.plate)
  assert.deepEqual((await f.driverView(other)).reports,[])
  assert.deepEqual((await f.driverView(driver)).reports,[item])
  const [doc]=f.state.office.incidents
  assert.equal(doc.driverHash,owner)
  assert.equal(doc.driver,'Ali')
  assert.equal(f.files.size,1)
  const cipher=f.files.get(doc.evidence.id)
  for(const file of body.files)assert.equal(cipher.includes(Buffer.from(file.data,'base64')),false)
  assert.ok(!JSON.stringify(f.state).includes(png.data))
  const overview=JSON.stringify(adminOverview(f.state,now))
  for(const value of [owner,doc.evidence.key,doc.evidence.id,body.location,body.description])assert.ok(!overview.includes(value))
  const {reports:[adminReport]}=await f.office({action:'adminIncidents'})
  assert.equal(adminReport.driver,'Ali')
  assert.equal(adminReport.photoCount,2)
  const view={action:'viewIncidentPhoto',id,index:0}
  const review={action:'reviewIncident',id,decision:'resolved',note:'Fleet inspection scheduled.'}
  for(const fields of [{action:'adminIncidents'},view,review]) {
    await f.send({...driver,...fields},401)
    await f.send({...fields,key:'staff'},403)
  }
  await f.office({...view,index:2},404)
  assert.deepEqual(await f.office(view),png)
  assert.deepEqual(await f.office({...view,index:1}),jpeg)
  cipher[cipher.length-1]^=1
  await f.send({...admin,...view},503)
  await f.office({...review,note:'  '},400)
  const {report:reviewed}=await f.office(review)
  assert.equal(reviewed.status,'resolved')
  assert.equal((await f.driverView(driver)).reports[0].note,review.note)
  assert.equal(f.state.office.audit[0].action,'reviewIncident')
  assert.ok(!JSON.stringify(f.state.office.audit).includes(review.note))
  await f.office(review,409)
})

test('drivers may report standalone, active bus and archived ride accidents without changing trips or fares',async()=>{
  const f=fixture()
  assert.deepEqual((await f.driverView(driver)).trips.map(t=>t.id),[ride.id,past.id])
  assert.deepEqual((await f.driverView(bus)).trips.map(t=>t.id),[trip.id])
  assert.deepEqual((await f.driverView(other)).trips,[])
  const fields=report({trip:{kind:'bus',id:trip.id}})
  await f.send({...fields,...driver},409)
  const {report:item}=await f.send({...fields,...bus})
  assert.equal(item.plate,trip.plate)
  const archived=report({trip:{kind:'ride',id:past.id},files:[]})
  await f.send({...archived,...other},409)
  assert.equal((await f.send({...archived,...driver})).report.trip.id,past.id)
  assert.equal((await f.send({...report({files:[]}),...driver})).report.photoCount,0)
  assert.deepEqual(f.state.rides,[ride])
  assert.deepEqual(f.state.office.busTrips,[trip])
  assert.deepEqual(f.state.office.payments,[])
  assert.equal(f.saved.length,1)
})

test('invalid accident evidence and metadata are rejected before storage',async()=>{
  const f=fixture()
  for(const fields of [{files:[png,jpeg,png]},{files:[{...png,type:'application/pdf'}]},{files:[{...jpeg,type:'image/png'}]},
    {files:[{...png,data:png.data+'?'}]},{files:{}},{files:null},{occurredAt:now+60000},{occurredAt:NaN},
    {location:'   '},{description:'no'},{description:'a'.repeat(601)},{id:'../unsafe'},{trip:{kind:'bus',id:'x'}}])
    await f.send({...driver,...report(fields)},400)
  await f.send({...driver,...report({files:[{type:'image/png',data:'X'.repeat(maxDocumentBody)}]})},413)
  assert.deepEqual(f.saved,[])
  assert.equal(f.state.office.incidents,undefined)
})

test('upload retries avoid duplicate reports and preserve encrypted files on ambiguous commits',async()=>{
  const f=fixture()
  f.options.conflicts=2
  const upload={...driver,...report()}
  const pair=await Promise.all([f.send(upload),f.send(upload)])
  assert.deepEqual(pair[0],pair[1])
  assert.equal(f.state.office.incidents.length,1)
  assert.equal(f.saved.length,2)
  assert.equal(f.removed.length,1)
  assert.equal(f.files.size,1)
  await f.send({...upload,location:'Another area'},409)
  await f.send({...upload,...other},409)
  f.options.conflicts=6
  await f.send({...driver,...report()},409)
  assert.equal(f.files.size,1)
  const lost={...driver,...report()}
  f.options.lost=true
  await f.send(lost,503)
  assert.equal(f.files.size,2)
  f.options.lost=false
  await f.send(lost)
  assert.equal(f.files.size,2)
  assert.deepEqual(await f.office({action:'viewIncidentPhoto',id:lost.id,index:1}),jpeg)
})
