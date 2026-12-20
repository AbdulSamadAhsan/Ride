import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {busDriverGroups,busDriverRef} from '../admin/src/model.js'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {expireBuses,nextBusExpiry} from '../shared/bus.mjs'
import {removalTargets,removalKeys} from '../shared/bus-removal.mjs'

const token=()=>randomBytes(32).toString('hex')
const minute=60_000
const start=Date.UTC(2026,11,18,3)
const stops=[{name:'Saddar',minutes:0},{name:'Civic Centre',minutes:10},{name:'University Gate',minutes:25}]
const route=(driverId,fields={})=>({
  id:token().slice(0,24),revision:0,name:'University Express',city:'Karachi',plate:'BUS-101',
  status:'scheduled',driverId,capacity:8,fareCents:18550,departsAt:start+20*minute,stops,...fields,
})
const request=(trip,fields={})=>{
  const seats=fields.seats??[1]
  return {id:trip.id,revision:trip.revision,from:0,to:2,seats,expectedTotalCents:seats.length*trip.fareCents,
    requestId:token(),...fields}
}
const boarding=ticket=>({id:ticket.trip.id,ticketId:ticket.id,code:ticket.code,cashCents:ticket.totalCents})
const ride=()=>({action:'create',token:token(),plan:{pickup:{name:'Park',lat:31.77,lon:74.41},
  dropoff:{name:'Library',lat:31.80,lon:74.40},when:null,riders:1,vehicle:0}})

async function post(handler,body,expected=200) {
  const response=await handler(new Request('https://local.invalid/api',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  }))
  const raw=await response.text()
  const data=JSON.parse(raw)
  assert.ok([].concat(expected).includes(response.status),body.action+' HTTP '+response.status+' '+(data.error??''))
  assert.match(response.headers.get('cache-control'),/no-store/)
  if(!/^(register|login|resumeDriver|createStaff|adminAccounts|adminRegisterDriver|setSuspension|adminCreditWallet)/.test(body.action)) {
    // The admin top-up list carries the fleet's short directory reference.
    const checked=body.action==='adminOverview'?raw.replace(/"riderId":"[0-9a-f]{16}"/g,''):raw
    assert.doesNotMatch(checked,/"(?:owner|historyOwner|driverHash|sessionHash|locationSession|profile|riderId|riderKey|token|key|requestId|email|password)"\s*:/)
    if(!['bookBus','busTickets'].includes(body.action))assert.doesNotMatch(raw,/"code"\s*:/)
  }
  if(!response.ok)assert.equal(typeof data.error,'string')
  return data
}

// Authenticate once with the real account service, then give every test its
// own copy of the directory, controllable clock and conditional queue writes.
async function register() {
  const password=token()
  const settings={adminEmail:'office@example.test',adminPassword:await passwordRecord(password)}
  const storage=memoryAccounts(),now=()=>start
  const accounts=makeAccounts({storage,now,...settings})
  const dispatch=makeDispatch({accounts,now,read:async()=>({rides:[]})})
  const {key}=await post(dispatch,{action:'loginAdmin',email:settings.adminEmail,password})
  const staff={email:'finance@example.test',password:token()}
  await post(dispatch,{action:'createStaff',key,role:'finance',name:'Finance',password,email:staff.email,newPassword:staff.password})
  const staffSession=await post(dispatch,{action:'loginAdmin',...staff})
  const drivers=[],riders=[]
  for(const name of ['Zain','Amir']) {
    const driver={name,plate:'TEST-'+name.toUpperCase(),car:'Silver sedan',vehicle:0}
    const login={email:name+'@example.test',password:token()}
    const {token:id,key}=await post(dispatch,{action:'registerDriver',cnic:'12345-1234567-1',...login,driver})
    drivers.push({name,plate:driver.plate,auth:{token:id,key},login})
  }
  for(const name of ['Hassan','Mariam','Sana']) {
    const {token:id,key}=await post(dispatch,{action:'registerRider',name,email:name+'@example.test',password:token()})
    riders.push({name,auth:{token:id,riderId:id,riderKey:key}})
  }
  return {settings,key,staffKey:staffSession.key,drivers,riders,records:(await storage.read()).data}
}
const seed=register()

async function fixture({legacyPlate}={}) {
  const {settings,records,key,staffKey,drivers,riders}=await seed
  const storage=memoryAccounts()
  await storage.write(records,0)
  let time=start,queue={rides:[],archives:[],version:0},conflicts=0,beforeRead,onReservation
  const now=()=>time
  const dispatch=makeDispatch({
    accounts:makeAccounts({storage,now,...settings}),now,
    read:async()=>{
      const intervene=beforeRead
      beforeRead=undefined
      if(intervene)await intervene()
      return structuredClone(queue)
    },
    write:async(rides,version,snapshot)=>{
      if(conflicts>0) {conflicts--;return false}
      if(version!==queue.version)return false
      queue=structuredClone({...snapshot,rides,version:version+1})
      if(onReservation && queue.office?.fleetReservations?.length) {
        const intervene=onReservation
        onReservation=undefined
        await intervene()
      }
      return true
    },
  })
  // Admin actions must also work over the separately deployed admin gateway.
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  const send=(body,expected)=>post(dispatch,body,expected)
  const admin=(action,fields={},expected)=>post(gateway,{action,key,...fields},expected)
  const drive=(driver,action,fields={},expected)=>send({action,...driver.auth,walletTickets:true,...fields},expected)
  const rider=(user,action,fields={},expected)=>send({action,...user.auth,...fields},expected)
  const schedule=()=>send({action:'busSchedule'})
  const book=async(user,trip,fields={},expected)=>(await rider(user,'bookBus',request(trip,fields),expected)).ticket
  const tickets=async user=>(await rider(user,'busTickets')).tickets
  const directory=await admin('adminBusTrips')
  const crew=drivers.map(d=>({...d,id:directory.drivers.find(row=>row.plate===d.plate).id}))
  if(legacyPlate) {
    // Pre-existing departure from when both directories accepted the same plate.
    const driver=records.users.find(u=>u.driver.plate===crew[0].plate)
    const bus=route(crew[0].id,{revision:1,plate:legacyPlate,stopIndex:0,tickets:[],
      driverHash:driver.owner,driverName:driver.driver.name})
    queue.office={payments:[],cases:[],busTrips:[bus]}
  }
  const save=async trip=>(await admin('saveBusTrip',{trip})).trips.find(row=>row.id===trip.id)
  const publish=fields=>save(route(crew[0].id,fields))
  const begin=(trip,driver=crew[0],expected)=>drive(driver,'startBusTrip',{id:trip.id,revision:trip.revision},expected)
  const next=(trip,stopIndex,expected)=>drive(crew[0],'nextBusStop',{id:trip.id,stopIndex},expected)
  const board=(ticket,fields={},expected)=>drive(crew[0],'boardBus',{...boarding(ticket),...fields},expected)
  return {send,admin,drive,rider,schedule,book,tickets,save,publish,begin,next,board,crew,riders,staffKey,
    beforeRead:fn=>{beforeRead=fn},onReservation:fn=>{onReservation=fn},
    version:()=>queue.version,lose:n=>{conflicts=n},now,advance:minutes=>{time+=minutes*minute},tick:ms=>{time+=ms}}
}

test('Roam Bus starts empty, drafts stay private and an admin can publish and revise a departure',async()=>{
  const f=await fixture()
  assert.deepEqual((await f.admin('adminBusTrips')).trips,[])
  assert.deepEqual((await f.schedule()).trips,[])
  assert.deepEqual(await f.tickets(f.riders[0]),[])
  assert.equal(f.version(),0)
  const trip=route('',{plate:'',status:'draft'})
  const draft=await f.save(trip)
  assert.equal(draft.status,'draft')
  assert.deepEqual((await f.schedule()).trips,[])
  const scheduled={...trip,revision:draft.revision,status:'scheduled',plate:'BUS-500',driverId:f.crew[0].id}
  const published=await f.save(scheduled)
  assert.ok(published.revision>draft.revision)
  assert.equal(published.driverName,f.crew[0].name)
  const [publicTrip]=(await f.schedule()).trips
  assert.equal(publicTrip.id,trip.id)
  assert.equal(publicTrip.driverName,undefined)
  assert.equal(publicTrip.plate,undefined)
  assert.equal(publicTrip.driverId,undefined)
  assert.deepEqual(publicTrip.stops,stops)
  assert.equal(publicTrip.fareCents,18550)
  assert.deepEqual(publicTrip.taken,[[],[]])
  const edit=await f.save({...scheduled,revision:published.revision,fareCents:22000})
  await f.admin('saveBusTrip',{trip:{...scheduled,name:'Stale update'}},409)
  await f.book(f.riders[0],published,{},409)
  await f.book(f.riders[0],edit)
  await f.admin('saveBusTrip',{trip:{...scheduled,revision:edit.revision,fareCents:30000}},409)
  assert.equal((await f.schedule()).trips[0].fareCents,22000)
})

test('publishing validates each field and prevents overlapping driver or bus assignments',async()=>{
  const f=await fixture()
  const [driver,other]=f.crew
  const trip=route(driver.id)
  for(const fields of [
    {capacity:81},{capacity:0},{capacity:1.5},{fareCents:99},{fareCents:10000001},{fareCents:700.5},
    {status:'boarding'},{name:''},{city:''},{plate:''},{driverId:''},{driverId:'a'.repeat(16)},
    {stops:[stops[0]]},{stops:[stops[1],stops[2]]},{stops:[...stops,{name:'End',minutes:24}]},
    {stops:[stops[0],{name:'Saddar',minutes:5}]},{stops:[stops[0],{name:'End',minutes:721}]},
    {departsAt:start},{departsAt:start+181*24*60*minute},
  ])await f.admin('saveBusTrip',{trip:{...trip,...fields}},[400,409])
  assert.equal(f.version(),0)
  await f.save(trip)
  for(const fields of [{plate:'BUS-999'},{driverId:other.id}]) {
    await f.admin('saveBusTrip',{trip:route(driver.id,{...fields,departsAt:trip.departsAt+minute})},409)
  }
  const second=await f.publish({driverId:other.id,plate:'BUS-999'})
  assert.equal(second.driverId,other.id)
  assert.equal((await f.schedule()).trips.length,2)
})

test('staff, unrelated drivers, other riders and anonymous visitors cannot take over a bus or ticket',async()=>{
  const f=await fixture()
  const [driver,other]=f.crew
  const [rider,stranger]=f.riders
  const trip=await f.publish()
  const ticket=await f.book(rider,trip)
  const version=f.version()
  for(const action of ['adminBusTrips','saveBusTrip','cancelBusTrip','advanceBusTrip']) {
    for(const key of [f.staffKey,driver.auth.key,rider.auth.riderKey]) {
      await f.send({action,key,trip,id:trip.id,stopIndex:0,revision:trip.revision},[401,403])
    }
  }
  for(const action of ['busTickets','bookBus','cancelBusTicket']) {
    await f.send({action,token:rider.auth.token,id:ticket.id},[401,403])
    await f.send({action,...rider.auth,riderKey:stranger.auth.riderKey,id:ticket.id},[401,403])
  }
  await f.begin(trip,other,404)
  await f.drive(other,'boardBus',boarding(ticket),404)
  await f.drive(other,'nextBusStop',{id:trip.id,stopIndex:0},404)
  await f.rider(stranger,'cancelBusTicket',{id:ticket.id},404)
  assert.deepEqual((await f.drive(other,'driverBusTrips')).trips,[])
  assert.deepEqual(await f.tickets(stranger),[])
  for(const visible of [(await f.schedule()).trips[0],(await f.tickets(rider))[0].trip]) {
    assert.equal(visible.tickets,undefined)
    assert.equal(visible.collectedCents,undefined)
    assert.ok(!JSON.stringify(visible).includes(rider.name))
  }
  assert.equal(f.version(),version)
})

