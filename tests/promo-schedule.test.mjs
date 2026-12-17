import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {validateRules} from '../shared/rules.mjs'
import {calculateFare} from '../shared/fare.mjs'
import {configuredOffers,offers,offerFor,promotionActive} from '../shared/customer.mjs'

const secret=()=>randomBytes(32).toString('hex')
const plan={pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},when:null,riders:1,vehicle:0}
const friday={code:'FRIDAY12',percent:12,cap:15000,first:false,schedule:'friday'}
const national={code:'PAKISTAN14',percent:14,cap:20000,first:false,schedule:'august14'}
const eid={code:'EID15',percent:15,cap:20000,first:false,schedule:'paused'}
const rules={builtInPromotions:[
  {code:'WELCOME20',percent:17,cap:2150,first:true,schedule:'always'},
  {code:'ROAM10',percent:7,cap:5000,first:false,schedule:'paused'},
],promotions:[friday,national,eid]}
const day=86400000
const fridayStart=Date.UTC(2026,11,17,19)
const august14Start=Date.UTC(2027,7,13,19)
const original=calculateFare(plan)

function fixture(settings=rules) {
  let time=fridayStart
  let data={version:0,rides:[],archives:[],catalog:{...defaultCatalog,revision:1,rules:validateRules(settings)}}
  const server=makeDispatch({
    now:()=>time,read:async()=>structuredClone(data),
    write:async(rides,version,snapshot)=>{
      if (version!==data.version)return false
      data=structuredClone({...snapshot,version:version+1,rides})
      return true
    },
    accounts:{},
  })
  async function create(promoCode,fields={},status=200) {
    const response=await server(new Request('https://roam.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'create',token:secret(),catalogRevision:1,plan,promoCode,...fields})}))
    const result=await response.json()
    assert.equal(response.status,status,result.error)
    return result
  }
  return {create,setTime:t=>{time=t},count:()=>data.rides.length}
}

test('promo schedules follow Pakistan calendar dates with no fallback for paused or unknown schedules',()=>{
  assert.deepEqual(configuredOffers(),offers)
  assert.equal(offerFor('ROAM10',[]).percent,10)
  assert.equal(offerFor(' roam10 ',rules).percent,7)
  assert.equal(promotionActive(offers[0],fridayStart),true)
  for(const [promo,midnight] of [[friday,fridayStart],[national,august14Start]]) {
    assert.equal(promotionActive(promo,midnight-1),false)
    assert.equal(promotionActive(promo,midnight),true)
    assert.equal(promotionActive(promo,midnight+day-1),true)
    assert.equal(promotionActive(promo,midnight+day),false)
  }
  for(const schedule of ['paused','invalid',null,'']) {
    assert.equal(promotionActive({...friday,schedule},fridayStart),false)
  }
  assert.equal(promotionActive(national,Date.UTC(2028,7,14)),true)
  assert.equal(promotionActive(friday,august14Start),false)
  assert.equal(configuredOffers({promotions:[{code:'PASS'}]}).some(p=>p.code==='PASS'),false)
})

test('dispatch enforces edited rates and paused built-ins for typed codes on mobile and older clients',async()=>{
  const f=fixture()
  await f.create(' roam10 ',{percent:10,cap:15000},409)
  await f.create('eid15',{schedule:'always'},409)
  await f.create('unknown',{},400)
  const {ride}=await f.create(' Welcome20 ')
  assert.equal(ride.quoteDiscountCents,2150)
  assert.equal(ride.quoteCents,original.totalCents-2150)
  assert.equal(f.count(),1)
})

test('scheduled pickup dates do not unlock a code early and stale checkout does not charge after midnight',async()=>{
  const f=fixture()
  const nextFriday={...plan,when:fridayStart+7*day}
  f.setTime(fridayStart-1)
  await f.create('FRIDAY12',{plan:nextFriday},409)
  f.setTime(fridayStart)
  const token=secret()
  const {ride}=await f.create('friday12',{token,plan:{...plan,when:fridayStart+day}})
  assert.equal(ride.quoteDiscountCents,Math.round(original.totalCents*.12))
  f.setTime(fridayStart+day)
  const expired=await f.create('FRIDAY12',{expectedTotalCents:ride.quoteCents},409)
  assert.match(expired.error,/review/i)
  const replay=await f.create('FRIDAY12',{token})
  assert.equal(replay.ride.quoteCents,ride.quoteCents)
  assert.equal(f.count(),1)
  f.setTime(august14Start)
  const nationalTrip=await f.create('PAKISTAN14')
  assert.equal(nationalTrip.ride.quoteDiscountCents,Math.round(original.totalCents*.14))
})

test('a custom first-ride promotion reserves eligibility across simultaneous bookings on one history',async()=>{
  const f=fixture({...rules,promotions:[{...friday,first:true}]})
  const historyToken=secret()
  await f.create('FRIDAY12',{historyToken})
  await f.create(undefined,{historyToken},409)
  assert.equal(f.count(),1)
})
