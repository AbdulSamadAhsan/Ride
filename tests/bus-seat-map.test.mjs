import assert from 'node:assert/strict'
import {after,before,test} from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'

let server,BusSeatMap,segmentSeats,chooseLanguage
before(async()=>{
  server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    logLevel:'silent',optimizeDeps:{noDiscovery:true,include:[]},oxc:{jsx:{runtime:'automatic'}}})
  ;({BusSeatMap,segmentSeats}=await server.ssrLoadModule('/src/BusSeatMap.jsx'))
  ;({chooseLanguage}=await server.ssrLoadModule('/src/language.mjs'))
})
after(async()=>{await server?.close()})

const trip={id:'bus',revision:2,status:'boarding',stopIndex:1,capacity:6,
  stops:['Saddar','Clifton','DHA','Korangi'].map(name=>({name})),
  tickets:[
    {from:0,to:1,seats:[1,2],status:'completed',paidAt:1},
    {from:0,to:3,seats:[3],status:'boarded',paidAt:1},
    {from:0,to:2,seats:[4],status:'missed'},
    {from:1,to:2,seats:[5],status:'cancelled'},
    {from:1,to:2,seats:[1],status:'booked',name:'Passenger name',walletPaidCents:300},
    {from:2,to:3,seats:[1,2],status:'booked'},
  ]}
const render=trip=>renderToStaticMarkup(createElement(BusSeatMap,{trip}))

test('availability counts seats on each leg, including seat reuse and wallet reservations',()=>{
  assert.deepEqual(segmentSeats(trip,1),{
    past:false,counts:{free:4,boarded:1,reserved:1},
    seats:['reserved','free','boarded','free','free','free'],
  })
  assert.deepEqual(segmentSeats(trip,2).counts,{free:3,reserved:2,boarded:1})
  assert.deepEqual(segmentSeats({...trip,tickets:[]},1).counts,{free:6,reserved:0,boarded:0})
})

test('history counts paid occupancy for completed and through journeys, ignoring missed or cancelled tickets',()=>{
  assert.deepEqual(segmentSeats(trip,0),{
    past:true,counts:{unused:3,used:3},
    seats:['used','used','used','unused','unused','unused'],
  })
  const finished={...trip,status:'completed',stopIndex:3,tickets:[
    {from:0,to:1,seats:[1,2],status:'completed',paidAt:1},
    {from:1,to:3,seats:[1],status:'completed',paidAt:2},
    {from:0,to:3,seats:[3],status:'completed'},
  ]}
  assert.deepEqual(segmentSeats(finished,1).counts,{unused:5,used:1})
  assert.match(render(finished),/Used · 2\/6/)
  assert.doesNotMatch(render(finished),/Free|On board|Reserved/)
  assert.equal(render({...trip,status:'cancelled'}),'')
})

test('seat map defaults to the current leg, labels the seats without rider data, and supports Urdu',()=>{
  const html=render(trip)
  assert.match(html,/<details .*<summary>.*Seat map.*Free · 4\/6/)
  assert.match(html,/<option value="1" selected="">2. Clifton → DHA · Current/)
  assert.match(html,/aria-label="Seat 3 · On board"/)
  assert.doesNotMatch(html,/Passenger name|<button/)
  const empty={...trip,status:'scheduled',capacity:80,tickets:[]}
  assert.match(render(empty),/Free · 80\/80/)
  chooseLanguage('ur')
  try {assert.match(render(empty),/نشستوں کا نقشہ/)}
  finally {chooseLanguage('en')}
})
