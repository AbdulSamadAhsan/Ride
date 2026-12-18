import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,createHash} from 'node:crypto'
import {makeDispatch} from './dispatch-fixture.mjs'
import {appendProgress,describeProgress,nextProgress,progressKey,readProgress,storeProgress,syncProgress} from '../src/trip-sync.mjs'

const token=()=>randomBytes(32).toString('hex')
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  stops:[{name:'I-9 Markaz',lat:33.6584,lon:73.0607},{name:'NUST Gate 1',lat:33.647923,lon:72.992486}],
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},when:null,vehicle:0,riders:1,
}
const ride={id:'a'.repeat(24),status:'accepted',plan,riderName:'Passenger',guest:{phone:'private'}}
const steps=['arrive','start',1,2]
const full=steps.reduce((queue,step)=>appendProgress(ride,queue,step),undefined)
const valid=()=>true

test('offline progress is account-scoped, whitelisted and survives a reload without retaining rider or credential data',t=>{
  const driver=token(),other=token()
  const data=new Map()
  const original=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    setItem:(k,v)=>data.set(k,v),getItem:k=>data.get(k),removeItem:k=>data.delete(k),
  }})
  t.after(()=>{if(original)Object.defineProperty(globalThis,'localStorage',original);else delete globalThis.localStorage})
  assert.equal(storeProgress(driver,full),true)
  assert.equal(readProgress(other),undefined)
  assert.deepEqual(readProgress(driver),{id:ride.id,matchRound:0,routeVersion:0,steps})
  assert.equal(describeProgress(full),'Arrival · Ride start · Stop 1 · Stop 2')
  assert.equal(nextProgress(ride,full),undefined)
  assert.ok(!progressKey(driver).includes(driver))
  for(const action of ['finish','reportNoShow','collect','accept','cancelDriver','1234','123456',0,null]) {
    assert.equal(appendProgress(ride,undefined,action),undefined)
    data.set(progressKey(driver),JSON.stringify({...full,steps:[action]}))
    assert.equal(readProgress(driver),undefined)
  }
  storeProgress(driver)
  assert.equal(data.size,0)
})

test('offline start cannot bypass a PIN, a metered wait, hourly rental, timed round trip, carpool or pending route review',()=>{
  for(const change of [{pinRequired:true},{category:{waitPerMinuteCents:100}},{service:{type:'rental'}},{service:{type:'roundTrip'}},{pool:{}},{routeChange:{}}]) {
    const pickup={...ride,...change,status:'arrived'}
    assert.equal(nextProgress(pickup),undefined)
    assert.equal(appendProgress(pickup,undefined,'start'),undefined)
  }
  const path={...ride,status:'riding'}
  assert.equal(appendProgress(path,undefined,2),undefined)
  assert.equal(nextProgress(path),1)
})

test('changed or reassigned trips stop replay and failed connections keep the pending updates',async()=>{
  const unexpected=()=>assert.fail('no updates expected')
  for(const state of [undefined,{...ride,id:'b'.repeat(24)},{...ride,matchRound:1},{...ride,routeVersion:1},
    {...ride,status:'cancelled'},{...ride,status:'arrived',pinRequired:true},{...ride,routeChange:{}},{...ride,pool:{}}]) {
    assert.equal((await syncProgress(state,full,unexpected,valid)).conflict,true)
  }
  assert.equal((await syncProgress(ride,full,unexpected,()=>false)).interrupted,true)
  for(const status of [0,401,503])await assert.rejects(syncProgress(ride,full,async()=>{throw {status}},valid),{status})
  assert.equal((await syncProgress(ride,full,async()=>{throw {status:409}},valid)).conflict,true)
})

test('real dispatch syncs milestones once, survives a lost response and refuses stale versions or PIN bypass',async()=>{
  let rides=[]
  const driver={token:token(),key:token()},rider=token()
  const post=makeDispatch({keyHash:createHash('sha256').update(driver.key).digest('hex'),
    read:async()=>({rides:structuredClone(rides)}),write:async next=>{rides=structuredClone(next);return true}})
  async function send(fields,status=200){
    const result=await post(new Request('https://roam.invalid/api/dispatch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...driver,...fields})}))
    const data=await result.json()
    assert.equal(result.status,status,fields.action+' '+data.error)
    return data
  }
  const {ride:{id}}=await send({action:'create',token:rider,plan})
  await send({action:'list',vehicle:0})
  const {ride:accepted}=await send({action:'accept',id,driver:{name:'Driver',plate:'ISB-11',car:'Blue Sedan',vehicle:0}})
  const queue=steps.reduce((q,s)=>appendProgress(accepted,q,s),undefined)
  const base={action:'arrive',id,syncTrip:true,matchRound:0,routeVersion:0}
  await send({...base,routeVersion:1},409)
  await send({...base,matchRound:1},409)
  await send({...base,token:token()},403)
  assert.equal(rides[0].status,'accepted')
  await assert.rejects(syncProgress(accepted,queue,async fields=>{await send(fields);throw Error('connection lost')},valid),/connection lost/)
  const {ride:arrived}=await send({action:'list',vehicle:0})
  rides[0].pinRequired=true
  await send({...base,action:'start'},409)
  assert.equal(rides[0].pinFailures,undefined)
  delete rides[0].pinRequired
  const sent=[]
  const {ride:result}=await syncProgress(arrived,queue,fields=>{sent.push(fields.action);return send(fields)},valid)
  assert.deepEqual(sent,['start','stopReached','stopReached'])
  assert.equal(result.status,'riding')
  assert.equal(result.reachedStops,2)
  assert.deepEqual((await syncProgress(result,queue,()=>assert.fail('duplicate update'),valid)).ride,result)
  await send({action:'finish',id},400)
  const {otp}=await send({action:'endOtp',token:rider,id})
  assert.equal((await send({action:'finish',id,otp})).ride.status,'completed')
})

test('scheduled pickup blocks offline arrival and start before the 15-minute window, including queued replays',async()=>{
  const now=Date.UTC(2026,11,17,10)
  const early={...ride,plan:{...plan,when:now+15*60000+1},serverNow:now}
  const arrived={...early,status:'arrived'}
  for(const [current,action] of [[early,'arrive'],[arrived,'start']]) {
    assert.equal(nextProgress(current,undefined,now),undefined)
    assert.equal(nextProgress(current,undefined,now+1),action)
    const queue={...full,steps:[action]}
    assert.equal((await syncProgress(current,queue,()=>assert.fail('too early'),valid)).conflict,true)
  }
})
