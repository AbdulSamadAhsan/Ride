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

test('owner handle survives a fresh tab, sign-out clears only the matching owner and staff stays separate',t=>{
  const stores={}
  for(const name of ['sessionStorage','localStorage']) {
    const original=Object.getOwnPropertyDescriptor(globalThis,name)
    const data=stores[name]=new Map()
    Object.defineProperty(globalThis,name,{configurable:true,value:{
      getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k),
    }})
    t.after(()=>{
      if(original)Object.defineProperty(globalThis,name,original)
      else delete globalThis[name]
    })
  }
  const owner='ah_'+randomBytes(16).toString('hex'),staff='ah_'+randomBytes(16).toString('hex')
  saveTab(owner,100,true)
  assert.deepEqual([...stores.localStorage.values()],[owner])
  saveTab(staff,150)
  assert.equal(readTab().key,staff)
  clearTab(staff)
  stores.sessionStorage.clear()
  assert.deepEqual(readTab(),{key:owner,persistent:true})
  clearTab(owner)
  assert.equal(readTab(),undefined)
})

test('remembered owner renews across restarts after eight hours, sign-out and password changes revoke it',async()=>{
  const hour=3600000,day=24*hour
  let time=Date.UTC(2026,11,21)
  const now=()=>time
  const email='owner@example.test',password=randomBytes(16).toString('hex')
  const storage=memoryAccounts()
  const accounts=makeAccounts({storage,now,adminEmail:email,adminPassword:await passwordRecord(password)})
  const dispatch=makeDispatch({accounts,now,read:async()=>({rides:[],archives:[],version:0})})
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  async function send(action,session,fields={},status=200) {
    const r=await gateway(new Request('https://admin.example.test/api/admin',{method:'POST',
      headers:{'content-type':'application/json','sec-fetch-site':'same-origin',cookie:session?.cookie??''},
      body:JSON.stringify({action,key:session?.key,...fields})}))
    const data=await r.json()
    assert.equal(r.status,status,action+' '+(data.error??''))
    assert.doesNotMatch(JSON.stringify(data),/as_[a-f0-9]{64}/)
    return {data,set:r.headers.get('set-cookie')}
  }
  const signIn=async()=>{
    const {data,set}=await send('loginAdmin',null,{email,password,tabSession:true,rememberOwner:true})
    assert.equal(data.persistent,true)
    assert.equal(data.expiresAt-time,400*day)
    assert.ok(set.includes('Max-Age=34560000'))
    return {key:data.key,cookie:set.split(';')[0]}
  }
  const first=await signIn()
  time+=9*hour
  const {data,set}=await send('resumeAdmin',first)
  assert.deepEqual(data,{persistent:true,now:time,expiresAt:time+400*day})
  assert.ok(set.includes('Max-Age=34560000'))
  const version=(await storage.read()).version
  await send('resumeAdmin',first)
  assert.equal((await storage.read()).version,version)
  await send('adminOverview',first)
  await send('adminAccounts',first)
  await send('adminBusTrips',first)
  time+=399*day
  await send('resumeAdmin',first)
  time+=2*day
  await send('adminOverview',first)
  const second=await signIn()
  await send('resumeAdmin',{key:second.key,cookie:first.cookie},{},401)
  const signedOut=await send('logoutAdmin',first)
  assert.ok(signedOut.set.includes('Max-Age=0'))
  await send('resumeAdmin',first,{},401)
  await send('resumeAdmin',second)
  const team={role:'support',name:'QA Support',email:'support@example.test',password,newPassword:randomBytes(16).toString('hex')}
  await send('createStaff',second,team)
  const staff=await send('loginAdmin',null,{email:team.email,password:team.newPassword,tabSession:true,rememberOwner:true})
  assert.equal(staff.data.staffRole,'support')
  assert.equal(staff.data.persistent,undefined)
  assert.equal(staff.data.expiresAt-time,8*hour)
  await send('changeAdminPassword',second,{password,newPassword:randomBytes(16).toString('hex')})
  await send('resumeAdmin',second,{},401)
})
