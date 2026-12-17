import assert from 'node:assert/strict'
import {test} from 'node:test'
import {loadAddresses,saveAddress,addressKey} from '../src/saved-addresses.js'

const home={name:'Example Park',address:'1 Example St',lat:31.7,lon:74.4}
const work={name:'Example Airport',address:'Punjab',lat:31.5,lon:74.2,kind:'airport'}

function browser(t) {
  const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  const data=new Map()
  const storage={getItem:key=>data.get(key) ?? null,setItem:(key,text)=>data.set(key,text),removeItem:key=>data.delete(key)}
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage})
  t.after(()=>{
    if (previous) Object.defineProperty(globalThis,'localStorage',previous)
    else delete globalThis.localStorage
  })
  return storage
}

test('saved addresses can be added, edited and removed independently without carrying profile details',t=>{
  const storage=browser(t)
  storage.setItem('roam.rider.profile.1','existing profile')
  assert.deepEqual(loadAddresses(),{})
  assert.deepEqual(saveAddress('Home',{...home,phone:'not part of an address',slot:'Home'}),{Home:home})
  assert.deepEqual(saveAddress('Work',work),{Home:home,Work:work})
  const newHome={...home,name:'Example Pier'}
  saveAddress('Home',newHome)
  assert.deepEqual(loadAddresses(),{Home:newHome,Work:work})
  saveAddress('Work')
  assert.deepEqual(loadAddresses(),{Home:newHome})
  assert.equal(storage.getItem(addressKey('Work')),null)
  assert.equal(storage.getItem('roam.rider.profile.1'),'existing profile')
})

test('unusable saved addresses are ignored and failed edits preserve the original',t=>{
  const storage=browser(t)
  saveAddress('Home',home)
  for (const broken of ['{','[]',JSON.stringify({...work,lat:91}),JSON.stringify({...work,name:' '})]) {
    storage.setItem(addressKey('Work'),broken)
    assert.deepEqual(loadAddresses(),{Home:home})
  }
  assert.throws(()=>saveAddress('Home',{...home,lon:Infinity}),/different address/)
  storage.setItem=()=>{throw new Error('limited storage')}
  assert.throws(()=>saveAddress('Home',work),/Allow browser storage/)
  assert.deepEqual(loadAddresses(),{Home:home})
  storage.getItem=()=>{throw new Error('disabled storage')}
  assert.deepEqual(loadAddresses(),{})
})
