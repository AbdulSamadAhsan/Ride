import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {bankReferenceUsed,cashReferenceUsed} from '../shared/top-ups.mjs'

const token=()=>randomBytes(32).toString('hex')
const start=Date.UTC(2026,11,31,18,59)
const now=()=>start
const call=async (handler,body,expected=200)=>{
  const response=await handler(new Request('https://local.invalid/',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  }))
  assert.match(response.headers.get('Cache-Control'),/no-store/)
  const data=await response.json()
  assert.ok([].concat(expected).includes(response.status),body.action+' '+response.status+' '+(data.error??''))
  return data
}

async function seed() {
  const storage=memoryAccounts()
  const adminEmail='owner@example.test',password=token()
  const settings={adminEmail,adminPassword:await passwordRecord(password)}
  const accounts=makeAccounts({storage,now,...settings})
  const dispatch=makeDispatch({accounts,now,read:async()=>({rides:[]})})
  const admin={email:adminEmail,password}
  const {key}=await call(dispatch,{action:'loginAdmin',...admin})
  const creds={email:'finance@example.test',password:token()}
  await call(dispatch,{action:'createStaff',key,password,role:'finance',name:'Finance',email:creds.email,newPassword:creds.password})
  const staff=await call(dispatch,{action:'loginAdmin',...creds})
  const crew=[]
  for(const name of ['Sara','Asha']) {
    const auth={email:name+'@example.test',password:token()}
    const {accounts}=await call(dispatch,{action:'adminRegisterDriver',cnic:'12345-1234567-1',key,...auth,driver:{name,busOnly:true}})
    const {id}=accounts.find(a=>a.name===name)
    const {key:secret,token:idToken}=await call(dispatch,{action:'loginDriver',...auth})
    crew.push({id,token:idToken,key:secret})
  }
  await call(dispatch,{action:'registerDriver',cnic:'12345-1234567-1',email:'ride@example.test',password:token(),
    driver:{name:'Car driver',plate:'ABC-009',car:'Silver Suzuki',vehicle:0}})
  return {settings,key,staff:staff.key,crew,data:(await storage.read()).data,admin}
}
const directory=seed()
async function fixture() {
  const {data,settings,key,crew,staff,admin}=await directory
  const storage=memoryAccounts()
  await storage.write(data,0)
  let time=start,version=0,conflicts=0,office
  const now=()=>time
  const accounts=makeAccounts({storage,now,...settings})
  const dispatch=makeDispatch({accounts,now,read:async()=>structuredClone({version,office,rides:[]}),
    write:async(rides,expected,snapshot)=>{
      if(conflicts>0) {conflicts--;return false}
      if(expected!==version)return false
      version++
      office=structuredClone(snapshot.office)
      return true
    }})
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  const send=(action,fields={},expected)=>call(gateway,{action,key,...fields},expected)
  const [captain,other]=crew
  const drive=(action,fields={},expected)=>call(dispatch,{action,token:captain.token,key:captain.key,...fields},expected)
  const save=(fields={},expected)=>send('saveBusPay',{period:'2026-12',driverId:captain.id,revision:0,
    salaryCents:3_000_000,commissionBps:1250,...fields},expected)
  const pay=(fields={},expected)=>send('recordBusPay',{period:'2026-12',driverId:captain.id,revision:1,amountCents:10_000,reference:'Bank-123',...fields},expected)
  const read=async fields=>(await send('adminBusPayroll',fields)).drivers.find(d=>d.driverId===captain.id)
  const session=async()=>({key:(await call(dispatch,{action:'loginAdmin',...admin})).key})
  return {drive,send,save,pay,read,captain,other,session,staff,advance:ms=>{time+=ms},office:()=>office,lose:n=>{conflicts=n}}
}

