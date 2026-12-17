import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {calculateFare,earningsFor} from '../shared/fare.mjs'
import {effectiveCategory} from '../shared/rules.mjs'
import {referralCode} from '../shared/rewards.mjs'

// All amounts are paisa. The pickup area is a test fixture only.
const pickup={name:'Markaz',lat:33.7214,lon:73.0558}
const dropoff={name:'Mall',lat:33.70778,lon:73.04964}
const plan={pickup,dropoff,riders:1,when:null}
const start=Date.UTC(2026,11,18,12) // 17:00 PKT
const rules={loyaltyCents:300,driverBonusCents:500,referralCents:5000,tipLimitCents:30000,
  groupLimitCents:200000,refundPercent:100,riderPassCents:19900,riderPassPercent:11,
  driverPassCents:199900,driverPassPercent:18,surgeStart:17,surgeEnd:20,surgePercent:10,
  areas:[{name:'Test pickup',lat:pickup.lat,lon:pickup.lon,radiusKm:1,percent:5}]}
const standard={...defaultCatalog.categories[0],baseCents:12000,perKmCents:2500,perMinuteCents:1500}
const categories=[standard,...defaultCatalog.categories.slice(1),{...standard,title:'Premium Ride',id:6,
  baseCents:30000,perKmCents:5000,perMinuteCents:1000,minimumCents:30000}]
const secret=()=>randomBytes(32).toString('hex')
const requestId=()=>secret().slice(0,32)
const makeRider=()=>{const token=secret();return {token,riderId:token,riderKey:secret()}}
const rider=makeRider(),friend=makeRider(),admin={key:secret()},driver={key:secret(),token:secret()}
const balance=500000
function fixture(vehicle) {
  const profiles=new Map([[rider,secret()],[friend,secret()]])
  const owner=secret()
  let now=start
  let state={version:0,rides:[],archives:[],catalog:{revision:0,categories},office:{
    cases:[],payments:[],topUps:[{id:requestId(),profile:profiles.get(rider),status:'confirmed',
      amountCents:balance,createdAt:start-1,method:'admin',reference:'TEST'}]}}
  const dispatch=makeDispatch({
    now:()=>now,reviewEnv:{},read:async()=>structuredClone(state),
    write:async(rides,version,snapshot)=>{
      if(version!==state.version)return false
      state=structuredClone({...snapshot,version:version+1,rides})
      return true
    },
    accounts:{
      async authorize(role,{token,key}) {
        if(role==='admin'&&key===admin.key)return {}
        if(role==='driver'&&key===driver.key&&token===driver.token)return {owner,driver:{name:'Sam',car:'Silver',plate:'TEST-A',vehicle}}
        const actor=[rider,friend].find(u=>u.token===token&&u.riderKey===key)
        if(role==='rider'&&actor)return {profile:profiles.get(actor),owner:profiles.get(actor),name:actor===rider?'Ali':'Amna'}
        return Response.json({error:'Signed out.'},{status:403})
      },
      activeRider:async profile=>[...profiles.values()].includes(profile),
      referrer:async code=>code===referralCode(profiles.get(friend))?profiles.get(friend):undefined,
    },
  })
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  async function send(actor,action,fields={},status=200) {
    const post=actor===admin ? gateway : dispatch
    const res=await post(new Request('https://example.test/api/dispatch',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({...actor,action,...fields})}))
    const result=await res.json()
    assert.equal(res.status,status,action+' '+(result.error??''))
    return result
  }
  const save=(policy,revision=state.catalog.revision,status)=>send(admin,'saveRules',{rules:policy,revision},status)
  const book=(token,extra={},status)=>send(rider,'create',{token,historyToken:rider.token,plan:{...plan,vehicle},
    catalogRevision:state.catalog.revision,...extra},status)
  const wallet=(actor=rider)=>send(actor,'wallet',{checkout:true})
  async function passes(){
    await send(rider,'buyRiderPass',{confirmed:true,amountCents:19900,percent:11,requestId:requestId(),expectedBalanceCents:balance})
    const terms={feeCents:199900,percent:18}
    const pending=await send(driver,'requestDriverPass',{...terms,requestId:requestId(),method:'cash',reference:'RECEIPT-01'})
    await send(admin,'reviewDriverPass',{...terms,id:pending.driverPass.entries[0].id,verified:true,decision:'confirmed'})
  }
  async function finish(id,token) {
    await send(driver,'arrive',{id})
    await send(driver,'start',{id})
    const {otp}=await send(rider,'endOtp',{token,id})
    return (await send(driver,'finish',{id,otp})).ride
  }
  return {send,save,book,wallet,passes,finish,setTime:time=>{now=time}}
}

