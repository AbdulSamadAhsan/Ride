import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash,randomBytes } from 'node:crypto'
import { makeDispatch } from './dispatch-fixture.mjs'
import { awayFromRoad, driverFix, freshFix, sharingLead } from '../shared/arrival.mjs'

const secret=()=>randomBytes(32).toString('hex')
const sample={lat:33.715833,lon:73.067123,accuracy:9.2}
const live={...sample,live:true,version:0}
const plan={pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},riders:1,vehicle:0,when:null}

async function fixture(delay=0) {
  let time=Date.now(),rides=[],version=0
  const key=secret(),user=secret(),profile=secret()
  const post=makeDispatch({
    keyHash:createHash('sha256').update(key).digest('hex'),now:()=>time,
    read:async()=>({rides:structuredClone(rides),version}),
    write:async(next,expected)=>{
      if (version!==expected) return false
      rides=structuredClone(next)
      version++
      return true
    },
  })
  async function send(body,expected=200) {
    const res=await post(new Request('https://example.org/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const result=await res.json()
    assert.equal(res.status,expected,body.action+' '+(result.error??''))
    return result
  }
  const {ride:{id}}=await send({action:'create',token:user,historyToken:profile,plan:{...plan,when:delay?time+delay:null}})
  function driver(name) {
    const token=secret()
    return (action,options={},status)=>send({action,id,key,token,vehicle:0,driver:{name,car:'Silver sedan',plate:name+'12',vehicle:0},...options},status)
  }
  const rider=(action,options={},status)=>send({action,id,token:user,...options},status)
  const status=async()=>(await rider('status')).ride
  const history=()=>send({action:'riderHistory',token:profile})
  return {driver,rider,send,status,history,advance:ms=>{time+=ms},now:()=>time,stored:()=>rides[0]}
}

test('only opt-in location goes to this booking’s rider, separate from ETA, link, driver and history',async()=>{
  const f=await fixture()
  const a=f.driver('A'),b=f.driver('B')
  await a('location',live,403)
  await a('accept')
  await b('location',live,403)
  await a('location',sample)
  assert.equal(f.stored().driverPosition,undefined)
  const {tripShare:{code}}=await f.rider('shareTrip',{op:'start',version:0})
  await a('location',{...live,heading:42,at:0,extra:'omit'})
  const position={lat:33.7158,lon:73.0671,accuracy:12,at:f.now()}
  assert.deepEqual((await f.status()).driverPosition,position)
  assert.deepEqual(f.stored().driverPosition,position)
  const list=await a('list')
  assert.equal(list.ride.sharingLocation,true)
  for (const data of [list,await b('list'),await f.send({action:'followTrip',token:code}),await f.history()])
    assert.doesNotMatch(JSON.stringify(data),/driverPosition|33\.7158|73\.0671/)
  await a('location',live,429)
  await a('location',{live:true,version:0,stop:true})
  assert.equal(f.stored().driverPosition,undefined)
  assert.ok((await f.status()).arrival)
  await a('location',live,409)
  await a('location',{...live,version:1})
  assert.ok((await f.status()).driverPosition)
  await a('cancelDriver')
  assert.equal(f.stored().driverPosition,undefined)
  await b('accept')
  assert.equal((await f.status()).driverPosition,undefined)
  await a('location',{...live,version:1},403)
  await b('location',live)
  await f.rider('cancel')
  assert.equal(f.stored().driverPosition,undefined)
})

test('only fresh fixes appear, even while riding, and completion permanently drops the last position',async()=>{
  const f=await fixture()
  const driver=f.driver('C')
  await driver('accept')
  for (const invalid of [{lat:0,lon:0},{lat:91},{accuracy:0},{accuracy:251},{minutes:2}])
    await driver('location',{...live,...invalid},400)
  await driver('location',live)
  await driver('arrive')
  assert.ok((await f.status()).driverPosition)
  await driver('start')
  assert.ok((await f.status()).driverPosition)
  f.advance(59_999)
  assert.ok((await f.status()).driverPosition)
  f.advance(1)
  assert.equal((await f.status()).driverPosition,undefined)
  await driver('location',live)
  assert.ok((await f.status()).driverPosition)
  const {otp}=await f.rider('endOtp')
  await driver('finish',{otp})
  await driver('location',live,409)
  assert.equal(f.stored().driverPosition,undefined)
  for (const result of [await f.history(),await driver('driverHistory')]) {
    assert.equal(result.rides.length,1)
    assert.doesNotMatch(JSON.stringify(result),/driverPosition|33\.7158|73\.0671/)
  }
})

test('scheduled pickup location cannot start early',async()=>{
  const f=await fixture(sharingLead+1)
  const driver=f.driver('D')
  await driver('accept')
  await driver('location',live,409)
  f.advance(1)
  await driver('location',live)
  assert.ok((await f.status()).driverPosition)
})

test('route check uses road segments, GPS uncertainty and only valid positions',()=>{
  const point=driverFix(sample,12345)
  assert.equal(freshFix(point,12344),false)
  assert.equal(freshFix(point,12345),true)
  assert.equal(freshFix(point,72345),false)
  const road=[[73.05,33.7158],[73.09,33.7158],[73.09,33.73]]
  assert.equal(awayFromRoad(point,road),false)
  assert.equal(awayFromRoad({...point,lat:33.721},road),true)
  assert.equal(awayFromRoad({...point,lat:33.721,accuracy:150},road),false)
  assert.equal(awayFromRoad({...point,lat:33.721,lon:73.09},road),false)
  assert.equal(awayFromRoad(point,undefined),false)
  assert.equal(awayFromRoad(point,[]),false)
  assert.equal(awayFromRoad(point,[[0,0],[NaN,0]]),false)
  assert.equal(awayFromRoad(undefined,road),false)
})
