import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { swapDestination, swapStops } from '../src/stop-order.mjs'
import { calculateFare } from '../shared/fare.mjs'
import { defaultCatalog } from '../shared/catalog.mjs'

let server, SwapStops, directions, directionsLink, samePlan, rideOptions
before(async()=>{
  server=await createServer({
    configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true},logLevel:'silent',
  })
  SwapStops=(await server.ssrLoadModule('/src/SwapStops.jsx')).SwapStops
  rideOptions=(await server.ssrLoadModule('/src/Trip.jsx')).rideOptions
  directions=(await server.ssrLoadModule('/src/Itinerary.jsx')).directions
  const rides=await server.ssrLoadModule('/src/rides.js')
  directionsLink=rides.directionsLink
  samePlan=rides.samePlan
})
after(async()=>{await server?.close()})

test('every ride type hands its priced stop order to confirmation, including after choosing another type',()=>{
  const [pickup,a,b,c,dropoff]=[1,2,3,4,5].map(i=>({name:String(i),address:'',lat:31,lon:73+i/10}))
  const original={pickup,stops:[a,b,c],dropoff,when:null,vehicle:0,riders:1}
  for (const [first,second] of [[0,1],[0,2],[1,2]]) {
    const updated={...original,stops:Object.freeze(swapStops(original.stops,first,second))}
    const cards=rideOptions(updated)
    assert.equal(cards.length,defaultCatalog.categories.length)
    for (const card of cards) {
      const expected={...updated,vehicle:card.id}
      assert.deepEqual(card.plan,expected)
      assert.deepEqual(card.quote,calculateFare(expected))
      assert.ok(!samePlan(card.plan,{...original,vehicle:card.id}))
      for (const other of rideOptions(card.plan)) {
        assert.deepEqual(other.plan,{...updated,vehicle:other.id})
      }
    }
  }
  assert.deepEqual(original.stops,[a,b,c])
})

test('even a single stop can swap with the destination, alongside any pairs of stops',()=>{
  const render=names=>renderToStaticMarkup(createElement(SwapStops,{names,destination:'D',swap(){},reverse(){}}))
  assert.equal(render([]),'')
  for (const names of [['A'],['A','B'],['A','B','C']]) {
    const options=[...render(names).matchAll(/aria-label="Swap stop (\d) with destination"/g)]
    assert.deepEqual(options.map(b=>Number(b[1])),names.map((_,i)=>i+1))
    assert.match(render(names),/Reverse route/)
    const buttons=[...render(names).matchAll(/<button type="button" aria-label="Swap stops (\d and \d)"/g)]
    assert.deepEqual(buttons.map(b=>b[1]),[[],['1 and 2'],['1 and 2','1 and 3','2 and 3']][names.length-1])
  }
})

test('changing the destination keeps the pickup and the new order in each price, checkout and directions',()=>{
  const pickup={name:'Mazar-e-Quaid',lat:24.8745,lon:67.0404}
  const stop={name:'Noman Grand City',lat:24.9322,lon:67.1034}
  const dropoff={name:'Samama City',lat:24.96,lon:67.14}
  const original={pickup,stops:Object.freeze([stop]),dropoff,when:null,riders:1,vehicle:0}
  const updated={...original,...swapDestination(original.stops,dropoff,0)}
  assert.notEqual(calculateFare(original).totalCents,calculateFare(updated).totalCents)
  assert.deepEqual(updated.stops,[dropoff])
  assert.equal(updated.dropoff,stop)
  assert.deepEqual({...updated,...swapDestination(updated.stops,updated.dropoff,0)},original)
  for (const {id,plan,quote} of rideOptions(updated)) {
    assert.deepEqual(plan,{...original,stops:[dropoff],dropoff:stop,vehicle:id})
    assert.deepEqual(quote,calculateFare(plan))
    const url=new URL(directionsLink(plan)).searchParams
    assert.equal(url.get('origin'),'24.8745,67.0404')
    assert.equal(url.get('waypoints'),'24.96,67.14')
    assert.equal(url.get('destination'),'24.9322,67.1034')
  }
})

test('swapping any stop with the destination leaves every other stop and the original array alone',()=>{
  const stops=Object.freeze(['A','B','C'])
  for (const index of [0,1,2]) {
    const next=swapDestination(stops,'D',index)
    assert.equal(next.dropoff,stops[index])
    assert.deepEqual(next.stops,stops.map((s,i)=>i===index ? 'D' : s))
  }
  for (const i of [-1,0.5,3,4]) assert.throws(()=>swapDestination(stops,'D',i),RangeError)
  assert.throws(()=>swapDestination([],'D',0),RangeError)
})

test('swapping draft fields keeps their identity, text and coordinates together',()=>{
  const draft=Object.freeze([{id:1,field:{text:'still typing'}},{id:2,field:{text:'B',place:{lat:31,lon:74}}}])
  const swapped=swapStops(draft,0,1)
  assert.equal(swapped[1],draft[0])
  assert.equal(swapped[0],draft[1])
  assert.deepEqual(swapStops(swapped,0,1),draft)
  for (const outOfBounds of [-1,0.5,2]) assert.throws(()=>swapStops(draft,0,outOfBounds),RangeError)
})

test('saved plan comparison and rider and driver directions follow the exchanged stops',()=>{
  const [pickup,a,b,c,dropoff]=[1,2,3,4,5].map(i=>({name:String(i),lat:31,lon:73+i/10}))
  const original={pickup,stops:[a,b,c],dropoff,when:null,vehicle:0,riders:1}
  const next={...original,stops:swapStops(original.stops,0,2)}
  assert.equal(samePlan(original,next),false)
  const rider=new URL(directionsLink(next)).searchParams
  assert.equal(rider.get('origin'),'31,73.1')
  assert.equal(rider.get('destination'),'31,73.5')
  assert.equal(rider.get('waypoints'),'31,73.4|31,73.3|31,73.2')
  const driver=new URL(directions(next,true,1)).searchParams
  assert.equal(driver.get('waypoints'),'31,73.3|31,73.2')
  assert.equal(driver.get('destination'),'31,73.5')
})
