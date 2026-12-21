import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {saveTab,readTab,clearTab,inactive} from '../admin/src/tab-session.js'

test('the current tab stores a handle and activity timestamp only, with a fixed idle limit',t=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage')
  let value
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
    getItem:()=>value,setItem:(_,v)=>{value=v},removeItem:()=>{value=undefined},
  }})
  t.after(()=>{
    if(original)Object.defineProperty(globalThis,'sessionStorage',original)
    else delete globalThis.sessionStorage
  })
  const key='ah_'+randomBytes(16).toString('hex')
  const last=Date.now()
  saveTab('as_'+randomBytes(32).toString('hex'),last)
  assert.equal(value,undefined)
  saveTab(key,last)
  assert.deepEqual(JSON.parse(value),{key,last})
  assert.deepEqual(readTab(),{key,last})
  assert.equal(inactive(readTab().last,last+20*60000-1),false)
  assert.equal(inactive(readTab().last,last+20*60000),true)
  clearTab()
  assert.equal(readTab(),undefined)
  value='broken'
  assert.equal(readTab(),undefined)
})

test('admin reload needs the matching browser cookie, preserves the original deadline and respects sign-out',async()=>{
  let time=Date.UTC(2026,11,21)
  const now=()=>time
  const email='owner@example.test',password=randomBytes(16).toString('hex')
  const storage=memoryAccounts()
  const accounts=makeAccounts({storage,now,adminEmail:email,adminPassword:await passwordRecord(password)})
  const dispatch=makeDispatch({accounts,now,read:async()=>({rides:[],archives:[],version:0})})
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  const send=async(body,cookie='',status=200)=>{
    const r=await gateway(new Request('https://admin.example.test/api/admin',{method:'POST',
      headers:{'content-type':'application/json','sec-fetch-site':'same-origin',cookie},body:JSON.stringify(body)}))
    assert.equal(r.status,status,body.action)
    const data=await r.json()
    assert.doesNotMatch(JSON.stringify(data),/as_[a-f0-9]{64}/)
    return {data,set:r.headers.get('set-cookie')}
  }
  const login=async()=>{
    const {data,set}=await send({action:'loginAdmin',email,password,tabSession:true})
    assert.match(data.key,/^ah_[a-f0-9]{32}$/)
    assert.ok(set.startsWith('__Host-roam-'+data.key+'='))
    for(const flag of ['HttpOnly','Secure','SameSite=Strict','Path=/','Max-Age=28800'])assert.ok(set.includes(flag))
    return {key:data.key,expiresAt:data.expiresAt,cookie:set.split(';')[0]}
  }
  const a=await login(),b=await login()
  const resume={action:'resumeAdmin',key:a.key}
  const before=(await storage.read()).version
  await send(resume,'',401)
  await send(resume,b.cookie,401)
  time+=60000
  const {data,set}=await send(resume,b.cookie+'; '+a.cookie)
  assert.deepEqual(data,{now:time,expiresAt:a.expiresAt})
  assert.equal(set,null)
  assert.equal((await storage.read()).version,before)
  await send({action:'adminOverview',key:a.key},a.cookie)
  const out=await send({action:'logoutAdmin',key:a.key},a.cookie)
  assert.ok(out.set.includes('Max-Age=0'))
  await send(resume,a.cookie,401)
  await send({action:'resumeAdmin',key:b.key},b.cookie)
  time=b.expiresAt
  await send({action:'resumeAdmin',key:b.key},b.cookie,401)
})
