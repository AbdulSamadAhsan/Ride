import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminGateway} from '../admin/api/admin.mjs'

const secret=()=>randomBytes(32).toString('hex')
const start=Date.UTC(2026,11,18,4), minute=60000
const stops=[{name:'Saddar',minutes:0},{name:'Clifton',minutes:15},{name:'Campus',minutes:30}]

async function post(handler,body,expected=200) {
  const response=await handler(new Request('https://local.invalid/',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  }))
  const raw=await response.text(),data=JSON.parse(raw)
  assert.ok([].concat(expected).includes(response.status),body.action+' HTTP '+response.status+' '+(data.error??''))
  assert.match(response.headers.get('Cache-Control'),/no-store/)
  if(['driverBusTrips','sellBusSeats','cancelBusBooking','adminBusTrips','boardBus','busSchedule','nextBusStop'].includes(body.action))
    assert.doesNotMatch(raw,/"(?:code|owner|profile|requestId|token|key|driverHash|collectorHash|cancelDriverHash|sessionHash|riderKey|email|password)"\s*:/)
  if(!response.ok)assert.ok(data.error)
  return data
}

// Real sign-in and directory rules, isolated in-memory snapshots for every test.
async function register() {
  const adminEmail='fleet@example.test', password=secret()
  const settings={adminEmail,adminPassword:await passwordRecord(password)}
  const storage=memoryAccounts(),now=()=>start
  const dispatch=makeDispatch({accounts:makeAccounts({storage,now,...settings}),now,read:async()=>({rides:[]})})
  const {key}=await post(dispatch,{action:'loginAdmin',email:adminEmail,password})
  const drivers=[]
  for(const name of ['Adil','Hira']) {
    const credentials={email:name+'@example.test',password:secret()}
    const {accounts}=await post(dispatch,{action:'adminRegisterDriver',key,driver:{name,busOnly:true},
      cnic:'12345-1234567-1',...credentials})
    const session=await post(dispatch,{action:'loginDriver',...credentials})
    drivers.push({credentials,id:accounts.find(a=>a.name===name).id,auth:{token:session.token,key:session.key}})
  }
  const {token,key:riderKey}=await post(dispatch,{action:'registerRider',email:'sara@example.test',name:'Sara',password:secret()})
  return {password,key,settings,drivers,rider:{token,riderId:token,riderKey},directory:(await storage.read()).data}
}
const seed=register()

