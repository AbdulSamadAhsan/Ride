import assert from 'node:assert/strict'
import {after,before,test} from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'
import {tripCalendar} from '../src/rides.js'
import {estimateTrip,routePoints} from '../shared/fare.mjs'
import {roundTripRoute} from '../shared/round-trip.mjs'

const plan={
  pickup:{name:'F-7 Markaz',address:'',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',address:'',lat:33.70778,lon:73.04964},
  when:Date.UTC(2027,0,8,10),vehicle:0,riders:1,
}
const endTime=link=>decodeURIComponent(link).match(/DTEND:([^\r]+)/)[1]
const stamp=when=>new Date(when).toISOString().replace(/[-:]|\.\d{3}/g,'')

let server
before(async()=>{
  server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true,include:[]},oxc:{jsx:{runtime:'automatic'}}})
})
after(async()=>{await server.close()})

test('the rental calendar follows the selected hours and keeps the booked duration on a tracked ride',async()=>{
  const {RideScreen}=await server.ssrLoadModule('/src/RideScreen.jsx')
  function reminder(props) {
    const html=renderToStaticMarkup(createElement(RideScreen,{
      plan,match:{autoDispatch:true},shareDialog:{},request:{},saved:[],rider:{name:'Tester'},pickupOptions:{},...props,
    }))
    return endTime(html.match(/href="(data:text\/calendar[^"]+)"/)[1])
  }
  assert.equal(reminder({kind:'rental',rentalHours:3}),'20270108T130000Z')
  assert.equal(reminder({kind:'rental',rentalHours:9}),'20270108T190000Z')
  const ride={id:'a'.repeat(24),plan,status:'accepted',service:{type:'rental',hours:3},
    driver:{name:'Ali',plate:'TEST-111',car:'White Alto'},quoteCents:95000}
  assert.equal(reminder({tracking:true,request:{active:true,ride}}),'20270108T130000Z')
  assert.equal(reminder({tracking:true,kind:'rental',rentalHours:1,
    request:{ride:{...ride,status:'cancelled',driver:undefined}}}),'20270108T110000Z')
})

test('ordinary calendars keep the route estimate and round trips include the return leg',()=>{
  const duration=estimateTrip(routePoints(plan)).minutes*60000
  assert.equal(endTime(tripCalendar(plan)),stamp(plan.when+duration))
  const returnAt=plan.when+2*3600000
  assert.equal(endTime(tripCalendar(roundTripRoute(plan),returnAt)),stamp(returnAt+
    estimateTrip([plan.dropoff,plan.pickup]).minutes*60000))
  assert.equal(tripCalendar({...plan,when:null},undefined,2),'')
})

test('only currently missing admin map tiles count toward the warning and retry after reconnection',async()=>{
  const {watchFailedTile}=await server.ssrLoadModule('/admin/src/ActiveRideMap.jsx')
  const events=new EventTarget(),retried=[]
  let missing=0
  const update=change=>{missing=change(missing)}
  const recovered=watchFailedTile(update,()=>retried.push('first'),events)
  const offScreen=watchFailedTile(update,()=>retried.push('second'),events)
  assert.equal(missing,2)
  events.dispatchEvent(new Event('online'))
  recovered()
  assert.equal(missing,1)
  events.dispatchEvent(new Event('online'))
  offScreen()
  assert.equal(missing,0)
  events.dispatchEvent(new Event('online'))
  assert.deepEqual(retried,['first','second','second'])
})