test('combined pickup and peak pricing, both passes and three rewards settle at the original terms across category rates',async()=>{
  for(const category of categories){
    const vehicle=category.id
    const f=fixture(vehicle)
    const {catalog}=await f.save(rules)
    assert.deepEqual(catalog.categories,categories)
    await f.passes()
    const token=secret()
    const {ride}=await f.book(token,{useWallet:true,promoCode:'PASS',referralCode:(await f.wallet(friend)).rewards.code})
    const adjusted={...category}
    for(const rate of ['baseCents','minimumCents','perKmCents','perMinuteCents']){
      adjusted[rate]=Math.round(category[rate]*105*110/10000)
      assert.equal(ride.category[rate],adjusted[rate])
    }
    const gross=calculateFare({...plan,vehicle},adjusted)
    const quote=gross.totalCents-Math.round(gross.totalCents*11/100)
    assert.equal(ride.quoteCents,quote)
    assert.equal((await f.wallet()).walletReservedCents,quote)
    assert.equal((await f.wallet(friend)).walletBalanceCents,0)
    const cap=Math.min(18,category.driverCommissionPercent)
    const net=earningsFor(vehicle,gross.subtotalCents,false,{...adjusted,driverCommissionPercent:cap}).netCents+500
    const offer=(await f.send(driver,'list')).rides[0]
    assert.equal(offer.earnings.percent,cap)
    assert.equal(offer.earnings.netCents,net)
    const accepted=await f.send(driver,'accept',{id:ride.id})
    assert.deepEqual(accepted.ride.earnings,offer.earnings)
    // Changing or disabling programs affects future bookings only.
    await f.save({surgePercent:15})
    await f.save(rules,catalog.revision,409)
    const paid=await f.finish(ride.id,token)
    assert.equal(paid.fare.walletPaidCents,quote)
    assert.equal(paid.earnings.netCents,net)
    assert.equal((await f.send(driver,'driverFunds')).netCents,net)
    assert.equal((await f.wallet()).walletBalanceCents,balance-19900-quote+300)
    assert.equal((await f.wallet(friend)).walletBalanceCents,5000)
    const next=(await f.book(secret(),{promoCode:'PASS'})).ride
    assert.equal(next.category.baseCents,Math.round(category.baseCents*115/100))
    assert.equal(next.quotePromoCode,'PASS')
    const second=(await f.send(driver,'list')).rides[0]
    assert.equal(second.earnings.percent,cap)
    assert.equal(second.earnings.bonusCents,undefined)
  }
})