test('only owners see bus payroll and only dedicated drivers can earn it',async()=>{
  const f=await fixture()
  const {drivers,period,nextPeriod}=await f.send('adminBusPayroll')
  assert.deepEqual(drivers.map(d=>d.name),['Sara','Asha'])
  assert.ok(drivers.every(d=>!d.salaryCents&&!d.commissionBps&&!d.dueCents))
  assert.equal(period,'2026-12')
  assert.equal(nextPeriod,'2027-01')
  assert.equal((await f.drive('driverBusTrips')).payroll,undefined)
  await f.send('adminBusPayroll',{key:f.staff},401)
  await f.save({key:f.staff},401)
  await f.pay({key:f.staff},401)
  await f.save({key:f.captain.key},401)
  const ordinary=(await f.send('adminBusTrips')).drivers.find(d=>!d.busOnly)
  await f.save({driverId:ordinary.id},400)
  for(const change of [{salaryCents:-1},{commissionBps:10001},{commissionBps:1.5},{salaryCents:'999'},{salaryCents:0,commissionBps:0}])
    await f.save(change,400)
  await f.save({period:'2027-01'},409)
  assert.equal(f.office(),undefined)
  await f.save()
  await f.pay()
  const view=await f.drive('driverBusTrips')
  assert.equal(view.payroll.paidCents,10000)
  assert.equal(view.payroll.dueCents,2990000)
  assert.doesNotMatch(JSON.stringify(view),/Bank-123|driverHash|reference|payments/)
  assert.equal((await f.drive('driverBusTrips',f.other)).payroll,undefined)
  for(const board of [await f.send('adminBusTrips'),await f.drive('busSchedule')])
    assert.doesNotMatch(JSON.stringify(board),/payroll|salaryCents|commissionBps|Bank-123/)
  assert.doesNotMatch(JSON.stringify(await f.read()),/driverHash|owner|email|token|sessionHash/)
  assert.deepEqual(f.office().audit.map(e=>e.action),['recordBusPay','saveBusPay'])
  assert.doesNotMatch(JSON.stringify(f.office().audit),/Bank-123|salary|amount|commission/)
})

test('per-ticket commission applies to new collections once at the rate in force when boarding',async()=>{
  const f=await fixture()
  const trip={driverId:f.captain.id,id:token().slice(0,24),revision:0,name:'Campus Express',city:'Karachi',
    status:'scheduled',departsAt:start+120000,capacity:12,plate:'ABC-555',fareCents:10004,
    stops:[{name:'Saddar',minutes:0},{name:'Campus',minutes:30}]}
  await f.send('saveBusTrip',{trip})
  // Commission applies to the full fare across all payment methods, once boarded.
  const seats=f.office().busTrips[0].tickets
  for(let i=1;i<=3;i++)seats.push({id:token().slice(0,24),status:'booked',name:'Passenger',from:0,to:1,
    totalCents:trip.fareCents,code:'12345'+i,seats:[i],walletPaidCents:[0,trip.fareCents,3000][i-1]})
  f.office().topUps=seats.slice(1).map(t=>({method:'bus',ticketId:t.id,amountCents:-t.walletPaidCents,status:'confirmed'}))
  const board=(i,fields,expected)=>f.drive('boardBus',{id:trip.id,ticketId:seats[i].id,
    code:seats[i].code,cashCents:trip.fareCents-seats[i].walletPaidCents,...fields},expected)
  await f.drive('startBusTrip',{id:trip.id,revision:1})
  await board(0)
  await f.save({salaryCents:0})
  assert.equal((await f.read()).commissionCents,0)
  await board(1,{code:'999999'},400)
  assert.equal((await f.read()).commissionCents,0)
  f.lose(2)
  const after=await board(1,{commissionBps:9900})
  assert.equal(after.payroll.commissionCents,1251)
  await board(1,{},409)
  await f.save({revision:1,commissionBps:500,salaryCents:0})
  assert.equal((await f.read()).dueCents,1251)
  await board(2)
  const view=await f.read()
  assert.equal(view.collectedCents,30012)
  assert.equal(view.commissionCents,1751)
  assert.equal(view.dueCents,1751)
  assert.equal((await f.drive('driverBusTrips')).payroll.commissionCents,1751)
  assert.doesNotMatch(JSON.stringify(await f.send('adminBusTrips')),/commissionBps|commissionCents/)
})

