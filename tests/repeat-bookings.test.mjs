import assert from 'node:assert/strict'
import test from 'node:test'
import {randomBytes} from 'node:crypto'
import {BlobPreconditionFailedError} from '@vercel/blob'
import {makeStore} from '../shared/store.mjs'
import {makeAccounts} from '../shared/accounts.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {calculateFare} from '../shared/fare.mjs'
import {customerFare,offerFor,withBookingTip} from '../shared/customer.mjs'

const id=()=>randomBytes(32).toString('hex')
const minute=60000,day=1440*minute
const start=Date.UTC(2026,11,16,10)
const plan={
  pickup:{name:'Market',lat:31.55,lon:74.35},stops:[{name:'Shop',lat:31.59,lon:74.34}],
  dropoff:{name:'Library',lat:31.57,lon:74.33},riders:1,vehicle:0,when:start+60*minute,
}
const base=calculateFare(plan)
const total=base.totalCents
const repeat={frequency:'daily',count:4,expectedCents:total}
const rider=()=>({riderKey:id(),riderId:id(),owner:id(),profile:id()})
const credentials=r=>({riderKey:r.riderKey,riderId:r.riderId})

// Serialize through the production store with optimistic writes, including
// competing driver inboxes, changing wallet balances and application restarts.
function fixture(balance=0,repeatAccess,repeatAccessFor) {
  const a=rider(),b=rider()
  const driver={token:id(),key:id()}
  const token=id()
  let time=start,suspended=false,version=1
  const initial={rides:[],archives:[],catalog:{...defaultCatalog,rules:{driverBonusCents:100,
    loyaltyCents:50,tipLimitCents:5000,driverTipPercent:80}},office:{cases:[],payments:[],
    topUps:[{profile:a.profile,status:'confirmed',amountCents:balance}]}}
  let persisted=JSON.stringify(initial)
  const now=()=>time
  const store=makeStore({now,
    async head(){return {etag:String(version)}},
    async get(){return {stream:new Response(persisted).body}},
    async put(path,body,options){
      if(options.ifMatch!==String(version))throw new BlobPreconditionFailedError()
      persisted=body
      version++
    },
  })
  const accounts={
    repeatAccess,repeatAccessFor,
    activeRider:async profile=>profile===a.profile&&!suspended,
    authorize:async(role,body)=>{
      if(role==='driver' && body.key===driver.key && body.token===driver.token)
        return {owner:driver.token,driver:{name:'Sid',car:'White Alto',vehicle:0,plate:'TEST-8'}}
      const r=[a,b].find(x=>x.riderId===body.token && x.riderKey===body.key)
      if(role==='rider'&&r)return {profile:r.profile,owner:r.owner,name:'Ali',suspended}
      return Response.json({error:'Sign in.'},{status:401})
    },
  }
  async function send(body,expected=200) {
    const post=makeDispatch({...store,accounts,now})
    const res=await post(new Request('https://roam.invalid/api/dispatch',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
    const raw=await res.text()
    assert.doesNotMatch(raw,/"(profile|historyOwner|owner|legacyOwner|accountRequest|riderKey|riderId|driverHash)":/)
    const data=JSON.parse(raw)
    assert.equal(res.status,expected,body.action+' '+(data.error??''))
    return data
  }
  const book=(changes={},status)=>send({action:'create',token,plan,...credentials(a),historyToken:a.riderId,
    expectedTotalCents:total,repeat,autoDispatch:true,requirePin:true,pickupNote:'By the gate',...changes},status)
  const self=(action,extra={},status)=>send({action,token,...credentials(a),...extra},status)
  const profile=(action='repeatBookings',extra={},status)=>self(action,{token:a.riderId,...extra},status)
  const drive=(action='list',extra={})=>send({action,...driver,...extra})
  const view=()=>JSON.parse(persisted)
  const change=fn=>{const copy=view();fn(copy);persisted=JSON.stringify(copy);version++}
  return {a,b,driver,token,book,view,profile,self,drive,send,change,at:t=>time=t,suspend:()=>suspended=true}
}

test('daily schedule prices are frozen, future dispatch is exactly once, and only one fare is held or paid at a time',async()=>{
  const f=fixture(3*total)
  f.change(s=>{s.catalog.rules.driverOfferSeconds=75})
  const first=withBookingTip(customerFare(base,offerFor('WELCOME20')),1000,80)
  const payload={requirePin:false,useWallet:true,expectedWalletCents:first.totalCents,expectedTotalCents:first.totalCents,
    promoCode:'WELCOME20',tipCents:1000,expectedDriverTipPercent:80}
  const {ride}=await f.book(payload)
  assert.equal(ride.quoteCents,first.totalCents)
  assert.deepEqual(ride.repeat,{frequency:'daily',count:4,number:1})
  assert.equal((await f.book(payload)).ride.id,ride.id)
  const later=plan.when+day
  const upcoming=await f.profile()
  assert.equal(upcoming.series.length,1)
  assert.deepEqual(upcoming.series[0].dates,[later,later+day,later+2*day])
  assert.equal(upcoming.series[0].totalCents,total)
  assert.equal((await f.profile('wallet')).walletReservedCents,first.totalCents)
  f.at(plan.when)
  await f.drive()
  for(const action of ['accept','arrive','start'])await f.drive(action,{id:ride.id})
  const {otp}=await f.self('endOtp',{id:ride.id})
  const paid=await f.drive('finish',{id:ride.id,otp})
  assert.equal(paid.ride.fare.walletPaidCents,first.totalCents)
  f.change(s=>{s.catalog.categories[0].perKmCents=99999;s.catalog.rules.driverBonusCents=0;s.catalog.rules.driverOfferSeconds=15})
  f.at(later-15*minute-1)
  assert.equal((await f.drive()).rides.length,0)
  assert.equal((await f.profile('wallet')).walletReservedCents,0)
  f.at(later-15*minute)
  const [x,y,z]=await Promise.all([f.drive(),f.drive(),f.profile()])
  assert.equal(f.view().rides.length,2)
  assert.equal(x.rides.length,1)
  assert.deepEqual(y.rides,x.rides)
  assert.ok(!JSON.stringify(x).includes(z.activeToken))
  assert.notEqual(z.activeToken,f.token)
  const {ride:second}=await f.self('status',{token:z.activeToken})
  assert.equal(second.id,x.rides[0].id)
  assert.equal(second.driverOfferSeconds,75)
  assert.equal(x.rides[0].acceptBy,later-15*minute+75000)
  assert.equal(second.plan.when,later)
  assert.equal(second.plan.stops[0].name,'Shop')
  assert.equal(second.pickupNote,'By the gate')
  assert.equal(second.quoteCents,total)
  assert.equal(second.quoteTipCents,undefined)
  assert.equal(second.quotePromoCode,undefined)
  assert.equal(second.walletReservedCents,total)
  assert.equal(second.repeat.number,2)
  assert.equal(x.rides[0].earnings.bonusCents,100)
  assert.equal((await f.profile()).series[0].dates.length,2)
  await f.self('cancel',{token:z.activeToken})
  assert.equal((await f.profile('wallet')).walletReservedCents,0)
  assert.equal((await f.profile('wallet')).walletBalanceCents,total*3-first.totalCents+50)
})

test('weekly pickups can be cancelled individually or together only by their authenticated owner',async()=>{
  const f=fixture()
  const {ride}=await f.book({repeat:{...repeat,frequency:'weekly',count:5}})
  const {series:[s]}=await f.profile()
  assert.deepEqual(s.dates,[7,14,21,28].map(n=>plan.when+n*day))
  const other={...credentials(f.b),token:f.b.riderId}
  assert.deepEqual((await f.profile('repeatBookings',other)).series,[])
  await f.profile('cancelRepeat',{...other,seriesId:s.id,all:true},404)
  await f.profile('cancelRepeat',{seriesId:s.id,when:plan.when},409)
  const single=await f.profile('cancelRepeat',{seriesId:s.id,when:s.dates[1]})
  assert.deepEqual(single.series[0].dates,[s.dates[0],s.dates[2],s.dates[3]])
  await f.profile('cancelRepeat',{seriesId:s.id,when:s.dates[1]},409)
  const all=await f.profile('cancelRepeat',{seriesId:s.id,all:true})
  assert.equal(all.activeToken,f.token)
  assert.equal(all.series.length,0)
  assert.equal((await f.self('status')).ride.id,ride.id)
  await f.self('cancel')
  f.at(s.dates[0])
  assert.equal((await f.drive()).rides.length,0)
})

test('dispatch rejects stale prices, invalid repetition, guest identities, out-of-window times and duplicate dates',async()=>{
  const f=fixture()
  for(const invalid of [null,{}, {...repeat,count:'2'}, {...repeat,count:1}, {...repeat,count:2.5},
    {...repeat,count:31},{...repeat,frequency:'weekly',count:6},{...repeat,frequency:'monthly'}])
    await f.book({repeat:invalid},400)
  await f.book({repeat:{...repeat,expectedCents:total-1}},409)
  await f.book({plan:{...plan,when:null}},400)
  await f.send({action:'create',token:id(),plan,repeat,expectedTotalCents:total},403)
  await f.send({action:'repeatBookings',token:id()},403)
  await f.profile('repeatBookings',{riderKey:id()},401)
  assert.equal(f.view().rides.length,0)
  await f.book()
  await f.self('cancel')
  await f.book({token:id()},409)
  assert.equal(f.view().rides.length,1)
})

test('a repeat never overlaps an open ride and late pickups are skipped without a second charge',async()=>{
  const f=fixture()
  await f.book()
  f.at(plan.when+day)
  assert.equal((await f.profile()).activeToken,f.token)
  assert.equal(f.view().rides.length,1)
  f.at(plan.when+day+31*minute)
  assert.equal((await f.profile()).series[0].dates.length,2)
  await f.self('cancel')
  assert.equal((await f.profile()).activeToken,undefined)
  f.at(plan.when+2*day-10*minute)
  const next=await f.profile()
  assert.equal((await f.self('status',{token:next.activeToken})).ride.repeat.number,3)
  await f.self('cancel',{token:next.activeToken})
  f.suspend()
  f.at(plan.when+3*day)
  assert.equal((await f.drive()).rides.length,0)
  assert.equal(f.view().rides.length,2)
  assert.equal(f.view().office.repeatBookings,undefined)
})

test('temporary suspension skips a due pickup without deleting later dates or reserving credit',async()=>{
  let access='paused'
  const f=fixture(total,async()=>access)
  await f.book()
  await f.self('cancel')
  f.at(plan.when+day-10*minute)
  assert.equal((await f.drive()).rides.length,0)
  assert.equal(f.view().office.repeatBookings[0].dates.length,3)
  f.at(plan.when+day)
  assert.equal((await f.drive()).rides.length,0)
  assert.equal(f.view().rides.length,1)
  assert.equal(f.view().office.repeatBookings[0].dates.length,2)
  access=true
  f.at(plan.when+2*day-10*minute)
  const next=await f.profile()
  assert.equal((await f.self('status',{token:next.activeToken})).ride.repeat.number,3)
})

test('a guest series keeps wallet opt-out, fresh PINs and the reviewed passenger details, and carries a late fee just once',async()=>{
  const f=fixture()
  const {ride}=await f.book({guest:{name:'Visitor'},useWallet:false})
  f.at(plan.when)
  await f.drive()
  await f.drive('accept',{id:ride.id})
  await f.drive('arrive',{id:ride.id})
  const fee=(await f.self('cancelQuote')).cancellation
  assert.ok(fee.deferredCents>0)
  await f.self('cancel',{expectedChargeCents:fee.chargeCents,expectedWalletPaidCents:0})
  f.change(s=>s.office.topUps[0].amountCents=1000)
  f.at(plan.when+day-15*minute)
  const {activeToken}=await f.profile()
  const {ride:next}=await f.self('status',{token:activeToken})
  assert.equal(next.quoteCents,total+fee.deferredCents)
  assert.equal(next.walletReservedCents,undefined)
  assert.equal(next.guest.name,'Visitor')
  assert.equal(next.pinRequired,true)
  const points=await f.drive()
  assert.equal(points.rides.length,1)
  assert.equal(points.rides[0].guest,undefined)
  await f.drive('accept',{id:next.id})
  const {ride:assigned}=await f.self('status',{token:activeToken})
  assert.match(assigned.startPin,/^\d{4}$/)
  for(const action of ['arrive','start'])await f.drive(action,{id:next.id,pin:assigned.startPin})
  const {otp}=await f.self('endOtp',{id:next.id,token:activeToken})
  await f.drive('finish',{id:next.id,otp})
  f.at(plan.when+2*day)
  const third=await f.profile()
  assert.equal((await f.self('status',{token:third.activeToken})).ride.quoteCents,total)
})

test('a single pickup cannot double-book a pending repeat, but the rider can cancel and replace the date',async()=>{
  for(const [frequency,step] of [['daily',day],['weekly',7*day]]) {
    const f=fixture(total)
    await f.book({repeat:{...repeat,frequency}})
    await f.self('cancel')
    const {series:[series]}=await f.profile()
    const when=plan.when+2*step
    const single={token:id(),repeat:undefined,plan:{...plan,when},useWallet:true}
    assert.match((await f.book(single,409)).error,/already have a pickup/)
    assert.equal((await f.profile('wallet')).walletReservedCents,0)
    assert.deepEqual((await f.profile()).series,[series])
    // The same time belongs to different schedules on different accounts.
    await f.book({...single,...credentials(f.b),historyToken:f.b.riderId,token:id(),useWallet:false})
    await f.profile('cancelRepeat',{seriesId:series.id,when})
    const {ride}=await f.book(single)
    assert.equal(ride.walletReservedCents,total)
    assert.equal((await f.book(single)).ride.id,ride.id)
  }
})

test('an existing paid pickup suppresses only the conflicting date in a legacy series',async()=>{
  const f=fixture()
  await f.book()
  await f.self('cancel')
  const when=plan.when+day
  const token=id()
  const saved=f.view().office.repeatBookings
  f.change(s=>delete s.office.repeatBookings)
  const {ride}=await f.book({token,repeat:undefined,plan:{...plan,when},requirePin:false})
  // Simulate a series and a conflicting one-off created before the check.
  f.change(s=>s.office.repeatBookings=saved)
  f.at(when)
  await f.drive()
  for(const action of ['accept','arrive','start'])await f.drive(action,{id:ride.id})
  f.at(when+8*minute)
  const {otp}=await f.self('endOtp',{token,id:ride.id})
  await f.drive('finish',{id:ride.id,otp})
  await f.drive('collect',{id:ride.id,method:'cash'})
  assert.equal((await f.drive()).rides.length,0)
  assert.deepEqual((await f.profile()).series[0].dates,[when+day,when+2*day])
  assert.equal(f.view().rides.length,2)
  f.at(when+day-15*minute)
  assert.equal((await f.drive()).rides[0].plan.when,when+day)
})

test('paused riders do not consume the five dispatch slots or delay the next eligible pickup',async()=>{
  const when=plan.when+day
  let now=when-15*minute,reads=0
  const paused=Array.from({length:5},()=>({...rider(),suspended:true,suspendedUntil:when-minute}))
  const active=Array.from({length:5},rider)
  const storage={async read(){reads++;return {data:{riders:[...paused,f.a,...active]}}}}
  const {repeatAccessFor}=makeAccounts({storage,now:()=>now})
  const f=fixture(0,undefined,repeatAccessFor)
  await f.book()
  await f.self('cancel')
  f.change(s=>{
    const template=s.office.repeatBookings[0]
    s.office.repeatBookings=[...paused,f.a,...active].map(({profile,owner})=>({
      ...template,id:id(),profile,legacyOwner:owner,
    }))
  })
  f.at(now)
  assert.equal((await f.drive()).rides.length,5)
  assert.equal(reads,1)
  assert.ok(f.view().rides.some(r=>r.status==='searching' && r.historyOwner===f.a.profile))
  assert.equal((await f.drive()).rides.length,6)
  assert.equal(reads,2)
  assert.ok(f.view().office.repeatBookings.slice(0,5).every(s=>s.dates[0]===when))
  now=when-minute
  f.at(now)
  assert.equal((await f.drive()).rides.length,11)
  assert.equal(reads,3)
})
