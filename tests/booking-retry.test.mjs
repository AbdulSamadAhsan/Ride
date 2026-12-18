import {test} from 'node:test'
import assert from 'node:assert/strict'
import {retryBooking} from '../src/booking-retry.mjs'
import {serviceError} from '../shared/services.mjs'

const plan={pickup:{lat:33.7214,lon:73.0558},dropoff:{lat:33.7078,lon:73.0496},riders:1,when:null,vehicle:0}
for(const status of ['cancelled','expired']) {
  const closed={status,plan,walletReservedCents:2000,guest:{phone:'old'},fare:{totalCents:2000},startPin:'0000'}
  test(status+' retries keep rental hours, return time and parcel size without carrying private details or starting a clock',()=>{
    const rental=retryBooking({...closed,service:{type:'rental',hours:9,startedAt:1,extraMinutes:10}})
    assert.deepEqual(rental,{kind:'rental',hours:9})
    assert.deepEqual(retryBooking({...closed,service:{type:'roundTrip',returnAt:60000,waitingSince:1}}),
      {kind:'roundTrip',returnAt:60000})
    const parcel=retryBooking({...closed,service:{type:'parcel',size:'envelope',description:'Private',
      recipient:'Test',phone:'0300 5555555',confirmed:true}})
    assert.deepEqual(parcel,{kind:'parcel',size:'envelope'})
    assert.match(serviceError({type:parcel.kind,size:parcel.size},plan),/Describe the parcel/)
  })
  test(status+' retries retain the selected service, never an invitation, accepted price or authorization to reuse funds',()=>{
    assert.deepEqual(retryBooking(closed),{kind:'ride'})
    assert.deepEqual(retryBooking({...closed,priority:'nearby',womenOnly:true}),{kind:'ride',priority:'nearby',womenOnly:true})
    assert.deepEqual(retryBooking({...closed,plan:{...plan,riders:3},splitFare:true}),{kind:'ride',splitCount:3})
    for(const mode of ['public','private'])assert.deepEqual(
      retryBooking({...closed,pool:{mode,code:'old-code',seats:2}}),{kind:'pool',mode})
    assert.deepEqual(retryBooking({...closed,bidPercent:88,counterOffers:[{}]}),{kind:'bid',bidPercent:88})
  })
}
test('a new request or a completed receipt never seeds a retry',()=>{
  for(const status of ['searching','accepted','arrived','riding','completed']) {
    assert.equal(retryBooking({status,service:{type:'rental',hours:2}}),undefined)
  }
})