test('seat and leg validation rejects forged prices, bad selections and duplicate reservations',async()=>{
  const f=await fixture()
  const trip=await f.publish()
  const [rider]=f.riders
  for(const fields of [
    {from:1,to:1},{from:-1},{from:2,to:0},{to:3},{from:'0'},{seats:[]},{seats:[1,1]},
    {seats:[0]},{seats:[9]},{seats:['2']},{seats:[2.5]},{seats:[1,2,3,4,5,6,7]},
    {expectedTotalCents:0},{seats:[1,2],expectedTotalCents:trip.fareCents},{requestId:'bad'},
  ])await f.book(rider,trip,fields,[400,409])
  assert.deepEqual(await f.tickets(rider),[])
  const requestId=token()
  const fields={requestId,seats:[1,2],name:'Forged',paidAt:start,totalCents:1}
  f.lose(1)
  const ticket=await f.book(rider,trip,fields)
  assert.equal(ticket.totalCents,37100)
  assert.equal(ticket.name,rider.name)
  assert.equal(ticket.paidAt,undefined)
  assert.match(ticket.code,/^\d{6}$/)
  const replay=await f.book(rider,trip,fields)
  assert.equal(replay.id,ticket.id)
  assert.equal(replay.code,ticket.code)
  await f.book(rider,trip,{requestId,seats:[3]},409)
  await f.book(rider,trip,{seats:[3]},409)
  assert.equal((await f.tickets(rider)).length,1)
  assert.deepEqual((await f.schedule()).trips[0].taken,[[1,2],[1,2]])
})

test('signed timetable flags a duplicate booking only for the holder until cancellation',async()=>{
  const f=await fixture()
  const trip=await f.publish()
  const [rider,other]=f.riders
  const ticket=await f.book(rider,trip)
  await f.book(rider,trip,{seats:[2]},409)
  const listed=async user=>(await f.rider(user,'busSchedule')).trips[0]
  const guest=(await f.schedule()).trips[0]
  assert.equal(guest.hasTicket,undefined)
  assert.deepEqual(await listed(other),guest)
  assert.deepEqual(await listed(rider),{...guest,hasTicket:true})
  await f.rider(rider,'cancelBusTicket',{id:ticket.id})
  assert.equal((await listed(rider)).hasTicket,undefined)
  await f.book(rider,trip,{seats:[2]})
})

test('concurrent riders cannot oversell a seat, but disjoint legs can reuse the same seat',async()=>{
  const f=await fixture()
  const trip=await f.publish({capacity:1})
  const outcomes=await Promise.all(f.riders.slice(0,2).map(r=>f.book(r,trip,{to:1},[200,409])))
  assert.equal(outcomes.filter(Boolean).length,1)
  const loser=f.riders[outcomes.findIndex(t=>!t)]
  const second=await f.book(loser,trip,{from:1})
  assert.deepEqual(second.seats,[1])
  await f.book(f.riders[2],trip,{},409)
  assert.deepEqual((await f.schedule()).trips[0].taken,[[1],[1]])
  assert.equal((await f.admin('adminBusTrips')).trips[0].tickets.length,2)
})

test('cancelling before boarding releases seats, and operator cancellation preserves unpaid ticket history',async()=>{
  const f=await fixture()
  const trip=await f.publish()
  const [rider,other]=f.riders
  const first=await f.book(rider,trip)
  const cancelled=await f.rider(rider,'cancelBusTicket',{id:first.id})
  assert.equal(cancelled.ticket.status,'cancelled')
  assert.deepEqual((await f.schedule()).trips[0].taken,[[],[]])
  await f.book(other,trip)
  await f.admin('cancelBusTrip',{id:trip.id,revision:trip.revision})
  assert.deepEqual((await f.schedule()).trips,[])
  for(const user of [rider,other]) {
    const [ticket]=await f.tickets(user)
    assert.equal(ticket.status,'cancelled')
    assert.equal(ticket.code,undefined)
    assert.equal(ticket.paidAt,undefined)
  }
  assert.equal((await f.admin('adminBusTrips')).trips[0].collectedCents,0)
})

test('boarding checks the code, correct stop and exact cash, with one collection per valid ticket',async()=>{
  const f=await fixture()
  const trip=await f.publish()
  const [rider,other,last]=f.riders
  const account=(await f.admin('adminAccounts')).accounts.find(a=>a.role==='rider' && a.name===rider.name)
  await f.admin('adminCreditWallet',{id:token().slice(0,32),accountId:account.id,expectedBalanceCents:0,amountCents:50000})
  const wallet=await f.rider(rider,'wallet')
  assert.equal(wallet.walletBalanceCents,50000)
  const ticket=await f.book(rider,trip,{seats:[1,2],to:1})
  const later=await f.book(other,trip,{from:1})
  await f.book(last,trip,{seats:[3]})
  await f.board(ticket,{},409)
  const begun=await f.begin(trip)
  assert.equal(begun.trips[0].status,'boarding')
  assert.equal(begun.trips[0].stopIndex,0)
  const incorrect=ticket.code==='111111'?'222222':'111111'
  await f.board(ticket,{code:incorrect},400)
  await f.board(ticket,{cashCents:1},400)
  await f.board(later,{},409)
  const first=await f.board(ticket)
  assert.equal(first.trips[0].collectedCents,37100)
  const [receipt]=await f.tickets(rider)
  assert.equal(receipt.status,'boarded')
  assert.equal(receipt.paidAt,f.now())
  assert.equal(receipt.code,undefined)
  await f.board(ticket,{},409)
  await f.rider(rider,'cancelBusTicket',{id:ticket.id},409)
  await f.admin('cancelBusTrip',{id:trip.id,revision:trip.revision},409)
  await f.next(trip,0,409)
  f.advance(20)
  const atSecond=(await f.next(trip,0)).trips[0]
  assert.equal(atSecond.stopIndex,1)
  assert.equal(atSecond.collectedCents,37100)
  assert.equal((await f.tickets(rider))[0].status,'completed')
  assert.equal((await f.tickets(last))[0].status,'missed')
  await f.next(trip,0,409)
  await f.board(later)
  f.advance(10)
  const completed=(await f.next(trip,1)).trips[0]
  assert.equal(completed.status,'completed')
  assert.equal(completed.collectedCents,55650)
  assert.equal((await f.admin('adminBusTrips')).trips[0].collectedCents,55650)
  assert.equal((await f.tickets(other))[0].status,'completed')
  assert.deepEqual((await f.schedule()).trips,[])
  assert.deepEqual(await f.rider(rider,'wallet'),wallet)
  assert.deepEqual((await f.rider(rider,'riderHistory')).rides,[])
})

test('booking, cancellation and driver check-in respect the server clock, with owner recovery at stops',async()=>{
  const f=await fixture()
  const trip=await f.publish({departsAt:start+31*minute})
  const [first,second]=f.riders
  const ticket=await f.book(first,trip)
  await f.begin(trip)
  await f.next(trip,0,409)
  f.advance(31)
  await f.rider(first,'cancelBusTicket',{id:ticket.id},409)
  await f.book(second,trip,{seats:[2]},409)
  await f.book(second,trip,{from:1,seats:[2]})
  const next=await f.admin('advanceBusTrip',{id:trip.id,stopIndex:0})
  assert.equal(next.trips[0].stopIndex,1)
  assert.equal((await f.tickets(first))[0].status,'missed')
  f.advance(10)
  const result=await f.admin('advanceBusTrip',{id:trip.id,stopIndex:1})
  assert.equal(result.trips[0].status,'completed')
})

test('active bus service and regular rides exclude each other, then matching resumes automatically',async()=>{
  const f=await fixture()
  const [driver]=f.crew
  const list=()=>f.drive(driver,'list',{sessionAvailability:true,expectedPlate:driver.plate})
  const trip=await f.publish()
  await list()
  const {ride:{id}}=await f.send(ride())
  assert.equal((await list()).rides[0].id,id)
  await f.begin(trip)
  const paused=await list()
  assert.equal(paused.busDuty,true)
  assert.deepEqual(paused.rides,[])
  const [regular]=(await f.admin('adminLiveRides')).rides
  assert.ok(!regular.eligible.includes(driver.id))
  await f.drive(driver,'accept',{id},409)
  await f.admin('adminAssignDriver',{id,driverId:driver.id,expectedPlate:driver.plate,mode:'direct',
    expectedVersion:regular.version},409)
  f.advance(20)
  await f.next(trip,0)
  f.advance(10)
  await f.next(trip,1)
  assert.equal((await list()).rides[0].id,id)
  const next=await f.publish({departsAt:f.now()+25*minute})
  const {ride:assigned}=await f.send(ride())
  await list()
  await f.drive(driver,'accept',{id:assigned.id})
  await f.begin(next,driver,409)
})

test('early boarding respects departure order for the same driver or physical bus',async()=>{
  for(const share of ['driver','plate']) {
    const f=await fixture()
    const [first,other]=f.crew
    const driver=share==='driver'?first:other
    const early=await f.publish({departsAt:start+minute})
    const late=await f.publish({driverId:driver.id,plate:share==='plate'?'BUS 101':'BUS-202',departsAt:start+29*minute})
    await f.book(f.riders[0],early)
    const ticket=await f.book(f.riders[1],late)
    const pending=async()=> (await f.drive(driver,'driverBusTrips')).trips.find(t=>t.id===late.id).earlierDeparturePending
    assert.equal(await pending(),true)
    assert.match((await f.begin(late,driver,409)).error,/earlier departure/i)
    await f.drive(driver,'boardBus',boarding(ticket),409)
    await f.begin(early)
    await f.begin(late,driver,409)
    f.advance(1)
    await f.next(early,0)
    f.advance(10)
    await f.next(early,1)
    assert.equal(await pending(),undefined)
    await f.begin(late,driver)
    await f.drive(driver,'boardBus',boarding(ticket))
  }
})

test('cancellation clears the earlier duty and an admin cannot schedule before a bus already boarding',async()=>{
  const f=await fixture()
  const [first,other]=f.crew
  const early=await f.publish({departsAt:start+minute})
  const late=await f.publish({departsAt:start+29*minute})
  const independent=await f.publish({driverId:other.id,plate:'BUS-202',departsAt:start+29*minute})
  await f.begin(independent,other)
  await f.begin(late,first,409)
  await f.admin('cancelBusTrip',{id:early.id,revision:early.revision})
  await f.begin(late)
  await f.admin('saveBusTrip',{trip:route(first.id,{departsAt:start+minute})},409)
  assert.equal((await f.admin('adminBusTrips')).trips.length,3)
})

test('driver blocks and account suspensions also apply to new bus reservations and check-ins',async()=>{
  const f=await fixture()
  const [driver]=f.crew
  const [rider,other]=f.riders
  const trip=await f.publish()
  const {ride:{id}}=await f.send({...ride(),riderId:rider.auth.riderId,riderKey:rider.auth.riderKey})
  await f.drive(driver,'list',{sessionAvailability:true,expectedPlate:driver.plate})
  await f.drive(driver,'accept',{id})
  await f.rider(rider,'setDriverBlock',{id,driverId:driver.id,blocked:true})
  const guest=(await f.schedule()).trips
  assert.deepEqual(guest.map(t=>t.id),[trip.id])
  assert.deepEqual((await f.rider(rider,'busSchedule')).trips,[])
  assert.deepEqual((await f.rider(other,'busSchedule')).trips,guest)
  await f.rider(rider,'busSchedule',{token:other.auth.token},403)
  await f.rider(rider,'busSchedule',{riderKey:undefined},401)
  await f.book(rider,trip,{},403)
  await f.rider(rider,'setDriverBlock',{id,driverId:driver.id,blocked:false})
  assert.deepEqual((await f.rider(rider,'busSchedule')).trips,guest)
  const ticket=await f.book(rider,trip)
  const account=(await f.admin('adminAccounts')).accounts.find(a=>a.role==='rider' && a.name===rider.name)
  const suspend=(role,accountId)=>f.admin('setSuspension',{role,accountId,suspended:true,reason:'Registration review'})
  await suspend('rider',account.id)
  assert.equal((await f.tickets(rider))[0].id,ticket.id)
  await f.rider(rider,'cancelBusTicket',{id:ticket.id})
  await f.book(rider,trip,{},403)
  await suspend('driver',driver.id)
  await f.book(other,trip,{},409)
  await f.begin(trip,driver,403)
})

test('repeated wrong boarding codes are throttled per ticket and cannot collect cash',async()=>{
  const f=await fixture()
  const trip=await f.publish()
  const first=await f.book(f.riders[0],trip)
  const second=await f.book(f.riders[1],trip,{seats:[2]})
  await f.begin(trip)
  for(let i=0;i<5;i++)await f.board(first,{code:second.code},400)
  await f.board(first,{},429)
  assert.equal((await f.admin('adminBusTrips')).trips[0].collectedCents,0)
  await f.board(second)
  f.advance(1)
  const result=await f.board(first)
  assert.equal(result.trips[0].collectedCents,first.totalCents+second.totalCents)
})

