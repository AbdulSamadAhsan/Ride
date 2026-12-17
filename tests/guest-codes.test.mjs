import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

// Load the React views in memory without a browser or HTTP listener.
let server, GuestTrip, ShareRideCode, PickupInfo
before(async()=>{
  server=await createServer({
    configFile:false, server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true}, logLevel:'silent',
  })
  GuestTrip=(await server.ssrLoadModule('/src/GuestRide.jsx')).GuestTrip
  ShareRideCode=(await server.ssrLoadModule('/src/ShareRideCode.jsx')).ShareRideCode
  PickupInfo=(await server.ssrLoadModule('/src/Pickup.jsx')).PickupInfo
})
after(async()=>{await server?.close()})

const render=(view,props)=>renderToStaticMarkup(createElement(view,props))
const guestRide={
  id:'test',status:'accepted',guest:{name:'Hira'},driver:{name:'Driver'},
  pinRequired:true,startPin:'0123',
}

test('guest trip shows only the amount the passenger still owes and hides it after closing',()=>{
  for (const status of ['searching','accepted','arrived','riding']) {
    const ride={...guestRide,status,quoteCents:30500}
    assert.match(render(GuestTrip,{ride}),/Passenger pays Rs 305\.00 in cash or by transfer/)
    assert.match(render(GuestTrip,{ride:{...ride,walletReservedCents:5925}}),/Passenger pays Rs 245\.75 in cash at drop-off/)
    assert.match(render(GuestTrip,{ride:{...ride,walletReservedCents:30500}}),/No payment due at drop-off/)
  }
  for (const status of ['completed','cancelled','expired']) {
    assert.doesNotMatch(render(GuestTrip,{ride:{...guestRide,status,quoteCents:30500}}),/Passenger pays/)
  }
})

test('only a guest booking with a rider PIN at pickup has the Share start PIN button',()=>{
  for (const status of ['accepted','arrived']) {
    const ride={...guestRide,status}
    const card=render(GuestTrip,{ride})
    assert.match(card,/Share start PIN/)
    assert.doesNotMatch(card,/0123|<dialog/)
    assert.doesNotMatch(render(PickupInfo,{ride,driver:true}),/0123|Share start PIN/)
    assert.match(render(PickupInfo,{ride:{...ride,guest:undefined}}),/0123/)
    for (const changes of [{guest:undefined},{pinRequired:false},{startPin:undefined}]) {
      assert.doesNotMatch(render(GuestTrip,{ride:{...ride,...changes}}),/Share start PIN/)
    }
  }
  for (const status of ['searching','riding','completed','cancelled','expired']) {
    assert.doesNotMatch(render(GuestTrip,{ride:{...guestRide,status}}),/Share start PIN|0123/)
  }
})

test('guest code dialogs distinguish a four-digit pickup PIN from the timed end OTP',()=>{
  const props={name:guestRide.guest.name,close:()=>{}}
  const start=render(ShareRideCode,{...props,code:{kind:'start',digits:'0123'}})
  assert.match(start,/Share start PIN/)
  assert.match(start,/Hira/)
  assert.match(start,/>0123</)
  assert.match(start,/Copy PIN/)
  assert.doesNotMatch(start,/Copy OTP|role="timer"|wallet payment/)
  const end=render(ShareRideCode,{...props,code:{kind:'end',digits:'045678',seconds:245,until:Date.now()+245000,expiresAt:Date.now()+245000}})
  assert.match(end,/Share end OTP/)
  assert.match(end,/>045678</)
  assert.match(end,/4:05 left/)
  assert.match(end,/Copy OTP/)
  assert.doesNotMatch(end,/Copy PIN|0123/)
})
