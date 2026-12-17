import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from './dispatch-fixture.mjs'

const secret=()=>randomBytes(32).toString('hex')
const hash=value=>createHash('sha256').update(value).digest('hex')
const request=body=>new Request('https://roam.example.test/api',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
})
const publish={action:'publishBulletin',id:null,message:'Rain may delay pickups in Lahore.',audience:'rider',minutes:15}

function setup() {
  const key=secret(),driver=secret()
  let version=0,office,time=Date.now(),intervene
  const dispatch=makeDispatch({
    officeHash:hash(key),keyHash:hash(driver),now:()=>time,
    read:async()=>({rides:[],archives:[],office:structuredClone(office),version}),
    write:async(rides,expected,snapshot)=>{
      if (intervene) {
        const task=intervene
        intervene=undefined
        await task()
      }
      if (expected!==version) return false
      version++
      office=structuredClone(snapshot.office)
      return true
    },
  })
  const gateway=adminGateway(async (url,init)=>dispatch(new Request(url,init)))
  async function post(send,body,expected=200) {
    const response=await send(request(body))
    const data=await response.json()
    assert.equal(response.status,expected,data.error)
    assert.match(response.headers.get('cache-control'),/no-store/)
    return data
  }
  const admin=(body,status)=>post(gateway,{key,...body},status)
  const get=async audience=>post(dispatch,{action:'bulletin',audience})
  return {admin,get,driver,advance:ms=>{time+=ms},version:()=>version,interrupt:task=>{intervene=task}}
}

test('admin broadcasts are public plain text scoped to a display audience and expire at the server deadline',async()=>{
  const f=setup()
  assert.equal((await f.get('rider')).bulletin,null)
  await f.admin({...publish,key:f.driver},403)
  await f.admin({...publish,key:''},401)
  assert.equal(f.version(),0)
  const {bulletin}=await f.admin({...publish,extra:'hidden',token:secret(),expiresAt:1})
  assert.deepEqual(Object.keys(bulletin).sort(),['audience','createdAt','expiresAt','id','message'])
  assert.equal(bulletin.expiresAt-bulletin.createdAt,15*60_000)
  assert.equal(bulletin.message,publish.message)
  assert.equal((await f.get('driver')).bulletin,null)
  assert.deepEqual((await f.get('rider')).bulletin,bulletin)
  assert.deepEqual((await f.admin({action:'adminOverview'})).bulletin,bulletin)
  f.advance(15*60_000-1)
  assert.equal((await f.get('rider')).bulletin.id,bulletin.id)
  f.advance(1)
  assert.equal((await f.get('rider')).bulletin,null)
  assert.equal((await f.admin({action:'adminOverview'})).bulletin,undefined)
  assert.equal(f.version(),1)
  const all=await f.admin({...publish,audience:'all',message:'شہر میں بارش ہے۔',minutes:1440})
  assert.deepEqual((await f.get('driver')).bulletin,all.bulletin)
  assert.deepEqual((await f.get('rider')).bulletin,all.bulletin)
  assert.equal((await f.get('other')).bulletin,null)
})

test('a stale replacement or clear cannot displace another admin’s broadcast, including on conditional retries',async()=>{
  const f=setup()
  const {bulletin:{id}}=await f.admin(publish)
  const clear={action:'clearBulletin',id}
  await f.admin({...clear,key:f.driver},403)
  await f.admin(publish,409)
  f.interrupt(()=>f.admin({...publish,id,audience:'driver',minutes:60,message:'Heavy traffic near the airport.'}))
  await f.admin(clear,409)
  assert.equal(f.version(),2)
  const notice=(await f.get('driver')).bulletin
  assert.notEqual(notice.id,id)
  assert.equal((await f.get('rider')).bulletin,null)
  await f.admin({...publish,id},409)
  assert.deepEqual(await f.admin({...clear,id:notice.id}),{ok:true,bulletin:null})
  assert.equal((await f.get('driver')).bulletin,null)
  await f.admin(clear,409)
  assert.equal(f.version(),3)
})

test('admins cannot publish invalid durations, unknown audiences, markup, codes or contact details',async()=>{
  const f=setup()
  for (const invalid of [{minutes:'15'},{minutes:-1},{minutes:123456},{audience:'staff'},{message:''},
    {message:'x'.repeat(241)},{message:'<b>Warning</b>'},{message:'Click https://example.test'},
    {message:'OTP ۱۲۳۴۵۶'},{message:'Call 0300 1234567'},{message:'Help at sample@example.org'}]) {
    await f.admin({...publish,...invalid},400)
  }
  assert.equal(f.version(),0)
})
