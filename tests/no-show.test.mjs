import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {calculateFare} from '../shared/fare.mjs'
import {adminOverview} from '../shared/admin.mjs'

const minute=60_000
const token=()=>randomBytes(32).toString('hex')
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:null,riders:1,vehicle:0,
}
const total=calculateFare(plan).totalCents
const fee=Math.round(total/10)

// Isolated identities and storage. A failed compare-and-swap must rerun
// every time, assignment and balance check on the new authoritative state.
function fixture({credit=0,category={}}={}) {
  const drivers=[0,1].map(i=>({token:token(),key:token(),owner:token(),
    driver:{name:'Faisal',plate:'TEST-'+i,car:'Alto',vehicle:0}}))
  const riders=[0,1].map(()=>({riderId:token(),riderKey:token(),token:token(),profile:token(),owner:token()}))
  let now=Date.UTC(2026,11,18,10),intercept
  let data={rides:[],archives:[],version:0,catalog:{revision:0,
    categories:[{...defaultCatalog.categories[0],...category},...defaultCatalog.categories.slice(1)],
    rules:{tipLimitCents:30000,driverTipPercent:100}},
    office:{cases:[],payments:[],topUps:credit ? [{method:'admin',status:'confirmed',profile:riders[0].profile,
      reference:'SAMPLE',amountCents:credit,createdAt:now-1}] : []}}
  const dispatch=makeDispatch({
    accounts:{authorize:async(role,body)=>role==='driver'
      ? drivers.find(d=>d.key===body.key && d.token===body.token)
      : riders.find(r=>r.riderId===body.token && r.riderKey===body.key)},
    now:()=>now,read:async()=>structuredClone(data),
    write:async(rides,version,snapshot)=>{
      if(intercept) {
        const change=intercept
        intercept=undefined
        await change()
      }
      if(version!==data.version)return false
      data=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
  })
  async function send(body,expected=200) {
    const response=await dispatch(new Request('https://roam.invalid/api/dispatch',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
    const payload=await response.json()
    assert.equal(response.status,expected,body.action+' '+(payload.error??''))
    return payload
  }
  const drive=(action,id,fields={},status,i=0)=>{
    const {token,key}=drivers[i]
    return send({action,token,key,id,...fields},status)
  }
  const rider=(action,fields={},i=0)=>{
    const {riderId,riderKey,token}=riders[i]
    return send({action,riderId,riderKey,token:['wallet','riderHistory'].includes(action)?riderId:token,...fields})
  }
  const book=async(fields={},i=0)=>(await rider('create',{plan,historyToken:riders[i].riderId,...fields},i)).ride
  const report=(id,charge=fee,status,i)=>drive('reportNoShow',id,{expectedChargeCents:charge},status,i)
  const arrive=async(id,fields={})=>{
    await drive('accept',id,fields)
    return (await drive('arrive',id)).ride
  }
  return {book,drive,rider,report,arrive,advance:ms=>{now+=ms},time:()=>now,state:()=>data,
    race:change=>{intercept=change}}
}

test('no-show requires the assigned driver, arrival, full wait and reviewed fee. Duplicate reports settle once',async()=>{
  const f=fixture({credit:1200})
  const {id}=await f.book({requirePin:true,pickupNote:'Near the entrance'})
  await f.report(id,fee,403)
  await f.drive('accept',id)
  await f.report(id,fee,409)
  const {ride}=await f.drive('arrive',id)
  assert.equal(ride.noShowAt,f.time()+5*minute)
  assert.equal(ride.noShowFeeCents,fee)
  f.advance(5*minute-1)
  await f.drive('reportNoShow',id,{arrivedAt:0,now:f.time()+minute,expectedChargeCents:fee},409)
  f.advance(1)
  await f.drive('reportNoShow',id,{},409)
  await f.report(id,fee,403,1)
  await f.report(id,fee+1,409)
  assert.equal((await f.rider('status')).ride.status,'arrived')
  f.race(()=>f.report(id))
  const result=await f.report(id)
  assert.equal(result.ride.status,'cancelled')
  assert.equal(result.ride.noShow,true)
  assert.equal(result.ride.earnings,undefined)
  assert.equal(result.ride.cancellation,undefined)
  assert.equal(result.ride.walletReservedCents,undefined)
  assert.equal(result.rematching,undefined)
  const version=f.state().version
  f.advance(3000)
  assert.deepEqual(await f.report(id),result)
  assert.equal(f.state().version,version)
  assert.deepEqual((await f.drive('list')).rides,[])
  assert.equal((await f.drive('driverHistory')).rides[0].noShow,true)
  const ended=(await f.rider('status')).ride
  assert.equal(ended.startPin,undefined)
  assert.equal(ended.pickupNote,undefined)
  assert.deepEqual(ended.cancellation,{by:'noShow',chargeCents:fee,walletPaidCents:1200,releasedCents:0,deferredCents:fee-1200})
  assert.deepEqual((await f.rider('riderHistory')).rides[0],ended)
  const wallet=await f.rider('wallet')
  assert.equal(wallet.walletBalanceCents,0)
  assert.equal(wallet.walletReservedCents,0)
  assert.equal(wallet.pendingFeeCents,fee-1200)
  const admin=adminOverview(f.state(),f.time()).rides[0]
  assert.deepEqual(admin.noShow,{arrivedAt:ride.arrivedAt,eligibleAt:ride.noShowAt,reportedAt:ride.noShowAt})
  assert.equal(admin.noShowChargeCents,fee)
  assert.equal(admin.noShowWalletCents,1200)
  assert.equal(admin.noShowDeferredCents,fee-1200)
  const next=await f.book({token:token(),expectedPriorFeeCents:fee-1200})
  assert.equal(next.quoteCents,total+fee-1200)
})

test('a scheduled ride uses the later pickup time and its booked free minutes even with waiting charges disabled',async()=>{
  for(const free of [3,8,360]) {
    const f=fixture({credit:total,category:{waitFreeMinutes:free,cancelPercent:0,cancelFlatCents:1570}})
    const when=f.time()+10*minute
    const {id}=await f.book({plan:{...plan,when},useWallet:true})
    const ride=await f.arrive(id)
    assert.equal(ride.noShowAt,when+Math.max(5,free)*minute)
    assert.equal(ride.noShowFeeCents,1570)
    f.advance(ride.noShowAt-f.time()-1)
    await f.report(id,1570,409)
    f.advance(1)
    await f.report(id,1570)
    const {cancellation}= (await f.rider('status')).ride
    assert.deepEqual(cancellation,{by:'noShow',chargeCents:1570,walletPaidCents:1570,releasedCents:total-1570,deferredCents:0})
    assert.equal((await f.rider('wallet')).walletBalanceCents,total-1570)
  }
})

test('a no-show applies the discounted cancellation fee, removes the upfront tip and never bills waiting',async()=>{
  const f=fixture({credit:total*2,category:{waitFreeMinutes:1,waitPerMinuteCents:1000}})
  const discounted=total-Math.round(total/10)
  const {id}=await f.book({promoCode:'ROAM10',tipCents:5000,expectedDriverTipPercent:100,
    expectedTotalCents:discounted+5000,expectedWalletCents:0})
  const ride=await f.arrive(id)
  const expected=Math.round(discounted/10)
  assert.equal(ride.noShowFeeCents,expected)
  f.advance(15*minute)
  await f.report(id,expected)
  const {fare,cancellation}=f.state().rides[0]
  assert.equal(fare.totalCents,discounted)
  assert.equal(fare.waitingCents,undefined)
  assert.equal(fare.bookingTipCents,undefined)
  assert.equal(cancellation.walletPaidCents,expected)
  assert.equal((await f.rider('wallet')).walletBalanceCents,total*2-expected)
})

test('arrival preserves longer assignments and leaves five minutes to report even just before expiry',async()=>{
  for (const delay of [0,1,5*minute-1000,5*minute,5*minute+1]) {
    const f=fixture({category:{waitFreeMinutes:355}})
    const {id}=await f.book()
    const {ride:accepted}=await f.drive('accept',id)
    f.advance(delay)
    const {ride}=await f.drive('arrive',id)
    assert.equal(ride.noShowAt,f.time()+355*minute)
    assert.equal(ride.expiresAt,Math.max(accepted.expiresAt,ride.noShowAt+5*minute))
    f.advance(360*minute-1)
    assert.equal((await f.rider('status')).ride.status,'arrived')
    await f.report(id)
  }
  const f=fixture({category:{waitFreeMinutes:3}})
  const {id}=await f.book()
  const {ride:accepted}=await f.drive('accept',id)
  f.advance(2*minute)
  assert.equal((await f.drive('arrive',id)).ride.expiresAt,accepted.expiresAt)
})

test('a carpool protects the later no-show time on both bookings when free minutes changed between bookings',async()=>{
  const f=fixture()
  const first=await f.book({pool:{mode:'public'}})
  const {catalog}=f.state()
  catalog.categories[0]={...catalog.categories[0],waitFreeMinutes:358}
  const second=await f.book({pool:{mode:'public'}},1)
  const [offer]=(await f.drive('list')).rides
  await f.arrive(offer.id,{poolRevision:offer.pool.revision,offerRound:offer.offerRound})
  const a=(await f.rider('status')).ride
  const b=(await f.rider('status',{},1)).ride
  assert.equal(a.noShowAt,f.time()+5*minute)
  assert.equal(b.noShowAt,f.time()+358*minute)
  assert.equal(a.expiresAt,b.noShowAt+5*minute)
  assert.equal(b.expiresAt,a.expiresAt)
  f.advance(363*minute-1)
  await f.report(second.id,b.noShowFeeCents)
  assert.equal((await f.drive('start',first.id)).ride.status,'riding')
})

test('free no-shows still require confirmation, parcels and superseded assignments cannot incur no-show charges',async()=>{
  const f=fixture({category:{cancelPercent:0}})
  const {id}=await f.book()
  await f.arrive(id)
  f.advance(5*minute)
  await f.drive('reportNoShow',id,{},409)
  await f.report(id,0)
  assert.equal((await f.rider('status')).ride.cancellation.chargeCents,0)
  const g=fixture()
  const parcel=await g.book({service:{type:'parcel',recipient:'Farah',phone:'03001234567',description:'Small book',confirmed:true}})
  assert.equal((await g.arrive(parcel.id)).noShowAt,undefined)
  g.advance(8*minute)
  await g.report(parcel.id,fee,409)
  assert.equal((await g.drive('cancelDriver',parcel.id)).rematching,true)
  await g.report(parcel.id,fee,403)
  assert.equal((await g.rider('status')).ride.status,'searching')
})

test('a start or an ordinary driver cancellation winning the write race prevents a stale no-show fee',async()=>{
  for (const action of ['start','cancelDriver']) {
    const f=fixture()
    const {id}=await f.book()
    await f.arrive(id)
    f.advance(6*minute)
    f.race(()=>f.drive(action,id))
    await f.report(id,fee,action==='start'?409:403)
    const ride=(await f.rider('status')).ride
    assert.equal(ride.status,action==='start'?'riding':'searching')
    assert.equal(ride.cancellation,undefined)
    assert.equal(ride.noShow,undefined)
  }
})

test('carpool no-shows end only the selected booking. The other rider keeps their quote and driver',async()=>{
  for (const i of [0,1]) {
    const f=fixture()
    const pair=[await f.book({pool:{mode:'public'}}),await f.book({pool:{mode:'public'}},1)]
    const [offer]=(await f.drive('list')).rides
    await f.arrive(offer.id,{poolRevision:offer.pool.revision,offerRound:offer.offerRound})
    f.advance(5*minute)
    const expected=Math.round(pair[i].quoteCents/10)
    await f.report(pair[i].id,expected)
    assert.equal((await f.rider('status',{},i)).ride.cancellation.deferredCents,expected)
    const survivor=(await f.rider('status',{},1-i)).ride
    assert.equal(survivor.pool.solo,true)
    assert.equal(survivor.status,'arrived')
    assert.equal(survivor.quoteCents,pair[1-i].quoteCents)
    assert.equal((await f.drive('start',survivor.id)).ride.status,'riding')
  }
})