test('bus handoffs keep fares, commission and payments with each collecting driver',async()=>{
  const f=await fixture()
  await f.save({salaryCents:0})
  await f.save({driverId:f.other.id,salaryCents:0,commissionBps:500})
  const id=token().slice(0,24),fareCents=10004
  await f.send('saveBusTrip',{trip:{id,driverId:f.captain.id,revision:0,name:'Campus Express',city:'Karachi',
    status:'scheduled',departsAt:start+120000,capacity:12,plate:'ABC-555',fareCents,
    stops:[{name:'Saddar',minutes:0},{name:'Campus',minutes:30}]}})
  const seats=f.office().busTrips[0].tickets
  for(let i=1;i<=3;i++)seats.push({id:token().slice(0,24),profile:token(),status:'booked',name:'Passenger',
    from:0,to:1,totalCents:fareCents,code:'12345'+i,seats:[i],walletPaidCents:i===2?fareCents:0})
  f.office().topUps=[{method:'bus',ticketId:seats[1].id,profile:seats[1].profile,amountCents:-fareCents,status:'confirmed'}]
  await f.drive('startBusTrip',{id,revision:1})
  // A legacy fare predates per-ticket collection attribution.
  const [legacy]=f.office().busTrips[0].tickets
  Object.assign(legacy,{status:'boarded',paidAt:start,commissionBps:1250})
  delete legacy.code
  await f.pay({amountCents:501})
  const check=async(driver,collectedCents,commissionCents,paidCents)=>{
    const {drivers}=await f.send('adminBusPayroll')
    const row=drivers.find(d=>d.driverId===driver.id)
    const {payroll}=await f.drive('driverBusTrips',driver)
    for(const view of [row,payroll]) {
      assert.equal(view.collectedCents,collectedCents)
      assert.equal(view.commissionCents,commissionCents)
      assert.equal(view.paidCents,paidCents)
      assert.equal(view.dueCents,commissionCents-paidCents)
    }
  }
  const handoff=async(driver,expectedBoardedCount)=>{
    const [{revision}]=(await f.send('adminBusTrips')).trips
    const change={id,revision,driverId:driver.id,expectedStatus:'boarding',stopIndex:0,expectedTicketCount:3,expectedBoardedCount}
    f.lose(2)
    const {trips}=await f.send('reassignBusDriver',change)
    assert.equal(trips[0].collectedCents,expectedBoardedCount*fareCents)
    assert.doesNotMatch(JSON.stringify(trips),/driverHash|commissionBps|commissionCents/)
    const ticket=seats[expectedBoardedCount]
    await f.drive('boardBus',{...driver,id,revision:trips[0].revision,ticketId:ticket.id,
      code:ticket.code,cashCents:ticket.totalCents-ticket.walletPaidCents})
  }
  await check(f.captain,10004,1251,501)
  await handoff(f.other,1)
  await check(f.captain,10004,1251,501)
  await check(f.other,10004,500,0)
  await handoff(f.captain,2)
  await check(f.other,10004,500,0)
  await check(f.captain,20008,2502,501)
  const [trip]=(await f.send('adminBusTrips')).trips
  assert.equal(trip.walletCollectedCents,fareCents)
  assert.equal(trip.collectedCents,3*fareCents)
  assert.deepEqual((await f.read()).payments.map(p=>p.reference),['Bank-123'])
})

test('collections before payroll setup survive PKT month changes without retroactive earnings',async()=>{
  const f=await fixture()
  const trip={driverId:f.captain.id,id:token().slice(0,24),revision:0,name:'Campus Express',city:'Karachi',
    status:'scheduled',departsAt:start+120000,capacity:12,plate:'ABC-555',fareCents:18550,
    stops:[{name:'Saddar',minutes:0},{name:'Campus',minutes:30}]}
  await f.send('saveBusTrip',{trip})
  const ticket={id:token().slice(0,24),status:'booked',name:'Passenger',from:0,to:1,
    totalCents:trip.fareCents,code:'123456',seats:[1]}
  f.office().busTrips[0].tickets.push(ticket)
  await f.drive('startBusTrip',{id:trip.id,revision:1})
  await f.drive('boardBus',{id:trip.id,ticketId:ticket.id,code:ticket.code,cashCents:trip.fareCents})
  assert.equal((await f.read()).collectedCents,18550)
  const change={role:'driver',accountId:f.captain.id,suspended:true,reason:'Pending review'}
  await f.send('setSuspension',change)
  const suspended=await f.read()
  assert.equal(suspended.unavailable,true)
  assert.equal(suspended.collectedCents,18550)
  assert.equal(suspended.dueCents,0)
  await f.save({},400)
  f.advance(60000)
  const december={period:'2026-12',collectedCents:18550,salaryCents:0,commissionCents:0,paidCents:0,dueCents:0}
  assert.deepEqual((await f.read()).history,[december])
  await f.send('setSuspension',{...change,suspended:false})
  await f.save({period:'2027-01'})
  const january=await f.read()
  assert.deepEqual(january.history,[december])
  assert.equal(january.priorDueCents,0)
  assert.equal(january.dueCents,3_000_000)
  assert.equal(january.collectedCents,0)
  await f.pay({period:'2026-12'},409)
})

