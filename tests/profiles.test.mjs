import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
  driverKey, driverToken, loadDriver, loadRider, publicDriver, restore,
  riderKey, saveDriver, saveRider, signOut,
} from '../src/profiles.js'

const token = 'a'.repeat(64)
const publicInfo = {name:'Sam', car:'Silver sedan', plate:'AB-123', vehicle:0}
const contact = {lastName:'Lee', phone:'+14155550187', email:'sam@example.com', photo:'local-photo'}
const driver = {...publicInfo,...contact}
const session = {token,key:'fixture-fleet-key',driver}
const updated = {...session,driver:{...driver,name:'Alex',car:'Blue SUV',plate:'EV-204',vehicle:2}}

function storage(t, name) {
  const original = Object.getOwnPropertyDescriptor(globalThis,name)
  const data = new Map()
  const value = {
    data,
    getItem: key => data.get(key) ?? null,
    removeItem: key => data.delete(key),
    setItem(key, text) {
      if (this.failNext === key) {
        delete this.failNext
        throw new DOMException('Storage full','QuotaExceededError')
      }
      data.set(key,String(text))
    },
  }
  Object.defineProperty(globalThis,name,{configurable:true,value})
  t.after(() => {
    if (original) Object.defineProperty(globalThis,name,original)
    else delete globalThis[name]
  })
  return value
}

function fixture(t) {
  return {local:storage(t,'localStorage'), tab:storage(t,'sessionStorage')}
}

test('updating a legacy rider name preserves the history token and supports returning to guest', t => {
  const {local} = fixture(t)
  local.setItem('roam.rider.name','Mia')
  local.setItem('roam.rider.history.1',token)
  assert.equal(loadRider().name,'Mia')
  local.failNext = riderKey
  assert.throws(() => saveRider({name:'Alex'}),/storage/i)
  assert.equal(loadRider().name,'Mia')
  const profile = {name:'Sam',...contact}
  saveRider(profile)
  assert.deepEqual(loadRider(),profile)
  assert.equal(local.getItem('roam.rider.name'),null)
  saveRider({name:''})
  assert.equal(loadRider().name,'')
  assert.equal(local.getItem('roam.rider.history.1'),token)
})

test('legacy plate and session survive a profile update with equivalent plate formatting', async t => {
  const {local,tab} = fixture(t)
  const index = createHash('sha256').update('AB123').digest('hex')
  local.setItem('roam.driver.token.' + index,token)
  tab.setItem('roam.driver.1',JSON.stringify({...session,driver:publicInfo}))
  assert.equal(await driverToken('  ａｂ 1-23  '),token)
  assert.deepEqual(restore().driver,publicInfo)
  await saveDriver({...session,driver:{...driver,plate:'AB 123'}},restore().driver)
  assert.equal(await driverToken('ab-123'),token)
  assert.equal(restore().driver.email,contact.email)
})

test('dispatch receives only public driver fields and the fleet key stays in the tab', async t => {
  const {local,tab} = fixture(t)
  await saveDriver(session)
  assert.deepEqual(publicDriver(loadDriver(token)),publicInfo)
  assert.deepEqual(JSON.parse(tab.getItem('roam.driver.1')),{...session,driver:publicInfo})
  for (const text of local.data.values()) assert.equal(text.includes(session.key),false)
  assert.deepEqual(restore(),session)
})

test('plate changes move the history identity, preserve private details and survive going offline', async t => {
  fixture(t)
  await saveDriver(session)
  await saveDriver(updated,restore().driver)
  assert.deepEqual(restore(),updated)
  assert.equal(await driverToken(publicInfo.plate),undefined)
  signOut()
  assert.equal(restore(),null)
  const current = await driverToken('ev 204')
  assert.equal(current,token)
  assert.deepEqual(loadDriver(current),updated.driver)
})

test('a conflicting plate cannot replace another profile or change its history identity', async t => {
  const {local,tab} = fixture(t)
  const other = {...updated,token:'b'.repeat(64)}
  await saveDriver(other)
  await saveDriver(session)
  const before = new Map(local.data)
  const beforeTab = new Map(tab.data)
  await assert.rejects(saveDriver({...updated,driver:{...updated.driver,plate:'EV 204'}},restore().driver),/another driver/i)
  assert.deepEqual(local.data,before)
  assert.deepEqual(tab.data,beforeTab)
  assert.equal(await driverToken('ev204'),other.token)
  assert.equal(await driverToken('ab123'),token)
})

test('a stale tab cannot undo a newer plate change', async t => {
  fixture(t)
  await saveDriver(session)
  const stale = restore()
  await saveDriver(updated,restore().driver)
  await assert.rejects(saveDriver(stale,stale.driver),/changed/i)
  assert.deepEqual(restore(),updated)
  assert.equal(await driverToken(publicInfo.plate),undefined)
})

for (const step of ['profile','session']) {
  test('a failed ' + step + ' write rolls back the new plate and preserves the online driver', async t => {
    const {local,tab} = fixture(t)
    await saveDriver(session)
    const before = new Map(local.data)
    const beforeTab = new Map(tab.data)
    if (step === 'profile') local.failNext = driverKey(token)
    else tab.failNext = 'roam.driver.1'
    await assert.rejects(saveDriver(updated,restore().driver),/storage/i)
    assert.deepEqual(local.data,before)
    assert.deepEqual(tab.data,beforeTab)
    assert.deepEqual(restore(),session)
  })
}

test('remembered driver accounts require a current handle and stale edits cannot restore a logout', async t=>{
  const {restoreAccount,rememberAccount}=await import('../src/profiles.js')
  const {local,tab}=fixture(t)
  const key='roam.driver.device.1'
  const current={token,driver,email:'driver@example.test',key:'ds_'+'b'.repeat(64),expiresAt:Date.now()+400*86_400_000,persistent:true}
  assert.equal(rememberAccount(current,true),true)
  assert.deepEqual(JSON.parse(local.getItem(key)),{key:current.key,token})
  assert.equal(restoreAccount()?.key,current.key)
  const cached=tab.getItem('roam.driver.account.2')
  signOut(current.key)
  assert.equal(local.getItem(key),null)
  assert.equal(rememberAccount(current),false)
  tab.setItem('roam.driver.account.2',cached)
  assert.equal(restoreAccount(),null)
  assert.equal(tab.getItem('roam.driver.account.2'),null)
})

test('a bus driver session survives refresh without a car and ignores a stale regular profile', async t=>{
  const {restoreAccount,rememberAccount}=await import('../src/profiles.js')
  const {local,tab}=fixture(t)
  const bus={name:'Sam',busOnly:true,plate:'',car:'Bus',vehicle:null}
  const current={token,driver:bus,email:'bus@example.test',key:'ds_'+'e'.repeat(64),expiresAt:Date.now()+86_400_000,persistent:true}
  assert.equal(rememberAccount(current,true),true)
  assert.deepEqual(publicDriver(loadDriver(token)),bus)
  assert.deepEqual(publicDriver(restoreAccount().driver),bus)
  local.setItem(driverKey(token),JSON.stringify(publicInfo))
  assert.deepEqual(restoreAccount().driver,bus)
  // A regular driver still needs a valid vehicle category.
  tab.setItem('roam.driver.account.2',JSON.stringify({...current,driver:{...bus,busOnly:false}}))
  assert.equal(restoreAccount(),null)
})
