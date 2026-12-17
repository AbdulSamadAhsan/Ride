import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {test} from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminGateway} from '../admin/api/admin.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {makeStore} from '../shared/store.mjs'

const secret=()=>randomBytes(32).toString('hex')
const hash=s=>createHash('sha256').update(s).digest('hex')
const rider=()=>{const token=secret();return {token,riderId:token,riderKey:secret()}}
const customer=rider(),other=rider(),guest={token:secret()}
const driver={token:secret(),key:secret()},admin={key:secret()}
const car={name:'Sana',plate:'TEST-A',car:'Alto',vehicle:0}
const now=Date.UTC(2026,11,18,12)
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:null,riders:1,vehicle:0,
}
const reason='Fare adjustment after review.'
const root='dispatch/pk/active-v1.json'

function fixture(refundPercent) {
  const catalog=refundPercent===undefined ? defaultCatalog : {...defaultCatalog,rules:{refundPercent}}
  const files=new Map([[root,JSON.stringify({rides:[],archives:[],catalog})]])
  const state=()=>JSON.parse(files.get(root))
  let suspended=false,beforeWrite
  const store=makeStore({
    now:()=>now,
    head:async path=>({etag:hash(files.get(path))}),
    get:async path=>({stream:new Response(files.get(path)).body}),
    put:async(path,body,options)=>{
      assert.equal(options.ifMatch,hash(files.get(path)))
      files.set(path,body)
    },
  })
  const post=makeDispatch({
    ...store,now:()=>now,reviewEnv:{},
    async write(rides,version,snapshot) {
      if (beforeWrite) {
        const compete=beforeWrite
        beforeWrite=undefined
        await compete()
      }
      if (version!==hash(files.get(snapshot.path))) return false
      return store.write(rides,version,snapshot)
    },
    accounts:{
      async authorize(role,{key,token}) {
        if (role==='admin' && key===admin.key) return {}
        if (role==='rider' && [customer,other].some(r=>r.token===token && key===r.riderKey)) {
          return {owner:hash('owner:'+token),profile:hash('profile:'+token),name:'Ali',suspended}
        }
        if (role==='driver' && key===driver.key && token===driver.token) return {owner:hash('driver:'+token),driver:car}
        return Response.json({error:'Signed out.'},{status:403,headers:{'Cache-Control':'no-store'}})
      },
    },
  })
  const gateway=adminGateway((url,init)=>post(new Request(url,init)))
  async function send(body,expected=200,direct=false) {
    const office=['adminRefundRide','adminOverview','reviewCase','saveTopUpAccounts','reviewTopUp'].includes(body.action)
    const response=await (office&&!direct?gateway:post)(new Request('https://roam.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const raw=await response.text()
    assert.match(response.headers.get('cache-control'),/no-store/)
    assert.doesNotMatch(raw,/"(?:profile|owner|driverHash|historyOwner|token|key|riderKey)"\s*:/)
    if (body.key===driver.key) assert.doesNotMatch(raw,/"(?:credit|refund|topUps|refundableCents)"\s*:/)
    const data=JSON.parse(raw)
    if (expected==='race') return response.status
    assert.equal(response.status,expected,body.action+' '+(data.error??''))
    return data
  }
  const history=(user=customer)=>send({action:'riderHistory',...user,walletOnly:true})
  const funds=()=>send({action:'driverFunds',...driver})
  const overview=()=>send({action:'adminOverview',...admin})
  const wallet=async(user=customer)=>(await send({action:'wallet',...user})).walletBalanceCents
  const create=(user=customer,fields={},expected)=>send({action:'create',...user,token:secret(),historyToken:user.token,plan,...fields},expected)
  async function book(user=customer,fields={}) {
    const {riderKey,riderId}=user
    const token=secret()
    const {ride}=await create(user,{...fields,token})
    const {id}=ride
    const drive=(action,options={})=>send({action,...driver,id,...options})
    const request=(action,options={})=>send({action,token,id,riderId,riderKey,...options})
    async function complete(collect=true,extra=0) {
      for (const action of ['accept','arrive','start']) await drive(action)
      const {otp}=await request('endOtp')
      const completed=await drive('finish',{otp})
      if (!collect || completed.ride.fare.paidAt) return completed.ride
      const cashReceivedCents=ride.quoteCents-(ride.walletReservedCents??0)+extra
      return (await drive('collect',{method:'cash',cashReceivedCents})).ride
    }
    async function dispute(type='fare') {
      const {report}=await send({action:'reportRide',...user,id,type,consent:true,
        topic:({ride:'route',fare:'amount',lost:'item'})[type],description:'The fare needs a review.'})
      return {action:'reviewCase',...admin,id:report.id,decision:'supported',resolution:reason,replyAt:null}
    }
    return {id,ride,drive,request,complete,dispute,refund:{action:'adminRefundRide',...admin,id,amountCents:ride.quoteCents,reason}}
  }
  function archive() {
    const snapshot=state()
    const ride=snapshot.rides.shift()
    const page={path:'archive.json',ids:[ride.id],riders:[ride.historyOwner.slice(0,8)],drivers:[ride.driverHash.slice(0,8)]}
    files.set(page.path,JSON.stringify({rides:[ride]}))
    snapshot.archives.push(page)
    files.set(root,JSON.stringify(snapshot))
    return ()=>files.get(page.path)
  }
  function rule(percent) {
    const data=state()
    data.catalog.rules={refundPercent:percent}
    files.set(root,JSON.stringify(data))
  }
  return {send,book,create,history,funds,overview,wallet,archive,rule,interrupt:fn=>{beforeWrite=fn},suspend:on=>{suspended=on}}
}

test('only admins can issue one partial wallet refund against a paid fare, with driver earnings and cash change untouched',async()=>{
  const f=fixture()
  const trip=await f.book()
  await f.send(trip.refund,409)
  const paid=await trip.complete(true,359)
  const before=await f.funds()
  const {rides:[ride]}=await f.overview()
  assert.equal(ride.refundableCents,paid.fare.totalCents)
  for (const key of [driver.key,customer.riderKey]) {
    await f.send({...trip.refund,key},403)
    await f.send({...trip.refund,key},403,true)
  }
  await f.send({...trip.refund,id:secret().slice(0,24)},404)
  for (const amountCents of [0,-1,1.3,'100',null,paid.fare.totalCents+1]) await f.send({...trip.refund,amountCents},400)
  for (const reason of [null,' no ','Call 03001234567','A '.repeat(151)]) await f.send({...trip.refund,reason},400)
  const partial={...trip.refund,amountCents:12_345,profile:hash('profile:'+other.token),accountId:secret(),reason:' '+reason+' '}
  const {ok,credit}=await f.send(partial)
  assert.equal(ok,true)
  assert.deepEqual(credit,{id:credit.id,riderId:ride.riderId,rideId:ride.id,method:'refund',amountCents:12_345,
    status:'confirmed',reason,createdAt:now,reviewedAt:now,automatic:false,reference:'Ride #'+trip.id.slice(0,8).toUpperCase()})
  await f.send(partial,409)
  await f.send(trip.refund,409)
  await f.send({action:'reviewTopUp',...admin,id:credit.id,decision:'confirmed'},409)
  const after=await f.overview()
  assert.deepEqual(after.topUps,[credit])
  assert.equal(after.rides[0].refundableCents,undefined)
  assert.equal(after.rides[0].totalCents,paid.fare.totalCents)
  assert.deepEqual(await f.funds(),before)
  const receipt=(await f.send({action:'driverHistory',...driver})).rides[0]
  assert.deepEqual(receipt.fare,paid.fare)
  assert.deepEqual(receipt.earnings,paid.earnings)
  const {riderId,...publicCredit}=credit
  assert.deepEqual((await f.history()).topUps,[publicCredit])
  assert.equal(await f.wallet(),12_345+359)
  assert.equal(await f.wallet(other),0)
  assert.deepEqual((await f.history(other)).topUps,[])
  const next=await f.book(customer,{expectedWalletCents:12_345+359})
  assert.equal((await next.complete()).fare.walletPaidCents,12_345+359)
  await f.send(trip.refund,409)
  assert.equal(await f.wallet(),0)
})

test('supported reviews are opt-in and require the current preview. Lost items, unpaid and unsupported claims never credit',async()=>{
  for (const [percent,decision,type,paid] of [
    [undefined,'supported','fare',true],[0,'supported','ride',true],
    [100,'inconclusive','fare',true],[100,'false','ride',true],
    [100,'supported','lost',true],[100,'supported','fare',false],
  ]) {
    const f=fixture(percent)
    const trip=await f.book()
    await trip.complete(paid)
    const review=await trip.dispute(type)
    if (!paid) await f.send(trip.refund,409)
    await f.send({...review,decision},type==='lost'?404:200)
    assert.equal(await f.wallet(),0)
    assert.equal((await f.overview()).topUps?.length??0,0)
  }
  const f=fixture(50)
  const trip=await f.book()
  const {fare}=await trip.complete()
  const review=await trip.dispute('ride')
  await f.send(review,409)
  const approval={...review,expectedRefundCents:Math.round(fare.totalCents/2)}
  f.interrupt(()=>f.rule(25))
  await f.send(approval,409)
  assert.equal(await f.wallet(),0)
  assert.equal((await f.overview()).cases[0].status,'open')
  const amount=Math.round(fare.totalCents/4)
  const {credit}=await f.send({...review,expectedRefundCents:amount})
  assert.equal(credit.amountCents,amount)
  assert.equal(credit.automatic,true)
  assert.equal(await f.wallet(),amount)
  assert.equal((await f.overview()).cases[0].status,'supported')
})

test('manual and dispute approvals share an atomic one-refund limit, even when the receipt is archived',async()=>{
  for (const bothAuto of [true,false]) {
    const f=fixture(100)
    const trip=await f.book()
    const {fare}=await trip.complete()
    const archived=f.archive()
    const original=archived()
    const review=await trip.dispute()
    const queue=await f.send({action:'office',...admin})
    assert.equal(queue.cases[0].expectedRefundCents,fare.totalCents)
    const approval={...review,expectedRefundCents:queue.cases[0].expectedRefundCents}
    const results=await Promise.all([f.send(approval,'race'),f.send(bothAuto?approval:trip.refund,'race')])
    assert.deepEqual(results.sort(),[200,409])
    const {topUps,cases}=await f.overview()
    assert.equal(topUps.length,1)
    if (cases[0].status==='open') await f.send({...review,expectedRefundCents:0})
    await f.send(trip.refund,409)
    assert.equal((await f.overview()).topUps.length,1)
    assert.equal(await f.wallet(),fare.totalCents)
    assert.equal((await f.send({action:'office',...admin})).cases[0].refundedCents,fare.totalCents)
    assert.equal(archived(),original)
  }
})

test('a full refund excludes prior charges, honors discounts and can fund a wallet-paid ride without changing the first receipt',async()=>{
  const f=fixture(100)
  const cancelled=await f.book()
  await cancelled.drive('accept')
  await cancelled.drive('arrive')
  const {cancellation}=await cancelled.request('cancelQuote')
  const debt=cancellation.chargeCents
  assert.ok(debt>0)
  await cancelled.request('cancel',{expectedChargeCents:debt,expectedWalletPaidCents:0})
  await f.send(cancelled.refund,409)
  const trip=await f.book(customer,{expectedPriorFeeCents:debt,promoCode:'ROAM10'})
  const {fare}=await trip.complete()
  assert.ok(fare.discountCents>0)
  const eligible=fare.totalCents-debt
  assert.equal((await f.overview()).rides.find(r=>r.id===trip.id).refundableCents,eligible)
  await f.send(trip.refund,400)
  const review=await trip.dispute()
  await f.send({...review,expectedRefundCents:eligible})
  assert.equal(await f.wallet(),eligible)
  const next=await f.book(customer,{promoCode:'ROAM10',expectedWalletCents:eligible,useWallet:true})
  const paid=await next.complete()
  assert.equal(paid.fare.method,'wallet')
  assert.equal(await f.wallet(),0)
  const before=await f.funds()
  await f.send(next.refund)
  assert.equal(await f.wallet(),eligible)
  assert.deepEqual(await f.funds(),before)
})

test('refund history persists through suspension and guest history shows refunds without exposing company accounts',async()=>{
  const f=fixture()
  const trip=await f.book()
  await trip.complete()
  f.suspend(true)
  await f.send(trip.refund)
  await f.create(customer,{},403)
  f.suspend(false)
  assert.equal(await f.wallet(),trip.ride.quoteCents)
  await f.send({action:'saveTopUpAccounts',...admin,accounts:{revision:0,jazzcash:{title:'Test',number:'03001234567'}}})
  const local=await f.book(guest)
  await local.complete()
  await f.send(local.refund)
  const history=await f.history(guest)
  assert.equal(history.topUps.length,1)
  assert.equal(history.topUps[0].rideId,local.id)
  assert.equal(history.walletBalanceCents,local.ride.quoteCents)
  assert.equal(history.topUpAccounts,undefined)
  assert.equal((await f.history()).topUps.length,1)
})
