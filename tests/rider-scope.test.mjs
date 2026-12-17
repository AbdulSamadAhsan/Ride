import assert from 'node:assert/strict'
import {test} from 'node:test'

function storage() {
  const data=new Map()
  return {data,getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,String(value)),removeItem:key=>data.delete(key)}
}

function browser(t) {
  const local=storage(),tab=storage()
  for(const [name,value] of Object.entries({localStorage:local,sessionStorage:tab,window:new EventTarget()})) {
    const previous=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{configurable:true,value})
    t.after(()=>{
      if(previous) Object.defineProperty(globalThis,name,previous)
      else delete globalThis[name]
    })
  }
  // Test-scoped timers prevent a failed assertion leaving a live expiry timer.
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.UTC(2026,10,1)})
  return {local,tab}
}

const rider=(id,key,ttl=1000)=>({
  id:id.repeat(64),key:'rs_'+key.repeat(64),email:id+'@example.test',name:id,until:Date.now()+ttl,
})

test('sign-in leaves guest data alone and only explicit linking moves it to one rider',async t=>{
  const {local,tab}=browser(t)
  const scope=await import('../src/rider-scope.mjs?link')
  const guest=[scope.riderKey,scope.savedKey,'roam.rider.address.1.home','roam.rider.address.1.work']
  for(const base of guest) local.setItem(base,'guest '+base)
  local.setItem(scope.guestHistoryKey,'1'.repeat(64))
  local.setItem('roam.rider.name','Sana')
  const before=new Map(local.data)
  const first=rider('a','b'),second=rider('c','d')
  scope.startRiderSession(first,undefined,false)
  assert.deepEqual(local.data,before)
  for(const base of guest) assert.equal(local.getItem(scope.riderStorageKey(base)),null)
  scope.endRiderSession(first.key)
  scope.startRiderSession(second,undefined,true)
  for(const base of guest) {
    assert.equal(local.getItem(base),null)
    assert.equal(local.getItem(scope.riderStorageKey(base)),before.get(base))
    assert.equal(local.getItem(base+'.'+first.id),null)
  }
  assert.equal(local.getItem(scope.guestHistoryKey),null)
  assert.equal(local.getItem('roam.rider.name'),null)
  assert.deepEqual(JSON.parse(tab.getItem('roam.rider.session.1')),second)
  assert.equal(JSON.stringify([...local.data]).includes(second.key),false)
  scope.endRiderSession(second.key)
  assert.equal(tab.data.size,0)
  assert.equal(scope.riderSession(),undefined)
  assert.equal(scope.riderKey,guest[0])
  assert.equal(scope.savedKey,guest[1])
})

test('restoring a tab, switching riders and expiring a session keep active rides and plans separate',async t=>{
  const {local,tab}=browser(t)
  const first=rider('a','b'),second=rider('c','d',2000)
  tab.setItem('roam.rider.session.1',JSON.stringify(first))
  const scope=await import('../src/rider-scope.mjs?switch')
  assert.deepEqual(scope.riderSession(),first)
  const guestTrip='1'.repeat(64),firstTrip='2'.repeat(64),secondTrip='3'.repeat(64)
  local.setItem(scope.guestActiveKey,guestTrip)
  local.setItem(scope.activeKey,firstTrip)
  local.setItem(scope.savedKey,'first rider plans')
  scope.startRiderSession(second,secondTrip,false)
  scope.endRiderSession(first.key)
  t.mock.timers.tick(1000)
  assert.deepEqual(scope.riderSession(),second)
  assert.equal(local.getItem(scope.activeKey),secondTrip)
  assert.equal(local.getItem(scope.savedKey),null)
  t.mock.timers.tick(1000)
  assert.equal(scope.riderSession(),undefined)
  assert.equal(tab.data.size,0)
  assert.equal(local.getItem(scope.activeKey),guestTrip)
  assert.equal(local.getItem(scope.savedKey),null)
  const returning=rider('a','e')
  scope.startRiderSession(returning,undefined,false)
  assert.equal(local.getItem(scope.savedKey),'first rider plans')
  assert.equal(local.getItem(scope.activeKey),null)
  scope.endRiderSession(returning.key)
  assert.equal(local.getItem(scope.activeKey),guestTrip)
})

test('a remembered rider keeps a device handle through long browser timers and clears it on sign-out',async t=>{
  const {local,tab}=browser(t)
  const scope=await import('../src/rider-scope.mjs?remembered')
  const day=86_400_000
  const session={...rider('a','b',400*day),persistent:true}
  scope.startRiderSession(session,undefined,false)
  const key='roam.rider.device.1'
  assert.deepEqual(JSON.parse(local.getItem(key)),{key:session.key,token:session.id})
  t.mock.timers.tick(45*day)
  assert.equal(scope.riderSession().id,session.id)
  tab.data.clear()
  assert.ok(local.getItem(key))
  scope.endRiderSession(session.key)
  assert.equal(local.getItem(key),null)
  assert.equal(scope.riderSession(),undefined)
})

test('a stale tab cannot remove a replacement login or restore a signed-out rider',async t=>{
  const {local,tab}=browser(t)
  const scope=await import('../src/rider-scope.mjs?stale')
  const first={...rider('a','b'),persistent:true}
  const key='roam.rider.device.1'
  scope.startRiderSession(first,undefined,false)
  const next={token:'c'.repeat(64),key:'rs_'+'d'.repeat(64)}
  local.setItem(key,JSON.stringify(next))
  scope.endRiderSession(first.key)
  assert.deepEqual(JSON.parse(local.getItem(key)),next)
  tab.setItem('roam.rider.session.1',JSON.stringify(first))
  const fresh=await import('../src/rider-scope.mjs?dismissed')
  assert.equal(fresh.riderSession(),undefined)
  assert.equal(tab.getItem('roam.rider.session.1'),null)
})
