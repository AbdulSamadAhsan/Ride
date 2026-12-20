import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {tomorrowAt,departureIssue} from '../shared/bus-departure.mjs'
import {pickupTimestamp,pickupFields} from '../shared/pakistan-time.mjs'

const token=()=>randomBytes(32).toString('hex')
const minute=60_000,day=1440*minute
const start=Date.UTC(2026,11,30,18,30) // 23:30 PKT
const drivers=['Amir','Kamran'].map(name=>({name,id:token().slice(0,16),owner:token(),busOnly:true}))
const stops=['Saddar','Civic Centre','University Gate','Depot'].map((name,i)=>({name,minutes:i*15}))
const segmentCents=[2015,3505,5100]
const repeat={frequency:'daily',count:3}
const route=(fields={})=>({
  id:token().slice(0,24),revision:0,name:'University Express',city:'Karachi',plate:'BUS-101',
  status:'scheduled',driverId:drivers[0].id,capacity:8,fareCents:10620,departsAt:start+20*minute,stops,...fields,
})

async function post(handler,body,status=200) {
  const response=await handler(new Request('https://local.invalid/api',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  }))
  const data=await response.json()
  assert.ok([].concat(status).includes(response.status),body.action+' HTTP '+response.status+' '+(data.error??''))
  return data
}

