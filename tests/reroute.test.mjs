import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {calculateFare,earningsFor} from '../shared/fare.mjs'
import {customerFare,offerFor,withBookingTip} from '../shared/customer.mjs'

const secret=()=>randomBytes(32).toString('hex')
const driver={key:secret(),token:secret()}, other={key:secret(),token:secret()}
const place=(name,lat,lon)=>({name,address:'',lat,lon})
const pickup=place('F-7 Markaz',33.7214,73.0558)
const mall=place('Centaurus Mall',33.70778,73.04964)
const office=place('I-9 Markaz',33.6584,73.0607)
const school=place('NUST Gate 1',33.647923,72.992486)
const airport=place('Airport',33.549,72.8257)
const plan={pickup,dropoff:mall,riders:1,vehicle:0,when:null}
const change={dropoff:office,stops:[mall,school]}
const initialVersion={routeVersion:0,matchRound:0}
const category={...defaultCatalog.categories[0],waitFreeMinutes:1,waitPerMinuteCents:300}
const newFare=calculateFare({...plan,...change},category)

// Fresh read snapshots let a competing withdrawal or ride event win a write.
async function fixture({route=plan,balance=0,extras={},pass,bonus=0,guestSession=false}={}) {
  const token=secret(),historyToken=secret(),profile=secret()
  const credentials=guestSession ? {} : {riderId:historyToken,riderKey:secret()}
  let time=Date.UTC(2026,11,16,10),competing
  let state={version:0,rides:[],catalog:{revision:0,categories:[category,...defaultCatalog.categories.slice(1)],
    rules:{tipLimitCents:50000,driverTipPercent:75,driverBonusCents:bonus}},
    office:{cases:[],payments:[],topUps:balance ? [{id:secret().slice(0,32),method:'admin',profile,
      status:'confirmed',reference:'TEST',amountCents:balance,createdAt:time-1}] : []}}
  if (pass!==undefined) state.office.driverPasses=[{driverHash:driver.token,status:'confirmed',
    percent:pass,reviewedAt:time-1,expiresAt:time+86400000}]
  const dispatch=makeDispatch({
    now:()=>time,read:async()=>structuredClone(state),
    write:async(rides,version,snapshot)=>{
      if(competing) {
        const act=competing
        competing=undefined
        await act()
      }
      if(version!==state.version)return false
      state=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
    accounts:{async authorize(role,body){
      if(role==='rider' && !guestSession && body.token===historyToken && body.key===credentials.riderKey)
        return {owner:profile,profile}
      const index=[driver,other].findIndex(d=>d.token===body.token && d.key===body.key)
      if(role==='driver' && index>=0)return {owner:body.token,driver:{name:'Ali',plate:'TEST-'+index,car:'Silver',vehicle:route.vehicle}}
      return Response.json({error:'Denied'},{status:403})
    }},
  })
  const send=async(body,expected=200)=>{
    const res=await dispatch(new Request('https://roam.invalid/api/dispatch',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
    const raw=await res.text(),result=JSON.parse(raw)
    const label=body.action+' '+(result.error??'')
    if(expected==='denied')assert.ok(res.status>=400&&res.status<500,label)
    else assert.equal(res.status,expected,label)
    for(const value of [token,profile,historyToken,driver.token,other.token])assert.ok(!raw.includes(value),'leaked identity on '+label)
    if(!res.ok)assert.deepEqual(Object.keys(result),['error'])
    return result
  }
  const {ride}=await send({action:'create',...credentials,token,historyToken,plan:route,...extras})
  const rider=(action,fields={},status)=>send({action,...credentials,token,id:ride.id,...fields},status)
  const drive=(action,fields={},status)=>send({action,...driver,id:ride.id,...fields},status)
  const status=async()=>(await rider('status')).ride
  const wallet=()=>rider('wallet',{token:historyToken})
  const quote=async(fields={},expected)=>(await rider('quoteRoute',{...initialVersion,...change,...fields},expected)).proposal
  const request=async(fields={})=>{
    const proposal=await quote(fields)
    const result=await rider('requestRoute',{...initialVersion,...change,...fields,quoteId:proposal.id})
    return result.ride.routeChange
  }
  const decide=(proposal,decision='accepted',fields={},expected)=>
    drive('decideRoute',{proposalId:proposal.id,decision,...fields},expected)
  const start=async()=>{for(const action of ['accept','arrive','start'])await drive(action)}
  const reprice=()=>{
    state.catalog.categories[0].perKmCents=30000
    state.catalog.rules={tipLimitCents:0,driverTipPercent:100,builtInPromotions:[]}
    state.version++
  }
  return {ride,rider,drive,status,quote,request,decide,start,wallet,reprice,historyToken,
    wait:ms=>{time+=ms},writes:()=>state.version,interrupt:act=>{competing=act}}
}

test('rider quotes stay private and read-only. Only the assigned driver can approve the reviewed route',async()=>{
  const f=await fixture()
  await f.quote({},'denied')
  await f.drive('accept')
  const {tripShare:{code}}=await f.rider('shareTrip',{op:'start',version:0})
  const follow=async()=>(await f.rider('followTrip',{token:code})).trip
  const before=f.writes()
  for(const fields of [{token:secret()},{riderKey:secret()},{id:secret().slice(0,24)},{routeVersion:1},{matchRound:1}])
    await f.quote(fields,'denied')
  const p=await f.quote()
  assert.deepEqual(p.plan,{...plan,...change})
  assert.equal(p.totalCents,newFare.totalCents)
  assert.equal(p.minutes,newFare.minutes)
  assert.equal(p.km,newFare.km)
  assert.equal(p.netCents,undefined)
  assert.equal(f.writes(),before)
  assert.equal((await f.drive('list')).ride.routeChange,undefined)
  await f.rider('requestRoute',{...initialVersion,...change,dropoff:airport,quoteId:p.id},'denied')
  const {ride}=await f.rider('requestRoute',{...initialVersion,...change,quoteId:p.id,totalCents:1,netCents:2})
  assert.deepEqual(ride.plan,plan)
  assert.equal(ride.quoteCents,f.ride.quoteCents)
  assert.equal(ride.routeChange.totalCents,p.totalCents)
  assert.equal(ride.routeChange.netCents,undefined)
  const pending=(await f.drive('list')).ride.routeChange
  assert.equal(pending.netCents,earningsFor(0,newFare.subtotalCents).netCents)
  assert.deepEqual((await follow()).plan,plan)
  assert.equal((await follow()).routeChange,undefined)
  await f.decide(pending,'accepted',other,'denied')
  await f.decide(pending,'accepted',{proposalId:'stale'},'denied')
  await f.decide(pending,'unknown',{},'denied')
  await f.decide(pending,'declined')
  const declined=await f.status()
  assert.equal(declined.routeDecision,'declined')
  assert.equal(declined.routeChange,undefined)
  assert.deepEqual(declined.plan,plan)
  assert.equal(declined.quoteCents,f.ride.quoteCents)
  const next=await f.request()
  assert.notEqual(next.id,pending.id)
  await f.decide(pending,'accepted',{},'denied')
  await f.decide(next)
  const approved=await f.status()
  assert.equal(approved.routeDecision,'accepted')
  assert.equal(approved.routeVersion,1)
  assert.equal(approved.quoteCents,newFare.totalCents)
  assert.deepEqual(approved.plan,p.plan)
  assert.deepEqual((await follow()).plan,p.plan)
  assert.equal(approved.routeChange,undefined)
  await f.quote({dropoff:airport},'denied')
})

test('a post-start edit keeps the original rates, promo, waiting, tip, wallet, pass and bonus through OTP and collection',async()=>{
  const tip=10002,pass=8,bonus=700,waiting=600
  const amount=route=>withBookingTip(customerFare(calculateFare(route,category),offerFor('ROAM10')),tip,75)
  const original=amount(plan),changed=amount({...plan,...change,dropoff:airport})
  const f=await fixture({balance:original.totalCents+60000,pass,bonus,extras:{
    promoCode:'ROAM10',tipCents:tip,expectedDriverTipPercent:75,expectedTotalCents:original.totalCents,
    useWallet:true,expectedWalletCents:original.totalCents}})
  await f.drive('accept')
  await f.drive('arrive')
  const obsolete=await f.request()
  f.wait(120001)
  await f.drive('start')
  assert.equal((await f.status()).routeChange,undefined)
  await f.decide(obsolete,'accepted',{},'denied')
  f.reprice()
  const beforeChange=await f.rider('endOtp')
  const proposal=await f.request({dropoff:airport})
  const net=earningsFor(0,changed.subtotalCents,true,{...category,driverCommissionPercent:pass}).netCents+
    changed.driverTipCents+bonus+waiting
  assert.equal(proposal.walletCents,original.totalCents)
  assert.equal(proposal.totalCents,changed.totalCents+waiting)
  await f.decide(proposal)
  const after=await f.status()
  await f.drive('finish',{otp:beforeChange.otp,routeVersion:1},409)
  assert.equal(after.quoteDiscountCents,changed.discountCents)
  assert.equal(after.quoteTipCents,tip)
  assert.equal(after.quoteAirportCents,changed.airportCents)
  assert.equal(after.waitingCents,waiting)
  assert.equal((await f.wallet()).walletBalanceCents,60000)
  await f.drive('stopReached',{stopNumber:1},409)
  await f.drive('stopReached',{stopNumber:1,routeVersion:1})
  const {otp}=await f.rider('endOtp')
  await f.drive('finish',{otp},409)
  await f.drive('finish',{routeVersion:1},400)
  const {ride}=await f.drive('finish',{otp,routeVersion:1})
  assert.equal(ride.fare.totalCents,changed.totalCents+waiting)
  assert.equal(ride.earnings.netCents,net)
  assert.equal(ride.fare.walletPaidCents,original.totalCents)
  await f.drive('collect',{method:'cash',cashReceivedCents:ride.fare.totalCents-original.totalCents})
  assert.equal((await f.wallet()).walletBalanceCents,60000)
  for(const response of [await f.drive('driverHistory'),await f.rider('riderHistory',{token:f.historyToken})]){
    const [receipt]=response.rides
    assert.deepEqual(receipt.plan,{...plan,...change,dropoff:airport})
    assert.equal(receipt.fare.totalCents,ride.fare.totalCents)
    assert.equal(receipt.routeChange,undefined)
  }
  await f.quote({dropoff:office,stops:[],routeVersion:1},'denied')
})

test('reached stops remain fixed. A shorter trip only releases excess wallet credit on approval',async()=>{
  const route={...plan,...change}
  const f=await fixture({route,balance:newFare.totalCents,extras:{useWallet:true}})
  await f.start()
  const proposal=await f.request({stops:[school]})
  await f.drive('stopReached',{stopNumber:1})
  await f.decide(proposal,'accepted',{},'denied')
  for(const stops of [[],[school],[school,mall],[{...mall,name:'Changed'}]])
    await f.quote({stops},'denied')
  const shorter={...route,stops:[mall]}
  const total=calculateFare(shorter).totalCents
  const removal=await f.request({stops:[mall]})
  assert.equal(removal.walletCents,total)
  assert.equal((await f.wallet()).walletBalanceCents,0)
  await f.decide(removal)
  const reduced=await f.status()
  assert.equal(reduced.reachedStops,1)
  assert.deepEqual(reduced.plan,shorter)
  assert.equal((await f.wallet()).walletBalanceCents,newFare.totalCents-total)
  const {otp}=await f.rider('endOtp')
  const {ride}=await f.drive('finish',{routeVersion:1,otp})
  assert.equal(ride.fare.method,'wallet')
  assert.equal(ride.fare.walletPaidCents,total)
})

test('invalid coordinates, out-of-country trips, repeated stops, long routes and airport restrictions apply to edits',async()=>{
  const f=await fixture({route:{...plan,vehicle:4},guestSession:true})
  await f.start()
  for(const fields of [{stops:[mall,office,school,mall]},{stops:[null]},{stops:[office]},
    {stops:[pickup]},{stops:[mall,mall]},{stops:[airport]},{dropoff:airport},{dropoff:null},
    {dropoff:{...office,lat:'33.5'}},{dropoff:place('Across border',32.72,74.86)},
    {dropoff:place('Karachi',24.875,67.03)},{dropoff:{...office,name:''}}])await f.quote(fields,'denied')
  const proposal=await f.request({stops:[]})
  await f.decide(proposal)
  assert.equal((await f.status()).quoteCents,calculateFare({...plan,vehicle:4,dropoff:office}).totalCents)
})

test('a racing withdrawal wins over driver approval and a rematch protects each assignment’s route',async()=>{
  const f=await fixture({pass:5})
  await f.drive('accept')
  const first=await f.request()
  f.interrupt(()=>f.rider('withdrawRoute',{proposalId:first.id}))
  await f.decide(first,'accepted',{},'denied')
  assert.deepEqual((await f.status()).plan,plan)
  const stale=await f.request()
  await f.drive('cancelDriver')
  await f.drive('accept',other)
  assert.equal((await f.status()).routeChange,undefined)
  await f.decide(stale,'accepted',other,'denied')
  await f.quote({},'denied')
  const current=await f.request({matchRound:1})
  await f.decide(current,'accepted',other)
  assert.deepEqual((await f.drive('driverHistory')).rides[0].plan,plan)
  assert.deepEqual((await f.status()).plan,{...plan,...change})
})

test('scheduled trips keep the revised fare after a driver with a pass cancels, even after the pickup time',async()=>{
  const when=Date.UTC(2026,11,16,10,1)
  const f=await fixture({route:{...plan,when},pass:5,extras:{requirePin:true}})
  await f.drive('accept')
  f.wait(61000)
  const p=await f.request()
  const revised=await f.decide(p)
  assert.equal(revised.ride.plan.when,when)
  assert.equal(revised.ride.earnings.percent,5)
  await f.drive('cancelDriver')
  const {rides:[offer]}=await f.drive('list',other)
  assert.equal(offer.quoteCents,newFare.totalCents)
  assert.deepEqual(offer.earnings,earningsFor(0,newFare.subtotalCents))
  await f.drive('accept',other)
  await f.drive('arrive',other)
  const {startPin}=await f.status()
  await f.drive('start',{...other,pin:startPin})
  const {otp}=await f.rider('endOtp')
  const {ride}=await f.drive('finish',{...other,otp,routeVersion:1})
  assert.deepEqual(ride.plan,{...plan,...change,when})
  assert.equal(ride.fare.totalCents,newFare.totalCents)
  assert.deepEqual(ride.earnings,offer.earnings)
})