test('an approved refund, full tip and group allowance reconcile once alongside a pass debit and loyalty credit',async()=>{
  const f=fixture(1)
  await f.save(rules)
  await f.passes()
  const token=secret()
  const route={...plan,vehicle:1}
  const category=effectiveCategory(categories[1],route,rules,start)
  const gross=calculateFare(route,category).totalCents
  const quoteCents=gross-Math.round(gross*rules.riderPassPercent/100)
  const total=quoteCents+30000
  const {ride:{id}}=await f.book(token,{useWallet:true,promoCode:'PASS',tipCents:30000,
    expectedDriverTipPercent:100,expectedTotalCents:total,expectedWalletCents:total})
  await f.send(driver,'accept',{id})
  const paid=await f.finish(id,token)
  assert.equal(paid.fare.walletPaidCents,total)
  assert.equal(paid.earnings.tipCents,30000)
  await f.send(rider,'tipDriver',{id,amountCents:30000},409)
  const {groups:[group]}=await f.send(rider,'createGroup',{name:'Family',type:'family'})
  const {groups:[member]}=await f.send(friend,'joinGroup',{inviteCode:group.inviteCode})
  const expectedBalanceCents=balance-19900-quoteCents+300-30000
  const transfer={requestId:requestId(),groupId:group.id,memberId:member.memberId,confirmed:true,amountCents:200000,expectedBalanceCents}
  await f.send(rider,'allocateGroupFunds',{...transfer,amountCents:200001},409)
  await f.send(rider,'allocateGroupFunds',transfer)
  await f.send(rider,'allocateGroupFunds',transfer)
  const {report}=await f.send(rider,'reportRide',{id,type:'fare',topic:'amount',consent:true,description:'The fare needs a review.'})
  const overview=await f.send(admin,"adminOverview")
  assert.equal(overview.cases.find(c=>c.id===report.id).fareCents,quoteCents)
  assert.equal(overview.rides.find(r=>r.id===id).bookingTipCents,30000)
  const approve={id:report.id,decision:'supported',replyAt:null,resolution:'Verified fare issue during review.',expectedRefundCents:quoteCents}
  await f.send(admin,'reviewCase',{...approve,expectedRefundCents:quoteCents+30000},409)
  await f.send(admin,'reviewCase',approve)
  await f.send(admin,'reviewCase',approve,409)
  assert.equal((await f.wallet()).walletBalanceCents,expectedBalanceCents-200000+quoteCents)
  assert.equal((await f.wallet(friend)).walletBalanceCents,200000)
  assert.equal((await f.send(driver,'driverFunds')).netCents,paid.earnings.netCents)
})

test('PKT cutoff rejects stale totals and scheduled pickups use their own hour',async()=>{
  const f=fixture(0)
  await f.save({...rules,areas:[]})
  const vehicle=0
  const normal=categories[vehicle]
  const offPeak=calculateFare({...plan,vehicle},normal).totalCents
  const end=start+3*3600000
  f.setTime(end-1)
  await f.book(secret(),{expectedTotalCents:offPeak},409)
  const scheduled=await f.book(secret(),{plan:{...plan,vehicle,when:end},expectedTotalCents:offPeak})
  assert.equal(scheduled.ride.category.baseCents,normal.baseCents)
  assert.equal(scheduled.ride.quoteCents,offPeak)
  assert.equal((await f.wallet()).walletBalanceCents,balance)
})

test('turning on programs leaves an in-progress legacy trip and its wallet hold intact',async()=>{
  const f=fixture(0)
  const token=secret()
  const {ride:{id,quoteCents}}=await f.book(token,{useWallet:true,promoCode:'WELCOME20'})
  const accepted=await f.send(driver,'accept',{id})
  await f.send(driver,'arrive',{id})
  await f.send(driver,'start',{id})
  await f.save(rules)
  assert.equal((await f.wallet()).walletReservedCents,quoteCents)
  const {otp}=await f.send(rider,'endOtp',{id,token})
  const {ride:paid}=await f.send(driver,'finish',{id,otp})
  assert.equal(paid.fare.totalCents,quoteCents)
  assert.deepEqual(paid.earnings,accepted.ride.earnings)
  assert.equal(paid.earnings.bonusCents,undefined)
  assert.equal((await f.wallet()).walletBalanceCents,balance-quoteCents)
  await f.book(secret(),{catalogRevision:0},409)
  await f.book(secret(),{promoCode:'WELCOME20'},409)
  const {ride:next}=await f.book(secret(),{promoCode:'ROAM10'})
  assert.equal(next.category.surgePercent,10)
  assert.equal((await f.send(driver,'list')).rides[0].earnings.bonusCents,500)
})