test('salary uses PKT month boundaries and changes leave past and current earned pay intact',async()=>{
  const f=await fixture()
  await f.save({commissionBps:0})
  await f.save({salaryCents:4_000_000,revision:1})
  await f.save({revision:1},409)
  const dec=await f.read()
  assert.equal(dec.salaryCents,3_000_000)
  assert.equal(dec.nextSalaryCents,4_000_000)
  assert.equal(dec.priorDueCents,0)
  f.advance(60000)
  const jan=await f.read()
  assert.equal(jan.period,'2027-01')
  assert.equal(jan.salaryCents,4000000)
  assert.equal(jan.priorDueCents,3000000)
  await f.save({revision:2,commissionBps:0,salaryCents:0},409)
  await f.pay({revision:2,amountCents:2_000_000})
  f.advance(60*86400000)
  const auth=await f.session()
  const mar=await f.read(auth)
  assert.equal(mar.period,'2027-03')
  assert.equal(mar.priorDueCents,9000000)
  assert.equal(mar.history.at(-1).paidCents,2_000_000)
  await f.save({...auth,period:mar.period,revision:mar.revision,salaryCents:0,commissionBps:0})
  f.advance(31*86400000)
  const apr=await f.read(await f.session())
  assert.equal(apr.salaryCents,0)
  assert.equal(apr.priorDueCents,13000000)
})

test('partial payments cannot exceed earned pay, race, repeat or reuse a settlement reference',async()=>{
  const f=await fixture()
  await f.save()
  for(const fields of [{amountCents:0},{amountCents:1.1},{reference:'   '},{reference:'!!!'}])await f.pay(fields,400)
  await f.pay({period:'2026-11'},409)
  await f.pay({amountCents:3000001},409)
  f.lose(2)
  await f.pay()
  await f.pay({},409)
  assert.equal(bankReferenceUsed(f.office(),'bank123'),true)
  assert.equal(cashReferenceUsed(f.office(),'BANK-123'),true)
  await f.save({driverId:f.other.id})
  await f.pay({driverId:f.other.id,reference:'bank 123'},409)
  f.office().payouts=[{method:'transfer',status:'confirmed',reference:'Ref-222'}]
  await f.pay({revision:2,reference:'REF.222'},409)
  const results=await Promise.all(['ZZZ','AAA'].map(reference=>f.pay({revision:2,reference},[200,409])))
  assert.equal(results.filter(p=>p.drivers).length,1)
  assert.match(results.find(p=>p.error).error,/Payroll changed/)
  const row=await f.read()
  assert.equal(row.payments.length,2)
  assert.equal(row.paidCents,20000)
  assert.equal(row.dueCents,2980000)
  await f.pay({revision:3,reference:'Last',amountCents:2980000})
  await f.pay({revision:4,reference:'Extra',amountCents:1},409)
  assert.equal((await f.read()).dueCents,0)
})

test('suspension keeps a payable record and the owner can turn off recurring pay',async()=>{
  const f=await fixture()
  await f.save()
  await f.send('setSuspension',{role:'driver',accountId:f.captain.id,suspended:true,reason:'Review requested'})
  assert.equal((await f.read()).unavailable,true)
  await f.save({revision:1,commissionBps:1000},409)
  await f.save({revision:1,salaryCents:0,commissionBps:0})
  await f.pay({revision:2})
  const row=await f.read()
  assert.equal(row.nextSalaryCents,0)
  assert.equal(row.dueCents,2990000)
})

test('driver statements show partial payments by payroll month and recording time without exposing private references',async()=>{
  const f=await fixture()
  const history=async()=> (await f.drive('driverBusTrips',{includePayHistory:true})).payroll
  assert.equal(await history(),undefined)
  await f.save()
  assert.deepEqual((await history()).payments,[])
  await f.pay({amountCents:1_000_000})
  f.advance(60000) // January in Pakistan, still December UTC
  await f.pay({revision:2,amountCents:2_000_000,reference:'final-December'})
  f.advance(60000)
  await f.pay({revision:3,period:'2027-01',amountCents:50_000,reference:'private-january'})
  const view=await history()
  assert.equal(view.period,'2027-01')
  assert.equal(view.paidCents,50_000)
  assert.equal(view.dueCents,2_950_000)
  assert.equal(view.priorDueCents,0)
  assert.equal(view.history[0].paidCents,3_000_000)
  assert.equal(view.history[0].dueCents,0)
  assert.deepEqual(view.history,(await f.read()).history)
  assert.deepEqual(view.payments,[
    {period:'2027-01',amountCents:50_000,at:start+120000},
    {period:'2026-12',amountCents:2_000_000,at:start+60000},
    {period:'2026-12',amountCents:1_000_000,at:start},
  ])
  assert.doesNotMatch(JSON.stringify(view),/Bank-123|private-january|final-December|reference|driverHash|driverId/)
  assert.equal((await f.drive('driverBusTrips',{...f.other,driverId:f.captain.id,includePayHistory:true})).payroll,undefined)
  assert.equal((await f.drive('driverBusTrips')).payroll.history,undefined)
  assert.deepEqual(await history(),view)
})
