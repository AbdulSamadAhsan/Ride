import assert from 'node:assert/strict'
import {after,before,test} from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'

let server,bookingCounts,listedTickets,BookingDirectory
before(async()=>{
  server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    logLevel:'silent',optimizeDeps:{noDiscovery:true,include:[]},oxc:{jsx:{runtime:'automatic'}}})
  ;({bookingCounts,listedTickets,BookingDirectory}=await server.ssrLoadModule('/src/BusBookings.jsx'))
})
after(async()=>{await server?.close()})

const current={id:'first',name:'Green line',city:'Karachi',plate:'ABC-012',departsAt:1800000000000,
  status:'boarding',stopIndex:1,stops:['Saddar','Clifton','DHA','Korangi'].map(name=>({name})),
  tickets:[
    {id:'ee000001',name:'Mina',status:'booked',seats:[12],from:2,to:3,totalCents:12000,walletPaidCents:12000},
    {id:'ee000002',name:'Aisha',status:'boarded',seats:[3],from:1,to:2,totalCents:12000,walkIn:true,paidAt:1},
    {id:'ee000003',name:'Bilal',status:'booked',seats:[1,2],from:1,to:3,totalCents:48000,walletPaidCents:25000},
    {id:'ee000004',name:'Farah',status:'cancelled',seats:[4],from:1,to:3,totalCents:24000,walletPaidCents:13000,
      walletRefundedAt:2,cancelledByDriver:true,cancelReason:'Change of plans'},
    {id:'ee000005',name:'Ali',status:'missed',seats:[5],from:0,to:1,totalCents:12000}
  ]}
const trips=[current,{...current,id:'past',status:'completed',departsAt:current.departsAt-86400000,
  tickets:[{...current.tickets[1],name:'Saad',id:'ff000001',status:'completed'}]}]
const passengers=search=>listedTickets(trips,search).map(row=>row.ticket.name)
const render=search=>renderToStaticMarkup(createElement(BookingDirectory,{trips,search}))

test('counts passengers, subtracting wallet payments and excluding past or already collected amounts',()=>{
  assert.deepEqual(bookingCounts(trips),{waiting:3,onboard:1,due:23000,active:1})
  assert.deepEqual(bookingCounts(trips.slice(1)),{waiting:0,onboard:0,due:0,active:0})
})
test('bookings prioritize boarding here and filter by seat, passenger, ticket, route and stop',()=>{
  assert.deepEqual(passengers({}),['Bilal','Aisha','Mina'])
  assert.deepEqual(passengers({filter:'here'}),['Bilal'])
  assert.deepEqual(passengers({query:'seat ۲'}),['Bilal'])
  assert.deepEqual(passengers({query:' #EE000001 '}),['Mina'])
  assert.deepEqual(passengers({query:'bILal'}),['Bilal'])
  assert.deepEqual(passengers({query:'korangi'}),['Bilal','Mina'])
  assert.deepEqual(passengers({filter:'walkIn',route:'past'}),['Saad'])
  assert.deepEqual(passengers({filter:'all',route:'unassigned'}),[])
})
test('booking actions follow the current stop and distinguish cash sales and wallet refunds',()=>{
  assert.match(render({filter:'here'}),/Wallet paid.*Cash due.*Check ticket.*Cancel booking/)
  assert.doesNotMatch(render({query:'Mina'}),/Check ticket/)
  const refunded=render({filter:'cancelled'})
  assert.match(refunded,/Cancelled by driver.*Change of plans.*Refunded to wallet/)
  assert.doesNotMatch(refunded,/Cash due|Cancel booking|Check ticket/)
  const sales=render({filter:'walkIn'})
  assert.match(sales,/Cash collected.*total received/)
  assert.doesNotMatch(sales,/Cancel booking|Check ticket/)
})

test('the driver can start an empty departure from Bookings and sell the first walk-in seat',()=>{
  const trip={...current,status:'scheduled',tickets:[],stopIndex:0}
  const display=(overrides={},offset=0,search={})=>renderToStaticMarkup(createElement(BookingDirectory,{
    trips:[{...trip,...overrides}],now:trip.departsAt+offset*60000,search,
  }))
  assert.match(display({},-30),/No advance booking required.*Start boarding/)
  assert.doesNotMatch(display(),/No matching bookings/)
  assert.match(display({status:'boarding'}),/Boarding at Saddar.*Sell walk-in seats/)
  assert.match(display({status:'boarding',stopIndex:1},10,{filter:'walkIn'}),/Boarding at Clifton.*Sell walk-in seats/)
  assert.match(display({},-1440),/Start boarding/)
  for(const html of [display({},121),display({earlierDeparturePending:true}),
    display({status:'cancelled'}),display({status:'completed'}),display({},0,{route:'other'})]) {
    assert.doesNotMatch(html,/Start boarding|Sell walk-in seats/)
  }
})

test('Bookings highlights the next run over an empty missed one and explains protected reservations',()=>{
  const early={...current,status:'scheduled',name:'Empty run',tickets:[],stops:[{name:'A',minutes:0},{name:'B',minutes:10}]}
  const due={...early,id:'due',name:'Hamza bus',departsAt:early.departsAt+900000,missedEmptyRuns:1}
  const markup=(trip,search={})=>renderToStaticMarkup(createElement(BookingDirectory,{
    trips:[early,trip],now:due.departsAt,search,
  }))
  assert.match(markup(due),/Hamza bus.*no passengers.*Start boarding/s)
  const blocked={...due,missedEmptyRuns:undefined,earlierDeparturePending:true,earlierTripId:early.id,
    earlierTripAt:early.departsAt,earlierTripReview:true}
  const visible=markup(blocked,{route:due.id})
  assert.match(visible,/still has reservations.*Open earlier trip/s)
  assert.doesNotMatch(visible,/Start boarding/)
  const other=markup({...blocked,heldByBus:true,earlierTripId:undefined},{route:due.id})
  assert.match(other,/Another driver/)
  assert.doesNotMatch(other,/Open earlier trip/)
})

test('walk-in button respects separate seat and standing limits on the current leg',()=>{
  const trip={...current,capacity:3,standingCapacity:2}
  const panel=()=>renderToStaticMarkup(createElement(BookingDirectory,{trips:[trip],search:{},now:current.departsAt}))
  assert.match(panel(),/Board standing passengers/)
  trip.tickets=[...current.tickets,{...current.tickets[1],id:'ee000010',seats:[],standingCount:2}]
  assert.equal(bookingCounts([trip]).onboard,3)
  assert.match(panel(),/Bus full/)
  trip.capacity=4
  assert.match(panel(),/Sell walk-in seats/)
})