test('an unstarted departure expires without leaving a valid boarding code or collecting cash',async()=>{
  const f=await fixture()
  const trip=await f.publish()
  const [rider]=f.riders
  const booking=await f.book(rider,trip)
  f.advance(20+120)
  assert.equal((await f.tickets(rider))[0].status,'booked')
  f.advance(1)
  const [ticket]=await f.tickets(rider)
  assert.equal(ticket.id,booking.id)
  assert.equal(ticket.status,'cancelled')
  assert.equal(ticket.trip.status,'cancelled')
  assert.equal(ticket.code,undefined)
  assert.equal(ticket.paidAt,undefined)
  for(const board of [await f.admin('adminBusTrips'),await f.drive(f.crew[0],'driverBusTrips')]) {
    assert.equal(board.trips[0].status,'cancelled')
    assert.equal(board.trips[0].tickets[0].status,'cancelled')
    assert.equal(board.trips[0].collectedCents,0)
  }
  await f.begin(trip,f.crew[0],409)
})

test('an older manifest cannot silently cancel or skip a newly reserved ticket',async()=>{
  const f=await fixture()
  const trip=await f.publish()
  const {id,revision}=trip
  const [driver]=f.crew
  await f.book(f.riders[0],trip)
  await f.admin('cancelBusTrip',{id,revision,expectedTicketCount:0},409)
  await f.begin(trip)
  await f.book(f.riders[1],trip,{seats:[2]})
  f.advance(20)
  const stale={id,stopIndex:0,expectedTicketCount:1}
  const version=f.version()
  await f.drive(driver,'nextBusStop',stale,409)
  await f.admin('advanceBusTrip',stale,409)
  assert.equal(f.version(),version)
  assert.equal((await f.tickets(f.riders[1]))[0].status,'booked')
  const updated=await f.drive(driver,'nextBusStop',{...stale,expectedTicketCount:2})
  assert.equal(updated.trips[0].stopIndex,1)
  assert.ok(updated.trips[0].tickets.every(t=>t.status==='missed'))
})

test('a bus driver’s delayed location update cannot take priority over available ride drivers',async()=>{
  const f=await fixture()
  const [driver,other]=f.crew
  const trip=await f.publish()
  const nearby={nearby:true,women:false,lat:31.77,lon:74.41}
  await f.drive(driver,'presence',nearby)
  await f.drive(other,'presence',{...nearby,lat:31.79})
  await f.begin(trip)
  await f.drive(driver,'presence',nearby,[200,409])
  const {ride:{id}}=await f.send({...ride(),priority:'nearby'})
  assert.deepEqual((await f.drive(driver,'list')).rides,[])
  assert.deepEqual((await f.drive(other,'list')).rides.map(r=>r.id),[id])
})

const pinnedStops=[
  {...stops[0],lat:24.8585,lon:67.0201},
  {...stops[1],lat:24.9,lon:67.0756},
  {...stops[2],lat:24.9378,lon:67.1124},
]
const gps={lat:24.8662,lon:67.0327,accuracy:22}
const tracking=(trip,fields={})=>({id:trip.id,revision:trip.revision,version:trip.locationVersion??0,
  ...(!fields.stop && gps),...fields})
const noTracking=data=>assert.doesNotMatch(JSON.stringify(data),/"(?:busPosition|pickupEta)"|24\.8662|67\.0327/)

test('the owner can add optional stop pins, with paired Pakistan coordinates carried through the gateway',async()=>{
  const f=await fixture()
  const pin=fields=>[stops[0],{...stops[1],...fields},stops[2]]
  for(const point of [{lat:24.9},{lon:67.0756},{lat:0,lon:0},{lat:24.9,lon:'67.0756'},{lat:91,lon:67.0756}]) {
    await f.admin('saveBusTrip',{trip:route(f.crew[0].id,{stops:pin(point)})},400)
  }
  const trip=await f.publish({stops:pin({...pinnedStops[1],note:'Private'})})
  const expected=[stops[0],pinnedStops[1],stops[2]]
  assert.deepEqual(trip.stops,expected)
  assert.deepEqual((await f.schedule()).trips[0].stops,expected)
  await f.book(f.riders[0],trip)
  assert.deepEqual((await f.tickets(f.riders[0]))[0].trip.stops,expected)
})

test('only the assigned driver can share a recent, accurate fix in the dispatch window',async()=>{
  const f=await fixture()
  const [driver,other]=f.crew
  const [rider,stranger]=f.riders
  const trip=await f.publish({stops:pinnedStops,departsAt:start+31*minute})
  await f.book(rider,trip)
  const share=(fields,expected)=>f.drive(driver,'busLocation',tracking(trip,fields),expected)
  const version=f.version()
  await share({},409)
  f.advance(1)
  await f.drive(other,'busLocation',tracking(trip),404)
  await f.rider(rider,'busLocation',tracking(trip),401)
  await share({revision:trip.revision+1},409)
  for(const bad of [{lat:0,lon:0},{lat:100},{lon:'67'},{accuracy:0},{accuracy:250.01},{accuracy:null}])
    await share(bad,400)
  assert.equal(f.version(),version)
  const before=(await f.tickets(rider))[0]
  assert.equal(before.busPosition,undefined)
  assert.equal(before.pickupEta.source,'schedule')
  assert.equal(before.pickupEta.at,trip.departsAt)
  f.advance(29)
  assert.deepEqual(await share({at:start,extra:'omit'}),{updated:true,version:0})
  const [ticket]=await f.tickets(rider)
  assert.deepEqual(ticket.busPosition,{...gps,at:f.now()})
  assert.equal(ticket.pickupEta.source,'gps')
  assert.equal(ticket.pickupEta.updatedAt,f.now())
  assert.ok(ticket.pickupEta.at>=f.now())
  const driverBoard=await f.drive(driver,'driverBusTrips')
  assert.equal(driverBoard.trips[0].sharingLocation,true)
  assert.equal(driverBoard.trips[0].locationVersion,0)
  noTracking(ticket.trip)
  for(const view of [driverBoard,await f.schedule(),await f.admin('adminBusTrips'),await f.tickets(stranger),
    await f.drive(other,'driverBusTrips'),await f.rider(rider,'riderHistory')])noTracking(view)
})

test('location is throttled, expires at one minute, and a stale sender cannot undo stop sharing',async()=>{
  const f=await fixture()
  const [driver]=f.crew
  const [rider]=f.riders
  const trip=await f.publish({stops:pinnedStops})
  await f.book(rider,trip)
  const share=(fields,expected)=>f.drive(driver,'busLocation',tracking(trip,fields),expected)
  const ticket=async()=>(await f.tickets(rider))[0]
  const manifest=async()=>(await f.drive(driver,'driverBusTrips')).trips[0]
  await share({accuracy:250})
  f.tick(9999)
  await share({},429)
  f.tick(1)
  await share()
  const position={...gps,at:f.now()}
  f.tick(59999)
  assert.deepEqual((await ticket()).busPosition,position)
  assert.equal((await manifest()).sharingLocation,true)
  f.tick(1)
  assert.equal((await ticket()).busPosition,undefined)
  assert.equal((await ticket()).pickupEta.source,'schedule')
  assert.ok(!(await manifest()).sharingLocation)
  await share()
  f.lose(1)
  assert.deepEqual(await share({stop:true}),{updated:true,version:1})
  assert.equal((await ticket()).busPosition,undefined)
  assert.equal((await manifest()).locationVersion,1)
  await share({},409)
  f.tick(10000)
  await share({version:1})
  await share({stop:true},409)
  assert.equal((await ticket()).busPosition.at,f.now())
})

test('boarding, missed pickups and reaching a destination independently control each rider’s live access',async()=>{
  const f=await fixture()
  const [first,later,missed]=f.riders
  const trip=await f.publish()
  const boardingNow=await f.book(first,trip,{to:1})
  const boardingLater=await f.book(later,trip,{from:1})
  await f.book(missed,trip,{seats:[2]})
  const share=expected=>f.drive(f.crew[0],'busLocation',tracking(trip),expected)
  const ticket=async rider=>(await f.tickets(rider))[0]
  f.advance(21)
  await f.begin(trip)
  assert.equal((await ticket(first)).pickupEta.source,'arrived')
  assert.equal((await ticket(later)).pickupEta.source,'progress')
  await share()
  await f.board(boardingNow)
  const aboard=await ticket(first)
  assert.equal(aboard.status,'boarded')
  assert.equal(aboard.pickupEta,undefined)
  assert.equal(aboard.busPosition.at,f.now())
  await f.next(trip,0)
  for(const rider of [first,missed])noTracking(await ticket(rider))
  const atStop=await ticket(later)
  assert.equal(atStop.pickupEta.source,'arrived')
  assert.equal(atStop.busPosition.at,f.now())
  await f.board(boardingLater)
  f.advance(9)
  await share()
  assert.equal((await ticket(later)).busPosition.at,f.now())
  await f.next(trip,1)
  noTracking(await ticket(later))
  await share(409)
})

test('passenger and operator cancellations immediately hide even a fresh fix',async()=>{
  const f=await fixture()
  const [first,second]=f.riders
  const trip=await f.publish()
  const {id}=await f.book(first,trip)
  await f.book(second,trip,{seats:[2]})
  await f.drive(f.crew[0],'busLocation',tracking(trip))
  noTracking(await f.rider(first,'cancelBusTicket',{id}))
  noTracking(await f.tickets(first))
  assert.equal((await f.tickets(second))[0].busPosition.at,f.now())
  await f.admin('cancelBusTrip',{id:trip.id,revision:trip.revision})
  noTracking(await f.tickets(second))
  await f.drive(f.crew[0],'busLocation',tracking(trip),409)
})

test('one physical bus has only one live position when two drivers share its schedule',async()=>{
  const f=await fixture()
  const [first,other]=f.crew
  const early=await f.publish({departsAt:start+minute})
  const late=await f.publish({driverId:other.id,plate:'BUS 101',departsAt:start+29*minute})
  await f.book(f.riders[0],late)
  const live=async()=> (await f.admin('adminLiveBuses')).trips.filter(t=>t.busPosition).map(t=>t.id)
  const share=(d,trip,expected)=>f.drive(d,'busLocation',tracking(trip,{
    shareWithFleet:true,lat:d===first?24.8662:24.9022}),expected)
  await share(other,late)
  await share(first,early,409)
  assert.deepEqual(await live(),[late.id])
  await f.begin(early)
  assert.equal((await f.tickets(f.riders[0]))[0].busPosition,undefined)
  await share(first,early)
  assert.deepEqual(await live(),[early.id])
  await share(other,late,409)
})

test('drivers may not transmit another rider’s trip or another active bus location',async()=>{
  const f=await fixture()
  const [driver]=f.crew
  const first=await f.publish({departsAt:start+minute})
  const second=await f.publish({departsAt:start+29*minute})
  await f.book(f.riders[0],second)
  await f.drive(driver,'busLocation',tracking(second))
  const {ride:{id}}=await f.send(ride())
  await f.drive(driver,'list',{sessionAvailability:true,expectedPlate:driver.plate})
  await f.drive(driver,'accept',{id})
  assert.equal((await f.tickets(f.riders[0]))[0].busPosition,undefined)
  const assigned=(await f.drive(driver,'driverBusTrips')).trips.find(t=>t.id===second.id)
  assert.equal(assigned.locationVersion,1)
  const share=()=>f.drive(driver,'busLocation',tracking(assigned),409)
  await share()
  await f.drive(driver,'cancelDriver',{id})
  await f.begin(first)
  await share()
  assert.equal((await f.tickets(f.riders[0]))[0].busPosition,undefined)
})

