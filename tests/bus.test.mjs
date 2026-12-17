import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'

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
  if(!/^(register|login|createStaff|adminAccounts|setSuspension|adminCreditWallet)/.test(body.action)) {
    assert.doesNotMatch(raw,/"(?:owner|historyOwner|driverHash|sessionHash|profile|riderId|riderKey|token|key|requestId|email|password)"\s*:/)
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
    const {token:id,key}=await post(dispatch,{action:'registerDriver',email:name+'@example.test',password:token(),driver})
    drivers.push({name,plate:driver.plate,auth:{token:id,key}})
  }
  for(const name of ['Hassan','Mariam','Sana']) {
    const {token:id,key}=await post(dispatch,{action:'registerRider',name,email:name+'@example.test',password:token()})
    riders.push({name,auth:{token:id,riderId:id,riderKey:key}})
  }
  return {settings,key,staffKey:staffSession.key,drivers,riders,records:(await storage.read()).data}
}
const seed=register()

async function fixture() {
  const {settings,records,key,staffKey,drivers,riders}=await seed
  const storage=memoryAccounts()
  await storage.write(records,0)
  let time=start,queue={rides:[],archives:[],version:0},conflicts=0
  const now=()=>time
  const dispatch=makeDispatch({
    accounts:makeAccounts({storage,now,...settings}),now,
    read:async()=>structuredClone(queue),
    write:async(rides,version,snapshot)=>{
      if(conflicts>0) {conflicts--;return false}
      if(version!==queue.version)return false
      queue=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
  })
  // Admin actions must also work over the separately deployed admin gateway.
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  const send=(body,expected)=>post(dispatch,body,expected)
  const admin=(action,fields={},expected)=>post(gateway,{action,key,...fields},expected)
  const drive=(driver,action,fields={},expected)=>send({action,...driver.auth,...fields},expected)
  const rider=(user,action,fields={},expected)=>send({action,...user.auth,...fields},expected)
  const schedule=()=>send({action:'busSchedule'})
  const book=async(user,trip,fields={},expected)=>(await rider(user,'bookBus',request(trip,fields),expected)).ticket
  const tickets=async user=>(await rider(user,'busTickets')).tickets
  const directory=await admin('adminBusTrips')
  const crew=drivers.map(d=>({...d,id:directory.drivers.find(row=>row.plate===d.plate).id}))
  const save=async trip=>(await admin('saveBusTrip',{trip})).trips.find(row=>row.id===trip.id)
  const publish=fields=>save(route(crew[0].id,fields))
  const begin=(trip,driver=crew[0],expected)=>drive(driver,'startBusTrip',{id:trip.id,revision:trip.revision},expected)
  const next=(trip,stopIndex,expected)=>drive(crew[0],'nextBusStop',{id:trip.id,stopIndex},expected)
  const board=(ticket,fields={},expected)=>drive(crew[0],'boardBus',{...boarding(ticket),...fields},expected)
  return {send,admin,drive,rider,schedule,book,tickets,save,publish,begin,next,board,crew,riders,staffKey,
    version:()=>queue.version,lose:n=>{conflicts=n},now,advance:minutes=>{time+=minutes*minute}}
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
  await f.begin(trip,f.crew[0],409)
  f.advance(1)
  await f.begin(trip)
  f.advance(30)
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

test('driver blocks and account suspensions also apply to new bus reservations and check-ins',async()=>{
  const f=await fixture()
  const [driver]=f.crew
  const [rider,other]=f.riders
  const trip=await f.publish()
  const {ride:{id}}=await f.send({...ride(),riderId:rider.auth.riderId,riderKey:rider.auth.riderKey})
  await f.drive(driver,'list',{sessionAvailability:true,expectedPlate:driver.plate})
  await f.drive(driver,'accept',{id})
  await f.rider(rider,'setDriverBlock',{id,driverId:driver.id,blocked:true})
  await f.book(rider,trip,{},403)
  await f.rider(rider,'setDriverBlock',{id,driverId:driver.id,blocked:false})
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
