import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {test} from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {earningsFor} from '../shared/fare.mjs'

const secret=()=>randomBytes(32).toString('hex')
const pickup={name:'F-7 Markaz',address:'Islamabad',lat:33.7214,lon:73.0558}
const destination={name:'Centaurus Mall',address:'Islamabad',lat:33.70778,lon:73.04964}
const plan={pickup,riders:1,vehicle:0,when:null,pickupOnly:true}
const fix=(lat=pickup.lat,lon=pickup.lon)=>({lat,lon,accuracy:5})
const startTime=Date.UTC(2026,11,16,10)
const minimum=22_500 // Standard minimum of Rs 180 plus 13% GST and 12% insurance.

// Isolate each trip with real dispatch, a controllable clock and conditional writes.
function fixture({balance=0,vehicle=0,wait=0}={}) {
  const token=secret(),profile=secret(),adminKey=secret()
  const account={riderId:secret(),riderKey:secret()}
  const driver={token:secret(),key:secret()},other={token:secret(),key:secret()}
  let time=startTime,intercept,id
  let state={version:0,rides:[],archives:[],catalog:{revision:0,
    categories:defaultCatalog.categories.map(c=>({...c,waitFreeMinutes:1,waitPerMinuteCents:wait})),
    rules:{tipLimitCents:50000,driverTipPercent:75}},
    office:{cases:[],payments:[],topUps:balance?[{profile,method:'admin',reference:'TEST',amountCents:balance,
      status:'confirmed',createdAt:time-1,id:secret().slice(0,32)}]:[]}}
  const dispatch=makeDispatch({now:()=>time,read:async()=>structuredClone(state),
    async write(rides,version,snapshot){
      if(intercept){
        const next=intercept
        intercept=undefined
        await next()
      }
      if(version!==state.version)return false
      state=structuredClone({...snapshot,version:version+1,rides})
      return true
    },
    accounts:{async authorize(role,body) {
      if(role==='admin' && body.key===adminKey)return {}
      if(role==='rider' && body.token===account.riderId && body.key===account.riderKey)return {owner:profile,profile}
      const index=[driver,other].findIndex(c=>body.key===c.key && body.token===c.token)
      if(role==='driver' && index>=0)return {owner:body.token,driver:{name:'Ali',car:'Silver',plate:'TEST-'+index,vehicle}}
      return Response.json({error:'Denied'},{status:403})
    }}})
  async function send(body,denied=false){
    const response=await dispatch(new Request('https://roam.invalid/api/dispatch',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
    const result=await response.json()
    if(denied)assert.ok(response.status>=400 && response.status<500,body.action+' should be refused, got '+response.status)
    else assert.equal(response.status,200,body.action+' '+(result.error??''))
    return result
  }
  const drive=(action,fields={},denied)=>send({action,...driver,id,...fields},denied)
  const rider=(action,fields={},denied)=>send({action,...account,token,id,...fields},denied)
  const history=(action,fields={})=>rider(action,{token:account.riderId,...fields})
  const admin=(action,fields={},denied)=>send({action,key:adminKey,id,...fields},denied)
  const book=async(fields={},denied)=>{
    const {ride}=await rider('create',{historyToken:account.riderId,plan:{...plan,vehicle},...fields},denied)
    id=ride?.id
    return ride
  }
  const arrive=async()=>{await drive('accept');await drive('arrive')}
  const status=async()=>(await rider('status')).ride
  const advance=ms=>{time+=ms}
  const update=(point,last=false,fields={})=>{
    advance(10_000)
    return drive(last?'stopMeter':'meterFix',{fix:point,...fields})
  }
  const complete=async()=>drive('finish',{otp:(await rider('endOtp')).otp})
  return {drive,rider,history,admin,book,arrive,status,advance,update,complete,other,
    follow:code=>send({action:'followTrip',token:code}),
    reprice:()=>{state.catalog.categories[vehicle].perKmCents*=2;state.version++},
    race:next=>{intercept=next}}
}

// Ten 150 m samples out, ten back. Distance must not depend on the
// displacement between endpoints, route estimates or client-supplied totals.
async function loop(f){
  for(let i=1;i<=20;i++)await f.update(fix(pickup.lat+Math.min(i,20-i)*0.00135),i===20,
    {distance:0,minutes:1,totalCents:1,startedAt:startTime-999999})
}

test('only explicit pickup-only bookings skip the destination, with geography, seats and service restrictions intact',async()=>{
  const f=fixture()
  for(const change of [{pickupOnly:undefined},{pickupOnly:'true'},{pickup:null},{pickup:{...pickup,lat:0}},
    {riders:5},{when:startTime-1},{dropoff:destination},{stops:[destination]}])
    await f.book({plan:{...plan,...change}},true)
  for(const extra of [{service:{type:'rental',hours:2}},{service:{type:'roundTrip',returnAt:startTime+3_600_000}},
    {pool:{}},{repeat:{frequency:'daily',count:2}},{bidPercent:90},{splitFare:true}])
    await f.book({plan:{...plan,riders:2},...extra},true)
  const ride=await f.book()
  assert.deepEqual(ride.plan,plan)
  assert.equal(ride.quoteCents,minimum)
  const {rides:[offer]}=await f.drive('list')
  assert.equal(offer.plan.pickupOnly,true)
  assert.equal(offer.plan.dropoff,undefined)
  assert.equal(offer.plan.pickup.address,'')
  assert.equal(offer.quoteCents,minimum)
})

test('metered rides retain the pickup PIN, private GPS, separate location sharing and end OTP',async()=>{
  const f=fixture()
  await f.book({requirePin:true})
  await f.arrive()
  const pin=(await f.status()).startPin
  await f.drive('start',{fix:fix()},true)
  await f.drive('start',{pin,syncTrip:true,fix:fix(),routeVersion:0,matchRound:0},true)
  await f.drive('start',{pin,fix:fix()})
  await f.rider('endOtp',{},true)
  await f.rider('cancel',{},true)
  await f.rider('quoteRoute',{dropoff:destination,stops:[],routeVersion:0,matchRound:0},true)
  const {tripShare}=await f.rider('shareTrip',{op:'start',version:0})
  for(const action of ['meterFix','stopMeter'])await f.drive(action,{...f.other,fix:fix()},true)
  const sample=fix(pickup.lat+0.001)
  await f.update(sample)
  const current=await f.status()
  assert.equal(current.status,'riding')
  assert.equal(current.driverPosition,undefined)
  assert.equal(current.meter.km,0.1)
  assert.ok(!JSON.stringify(current).includes(String(sample.lat)))
  const {trip}=await f.follow(tripShare.code)
  assert.equal(trip.plan.pickupOnly,true)
  assert.equal(trip.position,undefined)
  assert.equal(trip.meter,undefined)
  assert.ok(!JSON.stringify(trip).includes(String(sample.lat)))
  await f.drive('finish',{otp:'123456'},true)
  await f.update(fix(),true)
  await f.drive('finish',{},true)
  const {ride}=await f.complete()
  assert.equal(ride.status,'completed')
  assert.equal(ride.fare.totalCents,minimum)
  assert.equal(ride.fare.km,0.2)
  assert.equal(ride.fare.minutes,1)
})

test('GPS distance sums the traveled path, uses the booked rates and stops billing before OTP or collection delays',async()=>{
  const f=fixture()
  await f.book()
  await f.arrive()
  await f.drive('start',{fix:fix()})
  f.reprice()
  await loop(f)
  const stopped=await f.status()
  assert.equal(stopped.meter.stoppedAt,startTime+200_000)
  assert.equal(stopped.meter.km,3)
  assert.equal(stopped.meter.minutes,4)
  assert.equal(stopped.quoteCents,27_625)
  f.advance(600_000)
  await f.drive('meterFix',{fix:fix(pickup.lat+0.0005)},true)
  const {ride:{fare,earnings}}=await f.complete()
  assert.equal(fare.metered,true)
  assert.equal(fare.meterSource,'gps')
  assert.equal(fare.km,3)
  assert.equal(fare.minutes,4)
  assert.equal(fare.distanceCents,10_500)
  assert.equal(fare.timeCents,1600)
  assert.equal(fare.subtotalCents,22_100)
  assert.equal(fare.totalCents,stopped.quoteCents)
  assert.equal(earnings.netCents,earningsFor(0,22_100).netCents)
  await f.drive('collect',{method:'cash'})
  assert.equal((await f.drive('driverFunds')).balanceCents,fare.totalCents-earnings.netCents)
  await f.drive('rateRider',{rating:4})
  await f.history('rate',{rating:5})
  for(const {rides:[receipt]} of [await f.history('riderHistory'),await f.drive('driverHistory')]){
    assert.equal(receipt.plan.pickupOnly,true)
    assert.equal(receipt.fare.totalCents,fare.totalCents)
    assert.equal(receipt.fare.km,3)
    assert.ok(receipt.fare.paidAt)
  }
  assert.deepEqual((await f.history('riderHistory')).riderRatingSummary,{count:1,average:4})
  assert.deepEqual((await f.drive('driverHistory')).ratingSummary,{count:1,average:5})
})

test('metering preserves promo, tip share and waiting, and collects only the excess above the original wallet hold',async()=>{
  const f=fixture({balance:50_000,wait:300})
  const hold=minimum-2250+1000
  const ride=await f.book({promoCode:'ROAM10',tipCents:1000,expectedDriverTipPercent:75,
    useWallet:true,expectedWalletCents:hold,expectedTotalCents:hold})
  assert.equal(ride.walletReservedCents,hold)
  await f.arrive()
  f.advance(120_001)
  await f.drive('start',{fix:fix()})
  await loop(f)
  const total=27_625-2763+1000+600
  const preview=await f.status()
  assert.equal(preview.quoteCents,total)
  assert.equal(preview.quoteDiscountCents,2763)
  assert.equal(preview.waitingCents,600)
  assert.equal(preview.walletReservedCents,hold)
  assert.equal((await f.history('wallet')).walletBalanceCents,50_000-hold)
  const {ride:done}=await f.complete()
  assert.equal(done.fare.totalCents,total)
  assert.equal(done.fare.walletPaidCents,hold)
  assert.equal(done.fare.driverTipCents,750)
  assert.equal(done.earnings.netCents,earningsFor(0,22_100).netCents+750+600)
  const {ride:paid}=await f.drive('collect',{method:'cash',cashReceivedCents:total-hold})
  assert.ok(paid.fare.paidAt)
  assert.equal((await f.history('wallet')).walletBalanceCents,50_000-hold)
  assert.equal((await f.drive('driverFunds')).balanceCents,total-hold-done.earnings.netCents)
})

test('admin OTP completion requires a stopped meter and settles a wallet-covered minimum even after a long delay',async()=>{
  const f=fixture({balance:minimum})
  const {id}=await f.book({useWallet:true,expectedWalletCents:minimum})
  await f.arrive()
  await f.drive('start',{fix:fix()})
  await f.admin('adminEndOtp',{},true)
  assert.equal((await f.admin('adminOverview')).rides[0].meterStopped,false)
  await f.update(fix(pickup.lat+0.00001),true)
  assert.equal((await f.admin('adminOverview')).rides[0].meterStopped,true)
  f.advance(11*3_600_000)
  const {otp}=await f.admin('adminEndOtp')
  await f.admin('adminFinish',{otp})
  const {fare,status}=await f.status()
  assert.equal(status,'completed')
  assert.equal(fare.minutes,1)
  assert.equal(fare.km,0)
  assert.equal(fare.method,'wallet')
  assert.equal(fare.walletPaidCents,minimum)
  assert.equal((await f.history('wallet')).walletBalanceCents,0)
  await f.admin('adminFinish',{otp},true)
  assert.equal((await f.admin('adminOverview')).rides.find(r=>r.id===id).totalCents,minimum)
})

test('arrival cancellation charges the booked minimum and releases the rest of the hold',async()=>{
  const f=fixture({balance:minimum})
  await f.book({useWallet:true,expectedWalletCents:minimum})
  await f.arrive()
  const {cancellation}=await f.rider('cancelQuote')
  assert.equal(cancellation.chargeCents,2250)
  const {ride}=await f.rider('cancel',{expectedChargeCents:2250,expectedWalletPaidCents:2250})
  assert.equal(ride.status,'cancelled')
  assert.equal((await f.history('wallet')).walletBalanceCents,minimum-2250)
  await f.drive('start',{fix:fix()},true)
  assert.equal((await f.history('riderHistory')).rides[0].plan.pickupOnly,true)
})

test('unreliable, out-of-area, early and implausible fixes cannot increase the meter',async()=>{
  const f=fixture()
  await f.book()
  await f.arrive()
  const inaccurate={...fix(),accuracy:51}
  for(const point of [undefined,fix(0,0),fix(pickup.lat+0.02),inaccurate])
    await f.drive('start',{fix:point},true)
  await f.drive('start',{fix:fix()})
  await f.drive('meterFix',{fix:fix(pickup.lat+0.0005)},true)
  f.advance(10_000)
  for(const point of [fix(0,0),fix(pickup.lat+0.02),inaccurate])
    await f.drive('meterFix',{fix:point},true)
  assert.equal((await f.status()).meter.km,0)
  await f.update(fix(pickup.lat+0.001))
  assert.equal((await f.status()).meter.km,0.1)
})

test('a meter update losing the stop race cannot change the frozen distance, duration or fare',async()=>{
  const f=fixture()
  await f.book()
  await f.arrive()
  await f.drive('start',{fix:fix()})
  f.advance(10_000)
  f.race(()=>f.drive('stopMeter',{fix:fix(pickup.lat+0.0009)}))
  await f.drive('meterFix',{fix:fix(pickup.lat+0.0036)},true)
  const {ride:{fare}}=await f.complete()
  assert.equal(fare.km,0.1)
  assert.equal(fare.minutes,1)
})

test('airport checks use both the pickup and measured drop-off, without adding a second airport fee',async()=>{
  const terminal={name:'Islamabad airport',address:'Islamabad',lat:33.5564,lon:72.8344}
  await fixture({vehicle:4}).book({plan:{...plan,pickup:terminal,vehicle:4}},true)
  for(const atAirport of [false,true]){
    const f=fixture()
    const origin=atAirport?terminal:{...pickup,lat:terminal.lat+0.014,lon:terminal.lon}
    const ride=await f.book({plan:{...plan,pickup:origin}})
    assert.equal(ride.quoteAirportCents,atAirport?1800:undefined)
    await f.arrive()
    await f.drive('start',{fix:fix(origin.lat,origin.lon)})
    for(let i=1;i<=7;i++)await f.update(fix(terminal.lat+(atAirport?0:0.002*(7-i)),terminal.lon),i===7)
    const {ride:{fare,earnings}}=await f.complete()
    assert.equal(fare.airportCents,1800)
    assert.equal(fare.totalCents,minimum+1800)
    assert.equal(earnings.netCents,earningsFor(0,18_000,true).netCents)
  }
})

test('a previous destination-based booking cannot be converted to a metered ride by driver fields',async()=>{
  const f=fixture()
  const {pickupOnly,...normal}=plan
  const {quoteCents}=await f.book({plan:{...normal,dropoff:destination}})
  await f.arrive()
  await f.drive('start',{fix:fix(),pickupOnly})
  await f.drive('meterFix',{fix:fix()},true)
  await f.drive('stopMeter',{fix:fix()},true)
  const {ride}=await f.complete()
  assert.equal(ride.fare.totalCents,quoteCents)
  assert.equal(ride.meter,undefined)
  assert.deepEqual(ride.plan.dropoff,destination)
})

test('a 46-second GPS gap adds elapsed time, flags the receipt and excludes the unobserved distance',async()=>{
  const f=fixture()
  await f.book()
  await f.arrive()
  await f.drive('start',{fix:fix()})
  // Fifteen 150 m segments before a gap, then 900 m with no samples.
  for(let i=1;i<=15;i++)await f.update(fix(pickup.lat+i*0.00135))
  const before=await f.status()
  assert.equal(before.meter.gap,false)
  assert.equal(before.meter.minutes,3)
  f.advance(46_000)
  const resumed=pickup.lat+15*0.00135+0.0081
  await f.drive('meterFix',{fix:fix(resumed)})
  const after=await f.status()
  assert.equal(after.meter.gap,true)
  assert.equal(after.meter.km,before.meter.km)
  assert.equal(after.meter.minutes,4)
  // Resume from the new anchor, adding only the final 150 m.
  await f.update(fix(resumed+0.00135),true)
  const {ride:{fare}}=await f.complete()
  assert.equal(fare.meterGap,true)
  const [record]=(await f.admin('adminOverview')).rides
  assert.equal(record.meterGap,true)
  assert.equal(record.km,2.4)
  assert.equal(fare.km,2.4)
  assert.equal(fare.minutes,4)
  assert.equal(fare.timeCents,1600)
  assert.equal(fare.totalCents,25_000)
})

test('a lost final GPS signal does not prevent stopping and only recorded segments are paid',async()=>{
  const f=fixture()
  await f.book()
  await f.arrive()
  await f.drive('start',{fix:fix()})
  await f.update(fix(pickup.lat+0.002))
  f.advance(62_000)
  assert.equal((await f.status()).meter.gap,true)
  const {ride}=await f.drive('stopMeter',{km:15,minutes:86})
  assert.equal(ride.meter.gap,true)
  assert.equal(ride.meter.minutes,2)
  assert.equal(ride.meter.km,0.2)
  await f.drive('stopMeter',{fix:fix()},true)
  const {ride:{fare}}=await f.complete()
  assert.equal(fare.meterGap,true)
  assert.equal(fare.km,0.2)
  assert.equal(fare.minutes,2)
})

test('a metered bike cannot stop at an airport and can complete away from the terminal',async()=>{
  const f=fixture({vehicle:4})
  const origin={...pickup,lat:33.5704,lon:72.8344}
  await f.book({plan:{...plan,pickup:origin,vehicle:4}})
  await f.arrive()
  await f.drive('start',{fix:fix(origin.lat,origin.lon)})
  for(let i=1;i<=4;i++)await f.update(fix(origin.lat-i*0.002,origin.lon))
  await f.drive('stopMeter',{fix:fix(origin.lat-0.008,origin.lon)},true)
  await f.rider('endOtp',{},true)
  await f.update(fix(origin.lat-0.004,origin.lon),true)
  const {ride:{fare}}=await f.complete()
  assert.equal(fare.airportCents,undefined)
})

const decide=(f,proposalId,decision='accepted',denied=false)=>
  f.rider('decideMeter',{proposalId,decision},denied)

async function odometer(f,odometerStart=10_000) {
  await f.book()
  await f.arrive()
  await f.drive('start',{odometerStart})
}

test('an odometer quote is private and requires the booking rider before either end OTP can be issued',async()=>{
  const f=fixture({balance:50_000})
  await f.book({requirePin:true,useWallet:true,expectedWalletCents:minimum,expectedTotalCents:minimum})
  await f.arrive()
  const pin=(await f.status()).startPin
  await f.drive('start',{odometerStart:13_421},true)
  await f.drive('start',{odometerStart:13_421,pin})
  const {tripShare}=await f.rider('shareTrip',{op:'start',version:0})
  assert.equal((await f.status()).meter.mode,'odometer')
  await f.rider('endOtp',{},true)
  await f.admin('adminEndOtp',{},true)
  await decide(f,secret(),'accepted',true)
  f.reprice()
  f.advance(200_000)
  await f.drive('stopMeter',{...f.other,odometerEnd:13_451},true)
  const {ride:{meter:{proposal}}}=await f.drive('stopMeter',{odometerEnd:13_451})
  assert.ok(proposal.id)
  assert.equal(proposal.odometerEnd,13_451)
  assert.equal(proposal.km,3)
  assert.equal(proposal.totalCents,27_625)
  assert.equal(proposal.netCents,earningsFor(0,22_100).netCents)
  const {netCents,...visible}=proposal
  assert.deepEqual((await f.status()).meter.proposal,visible)
  const {trip}=await f.follow(tripShare.code)
  assert.equal(trip.meter,undefined)
  assert.ok(!JSON.stringify(trip).includes(proposal.id))
  await f.rider('endOtp',{},true)
  await f.admin('adminEndOtp',{},true)
  await f.admin('adminFinish',{otp:'123456'},true)
  await f.drive('finish',{otp:'123456'},true)
  await f.drive('stopMeter',{odometerEnd:13_455},true)
  await f.drive('decideMeter',{proposalId:proposal.id,decision:'accepted'},true)
  await f.rider('decideMeter',{token:secret(),proposalId:proposal.id,decision:'accepted'},true)
  await decide(f,proposal.id,'other',true)
  await decide(f,'wrong-id','accepted',true)
  assert.equal((await f.history('wallet')).walletBalanceCents,50_000-minimum)
  f.advance(40*60_000)
  await decide(f,proposal.id)
  assert.equal((await f.status()).meter.confirmed,true)
  await decide(f,proposal.id,'accepted',true)
  await decide(f,proposal.id,'declined',true)
  await f.drive('stopMeter',{odometerEnd:13_456,previousProposalId:proposal.id},true)
  await f.drive('finish',{},true)
  f.advance(600_000)
  const {ride:{fare,earnings}}=await f.complete()
  assert.equal(fare.meterSource,'odometer')
  assert.equal(fare.odometerStart,13_421)
  assert.equal(fare.odometerEnd,13_451)
  assert.equal(fare.confirmedAt,startTime+200_000+40*60_000)
  assert.equal(fare.km,3)
  assert.equal(fare.minutes,4)
  assert.equal(fare.totalCents,proposal.totalCents)
  assert.equal(earnings.netCents,netCents)
  assert.equal(fare.walletPaidCents,minimum)
  await f.drive('collect',{method:'cash',cashReceivedCents:fare.totalCents-minimum})
  assert.equal((await f.history('wallet')).walletBalanceCents,50_000-minimum)
  for(const {rides:[receipt]} of [await f.history('riderHistory'),await f.drive('driverHistory')]){
    assert.equal(receipt.fare.meterSource,'odometer')
    assert.equal(receipt.fare.totalCents,proposal.totalCents)
    assert.ok(receipt.fare.paidAt)
  }
})

test('correcting a declined odometer reading keeps the original stop time and needs fresh approval',async()=>{
  const f=fixture()
  await odometer(f,0)
  f.advance(60_001)
  const {ride:{meter:{proposal:first}}}=await f.drive('stopMeter',{odometerEnd:30})
  await decide(f,first.id,'declined')
  const {meter}=await f.status()
  assert.equal(meter.proposal,undefined)
  assert.equal(meter.declinedId,first.id)
  assert.equal(meter.odometerEnd,30)
  f.advance(20*60_000)
  await f.admin('adminEndOtp',{},true)
  await f.rider('endOtp',{},true)
  await decide(f,first.id,'accepted',true)
  for(const previousProposalId of [undefined,'old'])
    await f.drive('stopMeter',{odometerEnd:25,previousProposalId},true)
  // Waiting for a review cannot make an impossible speed plausible.
  await f.drive('stopMeter',{odometerEnd:60,previousProposalId:first.id},true)
  const {ride:{meter:{proposal:revision}}}=await f.drive('stopMeter',{odometerEnd:25,previousProposalId:first.id})
  assert.notEqual(first.id,revision.id)
  assert.equal(revision.km,2.5)
  assert.equal(revision.totalCents,24_438)
  await decide(f,first.id,'accepted',true)
  await f.admin('adminEndOtp',{},true)
  await decide(f,revision.id)
  const {otp}=await f.admin('adminEndOtp')
  await f.admin('adminFinish',{otp})
  const {fare}=await f.status()
  assert.equal(fare.totalCents,revision.totalCents)
  assert.equal(fare.minutes,2)
  assert.equal(fare.km,2.5)
})

test('a racing rider approval cannot apply to a corrected odometer quote',async()=>{
  const f=fixture()
  await odometer(f)
  f.advance(200_000)
  const {ride:{meter:{proposal:first}}}=await f.drive('stopMeter',{odometerEnd:10_030})
  f.race(async()=>{
    await decide(f,first.id,'declined')
    await f.drive('stopMeter',{odometerEnd:10_015,previousProposalId:first.id})
  })
  await decide(f,first.id,'accepted',true)
  await f.rider('endOtp',{},true)
  const {meter:{proposal}}=await f.status()
  assert.notEqual(proposal.id,first.id)
  assert.equal(proposal.km,1.5)
  await decide(f,proposal.id)
  const {ride:{fare}}=await f.complete()
  assert.equal(fare.totalCents,minimum)
  assert.equal(fare.km,1.5)
})

test('odometer inputs reject malformed readings, reversals, implausible distance and mixed GPS billing',async()=>{
  const f=fixture()
  await f.book()
  await f.arrive()
  const invalid=[null,'100',false,[],{},-1,0.1,100_000_000]
  for(const odometerStart of invalid)await f.drive('start',{odometerStart},true)
  await f.drive('start',{fix:fix(),odometerStart:100},true)
  await f.drive('start',{odometerStart:100})
  f.advance(10_000)
  await f.drive('meterFix',{fix:fix()},true)
  for(const odometerEnd of [...invalid,undefined,99,107])await f.drive('stopMeter',{odometerEnd},true)
  await f.drive('stopMeter',{odometerEnd:100,airportDropoff:'false'},true)
  await f.drive('stopMeter',{odometerEnd:100,fix:fix()},true)
  f.advance(9_000_000)
  await f.drive('stopMeter',{odometerEnd:4931},true)
  const {ride:{meter:{proposal}}}=await f.drive('stopMeter',{odometerEnd:4930})
  assert.equal(proposal.km,483)
  assert.equal((await f.status()).meter.minutes,151)
})

test('the odometer airport declaration is reviewed by the rider and uses the booked category rules',async()=>{
  const f=fixture()
  await odometer(f,99_999_999)
  f.advance(5_000)
  await f.drive('stopMeter',{odometerEnd:100_000_000},true)
  await f.drive('stopMeter',{odometerEnd:99_999_999,airportDropoff:true})
  const {meter:{proposal}}=await f.status()
  assert.equal(proposal.airportDropoff,true)
  assert.equal(proposal.km,0)
  assert.equal(proposal.totalCents,minimum+1800)
  await decide(f,proposal.id)
  const {ride:{fare,earnings}}=await f.complete()
  assert.equal(fare.airportCents,1800)
  assert.equal(earnings.netCents,earningsFor(0,18_000,true).netCents)
  const bike=fixture({vehicle:4})
  await odometer(bike)
  bike.advance(60_000)
  await bike.drive('stopMeter',{odometerEnd:10_005,airportDropoff:true},true)
  await bike.drive('stopMeter',{odometerEnd:10_005,airportDropoff:false})
  assert.equal((await bike.status()).meter.proposal.airportDropoff,false)
})

test('a GPS ride cannot be switched to an odometer reading at drop-off',async()=>{
  const f=fixture()
  await f.book()
  await f.arrive()
  await f.drive('start',{fix:fix()})
  f.advance(10_000)
  await f.drive('stopMeter',{odometerEnd:101},true)
  await f.drive('stopMeter',{odometerStart:100,odometerEnd:101},true)
  await decide(f,secret(),'accepted',true)
  await f.drive('stopMeter',{fix:fix(pickup.lat+0.0009)})
  const {ride:{fare}}=await f.complete()
  assert.equal(fare.meterSource,'gps')
  assert.equal(fare.odometerStart,undefined)
  assert.equal(fare.odometerEnd,undefined)
  assert.equal(fare.km,0.1)
})