test('an owner can register a bus-only driver without a car and assign a different bus on each departure',async()=>{
  const f=await fixture()
  const driver={name:'Sara',busOnly:true}
  const credentials={email:'bus@example.test',password:token()}
  const registration={cnic:'12345-1234567-1',driver,...credentials}
  await f.send({action:'registerDriver',...registration},[400,403])
  await f.send({action:'adminRegisterDriver',key:f.staffKey,...registration},[401,403])
  const result=await f.admin('adminRegisterDriver',registration)
  assert.doesNotMatch(JSON.stringify(result),/"(?:token|key|password|session|driverHash|owner)"\s*:/)
  const account=result.accounts.find(a=>a.email===credentials.email)
  assert.equal(account.role,'driver')
  assert.equal(account.busOnly,true)
  assert.ok((await f.admin('adminAccounts')).accounts.find(a=>a.id===account.id).busOnly)
  // Bus-only accounts have no default plate, so registering another must
  // not trigger a false duplicate plate conflict.
  await f.admin('adminRegisterDriver',{cnic:'12345-1234567-1',email:'coach@example.test',password:token(),driver:{name:'Omar',busOnly:true}})
  const directory=(await f.admin('adminBusTrips')).drivers
  assert.equal(directory.find(d=>d.id===account.id).busOnly,true)
  const trip=await f.publish({driverId:account.id})
  const second=await f.publish({driverId:account.id,plate:'BUS-202',departsAt:start+90*minute})
  const session=await f.send({action:'loginDriver',...credentials})
  const profile={...driver,plate:'',car:'Bus',vehicle:null}
  assert.deepEqual(session.driver,profile)
  const captain={auth:{token:session.token,key:session.key}}
  const board=await f.drive(captain,'driverBusTrips')
  assert.deepEqual(board.trips.map(t=>t.plate),[trip.plate,second.plate])
  const fake={plate:'CAR-777',car:'White Suzuki',name:driver.name,vehicle:0}
  await f.drive(captain,'uploadDocument',{kind:'vehicle'},403)
  for(const action of ['list','updateDriver','addVehicle'])
    await f.drive(captain,action,{driver:fake,vehicle:0,expectedPlate:'',sessionAvailability:true},403)
  const {ride:{id}}=await f.send(ride())
  await f.drive(captain,'accept',{id,driver:fake,vehicle:0},403)
  assert.ok(!(await f.admin('adminLiveRides')).drivers.some(d=>d.driverId===account.id))
  const passenger=await f.book(f.riders[0],trip)
  assert.equal(passenger.trip.plate,trip.plate)
  await f.begin(trip,captain)
  await f.drive(captain,'busLocation',tracking(trip))
  assert.equal((await f.tickets(f.riders[0]))[0].busPosition.at,f.now())
  const checked=await f.drive(captain,'boardBus',boarding(passenger))
  assert.equal(checked.trips[0].collectedCents,passenger.totalCents)
  // Resuming upgrades the short-lived test login to a remembered session.
  assert.deepEqual((await f.drive(captain,'resumeDriver')).driver,profile)
  await f.drive(captain,'driverBusTrips',{},401)
})

test('live position belongs to one signed-in device and ends when that device signs out',async()=>{
  const f=await fixture()
  const [phone]=f.crew
  const {token,key}=await f.send({action:'loginDriver',...phone.login})
  const tablet={auth:{token,key}}
  const trip=await f.publish()
  await f.book(f.riders[0],trip)
  const position=async()=>(await f.tickets(f.riders[0]))[0].busPosition
  await f.drive(phone,'busLocation',tracking(trip))
  f.tick(15000)
  await f.drive(tablet,'busLocation',tracking(trip),409)
  await f.drive(tablet,'logoutDriver',{sessionAvailability:true})
  assert.equal((await position()).at,start)
  await f.drive(phone,'logoutDriver',{sessionAvailability:true})
  assert.equal(await position(),undefined)
  await f.drive(phone,'busLocation',tracking(trip),401)
})

test('switching sharing devices requires an explicit stop even when the previous fix has expired',async()=>{
  const f=await fixture()
  const [phone]=f.crew
  const {token,key}=await f.send({action:'loginDriver',...phone.login})
  const tablet={auth:{token,key}}
  const trip=await f.publish()
  const share=(driver,fields,expected)=>f.drive(driver,'busLocation',tracking(trip,fields),expected)
  await share(phone)
  f.advance(1)
  const [stale]=(await f.drive(tablet,'driverBusTrips')).trips
  assert.equal(stale.sharingLocation,false)
  assert.equal(stale.locationOnOtherDevice,true)
  await share(tablet,{},409)
  await share(tablet,{stop:true})
  await share(tablet,{version:1})
  f.advance(1)
  await share(phone,{},409)
  await share(phone,{version:1},409)
  await share(tablet,{version:1})
})

test('suspending a passenger or sharing driver hides live GPS on already-issued tickets',async()=>{
  const f=await fixture()
  const [rider,other]=f.riders
  const [driver]=f.crew
  const trip=await f.publish({stops:pinnedStops})
  await f.book(rider,trip)
  await f.book(other,trip,{seats:[2]})
  await f.drive(driver,'busLocation',tracking(trip))
  const ticket=async passenger=>(await f.tickets(passenger))[0]
  const account=(await f.admin('adminAccounts')).accounts.find(a=>a.role==='rider' && a.name===rider.name)
  const suspend=(role,accountId)=>f.admin('setSuspension',{role,accountId,suspended:true,reason:'Registration review'})
  assert.equal((await ticket(rider)).pickupEta.source,'gps')
  await suspend('rider',account.id)
  assert.equal((await ticket(rider)).busPosition,undefined)
  assert.equal((await ticket(rider)).pickupEta.source,'schedule')
  assert.equal((await ticket(other)).busPosition.at,f.now())
  await suspend('driver',driver.id)
  assert.equal((await ticket(other)).busPosition,undefined)
  await f.drive(driver,'busLocation',tracking(trip),403)
})

test('the bus driver directory and driver choices work before any departures exist',async()=>{
  const f=await fixture()
  async function register(email) {
    const {accounts}=await f.admin('adminRegisterDriver',{cnic:'12345-1234567-1',driver:{name:'Sara',busOnly:true},email,password:token()})
    return accounts.find(account=>account.email===email)
  }
  const first=await register('first@example.test')
  const second=await register('second@example.test')
  assert.notEqual(busDriverRef(first.id),busDriverRef(second.id))
  async function checkDrivers(expectedIds) {
    const feed=await f.admin('adminBusTrips')
    assert.deepEqual(feed.trips,[])
    const {busDrivers,rideDrivers}=busDriverGroups(feed.drivers)
    assert.deepEqual(busDrivers.map(driver=>driver.id),expectedIds)
    assert.deepEqual(rideDrivers.map(driver=>driver.id),f.crew.map(driver=>driver.id))
    const directory=(await f.admin('adminAccounts')).accounts.filter(a=>a.busOnly)
    assert.deepEqual(directory.map(d=>d.id).sort(),[first.id,second.id].sort())
    assert.deepEqual(directory.filter(d=>!d.suspended).map(d=>d.id).sort(),[...expectedIds].sort())
  }
  await checkDrivers([second.id,first.id])
  const setAccess=suspended=>f.admin('setSuspension',{role:'driver',accountId:second.id,suspended,reason:'Licence review'})
  await setAccess(true)
  await checkDrivers([first.id])
  await f.admin('saveBusTrip',{trip:route(second.id)},400)
  await setAccess(false)
  await checkDrivers([second.id,first.id])
  assert.equal((await f.publish({driverId:second.id})).driverId,second.id)
})

const vehicle=fields=>({id:token().slice(0,24),revision:0,plate:'KHI-803',capacity:32,driverId:'',...fields})
const busFields=({id,revision,plate,capacity})=>({busId:id,busRevision:revision,plate,capacity})
async function saveBus(f,bus) {
  const result=await f.admin('saveBus',{bus})
  return result.buses.find(b=>b.id===bus.id)
}
async function captain(f,name) {
  const credentials={email:name.toLowerCase()+'@example.test',password:token()}
  const {accounts}=await f.admin('adminRegisterDriver',{cnic:'12345-1234567-1',driver:{name,busOnly:true},...credentials})
  const {id}=accounts.find(a=>a.email===credentials.email)
  const session=await f.send({action:'loginDriver',...credentials})
  return {name,id,auth:{token:session.token,key:session.key}}
}

test('only the owner can register a bus, and its plate, capacity and default assignment are validated',async()=>{
  const f=await fixture()
  const bus=vehicle()
  const [driver]=f.crew
  assert.deepEqual((await f.admin('adminBusTrips')).buses,[])
  for(const key of [f.staffKey,driver.auth.key,f.riders[0].auth.riderKey]) {
    await f.send({action:'saveBus',key,bus},[401,403])
    await f.admin('saveBus',{key,bus},[401,403])
  }
  for(const change of [
    {id:'wrong'},{revision:-1},{revision:'0'},{plate:''},{plate:'A'},{plate:'A-'},{plate:'---'},{plate:'KHI/803'},
    {plate:'A'.repeat(21)},{capacity:0},{capacity:81},{capacity:2.5},{capacity:'8'},
    {driverId:driver.id},{driverId:'f'.repeat(16)},
  ])await f.admin('saveBus',{bus:{...bus,...change}},400)
  assert.equal(f.version(),0)
  const saved=await saveBus(f,{...bus,plate:' khi-803 ',driverName:'Forged',driverHash:token(),tickets:[{}]})
  assert.deepEqual(saved,{...bus,revision:1,driverName:''})
  const updated=await saveBus(f,{...saved,plate:'LHR 250',capacity:80})
  assert.equal(updated.revision,2)
  assert.equal(updated.plate,'LHR 250')
  assert.equal(updated.capacity,80)
  await f.admin('saveBus',{bus:{...saved,capacity:1}},409)
  assert.deepEqual((await f.admin('adminBusTrips')).buses,[updated])
  assert.deepEqual((await f.drive(driver,'driverBusTrips')).buses,[])
})

test('concurrent registry writes enforce normalized plate uniqueness and optimistic revision checks',async()=>{
  const f=await fixture()
  const create=plate=>f.admin('saveBus',{bus:vehicle({plate})},[200,409])
  const results=await Promise.all([create('KHI-803'),create('khi 803')])
  assert.equal(results.filter(r=>r.buses).length,1)
  const [one]=(await f.admin('adminBusTrips')).buses
  await f.admin('saveBus',{bus:vehicle({plate:'kHi803'})},409)
  const other=await saveBus(f,vehicle({plate:'BUS-395',capacity:1}))
  await f.admin('saveBus',{bus:{...other,plate:'Khi 803'}},409)
  const edit=capacity=>f.admin('saveBus',{bus:{...one,capacity}},[200,409])
  const edits=await Promise.all([edit(20),edit(30)])
  assert.equal(edits.filter(e=>e.buses).length,1)
  const {buses}=await f.admin('adminBusTrips')
  assert.equal(buses.length,2)
  assert.equal(buses.find(b=>b.id===one.id).revision,2)
  assert.deepEqual(buses.find(b=>b.id===other.id),other)
  assert.equal(f.version(),3)
})

test('registered departures require a current matching bus, while manual departures remain bookable',async()=>{
  const f=await fixture()
  const [first,second]=f.crew
  const bus=await saveBus(f,vehicle())
  const trip=route(first.id,busFields(bus))
  for(const change of [
    {busId:undefined},{busRevision:undefined},{busRevision:bus.revision+1},
    {busId:token().slice(0,24)},{plate:'OTHER-123'},{capacity:bus.capacity-1},
  ])await f.admin('saveBusTrip',{trip:{...trip,...change}},409)
  const edited=await saveBus(f,{...bus,capacity:33})
  await f.admin('saveBusTrip',{trip:{...trip,capacity:edited.capacity}},409)
  const linked=await f.save({...trip,...busFields(edited),plate:'khi 803'})
  assert.equal(linked.busId,bus.id)
  assert.equal(linked.busRevision,edited.revision)
  assert.equal(linked.plate,edited.plate)
  assert.equal(linked.capacity,edited.capacity)
  await f.admin('saveBusTrip',{trip:route(second.id,busFields(edited))},409)
  const legacy=await f.publish({plate:'LHR-650',driverId:second.id})
  const [a,b]=f.riders
  const reserved=await f.book(a,linked,{seats:[edited.capacity]})
  assert.equal(reserved.trip.driverName,first.name)
  assert.equal((await f.book(b,legacy)).trip.plate,legacy.plate)
  const timetable=await f.schedule()
  assert.equal(timetable.trips.length,2)
  for(const data of [timetable,reserved,await f.tickets(a),await f.tickets(b)]) {
    const raw=JSON.stringify(data)
    assert.doesNotMatch(raw,/"(?:buses|busId|busRevision|driverUnavailable)"\s*:/)
    assert.ok(!raw.includes(bus.id))
  }
})