function fixture() {
  let queue={rides:[],archives:[],version:0},loseWrite=false
  const key=token()
  const dispatch=makeDispatch({
    now:()=>start,
    accounts:{
      busDrivers:async body=>body.key===key?drivers:Response.json({error:'Unauthorized'},{status:401}),
      busDriverActive:async owner=>drivers.some(d=>d.owner===owner),
      activeBusDrivers:async()=>new Set(drivers.map(d=>d.owner)),
      authorize:async(role,body)=>role==='rider'?{owner:body.token,profile:body.token,name:'Rider'}:
        {owner:drivers[0].owner,driver:drivers[0],sessionHash:body.token},
    },
    read:async()=>structuredClone(queue),
    write:async(rides,version,snapshot)=>{
      if(loseWrite){loseWrite=false;return false}
      if(version!==queue.version)return false
      queue=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
  })
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  const admin=(action,fields={},status)=>post(gateway,{action,key,...fields},status)
  const save=async(trip,status)=>(await admin('saveBusTrip',{trip},status)).trips
  const schedule=async()=>(await post(dispatch,{action:'busSchedule'})).trips
  const book=async(trip,fields={},status,riderId=token())=>(await post(dispatch,{
    action:'bookBus',token:riderId,riderId,riderKey:token(),requestId:token(),id:trip.id,revision:trip.revision,
    from:0,to:3,seats:[1],expectedTotalCents:trip.fareCents,...fields,
  },status)).ticket
  return {admin,save,schedule,book,version:()=>queue.version,lose:()=>{loseWrite=true},
    driver:async()=>(await post(dispatch,{action:'driverBusTrips',token:token()})).trips}
}

test('a daily draft publishes once across the year boundary with independent departures and seats',async()=>{
  const f=fixture()
  const proposal=route({repeat,segmentCents})
  const drafts=await f.save({...proposal,status:'draft',driverId:'',plate:''})
  assert.equal(drafts.length,1)
  assert.deepEqual(drafts[0].repeat,repeat)
  assert.deepEqual(drafts[0].segmentCents,segmentCents)
  assert.deepEqual(await f.schedule(),[])
  const publish={...proposal,revision:drafts[0].revision}
  f.lose()
  const trips=await f.save(publish)
  assert.equal(f.version(),2)
  assert.equal(trips.length,3)
  assert.equal(trips[0].id,proposal.id)
  assert.equal(new Set(trips.map(t=>t.id)).size,3)
  assert.ok(trips[0].series.id)
  trips.forEach((t,i)=>{
    assert.deepEqual(t.series,{...repeat,id:trips[0].series.id,number:i+1})
    assert.equal(t.repeat,undefined)
    assert.equal(t.departsAt,proposal.departsAt+i*day)
    assert.deepEqual(t.segmentCents,segmentCents)
    assert.equal(t.driverId,proposal.driverId)
  })
  await f.save(publish,409)
  assert.deepEqual((await f.driver()).map(t=>t.id),trips.map(t=>t.id))
  const rider=token()
  await f.book(trips[0],{},200,rider)
  await f.book(trips[1],{},200,rider)
  const [first,second,third]=await f.schedule()
  assert.deepEqual(first.taken,[[1],[1],[1]])
  assert.deepEqual(second.taken,first.taken)
  assert.deepEqual(third.taken,[[],[],[]])
  await f.save({...trips[0],name:'Locked departure'},409)
  const edited=await f.save({...trips[2],series:undefined,name:'Late Express'})
  assert.deepEqual(edited[2].series,trips[2].series)
  assert.equal(edited[2].name,'Late Express')
  assert.equal(edited[1].name,proposal.name)
  await f.admin('cancelBusTrip',{id:first.id,revision:first.revision})
  assert.deepEqual((await f.schedule()).map(t=>t.id),[second.id,third.id])
  const copies=await f.save({...edited[1],id:token().slice(0,24),revision:0,departsAt:start+4*day})
  assert.deepEqual(copies.at(-1).tickets,[])
  assert.equal(copies.at(-1).series,undefined)
})

test('weekly departures keep the same time and validate the last occurrence against 180 days',async()=>{
  const f=fixture()
  const weekly=route({repeat:{frequency:'weekly',count:3},departsAt:start+166*day})
  await f.save({...weekly,departsAt:weekly.departsAt+minute},400)
  assert.equal(f.version(),0)
  const trips=await f.save(weekly)
  assert.deepEqual(trips.map(t=>t.departsAt),[166,173,180].map(days=>start+days*day))
  assert.equal(trips.at(-1).series.frequency,'weekly')
  assert.equal(trips.at(-1).series.number,3)
})

test('bad repeat settings cannot silently publish a single departure',async()=>{
  const f=fixture()
  for(const setting of [{},[],{frequency:'monthly',count:3},
    ...[1,0,-1,2.5,'3',31].map(count=>({frequency:'daily',count}))]){
    await f.save(route({repeat:setting}),400)
  }
  assert.equal(f.version(),0)
  assert.equal((await f.save(route({repeat:{frequency:'daily',count:30}}))).length,30)
})

test('a later driver or plate overlap prevents the entire series and leaves its draft intact',async()=>{
  for(const fields of [{driverId:drivers[1].id},{plate:'BUS-102'}]){
    const f=fixture()
    const trip=route({repeat})
    const [draft]=await f.save({...trip,status:'draft'})
    const before=await f.save(route({...fields,departsAt:trip.departsAt+2*day+10*minute}))
    await f.save({...trip,revision:draft.revision},409)
    assert.equal(f.version(),2)
    assert.deepEqual((await f.admin('adminBusTrips')).trips,before)
  }
})

test('concurrent publications with one date in common commit only the winning schedule',async()=>{
  const f=fixture()
  const daily=route({repeat})
  const weekly=route({repeat:{frequency:'weekly',count:3},departsAt:daily.departsAt+2*day})
  const results=await Promise.all([daily,weekly].map(trip=>f.save(trip,[200,409])))
  const successful=results.filter(Boolean)
  assert.equal(successful.length,1)
  assert.equal(f.version(),1)
  const published=await f.schedule()
  assert.equal(published.length,3)
  assert.deepEqual(published.map(t=>t.id),successful[0].map(t=>t.id))
})

test('segment fares use only the selected legs, in paisa per seat, including after repricing',async()=>{
  const f=fixture()
  const [old]=await f.save(route({segmentCents:[1000,4520,5100]}))
  const [trip]=await f.save({...old,segmentCents})
  const [visible]=await f.schedule()
  assert.deepEqual(visible.segmentCents,segmentCents)
  assert.equal(visible.tickets,undefined)
  await f.book(old,{from:1,to:3,expectedTotalCents:9620},409)
  await f.book(trip,{from:1,to:3,expectedTotalCents:9620,segmentCents:old.segmentCents},409)
  await f.book(trip,{from:1,to:3},409)
  const ticket=await f.book(trip,{from:1,to:3,seats:[1,2],expectedTotalCents:17210})
  assert.equal(ticket.totalCents,17210)
  assert.deepEqual(ticket.trip.segmentCents,segmentCents)
  const next=await f.book(trip,{to:1,expectedTotalCents:2015})
  assert.equal(next.totalCents,2015)
  const full=await f.book(trip,{seats:[3]})
  assert.equal(full.totalCents,10620)
  const [manifest]=await f.driver()
  assert.deepEqual(manifest.tickets.map(t=>t.totalCents),[17210,2015,10620])
  assert.deepEqual((await f.schedule())[0].taken,[[1,3],[1,2,3],[1,2,3]])
})

test('invalid segment prices are rejected and flat fares still apply to any pair of stops',async()=>{
  const f=fixture()
  for(const prices of ['invalid',{},[],[10620],[5100,5100,320,100],[99,521,10000],
      [2015.5,3504.5,5100],['2015',3505,5100],[2015,3505,5101]]){
    await f.save(route({segmentCents:prices}),400)
  }
  assert.equal(f.version(),0)
  const [trip]=await f.save(route())
  const ticket=await f.book(trip,{from:1,to:2})
  assert.equal(ticket.totalCents,trip.fareCents)
})

test('an older schedule editor cannot erase draft repetition or segment prices',async()=>{
  const f=fixture()
  const [draft]=await f.save(route({status:'draft',repeat:{frequency:'daily',count:2},segmentCents}))
  const legacy={...draft,repeat:undefined,segmentCents:undefined}
  await f.save(legacy,409)
  const overview=await f.admin('adminBusTrips')
  assert.equal(overview.scheduleVersion,2)
  const [flat]=await f.save({...legacy,scheduleVersion:overview.scheduleVersion})
  assert.equal(flat.segmentCents,undefined)
  assert.equal(flat.repeat,undefined)
})

test('a missed AM departure can move to tomorrow in PKT without changing its fares or repeat settings',async()=>{
  const f=fixture()
  const trip=route({departsAt:pickupTimestamp('2026-12-30','08:00'),repeat,segmentCents})
  const denied=await f.admin('saveBusTrip',{trip},400)
  assert.match(denied.error,/time has passed/)
  assert.equal(f.version(),0)
  const [draft]=await f.save({...trip,status:'draft'})
  assert.equal(draft.departsAt,trip.departsAt)
  assert.deepEqual(await f.schedule(),[])
  const published=await f.save({...trip,revision:draft.revision,departsAt:tomorrowAt(start,'08:00')})
  assert.deepEqual(published.map(t=>pickupFields(t.departsAt)),['2026-12-31T08:00','2027-01-01T08:00','2027-01-02T08:00'])
  for(const t of published)assert.deepEqual(t.segmentCents,segmentCents)
})

test('Pakistan morning and midnight departures distinguish elapsed minutes from the 180-day cutoff',async()=>{
  const now=pickupTimestamp('2026-12-31','08:33')+25000
  assert.match(departureIssue(pickupTimestamp('2026-12-31','08:33'),now),/passed/)
  assert.equal(departureIssue(pickupTimestamp('2026-12-31','08:34'),now),'')
  assert.equal(departureIssue(pickupTimestamp('2026-12-31','20:33'),now),'')
  assert.equal(pickupFields(tomorrowAt(now,'00:00')),'2027-01-01T00:00')
  assert.equal(pickupFields(tomorrowAt(pickupTimestamp('2027-01-01','01:00'),'08:33')),'2027-01-02T08:33')
  const f=fixture()
  for(const [departsAt,message] of [[start,/passed/],[start+180*day+minute,/180 days/]]) {
    const denied=await f.admin('saveBusTrip',{trip:route({departsAt})},400)
    assert.match(denied.error,message)
  }
  assert.equal(f.version(),0)
  const [first]=await f.save(route({departsAt:start+minute}))
  assert.equal(first.departsAt,start+minute)
})
