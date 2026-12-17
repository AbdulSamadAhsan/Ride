import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { makeDispatch } from './dispatch-fixture.mjs'
import { makeStore } from '../shared/store.mjs'

const secret = ()=>randomBytes(32).toString('hex')
const hash = value=>createHash('sha256').update(value).digest('hex')
const plan = {
  pickup:{name:'Private Park',lat:31.76,lon:74.41},
  dropoff:{name:'Hidden Pier',lat:31.81,lon:74.42},
  when:null,riders:1,vehicle:0,
}
const driver = {name:'Taylor',plate:'EXAMPLE',car:'Red sedan',vehicle:0}
const walletClaim = {type:'fare',topic:'wallet',description:'My wallet was charged.'}
const promoClaim = {type:'fare',topic:'promo',description:'No discount was applied.'}
const routeClaim = {type:'ride',topic:'route',description:'The driver missed my stop.'}
const lost = {type:'lost',topic:'item',description:'Black backpack under the seat.'}

// Each write commits the queue and office ledger under one version. A queued
// competing write can change the wallet or a driver reply during a review.
function fixture(verdict='contradicted',store={}) {
  const auth={token:secret(),key:secret()}, other={...auth,token:secret()}
  const profile=secret(), officeKey=secret()
  const reviews=[]
  let now=Date.UTC(2026,6,1), version=0, rides=[], office, beforeWrite
  const post=makeDispatch({
    keyHash:hash(auth.key),officeHash:hash(officeKey),now:()=>now,
    read:async()=>({rides:structuredClone(rides),office:structuredClone(office),version}),
    write:async(next,expected,snapshot)=>{
      if (beforeWrite) {
        const compete=beforeWrite
        beforeWrite=undefined
        await compete()
      }
      if (version!==expected) return false
      rides=structuredClone(next)
      office=structuredClone(snapshot.office)
      version++
      return true
    },
    ...store,
    reviewEnv:{GEMINI_API_KEY:'mock-provider'},
    reviewFetch:async(_url,options)=>{
      reviews.push(JSON.parse(JSON.parse(options.body).contents[0].parts[0].text))
      if (verdict==='offline') throw new Error('Simulated provider outage')
      const text=JSON.stringify({verdict})
      return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text}]}}]})
    },
  })
  async function send(body,expected=200) {
    const response=await post(new Request('https://dispatch.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const data=await response.json()
    assert.match(response.headers.get('cache-control'),/no-store/)
    assert.equal(response.status,expected,body.action+' '+(data.error ?? ''))
    if (!response.ok) assert.deepEqual(Object.keys(data),['error'])
    assert.doesNotMatch(JSON.stringify(data),/"(?:owner|historyOwner|driverHash|token|key)"\s*:/)
    return data
  }
  const create = fields=>({action:'create',plan,token:secret(),historyToken:profile,...fields})
  async function book(fields={}) {
    const request=create(fields)
    const {token}=request
    const {ride}=await send(request)
    const {id}=ride
    const drive=(action,params={})=>send({action,...auth,id,driver,...params})
    const accept=()=>drive('accept')
    async function complete() {
      await accept()
      await drive('arrive')
      await drive('start')
      const {otp}=await send({action:'endOtp',token,id})
      return (await drive('finish',{otp})).ride
    }
    const collect=async(extra=0)=>(await drive('collect',{method:'cash',
      cashReceivedCents:ride.quoteCents-(ride.walletReservedCents??0)+extra})).ride
    const report=(claim,expected)=>send({action:'reportRide',token:profile,id,consent:true,...claim},expected)
    return {id,token,ride,accept,drive,complete,collect,report}
  }
  const wallet=()=>send({action:'wallet',token:profile})
  const history=fields=>send({action:'riderHistory',token:profile,...fields})
  const inbox=(who=auth)=>send({action:'driverCases',...who})
  const reply=(id,fields,expected)=>send({action:'caseReply',id,...auth,consent:true,...fields},expected)
  const desk=(fields={},expected)=>send({action:'office',key:officeKey,...fields},expected)
  return {send,book,create,wallet,history,inbox,reply,desk,auth,other,profile,officeKey,reviews,
    advance:ms=>{now+=ms},interrupt:fn=>{beforeWrite=fn},stored:()=>JSON.stringify({office,rides})}
}

test('a paid receipt and AI contradiction debit available cash change once, even on a competing duplicate report',async()=>{
  const f=fixture()
  const trip=await f.book()
  await trip.complete()
  const charge=Math.round(trip.ride.quoteCents/10)
  const cash=await trip.collect(charge+73)
  let first
  f.interrupt(async()=>{first=(await trip.report(walletClaim)).report})
  await trip.report(walletClaim,409)
  assert.equal(first.status,'false')
  assert.equal(first.assessment.source,'ai')
  assert.equal(first.assessment.verdict,'contradicted')
  assert.deepEqual(first.penalty,{totalCents:charge,walletPaidCents:charge,deferredCents:0})
  await trip.report(routeClaim,409)
  assert.deepEqual(await f.wallet(),{walletBalanceCents:73,walletReservedCents:0})
  const history=await f.history({walletOnly:true})
  assert.equal(history.walletBalanceCents,73)
  assert.deepEqual(history.rides[0].cases,[first])
  assert.deepEqual(history.rides[0].fare,cash.fare)
  assert.equal((await f.desk()).cases.length,1)
  const {cases:[copy]}=await f.inbox()
  assert.equal(copy.id,first.id)
  assert.equal(copy.penalty,undefined)
  assert.equal(copy.fareCents,undefined)
  const receipt=(await f.send({action:'driverHistory',...f.auth})).rides[0]
  assert.deepEqual(receipt.earnings,cash.earnings)
  assert.equal(receipt.cases,undefined)
})

test('a partial wallet penalty survives late cancellation and is added only to the next completed ride',async()=>{
  const f=fixture()
  const trip=await f.book({promoCode:'ROAM10'})
  await trip.complete()
  await trip.collect(37)
  const total=Math.round(trip.ride.quoteCents/10), deferred=total-37
  const {report}=await trip.report(promoClaim)
  assert.deepEqual(report.penalty,{totalCents:total,walletPaidCents:37,deferredCents:deferred})
  assert.deepEqual(await f.wallet(),{walletBalanceCents:0,walletReservedCents:0,
    pendingPenaltyCents:deferred,pendingFeeCents:deferred})
  await f.send(f.create({expectedPriorFeeCents:0}),409)
  const held=await f.book({expectedPriorFeeCents:deferred})
  assert.equal(held.ride.quotePriorPenaltyCents,deferred)
  await f.send(f.create({}),409)
  await held.accept()
  f.advance(120_000)
  const fee=Math.round((held.ride.quoteCents-deferred)/10)
  await f.send({action:'cancel',token:held.token,expectedChargeCents:fee,expectedWalletPaidCents:0})
  const pending=await f.wallet()
  assert.equal(pending.pendingFeeCents,deferred+fee)
  assert.equal(pending.pendingPenaltyCents,deferred)
  const next=await f.book({expectedPriorFeeCents:deferred+fee})
  assert.equal(next.ride.quoteCents,held.ride.quoteCents+fee)
  assert.equal(next.ride.quotePriorPenaltyCents,deferred)
  const {rides:[offer]}=await f.send({action:'list',...f.auth,vehicle:0})
  assert.equal(offer.id,next.id)
  assert.equal(offer.quotePriorPenaltyCents,undefined)
  assert.equal((await next.complete()).fare.priorPenaltyCents,undefined)
  assert.equal((await next.collect()).fare.priorPenaltyCents,undefined)
  assert.deepEqual(await f.wallet(),{walletBalanceCents:0,walletReservedCents:0})
  const receipt=(await f.history()).rides.find(r=>r.id===next.id)
  assert.equal(receipt.fare.priorFeeCents,deferred+fee)
  assert.equal(receipt.fare.priorPenaltyCents,deferred)
  // The new assessment must exclude both the old penalty and cancellation fee.
  assert.equal((await next.report(walletClaim)).report.penalty.totalCents,fee)
  assert.equal((await f.wallet()).pendingFeeCents,fee)
})

test('a conflicting booking reserves the wallet before review commits, without repeating the AI request',async()=>{
  const f=fixture()
  const trip=await f.book()
  await trip.complete()
  await trip.collect(33)
  let booking
  f.interrupt(async()=>{booking=await f.book({expectedWalletCents:33})})
  const {report}=await trip.report(walletClaim)
  assert.equal(f.reviews.length,1)
  assert.equal(report.penalty.walletPaidCents,0)
  assert.equal(report.penalty.deferredCents,report.penalty.totalCents)
  assert.equal((await f.wallet()).walletReservedCents,33)
  await f.send({action:'cancel',token:booking.token})
  assert.equal((await f.wallet()).walletBalanceCents,33)
  assert.equal((await f.wallet()).pendingPenaltyCents,report.penalty.totalCents)
})

test('an archived receipt stays joined to the single office ledger through a later rating and booking',async()=>{
  const root='dispatch/pk/active-v1.json'
  const files=new Map([[root,JSON.stringify({rides:[],archives:[]})]])
  const store=makeStore({
    head:async path=>({etag:hash(files.get(path))}),
    get:async path=>({stream:new Response(files.get(path)).body}),
    put:async(path,body,options)=>{
      if (files.has(path)) assert.equal(options.ifMatch,hash(files.get(path)))
      files.set(path,body)
    },
  })
  const f=fixture('contradicted',store)
  const trip=await f.book()
  await trip.complete()
  await trip.collect(12)
  // Move the completed receipt to a private archive without simulating
  // hundreds of unrelated rides just to reach the store's batch threshold.
  const {rides:[receipt]}=JSON.parse(files.get(root))
  const page={path:'archive.json',ids:[trip.id],riders:[receipt.historyOwner.slice(0,8)],
    drivers:[receipt.driverHash.slice(0,8)]}
  files.set(page.path,JSON.stringify({rides:[receipt]}))
  files.set(root,JSON.stringify({rides:[],archives:[page]}))
  const {report}=await trip.report(walletClaim)
  const debt=Math.round(trip.ride.quoteCents/10)-12
  assert.equal(report.penalty.deferredCents,debt)
  await f.send({action:'rate',id:trip.id,token:f.profile,rating:5})
  assert.equal(JSON.parse(files.get(page.path)).office,undefined)
  assert.deepEqual((await f.history()).rides[0].cases,[report])
  assert.equal((await f.wallet()).pendingPenaltyCents,debt)
  const next=await f.book({expectedPriorFeeCents:debt})
  assert.equal(next.ride.quoteCents,trip.ride.quoteCents+debt)
  await next.complete()
  assert.deepEqual(await f.wallet(),{walletBalanceCents:0,walletReservedCents:0})
  assert.equal(JSON.parse(files.get(root)).office.cases.length,1)
})

test('missing payment, mismatched evidence, provider failure and ambiguous claims all leave disputes open',async()=>{
  for (const [verdict,claim,unpaid] of [
    ['contradicted',walletClaim,true], ['contradicted',promoClaim],
    ['contradicted',routeClaim], ['contradicted',{...walletClaim,topic:'amount'}],
    ['offline',walletClaim], ['uncertain',walletClaim], ['supported',walletClaim],
  ]) {
    const f=fixture(verdict)
    const trip=await f.book()
    await trip.complete()
    if (!unpaid) await trip.collect()
    const {report}=await trip.report({...claim,penalty:{totalCents:100},status:'false'})
    assert.equal(report.status,'open')
    assert.equal(report.penalty,undefined)
    assert.equal(f.reviews.length,1)
    if (unpaid) await trip.collect()
    const {report:updated}=await f.reply(report.id,{answer:'disagree',note:'I checked the receipt.'})
    assert.equal(updated.status,'open')
    assert.equal((await f.desk()).cases[0].penalty,undefined)
    assert.deepEqual(await f.wallet(),{walletBalanceCents:0,walletReservedCents:0})
  }
})

test('only the owner of a completed ride can file reports and both parties must approve safe text',async()=>{
  const f=fixture()
  const trip=await f.book()
  await trip.report(routeClaim,404)
  await trip.complete()
  await trip.report({...routeClaim,token:secret()},404)
  await trip.report({...routeClaim,token:trip.token},404)
  for (const fields of [{topic:'wallet'},{consent:false},{description:'Call +14155550123'},
    {description:'My number is ۰۳۰۰ ۱۲۳۴۵۶۷'},{description:'کوڈ ۱۲۳۴'},
    {description:'Check https://example.invalid'},{description:'My code is 1357'}]) {
    await trip.report({...routeClaim,...fields},400)
  }
  assert.equal(f.reviews.length,0)
  const {report}=await trip.report(routeClaim)
  assert.equal((await f.history({token:secret()})).rides.length,0)
  assert.deepEqual(await f.inbox(f.other),{cases:[]})
  const details={answer:'agree',note:'I missed the stop.'}
  await f.reply(report.id,{...details,...f.other},404)
  await f.reply(report.id,{...details,consent:false},400)
  await f.reply(report.id,{...details,note:'write to user@example.invalid'},400)
  await f.reply(report.id,{...details,note:'Call +۹۲ ۳۰۰ ۱۲۳۴۵۶۷'},400)
  assert.equal(f.reviews.length,1)
  await f.reply(report.id,details)
  await f.reply(report.id,details,409)
  assert.equal((await f.history()).rides[0].cases[0].driverReply.note,details.note)
})

test('an independent lost item report goes only to the assigned driver and the rider alone closes it',async()=>{
  for (const [answer,result] of [['found','returned'],['not_found','closed']]) {
    const f=fixture('supported')
    const trip=await f.book()
    await trip.complete()
    const {report}=await trip.report(lost)
    assert.equal(f.reviews.length,0)
    assert.equal(report.status,'open')
    await trip.report(lost,409)
    const {id}=report
    const reply={answer,note:answer==='found'?'A black backpack on the floor.':'I checked under every seat.'}
    await f.reply(id,{...reply,...f.other},404)
    await f.reply(id,{...reply,answer:'agree'},400)
    const {report:updated}=await f.reply(id,reply)
    assert.equal(updated.assessment.verdict,answer==='found'?'supported':'uncertain')
    assert.equal(f.reviews.length,1)
    assert.doesNotMatch(JSON.stringify(f.reviews),/under the seat|on the floor|EXAMPLE|Private Park|Hidden Pier/)
    await f.reply(id,reply,409)
    const dispute=await trip.report(routeClaim)
    assert.deepEqual((await f.desk()).cases.map(c=>c.id),[dispute.report.id])
    await f.desk({action:'reviewCase',id,decision:'false',resolution:'Not supported.',replyAt:updated.driverReply.at},404)
    const close={action:'resolveItem',token:f.profile,id,result}
    await f.send({...close,token:secret()},404)
    await f.send({...close,id:dispute.report.id},404)
    await f.send({...close,result:'supported'},400)
    assert.equal((await f.send(close)).report.status,result)
    await f.send(close,409)
    assert.equal((await f.inbox()).cases.find(c=>c.id===id).status,result)
    assert.equal((await f.history()).rides[0].cases.find(c=>c.id===id).status,result)
    assert.deepEqual(await f.wallet(),{walletBalanceCents:0,walletReservedCents:0})
  }
})

test('office decisions require separate access and the reply actually seen by the reviewer',async()=>{
  const f=fixture('supported')
  const trip=await f.book()
  await trip.complete()
  const {report}=await trip.report(routeClaim)
  const review={action:'reviewCase',id:report.id,decision:'supported',resolution:'The stop was missed.',replyAt:null}
  await f.desk({key:f.auth.key},403)
  await f.desk({...review,key:f.auth.key},403)
  await f.desk({...review,replyAt:undefined},409)
  await f.desk({...review,resolution:'Call +14155550123'},400)
  f.interrupt(()=>f.reply(report.id,{answer:'agree',note:'I missed the stop.'}))
  await f.desk(review,409)
  const current=(await f.desk()).cases[0]
  assert.equal(current.status,'open')
  assert.equal(current.assessment.verdict,'supported')
  await f.desk({...review,replyAt:current.driverReply.at-1},409)
  const decision={...review,replyAt:current.driverReply.at}
  await f.desk(decision)
  await f.desk(decision,409)
  assert.equal((await f.history()).rides[0].cases[0].status,'supported')
  assert.equal((await f.inbox()).cases[0].resolution,decision.resolution)
  const next=await f.book()
  await next.complete()
  await next.collect()
  const manual=(await next.report(walletClaim)).report
  await f.desk({...review,id:manual.id,decision:'false',resolution:'No debit was recorded.'})
  assert.equal((await f.desk()).cases.find(c=>c.id===manual.id).penalty,undefined)
  assert.deepEqual(await f.wallet(),{walletBalanceCents:0,walletReservedCents:0})
})

test('guest phone stays off offers, public trip links, reports and all closed records',async()=>{
  for (const ending of ['completed','cancelled','expired']) {
    const f=fixture()
    const guest={name:'Jamie',phone:'+14155550123'}
    await f.send(f.create({guest:{...guest,phone:'invalid'}}),400)
    await f.send(f.create({guest:{...guest,name:' '}}),400)
    const trip=await f.book({guest,riderName:'Booker'})
    assert.deepEqual(trip.ride.guest,guest)
    const offers=await f.send({action:'list',...f.auth,vehicle:0})
    assert.doesNotMatch(JSON.stringify(offers),/Jamie|14155550123|Booker/)
    const matched=await trip.accept()
    assert.deepEqual(matched.ride.guest,guest)
    const {tripShare:{code}}=await f.send({action:'shareTrip',token:trip.token,id:trip.id,op:'start',version:0})
    const publicTrip=await f.send({action:'followTrip',token:code})
    assert.doesNotMatch(JSON.stringify(publicTrip),/Jamie|14155550123|Booker/)
    assert.equal((await f.send({action:'list',...f.other,vehicle:0})).rides.length,0)
    if (ending==='completed') {
      await trip.drive('arrive')
      await trip.drive('start')
      const {otp}=await f.send({action:'endOtp',token:trip.token,id:trip.id})
      await trip.drive('finish',{otp})
      await trip.report(routeClaim)
      assert.doesNotMatch(JSON.stringify([await f.desk(),await f.inbox(),f.reviews]),/Jamie|14155550123|Booker/)
    } else if (ending==='cancelled') {
      const removed=await trip.drive('cancelDriver')
      assert.doesNotMatch(JSON.stringify(removed),/14155550123/)
      const search=await f.send({action:'status',token:trip.token})
      assert.equal(search.ride.status,'searching')
      assert.deepEqual(search.ride.guest,guest)
      const nextOffers=await f.send({action:'list',...f.other,vehicle:0})
      assert.deepEqual(nextOffers.rides.map(r=>r.id),[trip.id])
      assert.doesNotMatch(JSON.stringify(nextOffers),/Jamie|14155550123|Booker/)
      await f.send({action:'cancel',token:trip.token})
    }
    else {
      f.advance(6*3_600_000)
      await f.book() // Persist the cleanup of the expired trip with the next queue write.
    }
    for (const history of [await f.history(),await f.send({action:'driverHistory',...f.auth})]) {
      assert.equal(history.rides[0].status,ending)
      assert.deepEqual(history.rides[0].guest,{name:guest.name})
    }
    assert.ok(!f.stored().includes(guest.phone))
  }
})
