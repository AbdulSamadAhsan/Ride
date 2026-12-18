import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkoutDraft,receiptBooking,retryBooking} from '../src/booking-retry.mjs'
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

test('a stop swap keeps the same retry checkout and the latest driver choices, including opt-outs',()=>{
  const defaults=retryBooking({status:'cancelled',plan})
  const original=checkoutDraft('cancelled-1',defaults)
  const choice={key:original.key,match:{priority:'nearby',womenOnly:true,autoDispatch:false}}
  const edited=checkoutDraft(undefined,{...defaults,retryId:'cancelled-1'},choice)
  assert.equal(edited.key,original.key)
  assert.deepEqual(edited.match,choice.match)
  // A later cancellation is a new checkout. Its own booking terms apply.
  const fresh=checkoutDraft('cancelled-2',defaults,choice)
  assert.notEqual(fresh.key,original.key)
  assert.deepEqual(fresh.match,{priority:'all',womenOnly:false,autoDispatch:true})
  const invite=checkoutDraft(undefined,undefined,choice,{womenOnly:true})
  assert.equal(invite.match.womenOnly,true)
  const disabled={key:edited.key,match:{...choice.match,womenOnly:false}}
  assert.equal(checkoutDraft(undefined,{retryId:edited.key,womenOnly:true},disabled).match.womenOnly,false)
})

test('Book again keeps a rental duration and matching preferences, without copying payment or passenger data',()=>{
  const receipt={status:'completed',plan:{...plan,when:600000},priority:'nearby',womenOnly:true,
    guest:{name:'A'},walletReservedCents:900,service:{type:'rental',hours:2,startedAt:1,extraMinutes:26},
    fare:{paidAt:1,totalCents:1200,bookingTipCents:200},startPin:'9876',pickupNote:'Old pickup'}
  assert.deepEqual(receiptBooking(receipt),{plan,booking:{kind:'rental',hours:2,priority:'nearby',womenOnly:true}})
  assert.equal(receipt.plan.when,600000)
})

test('Book again starts a new return reservation and preserves only the outward route',()=>{
  const midway={lat:33.701,lon:73.053}
  const old={...plan,when:1000,stops:[midway,plan.dropoff],dropoff:plan.pickup}
  const receipt={status:'completed',plan:old,service:{type:'roundTrip',returnAt:60000,waitingSince:1}}
  assert.deepEqual(receiptBooking(receipt),{plan:{...plan,stops:[midway]},booking:{kind:'roundTrip'}})
  assert.equal(old.stops.length,2)
})

test('Book again reuses the service without copying parcel consent, pool invites or payment authorizations',()=>{
  const rebook=fields=>receiptBooking({status:'completed',plan,...fields}).booking
  assert.deepEqual(rebook({service:{type:'parcel',size:'bag',description:'Private',recipient:'R',
    phone:'03001234567',confirmed:true}}),{kind:'parcel',size:'bag'})
  assert.deepEqual(rebook({pool:{mode:'private',code:'old',matched:true}}),{kind:'pool',mode:'private'})
  assert.deepEqual(rebook({bidPercent:105,counterOffers:[{}]}),{kind:'bid',bidPercent:105})
  assert.deepEqual(rebook({plan:{...plan,riders:2},splitFare:true,split:{shares:[{}]}}),{kind:'ride',splitCount:2})
})

test('changes to rental hours survive category and route edits only for the current draft',()=>{
  const defaults={kind:'rental',hours:2,retryId:'old'}
  const first=checkoutDraft(undefined,defaults)
  assert.equal(first.hours,2)
  const selected={...first,hours:4}
  assert.equal(checkoutDraft(undefined,defaults,selected).hours,4)
  assert.equal(checkoutDraft('new',{kind:'rental',hours:1},selected).hours,1)
  assert.equal(checkoutDraft(undefined,undefined,selected).hours,undefined)
})