test('registering a legacy plate preserves reservations and binds subsequent manual departures',async()=>{
  const f=await fixture()
  const legacy=await f.publish({plate:'KHI 803',capacity:8})
  const ticket=await f.book(f.riders[0],legacy,{seats:[8]})
  await f.admin('saveBus',{bus:vehicle({capacity:7})},409)
  const bus=await saveBus(f,vehicle({capacity:10}))
  assert.deepEqual((await f.admin('adminBusTrips')).trips[0].tickets[0].seats,[8])
  assert.deepEqual((await f.tickets(f.riders[0]))[0],ticket)
  await f.admin('saveBus',{bus:{...bus,plate:'NEW-478'}},409)
  const manual=route(f.crew[1].id,{plate:'khi803',capacity:bus.capacity})
  await f.admin('saveBusTrip',{trip:manual},409)
  const later={...manual,departsAt:legacy.departsAt+60*minute}
  for(const capacity of [8,11])await f.admin('saveBusTrip',{trip:{...later,capacity}},409)
  const linked=await f.save(later)
  assert.equal(linked.busId,bus.id)
  assert.equal(linked.busRevision,bus.revision)
  assert.equal(linked.plate,bus.plate)
  assert.equal(linked.driverId,manual.driverId)
  await f.book(f.riders[1],legacy,{seats:[9]},400)
  assert.deepEqual((await f.book(f.riders[1],linked,{seats:[10]})).seats,[10])
})

test('a bus default can change independently of scheduled, boarded and paid tickets',async()=>{
  const f=await fixture()
  const first=await captain(f,'Ayesha')
  const second=await captain(f,'Usman')
  const duties=driver=>f.drive(driver,'driverBusTrips')
  const bus=await saveBus(f,vehicle({driverId:first.id}))
  assert.equal(bus.driverName,first.name)
  const assigned=[{plate:bus.plate,capacity:bus.capacity}]
  assert.deepEqual((await duties(first)).buses,assigned)
  assert.deepEqual((await duties(second)).buses,[])
  const trip=await f.publish({...busFields(bus),driverId:first.id})
  const passenger=await f.book(f.riders[0],trip,{seats:[bus.capacity]})
  const checkLocked=async current=>{
    for(const fields of [{plate:'BUS-208'},{capacity:31}])
      await f.admin('saveBus',{bus:{...current,...fields}},409)
  }
  await checkLocked(bus)
  f.lose(1)
  const reassigned=await saveBus(f,{...bus,driverId:second.id})
  assert.equal(reassigned.driverName,second.name)
  assert.equal(reassigned.revision,bus.revision+1)
  assert.deepEqual((await f.admin('adminBusTrips')).buses,[reassigned])
  assert.deepEqual((await duties(first)).buses,[])
  assert.deepEqual((await duties(second)).buses,assigned)
  assert.deepEqual((await duties(second)).trips,[])
  assert.equal((await duties(first)).trips[0].id,trip.id)
  assert.deepEqual((await f.tickets(f.riders[0]))[0],passenger)
  await f.begin(trip,second,404)
  await f.begin(trip,first)
  await checkLocked(reassigned)
  const cleared=await saveBus(f,{...reassigned,driverId:''})
  assert.equal(cleared.driverName,'')
  assert.deepEqual((await duties(second)).buses,[])
  const checked=await f.drive(first,'boardBus',boarding(passenger))
  assert.equal(checked.trips[0].collectedCents,passenger.totalCents)
  f.advance(20)
  await f.drive(first,'nextBusStop',{id:trip.id,stopIndex:0})
  f.advance(10)
  await f.drive(first,'nextBusStop',{id:trip.id,stopIndex:1})
  const modified=await saveBus(f,{...cleared,plate:'BUS-222',capacity:8})
  assert.equal(modified.plate,'BUS-222')
  const [receipt]=await f.tickets(f.riders[0])
  assert.equal(receipt.status,'completed')
  assert.equal(receipt.trip.plate,bus.plate)
  assert.equal(receipt.trip.driverName,first.name)
  assert.equal(receipt.trip.capacity,bus.capacity)
  assert.equal(receipt.totalCents,passenger.totalCents)
})

test('a suspended bus driver is flagged on the registry, and a different driver may cover one departure',async()=>{
  const f=await fixture()
  const regular=f.crew[0]
  const assigned=await captain(f,'Fatima')
  const bus=await saveBus(f,vehicle({driverId:assigned.id}))
  const trip=await f.publish({...busFields(bus),driverId:regular.id})
  assert.equal(trip.driverId,regular.id)
  assert.equal((await f.admin('adminBusTrips')).buses[0].driverId,assigned.id)
  assert.deepEqual((await f.drive(assigned,'driverBusTrips')).trips,[])
  assert.deepEqual((await f.drive(regular,'driverBusTrips')).buses,[])
  const access=suspended=>f.admin('setSuspension',{role:'driver',accountId:assigned.id,
    suspended,reason:'Licence review'})
  await access(true)
  const feed=await f.admin('adminBusTrips')
  assert.equal(feed.buses[0].driverUnavailable,true)
  assert.equal(feed.buses[0].driverId,assigned.id)
  assert.ok(!feed.drivers.some(d=>d.id===assigned.id))
  await f.admin('saveBus',{bus:vehicle({plate:'ABC-479',driverId:assigned.id})},400)
  await f.drive(assigned,'driverBusTrips',{},403)
  const ticket=await f.book(f.riders[0],trip)
  assert.equal(ticket.trip.driverName,regular.name)
  await access(false)
  assert.ok(!(await f.admin('adminBusTrips')).buses[0].driverUnavailable)
})

test('a linked draft cannot silently publish stale vehicle details after a plate or capacity change',async()=>{
  const f=await fixture()
  const original=await saveBus(f,vehicle())
  const draft=await f.save(route(f.crew[0].id,{status:'draft',...busFields(original)}))
  const changed=await saveBus(f,{...original,plate:'RWP-202',capacity:25})
  const publish={...draft,status:'scheduled'}
  await f.admin('saveBusTrip',{trip:publish},409)
  await f.admin('saveBusTrip',{trip:{...publish,busId:undefined,busRevision:undefined}},409)
  const [unchanged]=(await f.admin('adminBusTrips')).trips
  assert.equal(unchanged.status,'draft')
  assert.equal(unchanged.plate,original.plate)
  const ready=await f.save({...publish,...busFields(changed)})
  assert.equal(ready.plate,changed.plate)
  assert.equal(ready.capacity,25)
  assert.equal(ready.driverId,draft.driverId)
})

async function fund(f,rider,amountCents) {
  const account=(await f.admin('adminAccounts')).accounts.find(a=>a.role==='rider' && a.name===rider.name)
  await f.admin('adminCreditWallet',{id:token().slice(0,32),accountId:account.id,expectedBalanceCents:0,amountCents})
}
const payWallet=expectedWalletCents=>({useWallet:true,expectedWalletCents})
const balance=async(f,rider)=>(await f.rider(rider,'wallet')).walletBalanceCents
const busEntries=async(f,rider)=>(await f.rider(rider,'riderHistory',{walletOnly:true})).topUps
  .filter(t=>['bus','busRefund'].includes(t.method))

test('bus checkout verifies wallet splits and commits seats and payment once, even on retry',async()=>{
  const f=await fixture()
  const trip=await f.publish({segmentCents:[5050,13500]})
  const [rider,other]=f.riders
  await fund(f,rider,8901)
  await fund(f,other,20000)
  const payment={requestId:token(),seats:[1,2],to:1,expectedTotalCents:10100,...payWallet(8901)}
  await f.book(rider,trip,{...payment,useWallet:false},400)
  await f.book(rider,trip,{...payment,expectedWalletCents:999999},400)
  await f.book(rider,trip,{...payment,expectedWalletCents:8900},409)
  await f.book(rider,trip,{...payment,expectedWalletCents:0},400)
  assert.equal(await balance(f,rider),8901)
  f.lose(2)
  const ticket=await f.book(rider,trip,payment)
  assert.equal(ticket.walletPaidCents,8901)
  assert.equal(ticket.totalCents,10100)
  assert.equal(ticket.paidAt,undefined)
  assert.deepEqual(await f.book(rider,trip,payment),ticket)
  await f.book(rider,trip,{...payment,expectedWalletCents:0,useWallet:false},409)
  await f.book(other,trip,payment,409)
  assert.equal(await balance(f,rider),0)
  assert.equal(await balance(f,other),20000)
  assert.deepEqual((await busEntries(f,rider)).map(t=>t.amountCents),[-8901])
  const paid=await f.book(other,trip,{seats:[3],...payWallet(18550)})
  assert.equal(await balance(f,other),1450)
  const [oldTab]=(await f.drive(f.crew[0],'startBusTrip',{id:trip.id,revision:trip.revision,walletTickets:undefined})).trips
  assert.equal(oldTab.collectedCents,0)
  assert.deepEqual(oldTab.tickets.map(t=>t.totalCents),[1199,0])
  await f.board(ticket,{},400)
  await f.board(paid,{cashCents:1},400)
  await f.board(ticket,{cashCents:1199})
  const tripView=(await f.board(paid,{cashCents:0})).trips[0]
  assert.equal(tripView.collectedCents,28650)
  assert.equal(tripView.walletCollectedCents,27451)
  assert.deepEqual(tripView.tickets.map(t=>t.walletPaidCents),[8901,18550])
  const [legacy]=(await f.drive(f.crew[0],'driverBusTrips',{walletTickets:undefined})).trips
  assert.equal(legacy.collectedCents,1199)
  assert.deepEqual(legacy.tickets.map(t=>t.totalCents),[1199,0])
  const [admin]=(await f.admin('adminBusTrips')).trips
  assert.equal(admin.collectedCents,28650)
  assert.equal(admin.walletCollectedCents,27451)
  await f.board(paid,{cashCents:0},409)
  await f.rider(rider,'cancelBusTicket',{id:ticket.id},409)
  await f.admin('cancelBusTrip',{id:trip.id,revision:trip.revision},409)
  f.advance(141)
  assert.equal(await balance(f,rider),0)
  assert.equal(await balance(f,other),1450)
  assert.equal((await busEntries(f,other)).length,1)
})

test('a rider cancellation and fleet cancellation refund only unused wallet amounts exactly once',async()=>{
  const f=await fixture()
  const [rider,other]=f.riders
  const trip=await f.publish()
  await fund(f,rider,20000)
  await fund(f,other,10000)
  const first=await f.book(rider,trip,payWallet(18550))
  const second=await f.book(other,trip,{seats:[2],...payWallet(10000)})
  await f.rider(other,'cancelBusTicket',{id:first.id},404)
  f.tick(1)
  f.lose(2)
  const {ticket}=await f.rider(rider,'cancelBusTicket',{id:first.id})
  assert.equal(ticket.walletRefundedAt,f.now())
  assert.equal(ticket.code,undefined)
  await f.rider(rider,'cancelBusTicket',{id:first.id})
  assert.equal(await balance(f,rider),20000)
  assert.equal(await balance(f,other),0)
  await f.admin('cancelBusTrip',{id:trip.id,revision:trip.revision})
  assert.equal((await f.tickets(other))[0].id,second.id)
  assert.equal((await f.tickets(other))[0].walletRefundedAt,f.now())
  f.advance(141)
  for(const [user,amount] of [[rider,18550],[other,10000]]) {
    const items=await busEntries(f,user)
    assert.deepEqual(items.map(t=>t.amountCents),[amount,-amount])
    assert.doesNotMatch(JSON.stringify(items),/ticketId|autoRefundAt/)
  }
  assert.equal(await balance(f,other),10000)
  assert.equal(await balance(f,rider),20000)
  const overview=await f.admin('adminOverview')
  assert.ok(!overview.topUps.some(t=>t.method.startsWith('bus')))
})

test('missed pickup refunds only that stop, including a ticket purchased after boarding opened',async()=>{
  const f=await fixture()
  const [first,later]=f.riders
  const trip=await f.publish()
  for(const r of [first,later])await fund(f,r,5500)
  await f.book(first,trip,{to:1,...payWallet(5500)})
  await f.begin(trip)
  await f.book(later,trip,{from:1,...payWallet(5500)})
  f.advance(20)
  await f.next(trip,0)
  assert.equal(await balance(f,first),5500)
  assert.equal(await balance(f,later),0)
  const [ticket]=await f.tickets(first)
  assert.equal(ticket.status,'missed')
  assert.equal(ticket.walletRefundedAt,f.now())
  f.advance(121)
  assert.equal(await balance(f,later),0)
  await f.admin('advanceBusTrip',{id:trip.id,stopIndex:1})
  assert.equal(await balance(f,later),5500)
  assert.equal((await busEntries(f,later)).length,2)
})