async function fixture({flat=false}={}) {
  const {settings,password,key,drivers:[first,other],rider,directory}=await seed
  const storage=memoryAccounts()
  await storage.write(directory,0)
  let state={version:0,rides:[],archives:[]},time=start,intercept
  const now=()=>time
  const dispatch=makeDispatch({
    now,accounts:makeAccounts({storage,now,...settings}),
    read:async()=>structuredClone(state),
    write:async(rides,version,snapshot)=>{
      const before=intercept
      intercept=undefined
      if(before)await before()
      if(state.version!==version)return false
      state=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
  })
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  const admin=(action,params={},expected)=>post(gateway,{action,key,...params},expected)
  const id=secret().slice(0,24)
  const {trips:[trip]}=await admin('saveBusTrip',{trip:{
    id,revision:0,name:'University bus',city:'Karachi',status:'scheduled',driverId:first.id,
    plate:'BUS-391',capacity:8,fareCents:18000,...(!flat&&{segmentCents:[5000,13000]}),
    departsAt:start+15*minute,stops,
  }})
  const drive=(action,fields={},expected)=>post(dispatch,{action,...first.auth,walletTickets:true,
    id,revision:trip.revision,...fields},expected)
  const passenger=(action,params={},expected)=>post(dispatch,{action,...rider,...params},expected)
  const open=()=>drive('startBusTrip')
  const next=stopIndex=>drive('nextBusStop',{stopIndex})
  const sale=(fields={})=>({requestId:secret(),from:0,to:2,seats:[1],name:'Ali',cashCents:18000,...fields})
  const sell=(fields,expected)=>drive('sellBusSeats',fields,expected)
  const cancel=(ticket,fields={},expected)=>drive('cancelBusBooking',{ticketId:ticket.id,
    expectedWalletCents:ticket.walletPaidCents??0,reason:'Passenger requested cancellation',...fields},expected)
  const book=async(walletCents=0,fields={},expected)=>{
    if(walletCents) {
      const account=(await admin('adminAccounts')).accounts.find(a=>a.role==='rider'&&a.name==='Sara')
      await admin('adminCreditWallet',{id:secret().slice(0,32),accountId:account.id,expectedBalanceCents:0,amountCents:walletCents})
    }
    return (await passenger('bookBus',{id,revision:trip.revision,requestId:secret(),from:0,to:2,seats:[1],
      expectedTotalCents:18000,useWallet:!!walletCents,expectedWalletCents:walletCents,...fields},expected)).ticket
  }
  const wallet=async()=> (await passenger('wallet')).walletBalanceCents
  const entries=async()=> (await passenger('riderHistory',{walletOnly:true})).topUps
    .filter(t=>['bus','busRefund'].includes(t.method)).map(t=>t.amountCents)
  const tickets=async()=> (await passenger('busTickets')).tickets
  const roster=async()=> (await admin('adminBusTrips')).trips[0]
  const schedule=async()=> (await post(dispatch,{action:'busSchedule'})).trips[0]
  const pay=driver=>admin('saveBusPay',{period:'2026-12',driverId:driver.id,revision:0,salaryCents:0,commissionBps:1000})
  async function handoff() {
    const current=await roster()
    return (await admin('reassignBusDriver',{id,revision:current.revision,driverId:other.id,expectedStatus:current.status,
      stopIndex:current.stopIndex,expectedTicketCount:current.tickets.length,
      expectedBoardedCount:current.tickets.filter(t=>t.paidAt).length})).trips[0]
  }
  return {storage,password,gateway,dispatch,drive,admin,open,next,sale,sell,cancel,book,wallet,entries,tickets,roster,schedule,pay,handoff,first,other,trip,
    advance:minutes=>{time+=minutes*minute},race:fn=>{intercept=fn}}
}

test('a cash sale boards immediately at the exact segment price, credits commission once and stays off rider tickets',async()=>{
  const f=await fixture()
  await f.pay(f.first)
  const sale=f.sale({to:1,seats:[3,1],cashCents:10000})
  await f.sell(sale,409)
  await f.open()
  const {ticket,trips:[trip],payroll}=await f.sell(sale)
  assert.equal(ticket.status,'boarded')
  assert.equal(ticket.walkIn,true)
  assert.equal(ticket.name,'Ali')
  assert.deepEqual(ticket.seats,[1,3])
  assert.equal(ticket.totalCents,10000)
  assert.equal(ticket.paidAt,start)
  assert.deepEqual(trip.tickets,[ticket])
  assert.equal(trip.collectedCents,10000)
  assert.equal(trip.walletCollectedCents,0)
  assert.equal(payroll.commissionCents,1000)
  assert.deepEqual((await f.sell(sale)).ticket,ticket)
  await f.sell({...sale,seats:[2],cashCents:5000},409)
  await f.sell({...sale,name:'Someone else'},409)
  assert.equal((await f.drive('driverBusTrips')).payroll.commissionCents,1000)
  assert.deepEqual((await f.roster()).tickets,[ticket])
  const schedule=await f.schedule()
  assert.deepEqual(schedule.taken,[[1,3],[]])
  assert.equal(schedule.tickets,undefined)
  assert.deepEqual(await f.tickets(),[])
  await f.cancel(ticket,{},409)
  await f.admin('cancelBusTrip',{id:trip.id,revision:trip.revision},409)
})

test('only valid walk-in seats on the current segment are sold, even on a flat fare route',async()=>{
  const f=await fixture({flat:true})
  await f.open()
  for(const bad of [{to:0},{to:3},{to:1.5},{from:1},{name:''},{name:'a'},{name:'a'.repeat(61)},
    {requestId:'bad'},{seats:[]},{seats:[0]},{seats:[9]},{seats:[1.5]},{seats:[1,1],cashCents:36000},
    {seats:[1,2,3,4,5,6,7],cashCents:126000},{cashCents:-1},{cashCents:17999},{cashCents:18001},
    {revision:0},{revision:undefined}])await f.sell(f.sale(bad),[400,409])
  assert.deepEqual((await f.roster()).tickets,[])
  await f.sell(f.sale({to:1,cashCents:5000}),[400,409])
  await f.sell(f.sale({to:1}))
  f.advance(15)
  await f.next(0)
  await f.sell(f.sale({seats:[2]}),[400,409])
  await f.sell(f.sale({from:1}))
  f.advance(15)
  await f.next(1)
  const trip=await f.roster()
  assert.deepEqual(trip.tickets.map(t=>t.status),['completed','completed'])
  assert.equal(trip.collectedCents,36000)
  await f.sell(f.sale({from:1,seats:[3]}),409)
})

test('walk-ins respect future rider reservations and a seat can be reused at the transfer stop',async()=>{
  const f=await fixture()
  const booked=await f.book(0,{from:1,expectedTotalCents:13000})
  await f.open()
  await f.sell(f.sale(),409)
  await f.sell(f.sale({to:1,cashCents:5000}))
  assert.deepEqual((await f.schedule()).taken,[[1],[1]])
  f.advance(15)
  await f.next(0)
  await f.sell(f.sale({from:1,cashCents:13000}),409)
  await f.drive('boardBus',{ticketId:booked.id,code:booked.code,cashCents:13000})
  const trip=await f.roster()
  assert.equal(trip.collectedCents,18000)
  assert.deepEqual(trip.tickets.map(t=>t.status),['boarded','completed'])
  assert.equal((await f.tickets())[0].status,'boarded')
})

test('an overlapping sale retries against changed inventory, including a booking from another screen',async()=>{
  const f=await fixture()
  await f.open()
  f.race(()=>f.book(6500))
  await f.sell(f.sale(),409)
  assert.equal((await f.roster()).tickets.length,1)
  assert.equal(await f.wallet(),0)
  const sale=f.sale({seats:[2]})
  f.race(()=>f.sell(sale))
  const duplicate=await f.sell(sale)
  assert.equal(duplicate.trips[0].collectedCents,18000)
  assert.equal(duplicate.trips[0].tickets.length,2)
  f.race(()=>f.sell(f.sale({seats:[3]})))
  await f.sell(f.sale({seats:[3]}),409)
  assert.equal((await f.roster()).collectedCents,36000)
})

for(const amount of [0,7500,18000])test('driver cancellation releases seats and refunds exactly the wallet debit of '+amount,async()=>{
  const f=await fixture()
  const ticket=await f.book(amount)
  if(amount===7500)await f.open()
  await f.cancel(ticket,{expectedWalletCents:amount+1},409)
  await f.cancel(ticket,{expectedWalletCents:undefined},409)
  await f.cancel(ticket,{reason:''},400)
  await f.cancel(ticket,{reason:'x'.repeat(161)},400)
  await f.cancel(ticket,{reason:'private@example.test'},400)
  await f.cancel(ticket,{ticketId:secret().slice(0,24)},404)
  assert.equal((await f.tickets())[0].status,'booked')
  assert.equal(await f.wallet(),0)
  f.race(()=>f.cancel(ticket))
  const {trips:[trip]}=await f.cancel(ticket)
  assert.equal(trip.tickets[0].status,'cancelled')
  assert.equal(trip.tickets[0].cancelledByDriver,true)
  assert.equal(trip.tickets[0].cancelReason,'Passenger requested cancellation')
  assert.equal(trip.collectedCents,0)
  await f.cancel(ticket,{reason:'Different reason'},409)
  const [riderTicket]=await f.tickets()
  assert.equal(riderTicket.cancelledByDriver,true)
  assert.equal(riderTicket.cancelReason,undefined)
  assert.equal(riderTicket.code,undefined)
  assert.equal(riderTicket.cancelDriverHash,undefined)
  assert.equal(!!riderTicket.walletRefundedAt,amount>0)
  assert.equal(await f.wallet(),amount)
  if(amount)assert.deepEqual(await f.entries(),[amount,-amount])
  assert.deepEqual((await f.roster()).tickets,trip.tickets)
  assert.deepEqual((await f.schedule()).taken,[[],[]])
  if(amount!==7500)await f.open()
  await f.drive('boardBus',{ticketId:ticket.id,code:ticket.code,cashCents:18000-amount},409)
  await f.sell(f.sale())
  assert.equal(await f.wallet(),amount)
  assert.equal((await f.roster()).collectedCents,18000)
})

test('a cancellation losing a race to boarding or a missed pickup cannot reverse a collection or double refund',async()=>{
  for(const missed of [true,false]){
    const f=await fixture()
    const ticket=await f.book(5000)
    await f.open()
    f.advance(15)
    f.race(()=>missed ? f.next(0) : f.drive('boardBus',{ticketId:ticket.id,code:ticket.code,cashCents:13000}))
    await f.cancel(ticket,{},409)
    const [latest]=await f.tickets()
    assert.equal(latest.status,missed?'missed':'boarded')
    assert.equal(latest.cancelledByDriver,undefined)
    assert.equal((await f.roster()).collectedCents,missed?0:18000)
    assert.deepEqual(await f.entries(),missed?[5000,-5000]:[-5000])
    assert.equal(await f.wallet(),missed?5000:0)
  }
})

test('only the current assigned driver can sell or cancel, including during a handoff',async()=>{
  const f=await fixture()
  const ticket=await f.book(4600)
  await f.open()
  const sale=f.sale({seats:[2]})
  for(const [fields,expected] of [[f.other.auth,404],[{key:'',token:''},401],[{revision:0},409],[{revision:undefined},409]]) {
    await f.sell({...sale,...fields},expected)
    await f.cancel(ticket,fields,expected)
  }
  await f.pay(f.first)
  await f.pay(f.other)
  await f.sell(sale)
  f.race(f.handoff)
  await f.cancel(ticket,{},404)
  assert.equal(await f.wallet(),0)
  await f.sell(f.sale({seats:[3]}),404)
  assert.deepEqual((await f.drive('driverBusTrips')).trips,[])
  await f.cancel(ticket,f.other.auth,409)
  await f.sell({...sale,...f.other.auth},409)
  const replacement={...f.other.auth,revision:f.trip.revision+1}
  await f.cancel(ticket,replacement)
  assert.equal(await f.wallet(),4600)
  await f.sell(f.sale({...replacement,to:1,cashCents:5000}))
  const {drivers}=await f.admin('adminBusPayroll')
  const revenue=d=>drivers.find(entry=>entry.driverId===d.id)
  assert.equal(revenue(f.first).collectedCents,18000)
  assert.equal(revenue(f.first).commissionCents,1800)
  assert.equal(revenue(f.other).collectedCents,5000)
  assert.equal(revenue(f.other).commissionCents,500)
  assert.equal((await f.roster()).collectedCents,23000)
})

test('a suspended driver cannot change tickets or collect walk-in revenue',async()=>{
  const f=await fixture()
  const ticket=await f.book(7000)
  await f.open()
  await f.admin('setSuspension',{accountId:f.first.id,role:'driver',suspended:true,reason:'Review'})
  await f.sell(f.sale({seats:[2]}),403)
  await f.cancel(ticket,{},403)
  const trip=await f.roster()
  assert.equal(trip.tickets[0].status,'booked')
  assert.equal(trip.collectedCents,0)
  assert.deepEqual(await f.entries(),[-7000])
})

async function signInBus(f,driver=f.first) {
  const {staff}=await f.admin('adminTeam')
  const member=staff.find(m=>m.email===driver.credentials.email.toLowerCase())
  assert.deepEqual(Object.keys(member).sort(),['createdAt','email','id','name','role'])
  const auth=await post(f.gateway,{action:'loginAdmin',...driver.credentials})
  assert.equal(auth.staffRole,'busDriver')
  return {id:member.id,key:auth.key,access:(action,fields={},expected)=>post(f.gateway,{
    action,key:auth.key,id:f.trip.id,revision:f.trip.revision,...fields},expected)}
}

test('dedicated drivers get booking access automatically and only see assigned bookings',async()=>{
  const f=await fixture()
  const create={role:'busDriver',password:f.password,driverId:f.first.id}
  assert.equal((await post(f.gateway,{action:'loginAdmin',...f.first.credentials})).staffRole,'busDriver')
  await f.admin('createStaff',{...create,password:'Wrong password'},400)
  await f.admin('createStaff',{...create,driverId:'missing',newPassword:secret(),email:'fake@example.test'},409)
  const captain=await signInBus(f)
  await f.admin('createStaff',create,409)
  await f.admin('driverBusTrips',{},403)
  const other=await signInBus(f,f.other)
  assert.deepEqual((await other.access('driverBusTrips',{token:f.first.auth.token,driverId:f.first.id})).trips,[])
  await other.access('startBusTrip',{},404)
  for(const action of ['adminOverview','adminAccounts','adminBusTrips','adminLiveBuses','adminBusPayroll',
      'createStaff','saveBusTrip','reassignBusDriver','adminTeam','adminCreditWallet','staffQueue']) {
    await post(f.dispatch,{action,key:captain.key,staffRole:'owner'},[401,403])
  }
  assert.equal((await captain.access('driverBusTrips')).trips[0].id,f.trip.id)
  await f.handoff()
  assert.deepEqual((await captain.access('driverBusTrips')).trips,[])
  await captain.access('startBusTrip',{},404)
  assert.equal((await other.access('driverBusTrips')).trips[0].id,f.trip.id)
})

test('admin-site bookings support wallet refunds, walk-ins, code boarding and stop progression',async()=>{
  const f=await fixture()
  const {access}=await signInBus(f)
  const initial=await f.book(7000)
  const first=(await access('driverBusTrips')).trips[0].tickets[0]
  assert.equal(first.walletPaidCents,7000)
  await access('cancelBusBooking',{ticketId:initial.id,expectedWalletCents:7000,reason:'Change of plan'})
  assert.equal(await f.wallet(),7000)
  const again=await f.book(0,{requestId:secret()})
  await access('startBusTrip')
  await access('boardBus',{ticketId:again.id,cashCents:18000,code:again.code})
  const sale=f.sale({seats:[2]})
  const result=await access('sellBusSeats',sale)
  assert.equal(result.trips[0].collectedCents,36000)
  assert.equal((await access('sellBusSeats',sale)).trips[0].collectedCents,36000)
  await access('cancelBusBooking',{ticketId:again.id,expectedWalletCents:0,reason:'Already boarded'},409)
  f.advance(17)
  assert.equal((await access('nextBusStop',{stopIndex:0,expectedTicketCount:3})).trips[0].stopIndex,1)
})

test('revocation ends admin tracking and access, preserving normal driver sessions and bookings',async()=>{
  const f=await fixture()
  const ticket=await f.book()
  const captain=await signInBus(f)
  await captain.access('busLocation',{lat:24.87,lon:67.02,accuracy:10,version:0,shareWithFleet:true})
  assert.ok((await f.tickets())[0].busPosition)
  await f.admin('revokeStaff',{id:captain.id,password:f.password})
  await captain.access('driverBusTrips',{},401)
  await captain.access('startBusTrip',{},401)
  await post(f.gateway,{action:'loginAdmin',...f.first.credentials},401)
  assert.equal((await f.tickets())[0].busPosition,undefined)
  assert.equal((await f.drive('driverBusTrips')).trips[0].tickets[0].id,ticket.id)
})

test('suspending a driver invalidates the admin booking session even after reinstatement',async()=>{
  const f=await fixture()
  const captain=await signInBus(f)
  const change=suspended=>f.admin('setSuspension',{accountId:f.first.id,role:'driver',suspended,reason:'Review'})
  await change(true)
  await captain.access('driverBusTrips',{},401)
  await post(f.gateway,{action:'loginAdmin',...f.first.credentials},401)
  await change(false)
  await captain.access('driverBusTrips',{},401)
  await post(f.gateway,{action:'loginAdmin',...f.first.credentials})
})

test('bus driver sign-in verifies the current driver password and honors suspensions',async()=>{
  const f=await fixture()
  const {email,password}=f.first.credentials
  const login={action:'loginAdmin',busDriver:true,email:'  '+email.toUpperCase()+'  ',password}
  assert.equal((await post(f.gateway,login)).staffRole,'busDriver')
  assert.deepEqual(await post(f.gateway,{...login,password:'invalid password'},401),
    await post(f.gateway,{...login,email:'unknown@example.test'},401))
  const member=await signInBus(f)
  assert.equal((await f.admin('adminTeam')).bookingAccess[member.id],'active')
  const auth=await post(f.gateway,login)
  assert.equal(auth.staffRole,'busDriver')
  const {trips}=await post(f.gateway,{action:'driverBusTrips',key:auth.key})
  assert.equal(trips[0].id,f.trip.id)
  await post(f.gateway,{action:'adminOverview',key:auth.key},401)
  await post(f.gateway,{...login,email:'fleet@example.test',password:f.password},401)
  await f.admin('setSuspension',{role:'driver',accountId:f.first.id,suspended:true,reason:'Test pause'})
  assert.equal((await f.admin('adminTeam')).bookingAccess[member.id],'suspended')
  assert.equal((await post(f.gateway,login,401)).reason,'driverSuspended')
  assert.equal((await post(f.gateway,{...login,password:'invalid password'},401)).reason,undefined)
  await post(f.gateway,{action:'driverBusTrips',key:auth.key},401)
})

test('a listed grant tolerates email formatting but never follows a different account ID',async()=>{
  const f=await fixture()
  const member=await signInBus(f)
  const login={action:'loginAdmin',...f.first.credentials,busDriver:true}
  const update=async change=>{
    const {data,version}=await f.storage.read(true)
    change(data.adminSecurity.staff.find(m=>m.id===member.id))
    assert.ok(await f.storage.write(data,version))
  }
  await update(m=>{m.email=' '+m.email.toUpperCase()+' '})
  const auth=await post(f.gateway,login)
  assert.equal(auth.staffRole,'busDriver')
  assert.equal((await f.admin('adminTeam')).bookingAccess[member.id],'active')
  await update(m=>{m.driverAccount=secret()})
  assert.equal((await f.admin('adminTeam')).bookingAccess[member.id],'unlinked')
  assert.equal((await post(f.gateway,login,401)).reason,'bookingAccess')
  await post(f.gateway,{action:'driverBusTrips',key:auth.key},401)
})

test('owner password changes revoke both driver sessions, preserve assignments, tickets and wallet and keep the grant',async()=>{
  const f=await fixture()
  const {id,key,access}=await signInBus(f)
  const {email}=f.first.credentials
  const other=await signInBus(f,f.other)
  const ticket=await f.book(7000)
  const oldApp=await post(f.dispatch,{action:'loginDriver',...f.first.credentials})
  const body={accountId:f.first.id,password:f.password,newPassword:'Bus!Qa',revision:0}
  const update='changeBusDriverPassword'
  assert.deepEqual((await f.admin('adminTeam')).busPasswordTargets[id],{id:f.first.id,passwordRevision:0})
  await f.admin(update,{...body,key},401)
  await f.admin(update,{...body,password:'wrong-password'},400)
  await f.admin(update,{...body,newPassword:'12345'},400)
  await f.admin(update,{...body,newPassword:f.password},400)
  await f.admin(update,{...body,newPassword:f.first.credentials.password},400)
  assert.equal((await access('driverBusTrips')).trips.length,1)
  const answer=await f.admin(update,body)
  assert.deepEqual(answer,{ok:true,enabled:false})
  await f.admin(update,{...body,newPassword:secret()},409)
  await access('driverBusTrips',{},401)
  await f.drive('driverBusTrips',{},401)
  await post(f.dispatch,{action:'driverBusTrips',token:oldApp.token,key:oldApp.key},401)
  await post(f.dispatch,{action:'loginDriver',...f.first.credentials},401)
  await post(f.gateway,{action:'loginAdmin',busDriver:true,...f.first.credentials},401)
  const credentials={email,password:body.newPassword}
  const app=await post(f.dispatch,{action:'loginDriver',...credentials})
  const panel=await post(f.gateway,{action:'loginAdmin',busDriver:true,...credentials})
  assert.equal(panel.staffRole,'busDriver')
  for(const [handler,auth] of [[f.dispatch,{token:app.token,key:app.key}],[f.gateway,{key:panel.key}]]) {
    const {trips}=await post(handler,{action:'driverBusTrips',...auth,walletTickets:true})
    assert.equal(trips[0].id,f.trip.id)
    assert.equal(trips[0].tickets[0].id,ticket.id)
    assert.equal(trips[0].tickets[0].walletPaidCents,7000)
  }
  assert.equal(await f.wallet(),0)
  assert.deepEqual((await other.access('driverBusTrips')).trips,[])
  const team=await f.admin('adminTeam')
  assert.equal(team.busPasswordTargets[id].passwordRevision,1)
  const {data}=await f.storage.read(false)
  const event=data.audit.find(e=>e.action===update)
  assert.equal(event.ref,f.first.id.slice(-8))
  assert.equal(JSON.stringify(data).includes(body.newPassword),false)
})

test('changing a suspended bus driver password preserves suspension and explicit revocation',async()=>{
  const f=await fixture()
  const member=await signInBus(f)
  await f.admin('revokeStaff',{id:member.id,password:f.password})
  const change=suspended=>f.admin('setSuspension',{accountId:f.first.id,role:'driver',suspended,reason:'Review'})
  await change(true)
  const password=secret()
  await f.admin('changeBusDriverPassword',{accountId:f.first.id,revision:0,password:f.password,newPassword:password})
  const account=(await f.admin('adminAccounts')).accounts.find(a=>a.id===f.first.id)
  assert.equal(account.suspended,true)
  assert.equal(account.passwordRevision,1)
  const login={action:'loginAdmin',busDriver:true,email:f.first.credentials.email,password}
  assert.equal((await post(f.gateway,login,401)).reason,'driverSuspended')
  await change(false)
  assert.equal((await post(f.gateway,login,401)).reason,'busRevoked')
})

async function olderFleet(f,events=[]) {
  const {data,version}=await f.storage.read(true)
  delete data.busAccessMigrated
  delete data.adminSecurity
  data.audit.unshift(...events)
  assert.ok(await f.storage.write(data,version))
}

test('existing unlinked dedicated drivers receive only their own bookings on first sign-in with an older fleet',async()=>{
  const f=await fixture()
  const ticket=await f.book(7000)
  await olderFleet(f)
  const credentials={action:'loginAdmin',busDriver:true,...f.first.credentials}
  await post(f.gateway,{...credentials,password:'incorrect'},401)
  const auth=await post(f.gateway,credentials)
  assert.equal(auth.staffRole,'busDriver')
  const {trips}=await post(f.gateway,{action:'driverBusTrips',key:auth.key})
  assert.equal(trips[0].tickets[0].id,ticket.id)
  const {accounts}=await f.admin('adminAccounts')
  assert.equal(accounts.find(a=>a.id===f.first.id).busBookingAccess,'active')
  assert.equal((await f.admin('adminTeam')).staff.filter(m=>m.role==='busDriver').length,2)
  const second=await signInBus(f,f.other)
  assert.deepEqual((await second.access('driverBusTrips')).trips,[])
  await post(f.gateway,{action:'adminOverview',key:auth.key},401)
})

test('an explicit revocation survives other account changes until the owner restores that driver',async()=>{
  const f=await fixture()
  const member=await signInBus(f)
  await f.admin('revokeStaff',{id:member.id,password:f.password})
  await f.admin('changeBusDriverPassword',{accountId:f.first.id,revision:0,password:f.password,newPassword:'New-credentials'})
  const login={action:'loginAdmin',busDriver:true,email:f.first.credentials.email,password:'New-credentials'}
  assert.equal((await post(f.gateway,login,401)).reason,'busRevoked')
  const account=(await f.admin('adminAccounts')).accounts.find(a=>a.id===f.first.id)
  assert.equal(account.busBookingAccess,'revoked')
  await signInBus(f,f.other)
  await f.admin('createStaff',{role:'busDriver',password:f.password,driverId:f.first.id})
  assert.equal((await post(f.gateway,login)).staffRole,'busDriver')
  await member.access('driverBusTrips',{},401)
})

test('older ambiguous revocations require confirmation, without blocking new drivers or overwriting other staff',async()=>{
  const f=await fixture()
  await olderFleet(f,[{action:'revokeStaff',at:start,ref:'abcdef01',role:'admin'}])
  const login={action:'loginAdmin',busDriver:true,...f.first.credentials}
  assert.equal((await post(f.gateway,login,401)).reason,'busReview')
  const credentials={email:'coach@example.test',password:secret()}
  const {accounts}=await f.admin('adminRegisterDriver',{driver:{busOnly:true,name:'New Driver'},cnic:'12345-1234567-1',...credentials})
  assert.equal(accounts.find(a=>a.id===f.first.id).busBookingAccess,'review')
  assert.equal((await post(f.gateway,{action:'loginAdmin',...credentials})).staffRole,'busDriver')
  await f.admin('createStaff',{role:'busDriver',password:f.password,driverId:f.first.id})
  assert.equal((await post(f.gateway,login)).staffRole,'busDriver')
  assert.equal((await post(f.gateway,{action:'loginAdmin',...f.other.credentials},401)).reason,'busReview')
})

test('legacy revocation of known finance staff does not affect bus sign-in',async()=>{
  const f=await fixture()
  await olderFleet(f,[{action:'revokeStaff',at:start,ref:'01ab23cd'},
    {action:'loginAdmin',role:'finance',staffRef:'01ab23cd',at:start-10}])
  assert.equal((await post(f.gateway,{action:'loginAdmin',...f.first.credentials})).staffRole,'busDriver')
})

test('a bus driver can open an empty bus, advance empty and board the first walk-in at the next stop',async()=>{
  const f=await fixture()
  const {access}=await signInBus(f)
  const [empty]=(await access('driverBusTrips')).trips
  assert.equal(empty.tickets.length,0)
  const [started]=(await access('startBusTrip')).trips
  assert.equal(started.status,'boarding')
  assert.equal(started.collectedCents,0)
  assert.equal(started.tickets.length,0)
  f.advance(17)
  await access('nextBusStop',{stopIndex:0,expectedTicketCount:0})
  const sale=f.sale({from:1,to:2,cashCents:13000})
  const {ticket}=await access('sellBusSeats',sale)
  assert.equal(ticket.status,'boarded')
  assert.equal(ticket.walkIn,true)
  await access('sellBusSeats',sale)
  const roster=await f.roster()
  assert.equal(roster.tickets.length,1)
  assert.equal(roster.collectedCents,13000)
})

test('admin-site bus drivers can read only their own salary and payment dates',async()=>{
  const f=await fixture(),driver=await signInBus(f),other=await signInBus(f,f.other)
  const month={period:'2026-12',driverId:f.first.id}
  await f.admin('saveBusPay',{...month,revision:0,salaryCents:3000000,commissionBps:0})
  await f.admin('recordBusPay',{...month,revision:1,amountCents:250000,reference:'Private-0392'})
  const request={includePayHistory:true,driverId:f.first.id}
  const {payroll}=await driver.access('driverBusTrips',request)
  assert.equal(payroll.salaryCents,3000000)
  assert.equal(payroll.dueCents,2750000)
  assert.deepEqual(payroll.payments,[{period:month.period,at:start,amountCents:250000}])
  assert.equal((await other.access('driverBusTrips',request)).payroll,undefined)
  assert.equal((await driver.access('driverBusTrips')).payroll.payments,undefined)
  assert.equal((await f.drive('driverBusTrips',request)).payroll.paidCents,250000)
  assert.doesNotMatch(JSON.stringify(await post(f.dispatch,{action:'busSchedule',...request})),/payroll|salaryCents|Private-0392/)
})

const standingBus=f=>({id:secret().slice(0,24),revision:0,capacity:8,standingCapacity:2,plate:'BUS-391',driverId:f.first.id})
const stand=(f,fields={})=>f.sale({seats:[],standingCount:1,...fields})
async function fillBus(f) {
  await f.open()
  await f.sell(f.sale({seats:[1,2,3,4,5,6],cashCents:108000}))
  await f.sell(f.sale({seats:[7,8],cashCents:36000}))
}

test('standing requires explicit fleet approval, full seats, valid cash and a driver walk-in',async()=>{
  const f=await fixture(),bus=standingBus(f)
  for(const standingCapacity of [-1,1.5,'4'])await f.admin('saveBus',{bus:{...bus,standingCapacity}},400)
  await fillBus(f)
  await f.sell(stand(f,{standingCapacity:3}),409)
  await f.admin('saveBus',{bus})
  for(const fields of [{standingCount:0},{standingCount:7},{standingCount:1.1},{seats:[1]},{cashCents:0}])
    await f.sell(stand(f,fields),400)
  await f.sell(stand(f,{standingCount:3,cashCents:54000}),409)
  await f.admin('saveBus',{bus:{...bus,revision:1,standingCapacity:0}})
  await f.sell(stand(f),409)
  assert.equal((await f.roster()).collectedCents,144000)
})

test('standing sales use the normal segment fare, release at drop-off and cannot oversell',async()=>{
  const f=await fixture(),bus=standingBus(f),{access}=await signInBus(f)
  await f.admin('saveBus',{bus})
  await f.pay(f.first)
  await f.book(0,{seats:[],standingCount:1},400)
  assert.equal((await f.schedule()).standingCapacity,undefined)
  await f.open()
  await f.sell(stand(f),409)
  await f.sell(f.sale({seats:[1,2,3,4,5,6],cashCents:108000}))
  await f.sell(f.sale({seats:[7,8],cashCents:36000}))
  const sale=stand(f,{to:1,cashCents:5000})
  const {ticket}=await access('sellBusSeats',sale)
  assert.deepEqual(ticket.seats,[])
  assert.equal(ticket.standingCount,1)
  assert.deepEqual((await access('sellBusSeats',sale)).ticket,ticket)
  const attempts=await Promise.all([access('sellBusSeats',stand(f),[200,409]),f.sell(stand(f),[200,409])])
  assert.equal(attempts.filter(r=>r.ticket).length,1)
  await f.admin('saveBus',{bus:{...bus,revision:1,standingCapacity:1}},409)
  assert.equal((await f.roster()).collectedCents,167000)
  f.advance(15)
  await f.next(0)
  assert.equal((await f.roster()).tickets.find(t=>t.id===ticket.id).status,'completed')
  const next=stand(f,{from:1,cashCents:13000})
  const {payroll,trips:[trip]}=await f.sell(next)
  assert.equal(trip.collectedCents,180000)
  assert.equal(payroll.commissionCents,18000)
  await f.sell({...next,requestId:secret()},409)
})

test('bus driver panel can finish early with a walk-in and keeps the actual arrival in history',async()=>{
  const f=await fixture(),{access}=await signInBus(f)
  await access('startBusTrip')
  f.advance(2)
  await access('nextBusStop',{stopIndex:0})
  await access('nextBusStop',{stopIndex:0},409)
  await access('sellBusSeats',f.sale({from:1,cashCents:13000}))
  f.advance(3)
  await access('nextBusStop',{stopIndex:1,expectedTicketCount:1})
  const [done]=(await access('driverBusTrips')).trips
  assert.equal(done.arrivedAt,start+5*minute)
  assert.equal(done.stopArrivals[1],start+2*minute)
  assert.equal(done.status,'completed')
  assert.equal(done.tickets[0].status,'completed')
  assert.equal(done.collectedCents,13000)
})

test('a reservation made during an early arrival keeps the previous stop open',async()=>{
  const f=await fixture()
  await f.open()
  f.race(()=>f.book())
  await f.drive('nextBusStop',{stopIndex:0,expectedTicketCount:0},409)
  const trip=await f.roster()
  assert.equal(trip.stopIndex,0)
  assert.equal(trip.tickets[0].status,'booked')
  assert.equal(trip.stopArrivals,undefined)
  await f.drive('nextBusStop',{stopIndex:0},409)
})
