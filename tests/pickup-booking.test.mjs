import assert from 'node:assert/strict'
import {after,before,test} from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'
import {receiptBooking} from '../src/booking-retry.mjs'

const pickup={name:'F-7 Markaz',address:'Islamabad',lat:33.7214,lon:73.0558}
const dropoff={name:'Centaurus Mall',address:'Islamabad',lat:33.70778,lon:73.04964}
const plan={pickup,pickupOnly:true,when:null,vehicle:0,riders:2}
const regular={pickup,dropoff,when:null,vehicle:0,riders:2}
let server,RideScreen,LocationInput,PaymentPlan
before(async()=>{
  server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    logLevel:'silent',optimizeDeps:{noDiscovery:true,include:[]},oxc:{jsx:{runtime:'automatic'}}})
  RideScreen=(await server.ssrLoadModule('/src/RideScreen.jsx')).RideScreen
  LocationInput=(await server.ssrLoadModule('/src/LocationInput.jsx')).LocationInput
  PaymentPlan=(await server.ssrLoadModule('/src/Wallet.jsx')).PaymentPlan
})
after(async()=>{await server?.close()})
const render=(view,props)=>renderToStaticMarkup(createElement(view,props))
const screen=props=>render(RideScreen,{
  plan,match:{autoDispatch:true},shareDialog:{},request:{},saved:[],rider:{name:'Tester'},pickupOptions:{},...props,
})

test('only optional destinations advertise a meter and checkout discloses the minimum and live rates',()=>{
  const field={text:''}
  assert.match(render(LocationInput,{field,optionalDestination:true}),/Destination \(optional\)/)
  assert.match(render(LocationInput,{field}),/Enter destination/)
  const html=screen({plan:{...plan,when:Date.now()+3600000}})
  for(const text of ['No destination set','Minimum total','Per km','Per minute','Confirm metered ride','Add destination','Airport drop-off fee','Add to calendar'])
    assert.ok(html.includes(text),text)
  assert.doesNotMatch(html,/0\s*min · 0\s*km|Swap stop|View route in Google Maps|Split fare|Repeat this ride|NaN/)
  assert.match(screen({plan:{...plan,riders:1,vehicle:4}}),/cannot drop you off at the airport/)
  assert.match(screen({plan:regular}),/View route in Google Maps/)
  assert.doesNotMatch(screen({plan:regular}),/Confirm metered ride|No destination set/)
})

test('metered checkout never promises that the initial wallet reserve covers the final fare',()=>{
  const checkout=forGuest=>render(PaymentPlan,{metered:true,total:22500,plan:{
    ready:true,forGuest,balance:30000,canChoose:true,split:{count:0},choice:{useWallet:true,expectedWalletCents:22500},
  }})
  for(const html of [checkout(true),checkout(false)]) {
    assert.match(html,/Minimum cash due/)
    assert.match(html,/remaining fare in cash/)
    assert.doesNotMatch(html,/passenger pays nothing|reserve the fare and pay it/)
  }
})

test('metered riders see the running amount before the driver stops and the end OTP afterwards',()=>{
  const track=(route,meter)=>screen({plan:route,tracking:true,request:{active:true,ride:{
    id:'a'.repeat(24),plan:route,status:'riding',driver:{name:'Ali',plate:'TEST-111',car:'White Alto'},
    quoteCents:35000,meter,
  }}})
  const meter={startedAt:Date.now()-300000,minutes:5,km:2.1}
  const moving=track(plan,meter)
  assert.match(moving,/Meter so far/)
  assert.doesNotMatch(moving,/Show OTP|Change destination or stops/)
  assert.match(track(plan,{...meter,stoppedAt:Date.now()}),/Show OTP/)
  assert.match(track(regular),/Show OTP/)
})

test('booking again starts a new pickup-only draft and never copies a measured endpoint',()=>{
  const closed={plan:{...plan,when:123,dropoff},fare:{metered:true}}
  assert.deepEqual(receiptBooking(closed),{plan,booking:{kind:'ride'}})
  assert.deepEqual(receiptBooking({plan:regular}),{plan:regular,booking:{kind:'ride'}})
})