test('an unstarted departure refunds at expiry even if the wallet is read before the next bus write',async()=>{
  const f=await fixture()
  const [rider]=f.riders
  const trip=await f.publish()
  await fund(f,rider,6000)
  await f.book(rider,trip,payWallet(6000))
  f.advance(140)
  assert.equal(await balance(f,rider),0)
  f.tick(1)
  assert.equal(await balance(f,rider),6000)
  const projected=await busEntries(f,rider)
  assert.deepEqual(projected.map(t=>t.amountCents),[6000,-6000])
  assert.equal((await f.tickets(rider))[0].walletRefundedAt,trip.departsAt+120*minute)
  await f.begin(trip,undefined,409)
  await f.publish({departsAt:f.now()+minute})
  assert.deepEqual(await busEntries(f,rider),projected)
  assert.equal(await balance(f,rider),6000)
})

test('a bus ticket cannot spend credit held by a regular ride or a concurrent booking',async()=>{
  const f=await fixture()
  const [rider]=f.riders
  await fund(f,rider,1505)
  const first=await f.publish()
  const later=await f.publish({departsAt:start+60*minute})
  const booking={...rider.auth,...ride(),historyToken:rider.auth.token,expectedWalletCents:1505}
  await f.send(booking)
  await f.book(rider,first,payWallet(1505),409)
  await f.send({...booking,action:'cancel'})
  const results=await Promise.all([first,later].map(t=>f.book(rider,t,payWallet(1505),[200,409])))
  assert.equal(results.filter(Boolean).length,1)
  assert.equal(await balance(f,rider),0)
  assert.equal((await busEntries(f,rider)).length,1)
})


test('calendar plans, offline choices and eligibility survive unrelated driver check-ins and edits',async()=>{
  const f=await fixture()
  const bus=await captain(f,'Nadia')
  const [online,offline]=f.crew
  const list=d=>f.drive(d,'list',{sessionAvailability:true,expectedPlate:d.plate})
  const calendar=async()=> (await f.drive(bus,'driverShifts')).shifts
  const {shifts}=await f.drive(bus,'saveDriverShift',{startsAt:start+minute,endsAt:start+60*minute,weeks:4})
  await list(online)
  await f.drive(offline,'setDriverAvailability',{online:false})
  await f.send(ride())
  assert.deepEqual(await calendar(),shifts)
  const eligible=async()=> (await f.admin('adminLiveRides')).rides[0].eligible
  assert.deepEqual(await eligible(),[online.id])
  const [first,...rest]=shifts
  await f.drive(bus,'cancelDriverShift',{id:first.id,revision:first.revision})
  assert.deepEqual(await eligible(),[online.id])
  assert.equal((await list(offline)).online,false)
  f.advance(2)
  await list(online)
  assert.deepEqual(await calendar(),rest)
})

test('suspension after initial bus authorization prevents opening boarding or assigning a driver',async()=>{
  for(const operation of ['start','assign','register']) {
    const f=await fixture()
    const driver=operation==='register'?await captain(f,'Hira'):f.crew[0]
    const trip=operation==='start'?await f.publish():route(driver.id)
    f.beforeRead(()=>f.admin('setSuspension',{role:'driver',accountId:driver.id,suspended:true,reason:'Registration review'}))
    if(operation==='start')await f.begin(trip,driver,[403,409])
    if(operation==='assign')await f.admin('saveBusTrip',{trip},[400,409])
    if(operation==='register')await f.admin('saveBus',{bus:{id:trip.id,revision:0,capacity:8,plate:trip.plate,driverId:driver.id}},[400,409])
    const state=await f.admin('adminBusTrips')
    assert.equal(state.buses.length,0)
    assert.deepEqual(state.trips.map(t=>t.status),operation==='start'?['scheduled']:[])
  }
})

test('a seat released after a rider suspension cannot be sold to the suspended rider or debit their wallet',async()=>{
  const f=await fixture(),[rider,other]=f.riders
  const trip=await f.publish({capacity:1})
  const ticket=await f.book(other,trip)
  const account=(await f.admin('adminAccounts')).accounts.find(a=>a.role==='rider' && a.name===rider.name)
  const change={role:'rider',accountId:account.id,suspended:true,reason:'Registration review'}
  await fund(f,rider,11223)
  f.beforeRead(async()=>{
    await f.admin('setSuspension',change)
    await f.rider(other,'cancelBusTicket',{id:ticket.id})
  })
  await f.book(rider,trip,payWallet(11223),403)
  await f.admin('setSuspension',{...change,suspended:false})
  f.onReservation(async()=>{
    await f.book(rider,trip,payWallet(11223),409)
    await f.send({...ride(),riderId:rider.auth.riderId,riderKey:rider.auth.riderKey},409)
  })
  await f.admin('setSuspension',change)
  assert.deepEqual(await f.tickets(rider),[])
  assert.equal(await balance(f,rider),11223)
  assert.deepEqual((await f.schedule()).trips[0].taken,[[],[]])
  await f.admin('setSuspension',{...change,suspended:false})
  await f.book(rider,trip,payWallet(11223))
  assert.equal(await balance(f,rider),0)
})

test('a suspension during boarding blocks cash collection, stop progress and missed pickup refunds',async()=>{
  for(const op of ['board','advance']) {
    const f=await fixture(),[rider]=f.riders,[driver]=f.crew
    const trip=await f.publish()
    await fund(f,rider,11223)
    const ticket=await f.book(rider,trip,payWallet(11223))
    await f.begin(trip)
    if(op==='advance')f.advance(20)
    f.beforeRead(()=>f.admin('setSuspension',{role:'driver',accountId:driver.id,suspended:true,reason:'Registration review'}))
    if(op==='board')await f.board(ticket,{cashCents:7327},409)
    else await f.next(trip,0,409)
    const [manifest]=(await f.admin('adminBusTrips')).trips
    assert.equal(manifest.driverUnavailable,true)
    assert.equal(manifest.tickets[0].status,'booked')
    assert.equal(manifest.stopIndex,0)
    assert.equal(manifest.collectedCents,0)
    assert.equal(await balance(f,rider),0)
  }
})

test('a pending driver suspension protects boarding, seat payments and admin assignments until release',async()=>{
  const f=await fixture()
  const [driver,other]=f.crew
  const [rider]=f.riders
  const trip=await f.publish()
  await fund(f,rider,5500)
  let checked=false
  f.onReservation(async()=>{
    await f.begin(trip,driver,409)
    await f.book(rider,trip,payWallet(5500),409)
    await f.admin('saveBusTrip',{trip:route(driver.id,{departsAt:start+60*minute})},409)
    await f.publish({driverId:other.id,plate:'OTHER-123'})
    checked=true
  })
  await f.admin('setSuspension',{role:'driver',accountId:driver.id,suspended:true,reason:'Registration review'})
  assert.equal(checked,true)
  assert.equal(await balance(f,rider),5500)
  assert.deepEqual(await f.tickets(rider),[])
  assert.deepEqual((await f.admin('adminBusTrips')).trips.map(t=>t.status),['scheduled','scheduled'])
  await f.admin('setSuspension',{role:'driver',accountId:driver.id,suspended:false})
  await f.book(rider,trip,payWallet(5500))
  await f.begin(trip,driver)
})

test('suspended bus drivers pause public bookings while preserving existing tickets and unrelated departures',async()=>{
  const f=await fixture()
  const [driver,other]=f.crew
  const affected=await f.publish()
  const unaffected=await f.publish({driverId:other.id,plate:'OTHER-123'})
  const ticket=await f.book(f.riders[0],affected)
  const change={role:'driver',accountId:driver.id,suspended:true,reason:'Temporary review'}
  await f.admin('setSuspension',{...change,durationMinutes:5})
  assert.deepEqual((await f.schedule()).trips.map(t=>t.id),[unaffected.id])
  assert.equal((await f.admin('adminBusTrips')).trips.find(t=>t.id===affected.id).driverUnavailable,true)
  assert.equal((await f.tickets(f.riders[0]))[0].id,ticket.id)
  await f.book(f.riders[1],affected,{seats:[2]},409)
  f.advance(5)
  assert.ok((await f.schedule()).trips.some(t=>t.id===affected.id))
  await f.admin('setSuspension',change)
  assert.deepEqual((await f.schedule()).trips.map(t=>t.id),[unaffected.id])
  await f.admin('setSuspension',{...change,suspended:false})
  assert.equal((await f.schedule()).trips.length,2)
  await f.book(f.riders[1],affected,{seats:[2]})
})

test('new plates cannot double as bus plates or registered ride vehicles in either direction',async()=>{
  const f=await fixture()
  const [driver]=f.crew
  const expectedPlate=driver.plate
  const car=plate=>({car:'Blue Alto',plate,name:'Sana',vehicle:0})
  await f.drive(driver,'addVehicle',{expectedPlate,driver:car('KHI-777')})
  for(const plate of ['test zain','ＫＨＩ ７７７']) {
    await f.admin('saveBus',{bus:vehicle({plate})},409)
    await f.admin('saveBusTrip',{trip:route(driver.id,{plate})},409)
  }
  const bus=await saveBus(f,vehicle())
  await f.publish({plate:'BUS-888'})
  for(const plate of ['khi 803','ＢＵＳ８８８']) {
    const registration={cnic:'12345-1234567-1',driver:car(plate),email:'guest@example.test',password:token()}
    await f.send({action:'registerDriver',...registration},409)
    await f.admin('adminRegisterDriver',registration,409)
    await f.drive(driver,'updateDriver',{expectedPlate,driver:car(plate)},409)
    await f.drive(driver,'addVehicle',{expectedPlate,driver:car(plate)},409)
  }
  await f.admin('saveBus',{bus:{...bus,plate:'khi777'}},409)
})

test('a legacy duplicate plate is blocked during boarding for both admin and driver, then released',async()=>{
  const f=await fixture({legacyPlate:'TEST AMIR'})
  const [,driver]=f.crew
  const [trip]=(await f.admin('adminBusTrips')).trips
  const list=()=>f.drive(driver,'list',{sessionAvailability:true,expectedPlate:driver.plate})
  const {ride:{id}}=await f.send(ride())
  assert.equal((await list()).rides[0].id,id)
  await f.begin(trip)
  const paused=await list()
  assert.equal(paused.busVehicleBusy,true)
  assert.deepEqual(paused.rides,[])
  await f.drive(driver,'accept',{id},409)
  const [item]=(await f.admin('adminLiveRides')).rides
  assert.ok(!item.eligible.includes(driver.id))
  await f.admin('adminAssignDriver',{id,mode:'direct',driverId:driver.id,expectedPlate:driver.plate,expectedVersion:item.version},409)
  await f.admin('cancelBusTrip',{id:trip.id,revision:trip.revision})
  assert.equal((await list()).rides[0].id,id)
})

test('a shared legacy plate can only begin one active assignment, regardless of commit order',async()=>{
  for(const order of ['ride','bus','concurrent']) {
    const f=await fixture({legacyPlate:'TEST AMIR'})
    const [busDriver,driver]=f.crew
    const [trip]=(await f.admin('adminBusTrips')).trips
    const {ride:{id}}=await f.send(ride())
    await f.drive(driver,'list',{sessionAvailability:true,expectedPlate:driver.plate})
    const begin=()=>f.begin(trip,busDriver,[200,409])
    const accept=()=>f.drive(driver,'accept',{id},[200,409])
    if(order==='concurrent')await Promise.all([accept(),begin()])
    else if(order==='ride') {await accept();await begin()}
    else {await begin();await accept()}
    const active=(await f.admin('adminLiveRides')).rides[0].status==='accepted'
    const boarding=(await f.admin('adminBusTrips')).trips[0].status==='boarding'
    assert.notEqual(active,boarding)
    if(order!=='concurrent')assert.equal(active,order==='ride')
  }
})

test('a legacy duplicate plate permits profile corrections and switching to a free vehicle',async()=>{
  const f=await fixture({legacyPlate:'TEST AMIR'})
  const [,driver]=f.crew
  const expectedPlate=driver.plate
  const profile={car:'Silver sedan',plate:expectedPlate,name:'Amir Khan',vehicle:0}
  await f.drive(driver,'updateDriver',{expectedPlate,driver:profile})
  await f.drive(driver,'addVehicle',{expectedPlate,driver:{...profile,plate:'ALT-101'}})
  const {driver:changed}=await f.drive(driver,'switchVehicle',{expectedPlate,plate:'ALT-101'})
  assert.equal(changed.plate,'ALT-101')
})

const handoff=(trip,driver)=>({
  id:trip.id,revision:trip.revision,expectedStatus:trip.status,stopIndex:trip.stopIndex,
  expectedTicketCount:trip.tickets.length,expectedBoardedCount:trip.tickets.filter(t=>t.paidAt).length,
  driverId:driver.id,
})

test('a forgotten boarding at the first stop refunds once, releases the driver and cannot collect late cash',async()=>{
  const f=await fixture(),[driver]=f.crew,[first,second]=f.riders
  const trip=await f.publish()
  const later=await f.publish({departsAt:trip.departsAt+150*minute})
  await fund(f,first,12000)
  await fund(f,second,9000)
  const ticket=await f.book(first,trip,payWallet(12000))
  await f.begin(trip)
  await f.book(second,trip,{...payWallet(9000),from:1,seats:[2]})
  f.advance(165) // departure + 25 minutes to destination + 120 minutes
  assert.equal((await f.tickets(first))[0].status,'booked')
  assert.equal(await balance(f,first),0)
  f.tick(1)
  // No bus screen has opened since expiry. Other workflows must see the refund too.
  assert.equal(await balance(f,first),12000)
  assert.equal(await balance(f,second),9000)
  const list=await f.drive(driver,'list',{sessionAvailability:true,expectedPlate:driver.plate})
  assert.equal(list.busDuty,undefined)
  const [cancelled]=(await f.admin('adminBusTrips')).trips
  assert.equal(cancelled.status,'cancelled')
  assert.equal(cancelled.autoCancelledAt,f.now()-1)
  assert.equal(cancelled.tickets[0].walletRefundedAt,cancelled.autoCancelledAt)
  await f.board(ticket,{cashCents:6550},409)
  await f.begin(later)
  assert.deepEqual((await busEntries(f,first)).map(t=>t.amountCents),[12000,-12000])
  assert.deepEqual((await busEntries(f,second)).map(t=>t.amountCents),[9000,-9000])
})

test('the next expiry includes only idle buses and skips any service with passengers or stop progress',()=>{
  const base={departsAt:start,stops,status:'boarding',revision:1,stopIndex:0,tickets:[]}
  const office={busTrips:[{...base,status:'scheduled'},{...base},{...base,stopIndex:1},
    {...base,tickets:[{status:'boarded',paidAt:start}]}]}
  assert.equal(expireBuses(undefined,start),false)
  assert.equal(nextBusExpiry(undefined),undefined)
  assert.equal(nextBusExpiry(office),start+120*minute+1)
  assert.equal(expireBuses(office,start+120*minute),false)
  assert.equal(expireBuses(office,nextBusExpiry(office)),true)
  assert.equal(nextBusExpiry(office),start+145*minute+1)
  assert.equal(expireBuses(office,nextBusExpiry(office)),true)
  assert.equal(nextBusExpiry(office),undefined)
  assert.equal(expireBuses(office,start+1440*minute),false)
  assert.deepEqual(office.busTrips.map(t=>t.status),['cancelled','cancelled','boarding','boarding'])
})

test('an overdue departure with passengers survives suspension and can continue with a new driver',async()=>{
  const f=await fixture(),[original,replacement]=f.crew,[first,second]=f.riders
  const trip=await f.publish({stops:pinnedStops})
  const one=await f.book(first,trip)
  await fund(f,second,9000)
  const two=await f.book(second,trip,{...payWallet(9000),from:1,seats:[2]})
  await f.begin(trip)
  await f.board(one)
  f.advance(180)
  const current=async()=>(await f.admin('adminBusTrips')).trips[0]
  assert.equal((await current()).overdue,true)
  assert.equal(await balance(f,second),0)
  await f.admin('setSuspension',{role:'driver',accountId:original.id,suspended:true,reason:'Temporary review'})
  const stale=await current()
  assert.equal(stale.driverUnavailable,true)
  assert.deepEqual(stale.eligibleDriverIds,[replacement.id])
  const change=handoff(stale,replacement)
  await f.admin('reassignBusDriver',{...change,key:f.staffKey},401)
  for(const fields of [{revision:0},{expectedStatus:'scheduled'},{stopIndex:1},{expectedTicketCount:1},{expectedBoardedCount:0}])
    await f.admin('reassignBusDriver',{...change,...fields},409)
  f.lose(2)
  const [updated]=(await f.admin('reassignBusDriver',change)).trips
  assert.equal(updated.revision,trip.revision+1)
  assert.equal(updated.driverName,replacement.name)
  assert.equal(updated.driverChanges.length,1)
  assert.equal(updated.driverUnavailable,undefined)
  assert.deepEqual(updated.tickets,stale.tickets)
  assert.equal(updated.collectedCents,one.totalCents)
  const [pending]=await f.tickets(second)
  assert.equal(pending.code,two.code)
  assert.equal(pending.trip.driverName,replacement.name)
  await f.admin('reassignBusDriver',change,409)
  await f.admin('advanceBusTrip',{id:trip.id,stopIndex:0,revision:trip.revision},409)
  const fields={id:trip.id,revision:updated.revision}
  await f.drive(replacement,'nextBusStop',{...fields,stopIndex:0})
  await f.drive(replacement,'boardBus',{...fields,...boarding(two),cashCents:9550})
  await f.drive(replacement,'boardBus',{...fields,...boarding(two),cashCents:9550},409)
  await f.drive(replacement,'nextBusStop',{...fields,stopIndex:1})
  const finished=await current()
  assert.equal(finished.status,'completed')
  assert.equal(finished.collectedCents,one.totalCents+two.totalCents)
  assert.equal(finished.walletCollectedCents,9000)
  assert.equal((await f.tickets(first))[0].trip.driverName,original.name)
  assert.equal((await f.tickets(second))[0].trip.driverName,replacement.name)
  assert.equal(await balance(f,second),0)
})

test('handoff clears live location, moves bus duty and invalidates the former driver’s pending actions',async()=>{
  const f=await fixture(),[first,other]=f.crew,[rider]=f.riders
  const trip=await f.publish({stops:pinnedStops})
  const ticket=await f.book(rider,trip)
  const current=async()=>(await f.admin('adminBusTrips')).trips[0]
  const before=handoff(await current(),other)
  await f.begin(trip)
  await f.admin('reassignBusDriver',before,409)
  await f.drive(first,'busLocation',tracking(trip,{shareWithFleet:true}))
  assert.ok((await f.tickets(rider))[0].busPosition)
  const change=handoff(await current(),other)
  const result=await Promise.all([200,409].map(()=>f.admin('reassignBusDriver',change,[200,409])))
  assert.equal(result.filter(r=>r.trips).length,1)
  assert.equal((await f.tickets(rider))[0].busPosition,undefined)
  assert.equal((await f.drive(first,'driverBusTrips')).trips.length,0)
  await f.drive(first,'boardBus',boarding(ticket),404)
  const list=d=>f.drive(d,'list',{sessionAvailability:true,expectedPlate:d.plate})
  assert.equal((await list(first)).busDuty,undefined)
  assert.equal((await list(other)).busDuty,true)
  const [returned]=(await f.admin('reassignBusDriver',handoff(await current(),first))).trips
  await f.drive(first,'busLocation',tracking(trip),409)
  await f.board(ticket,{revision:trip.revision},409)
  await f.board(ticket,{revision:returned.revision})
  assert.equal((await current()).driverChanges.length,2)
})

test('owner cannot assign a suspended, busy, overlapping or passenger-blocked bus replacement',async()=>{
  const f=await fixture(),[original,other]=f.crew,[rider]=f.riders
  const trip=await f.publish()
  await f.book(rider,trip)
  const current=async()=>(await f.admin('adminBusTrips')).trips.find(t=>t.id===trip.id)
  const change=handoff(await current(),other)
  await f.admin('reassignBusDriver',{...change,driverId:original.id},409)
  const unavailable=async()=>{
    assert.deepEqual((await current()).eligibleDriverIds,[])
    await f.admin('reassignBusDriver',change,409)
  }
  const conflict=await f.publish({driverId:other.id,plate:'G-888'})
  await unavailable()
  await f.admin('cancelBusTrip',{id:conflict.id,revision:conflict.revision})
  const access={role:'driver',accountId:other.id,suspended:true,reason:'Temporary review'}
  await f.admin('setSuspension',access)
  await unavailable()
  await f.admin('setSuspension',{...access,suspended:false})
  await f.drive(other,'list',{sessionAvailability:true,expectedPlate:other.plate})
  const {ride:{id}}=await f.send({...ride(),riderId:rider.auth.riderId,riderKey:rider.auth.riderKey})
  await f.drive(other,'list',{sessionAvailability:true,expectedPlate:other.plate})
  await f.drive(other,'accept',{id})
  await unavailable()
  await f.rider(rider,'setDriverBlock',{id,driverId:other.id,blocked:true})
  await f.drive(other,'cancelDriver',{id})
  await unavailable()
  await f.rider(rider,'setDriverBlock',{driverId:other.id,blocked:false})
  const reassigned=await f.admin('reassignBusDriver',change)
  assert.equal(reassigned.trips.find(t=>t.id===trip.id).driverName,other.name)
})

test('a missed empty run no longer blocks 9:10 PKT boarding or its three reserved seats',async()=>{
  const f=await fixture()
  const early=await f.publish({departsAt:start+40*minute})
  const stops=[{name:'Malir',minutes:0},{name:'Orangi',minutes:15}]
  const current=await f.publish({name:'Hamza bus',capacity:40,stops,departsAt:start+70*minute,fareCents:15000})
  const ticket=await f.book(f.riders[0],current,{seats:[1,2,3],to:1})
  const read=async()=> (await f.drive(f.crew[0],'driverBusTrips')).trips
  f.advance(64)
  assert.equal((await read())[1].earlierDeparturePending,true)
  await f.begin(current,f.crew[0],409)
  f.advance(6)
  const [missed,due]=await read()
  assert.equal(missed.status,'scheduled')
  assert.equal(due.earlierDeparturePending,undefined)
  f.lose(1)
  const [closed,open]=(await f.begin(current)).trips
  assert.equal(closed.id,early.id)
  assert.equal(closed.status,'cancelled')
  assert.equal(open.status,'boarding')
  assert.equal(open.tickets.length,1)
  assert.deepEqual(open.tickets[0].seats,[1,2,3])
  await f.board(ticket)
  assert.equal((await read())[1].collectedCents,45000)
  await f.begin(early,f.crew[0],409)
})

test('a missed run with a reservation remains visible to the fleet and blocks the next departure',async()=>{
  const f=await fixture(),[driver]=f.crew,[rider]=f.riders
  const earlier=await f.publish({departsAt:start+5*minute})
  const later=await f.publish({departsAt:start+30*minute})
  await fund(f,rider,6000)
  const ticket=await f.book(rider,earlier,payWallet(6000))
  f.advance(30)
  await f.begin(later,driver,409)
  const [prior,due]=(await f.drive(driver,'driverBusTrips')).trips
  assert.equal(prior.status,'scheduled')
  assert.equal(due.earlierDeparturePending,true)
  assert.equal(due.earlierTripId,earlier.id)
  assert.equal(due.earlierTripReview,true)
  assert.equal((await f.admin('adminBusTrips')).trips[0].missedWithBookings,true)
  assert.equal((await f.tickets(rider))[0].status,'booked')
  assert.equal(await balance(f,rider),0)
  await f.drive(driver,'cancelBusBooking',{id:earlier.id,revision:earlier.revision,ticketId:ticket.id,expectedWalletCents:6000,reason:'Rider requested cancellation'})
  await f.begin(later)
  assert.equal(await balance(f,rider),6000)
  assert.equal((await busEntries(f,rider)).length,2)
})

test('a bus shared by two drivers releases a missed empty run but never discloses the other driver’s trip',async()=>{
  const f=await fixture(),[first,second]=f.crew
  const earlier=await f.publish({departsAt:start+2*minute})
  const later=await f.publish({driverId:second.id,plate:'BUS 101',departsAt:start+27*minute})
  const [pending]=(await f.drive(second,'driverBusTrips')).trips
  assert.equal(pending.heldByBus,true)
  assert.equal(pending.earlierTripId,undefined)
  assert.equal(pending.earlierTripAt,undefined)
  f.advance(27)
  const [due]=(await f.drive(second,'driverBusTrips')).trips
  assert.equal(due.missedEmptyRuns,1)
  assert.equal(due.earlierDeparturePending,undefined)
  await f.begin(later,second)
  await f.begin(earlier,first,409)
})

test('opened boarding still protects the bus past its scheduled final stop',async()=>{
  const f=await fixture()
  const earlier=await f.publish({departsAt:start+5*minute})
  const later=await f.publish({departsAt:start+30*minute})
  await f.begin(earlier)
  f.advance(31)
  await f.begin(later,f.crew[0],409)
  const [active,waiting]=(await f.drive(f.crew[0],'driverBusTrips')).trips
  assert.equal(active.status,'boarding')
  assert.equal(waiting.earlierTripRunning,true)
  assert.equal(waiting.missedEmptyRuns,undefined)
  await f.next(earlier,0)
  await f.next(earlier,1)
  await f.begin(later)
})

const deletion=(trip,trips=[trip],scope='one')=>({
  id:trip.id,scope,expected:removalKeys(removalTargets(trips,trip,scope)),
})

test('only the owner can delete a bus or departure, and removing a bus releases the plate and default assignment',async()=>{
  const f=await fixture(),driver=await captain(f,'Sajid')
  const bus=await saveBus(f,vehicle({driverId:driver.id}))
  const draft=await f.save(route(driver.id,{...busFields(bus),status:'draft'}))
  for(const key of [f.staffKey,driver.auth.key,f.riders[0].auth.riderKey]) {
    await f.admin('deleteBus',{...bus,key},[401,403])
    await f.admin('deleteBusTrip',{...deletion(draft),key},[401,403])
  }
  await f.admin('deleteBus',bus,409)
  const list=await f.admin('deleteBusTrip',deletion(draft))
  assert.deepEqual(list.trips,[])
  await f.admin('saveBusTrip',{trip:{...draft,revision:draft.revision+1}},404)
  assert.deepEqual((await f.drive(driver,'driverBusTrips')).trips,[])
  const updated=await saveBus(f,{...bus,capacity:34})
  await f.admin('deleteBus',bus,409)
  const removed=await f.admin('deleteBus',updated)
  assert.deepEqual(removed.buses,[])
  assert.ok(removed.drivers.some(d=>d.id===driver.id))
  assert.deepEqual((await f.drive(driver,'driverBusTrips')).buses,[])
  await f.admin('saveBus',{bus:updated},409)
  const replacement=await saveBus(f,vehicle({plate:'KHI 803'}))
  assert.notEqual(replacement.id,bus.id)
  const {activity}=await f.admin('adminOverview')
  for(const action of ['deleteBus','deleteBusTrip'])assert.equal(activity.filter(e=>e.action===action).length,1)
})

test('cancel and refund before deleting a booked route, keeping rider and driver records',async()=>{
  const f=await fixture(),[driver]=f.crew,[rider]=f.riders
  const t=await f.publish({plate:'KHI 803'}),bus=await saveBus(f,vehicle())
  await f.admin('deleteBus',bus,409)
  await fund(f,rider,6200)
  const reservation=await f.book(rider,t,payWallet(6200))
  await f.admin('deleteBusTrip',deletion(t),409)
  const [booked]=(await f.admin('adminBusTrips')).trips
  await f.admin('deleteBusTrip',deletion(booked),409)
  assert.equal(await balance(f,rider),0)
  const [cancelled]=(await f.admin('cancelBusTrip',{id:t.id,revision:t.revision,expectedTicketCount:1})).trips
  assert.equal(await balance(f,rider),6200)
  await f.admin('deleteBusTrip',deletion(booked),409)
  assert.deepEqual((await f.admin('deleteBusTrip',deletion(cancelled))).trips,[])
  await f.admin('deleteBus',bus)
  assert.equal((await f.tickets(rider))[0].id,reservation.id)
  assert.equal((await f.tickets(rider))[0].status,'cancelled')
  assert.equal((await f.drive(driver,'driverBusTrips')).trips[0].status,'cancelled')
  assert.equal(await balance(f,rider),6200)
  assert.equal((await busEntries(f,rider)).length,2)
})

test('boarding blocks deletion, and deleting a completed route preserves cash and passenger history',async()=>{
  const f=await fixture(),[driver]=f.crew,[rider]=f.riders
  const bus=await saveBus(f,vehicle()),trip=await f.publish(busFields(bus))
  const t=await f.book(rider,trip)
  const [open]=(await f.begin(trip)).trips
  await f.admin('deleteBusTrip',deletion(open),409)
  await f.admin('deleteBus',bus,409)
  await f.board(t)
  f.advance(20)
  await f.next(trip,0)
  f.advance(10)
  await f.next(trip,1)
  const [past]=(await f.admin('adminBusTrips')).trips
  await f.admin('deleteBusTrip',deletion(past))
  await f.admin('deleteBus',bus)
  assert.equal((await f.drive(driver,'driverBusTrips')).trips[0].collectedCents,t.totalCents)
  assert.equal((await f.tickets(rider))[0].status,'completed')
  assert.deepEqual((await f.admin('adminBusTrips')).trips,[])
})

test('deletion of a recurring route is atomic, checks every date and never follows a name match',async()=>{
  const f=await fixture()
  const {trips}=await f.admin('saveBusTrip',{trip:route(f.crew[0].id,{repeat:{frequency:'daily',count:4}})})
  const other=await f.publish({departsAt:start+5*86400000})
  const old=deletion(trips[0],trips,'series')
  await f.admin('deleteBusTrip',deletion(trips[1]))
  await f.admin('deleteBusTrip',old,409)
  await f.book(f.riders[0],trips[2])
  const remaining=(await f.admin('adminBusTrips')).trips
  assert.equal(remaining.length,4)
  await f.admin('deleteBusTrip',deletion(trips[0],remaining,'series'),409)
  assert.equal((await f.admin('adminBusTrips')).trips.length,4)
  const cancelled=(await f.admin('cancelBusTrip',{id:trips[2].id,revision:trips[2].revision,expectedTicketCount:1})).trips
  const selection=deletion(trips[0],cancelled,'series')
  assert.equal(selection.expected.length,2)
  f.lose(1)
  const after=await f.admin('deleteBusTrip',selection)
  assert.deepEqual(after.trips.map(t=>t.id),[trips[2].id,other.id])
  assert.deepEqual((await f.schedule()).trips.map(t=>t.id),[other.id])
  assert.deepEqual((await f.drive(f.crew[0],'driverBusTrips')).trips.map(t=>t.id),[trips[2].id,other.id])
})

test('simultaneous booking and route deletion never lose a confirmed reservation',async()=>{
  const f=await fixture()
  const t=await f.publish()
  const [deletionResult,booking]=await Promise.all([
    f.admin('deleteBusTrip',deletion(t),[200,409]),
    f.book(f.riders[0],t,{},[200,404,409]),
  ])
  if(booking) {
    assert.ok(deletionResult.error)
    assert.equal((await f.tickets(f.riders[0]))[0].id,booking.id)
  }else assert.deepEqual(deletionResult.trips,[])
})

test('a driver can record an early two-stop arrival once all passengers board, preserving fare and schedule',async()=>{
  const f=await fixture(),[rider]=f.riders
  const trip=await f.publish({stops:stops.slice(0,2)})
  await fund(f,rider,11223)
  const ticket=await f.book(rider,trip,{...payWallet(11223),to:1})
  await f.begin(trip)
  await f.next(trip,0,409)
  assert.equal((await f.tickets(rider))[0].status,'booked')
  assert.equal(await balance(f,rider),0)
  await f.board(ticket,{cashCents:7327})
  f.advance(4)
  const [done]=(await f.next(trip,0)).trips
  assert.equal(done.arrivedAt,f.now())
  assert.equal(done.departsAt,trip.departsAt)
  assert.equal(done.status,'completed')
  assert.equal(done.collectedCents,18550)
  assert.equal(done.walletCollectedCents,11223)
  assert.equal((await f.tickets(rider))[0].status,'completed')
  await f.next(trip,0,409)
  assert.equal(await balance(f,rider),0)
})

test('an empty bus can arrive early without skipping stops or losing new reservations',async()=>{
  const f=await fixture()
  const trip=await f.publish()
  await f.begin(trip)
  await f.next(trip,1,409)
  await f.admin('advanceBusTrip',{id:trip.id,stopIndex:0},409)
  await f.next(trip,0)
  const ticket=await f.book(f.riders[0],trip,{from:1})
  await f.drive(f.crew[0],'nextBusStop',{id:trip.id,stopIndex:1,expectedTicketCount:0},409)
  await f.next(trip,1,409)
  await f.rider(f.riders[0],'cancelBusTicket',{id:ticket.id})
  const [done]=(await f.next(trip,1)).trips
  assert.equal(done.status,'completed')
  assert.equal(done.collectedCents,0)
  assert.equal(done.tickets[0].status,'cancelled')
})

test('early intermediate arrivals open each pickup in sequence and keep future wallet reservations',async()=>{
  const f=await fixture(),[first,second,third]=f.riders
  const trip=await f.publish({stops:[...stops,{name:'Campus',minutes:45}]})
  const a=await f.book(first,trip,{to:1})
  await fund(f,second,11223)
  const b=await f.book(second,trip,{from:1,to:2,...payWallet(11223)})
  const c=await f.book(third,trip,{from:2,to:3})
  await f.begin(trip)
  await f.next(trip,0,409)
  await f.board(a)
  f.advance(3)
  const atSecond=(await f.next(trip,0)).trips[0]
  assert.equal(atSecond.stopIndex,1)
  assert.deepEqual(atSecond.tickets.map(t=>t.status),['completed','booked','booked'])
  assert.deepEqual((await f.tickets(second))[0].pickupEta,{source:'arrived',at:f.now()})
  await f.next(trip,1,409)
  assert.equal(await balance(f,second),0)
  await f.board(b,{cashCents:7327})
  f.advance(4)
  const atThird=(await f.next(trip,1)).trips[0]
  assert.equal(atThird.stopIndex,2)
  assert.deepEqual(atThird.stopArrivals,{1:start+3*minute,2:start+7*minute})
  assert.equal((await f.tickets(second))[0].status,'completed')
  assert.equal((await f.tickets(third))[0].code,c.code)
  await f.next(trip,2,409)
  await f.board(c)
  f.advance(5)
  const done=(await f.next(trip,2)).trips[0]
  assert.equal(done.status,'completed')
  assert.deepEqual(done.stopArrivals,atThird.stopArrivals)
  assert.equal(done.collectedCents,3*18550)
  assert.equal(done.walletCollectedCents,11223)
  assert.equal(done.arrivedAt,f.now())
})

test('a late bus stays visible and sells the upcoming segment until arrival, including wallet retries',async()=>{
  const f=await fixture()
  const trip=await f.publish({segmentCents:[5050,13500]})
  const [rider,other]=f.riders
  for(const r of [rider,other])await fund(f,r,5500)
  await f.begin(trip)
  f.advance(30)
  assert.deepEqual((await f.schedule()).trips.map(t=>t.id),[trip.id])
  assert.equal((await f.rider(rider,'busSchedule')).trips[0].stopIndex,0)
  await f.book(rider,trip,{},409)
  const order={from:1,expectedTotalCents:13500,...payWallet(5500),requestId:token()}
  const ticket=await f.book(rider,trip,order)
  assert.equal(ticket.walletPaidCents,5500)
  assert.equal(ticket.totalCents,13500)
  assert.equal((await f.rider(rider,'busSchedule')).trips[0].hasTicket,true)
  await f.rider(rider,'cancelBusTicket',{id:ticket.id},409)
  await f.next(trip,0)
  assert.deepEqual((await f.schedule()).trips,[])
  await f.book(other,trip,{...order,seats:[2],requestId:token()},409)
  assert.equal(await balance(f,other),5500)
  assert.equal((await f.book(rider,trip,order)).id,ticket.id)
  assert.equal((await busEntries(f,rider)).length,1)
  await f.board(ticket,{cashCents:8000})
  assert.equal((await f.tickets(rider))[0].status,'boarded')
})

test('unstarted, closed and overdue buses never reopen late pickups',async()=>{
  const f=await fixture()
  const trip=await f.publish()
  f.advance(31)
  assert.deepEqual((await f.schedule()).trips,[])
  await f.book(f.riders[0],trip,{from:1},409)
  await f.begin(trip)
  const ticket=await f.book(f.riders[0],trip,{from:1})
  await f.next(trip,0)
  await f.next(trip,1)
  assert.deepEqual((await f.schedule()).trips,[])
  assert.equal((await f.tickets(f.riders[0]))[0].status,'missed')
  const next=await f.publish({departsAt:f.now()+20*minute})
  const aboard=await f.book(f.riders[1],next)
  await f.begin(next)
  await f.board(aboard)
  f.advance(166)
  assert.deepEqual((await f.schedule()).trips,[])
  await f.book(f.riders[2],next,{from:1,seats:[3]},409)
})
