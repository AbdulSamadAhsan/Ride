import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { adminGateway } from '../admin/api/admin.mjs'
import { makeDispatch } from '../api/dispatch.mjs'
import { calculateFare } from '../shared/fare.mjs'
import { makeStore } from '../shared/store.mjs'

const secret=()=>randomBytes(32).toString('hex')
const hash=value=>createHash('sha256').update(value).digest('hex')
function rider() {
  const token=secret()
  return {token,riderId:token,riderKey:secret()}
}
const customer=rider(), other=rider(), local={token:secret()}
const driver={token:secret(),key:secret()}, second={token:secret(),key:secret()}
const admin={key:secret()}
const car={name:'Hassan',car:'Red Alto',plate:'LHR-TEST',vehicle:0}
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:null,riders:1,vehicle:0,
}
const fareCents=calculateFare(plan).totalCents
const accounts={
  revision:0,
  easypaisa:{title:'Roam',number:'03001234567'},
  jazzcash:{title:'Roam',number:'03011234567'},
  bank:{title:'Roam',bank:'Example',number:'123456789'},
}
const transfer={action:'requestTopUp',...customer,revision:1,method:'easypaisa',
  amountCents:fareCents+137,reference:'Test-345'}
const invalidAmounts=[0,-1,12.2,'100',100_000_000,null]

// Keep signed-in identity separate from the rider's per-trip nonce. Both
// payment approval and booking contend on the same conditional queue write.
function fixture(store={}) {
  let state={rides:[],version:0,archives:[]}
  const post=makeDispatch({
    now:()=>Date.UTC(2026,11,18,12),
    accounts:{
      async authorize(role,{token,key}) {
        if (role==='admin' && key===admin.key) return {}
        if (role==='rider' && [customer,other].some(r=>r.token===token && r.riderKey===key)) {
          return {owner:hash('owner:'+token),profile:hash('account:'+token),name:'Amna'}
        }
        if (role==='driver' && [driver,second].some(d=>d.key===key && d.token===token)) {
          return {owner:hash('driver:'+token),driver:car}
        }
        return Response.json({error:'Session unavailable.'},{status:403,headers:{'Cache-Control':'no-store'}})
      },
    },
    read:async()=>structuredClone(state),
    write:async(rides,version,snapshot)=>{
      if (version!==state.version) return false
      state=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
    ...store,
  })
  const gateway=adminGateway((url,init)=>post(new Request(url,init)))
  async function send(body,expected=200,direct=false) {
    const throughAdmin=!direct && ['saveTopUpAccounts','reviewTopUp','reviewCashTopUp','reviewPayment','adminOverview'].includes(body.action)
    const response=await (throughAdmin?gateway:post)(new Request('https://roam.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    const raw=await response.text()
    assert.match(response.headers.get('cache-control'),/no-store/)
    assert.doesNotMatch(raw,/"(?:owner|historyOwner|profile|driverHash|key|token|riderKey)"\s*:/)
    for (const s of [customer.token,customer.riderKey,hash('account:'+customer.token),driver.key,admin.key]) {
      assert.ok(!raw.includes(s),body.action+' exposed a session credential or internal identifier')
    }
    const data=JSON.parse(raw)
    if (expected==='race') return response.status
    if (expected==='denied') assert.ok(response.status>=400 && response.status<500,body.action+' returned '+response.status)
    else assert.equal(response.status,expected,body.action+' '+(data.error??''))
    return data
  }
  const save=(fields=accounts,expected)=>send({action:'saveTopUpAccounts',...admin,accounts:fields},expected)
  const overview=()=>send({action:'adminOverview',...admin})
  const history=(user=customer,fields={})=>send({action:'riderHistory',...user,...fields})
  const wallet=(user=customer)=>send({action:'wallet',...user})
  const funds=()=>send({action:'driverFunds',...driver})
  async function book(fields={},user=customer) {
    const {riderId,riderKey}=user
    const token=secret()
    const {ride}=await send({action:'create',token,plan,riderId,riderKey,historyToken:user.token,...fields})
    const {id}=ride
    const drive=(action,options={})=>send({action,...driver,id,...options})
    async function complete() {
      for (const action of ['accept','arrive','start']) await drive(action)
      const {otp}=await send({action:'endOtp',id,token,riderId,riderKey})
      return (await drive('finish',{otp})).ride
    }
    const collect=async(extra=0)=>(await drive('collect',{method:'cash',
      cashReceivedCents:ride.quoteCents-(ride.walletReservedCents??0)+extra})).ride
    return {id,ride,complete,collect,drive,riderAuth:{token,riderId,riderKey},
      request:{action:'requestCashTopUp',...user,id,collector:'driver',amountCents:12_345},
      confirm:{action:'reviewCashTopUp',...admin,id,collector:'driver',amountCents:12_345,decision:'confirmed'}}
  }
  return {send,save,overview,history,wallet,funds,book}
}

test('only admins can configure valid top-up accounts and stale settings cannot replace the latest revision',async()=>{
  const f=fixture()
  await f.send(transfer,'denied')
  await f.send({action:'saveTopUpAccounts',key:customer.riderKey,accounts},'denied')
  for (const invalid of [
    {easypaisa:{title:'Roam',number:'12345'}},
    {bank:{title:'Roam',number:'123456789'}},
    {bank:{...accounts.bank,number:'PK00LOST'}},
    {jazzcash:{...accounts.jazzcash,title:' '}},
  ]) await f.save({...accounts,...invalid},'denied')
  const configured={...accounts,revision:1}
  assert.deepEqual((await f.save()).accounts,configured)
  await f.save(accounts,'denied')
  assert.deepEqual((await f.overview()).topUpAccounts,configured)
  assert.deepEqual((await f.history()).topUpAccounts,configured)
  const next={revision:1,bank:accounts.bank}
  assert.deepEqual((await f.save(next)).accounts,{...next,revision:2})
  await f.send({...transfer,method:'bank'},'denied')
  await f.send({...transfer,revision:2},'denied')
  assert.equal((await f.wallet()).walletBalanceCents,0)
})

test('transfer requests require rider authentication, valid amounts and references, and a configured provider',async()=>{
  const f=fixture()
  await f.save()
  for (const invalid of [
    {riderId:undefined,riderKey:undefined,token:local.token},
    {riderKey:driver.key},{token:other.token},{riderKey:other.riderKey},
    {method:'cash'},{method:'constructor'},{method:'unknown'},
    {reference:'   '},{reference:'ab'},{reference:'x'.repeat(65)},{reference:'Test\n345'},
    {reference:'https://example.test'},{reference:'www.example.test'},{reference:'---'},{reference:null},
    ...invalidAmounts.map(amountCents=>({amountCents})),
  ]) await f.send({...transfer,...invalid},'denied')
  assert.equal((await f.overview()).topUps?.length??0,0)
  for (const method of ['easypaisa','jazzcash','bank']) {
    await f.send({...transfer,method,reference:'T-'+method})
  }
  assert.equal((await f.history()).topUps.length,3)
  assert.equal((await f.wallet()).walletBalanceCents,0)
})

test('admin verifies the original transfer destination and confirms only once before funds can be spent',async()=>{
  const f=fixture()
  await f.save()
  await f.send({...transfer,status:'confirmed',reviewedAt:1,account:accounts.bank})
  assert.equal((await f.wallet()).walletBalanceCents,0)
  assert.equal((await f.history(other)).topUps?.length??0,0)
  await f.save({revision:1,easypaisa:{...accounts.easypaisa,number:'03021234567'}})
  const [pending]=(await f.overview()).topUps
  assert.equal(pending.status,'pending')
  assert.equal(pending.amountCents,transfer.amountCents)
  assert.equal(pending.reference,transfer.reference)
  assert.deepEqual(pending.account,accounts.easypaisa)
  const approve={action:'reviewTopUp',...admin,id:pending.id,decision:'confirmed'}
  for (const invalid of [{key:driver.key},{key:customer.riderKey},{id:secret()},{decision:'pending'}]) {
    await f.send({...approve,...invalid},'denied')
  }
  assert.equal((await f.wallet()).walletBalanceCents,0)
  const results=await Promise.all([f.send(approve,'race'),f.send(approve,'race')])
  assert.deepEqual(results.sort(),[200,409])
  await f.send({...approve,decision:'rejected'},409)
  const history=await f.history(customer,{walletOnly:true})
  assert.equal(history.topUps[0].status,'confirmed')
  assert.equal(history.walletBalanceCents,transfer.amountCents)
  assert.equal(history.rides.length,0)
  assert.equal((await f.wallet(other)).walletBalanceCents,0)
  const trip=await f.book({useWallet:true,expectedWalletCents:fareCents})
  assert.equal(trip.ride.walletReservedCents,fareCents)
  assert.equal((await f.wallet()).walletBalanceCents,137)
  const paid=await trip.complete()
  assert.equal(paid.fare.method,'wallet')
  assert.equal(paid.fare.walletPaidCents,fareCents)
  assert.equal((await f.wallet()).walletBalanceCents,137)
  assert.equal((await f.funds()).heldCents,0)
  assert.ok(!JSON.stringify(await f.send({action:'driverHistory',...driver})).includes(transfer.reference))
})

test('the same transfer reference cannot credit two wallets and a rejection has no financial effect',async()=>{
  const f=fixture()
  await f.save()
  const results=await Promise.all([
    f.send(transfer,'race'),
    f.send({...transfer,...other,reference:transfer.reference.toLowerCase()},'race'),
  ])
  assert.deepEqual(results.sort(),[200,409])
  const list=(await f.overview()).topUps
  assert.equal(list.length,1)
  const reject={action:'reviewTopUp',...admin,id:list[0].id,decision:'rejected'}
  await f.send(reject)
  await f.send({...reject,decision:'confirmed'},409)
  assert.equal((await f.overview()).topUps[0].status,'rejected')
  for (const user of [customer,other]) assert.equal((await f.wallet(user)).walletBalanceCents,0)
})

test('a bank reference cannot pay the company and fund a customer wallet, whichever approval commits first',async()=>{
  for (const winner of ['customer','driver','race']) {
    const f=fixture()
    await f.save()
    const trip=await f.book()
    await trip.complete()
    await trip.collect()
    const before=await f.funds()
    const amountCents=1_321
    await f.send({...transfer,method:'bank',amountCents})
    await f.send({action:'payCompany',...driver,method:'transfer',amountCents,reference:'TEST 345'})
    const {topUps:[credit],payments:[payment]}=await f.overview()
    const reviews=[
      {action:'reviewTopUp',...admin,id:credit.id,decision:'confirmed'},
      {action:'reviewPayment',...admin,id:payment.id,decision:'confirmed'},
    ]
    if (winner==='race') {
      const results=await Promise.all(reviews.map(r=>f.send(r,'race')))
      assert.deepEqual(results.sort(),[200,409])
    } else {
      if (winner==='driver') reviews.reverse()
      await f.send(reviews[0])
      await f.send(reviews[1],409)
    }
    const credited=(await f.wallet()).walletBalanceCents
    const remitted=before.balanceCents-(await f.funds()).balanceCents
    assert.equal(credited+remitted,amountCents)
    if (winner!=='race') assert.equal(credited,winner==='customer'?amountCents:0)
    const {topUps,payments}=await f.overview()
    assert.deepEqual([topUps[0].status,payments[0].status].sort(),['confirmed','pending'])
    const pending=topUps[0].status==='pending'?credit:payment
    await f.send({...reviews.find(r=>r.id===pending.id),decision:'rejected'})
  }
})

test('an already confirmed bank receipt cannot open a second pending claim in the other ledger',async()=>{
  for (const first of ['driver','rider']) {
    const f=fixture()
    await f.save()
    const trip=await f.book()
    await trip.complete()
    await trip.collect()
    const driverPayment={action:'payCompany',...driver,method:'transfer',amountCents:2000,reference:'Pay-7654'}
    const walletCredit={...transfer,method:'bank',reference:'pay 7654',amountCents:2000}
    if(first==='driver') {
      const {payments:[payment]}=await f.send(driverPayment)
      await f.send({action:'reviewPayment',...admin,id:payment.id,decision:'confirmed'})
      await f.send(walletCredit,409)
      assert.equal((await f.wallet()).walletBalanceCents,0)
    } else {
      await f.send(walletCredit)
      const {topUps:[credit]}=await f.overview()
      await f.send({action:'reviewTopUp',...admin,id:credit.id,decision:'confirmed'})
      await f.send(driverPayment,409)
      assert.equal((await f.funds()).pendingCents,0)
    }
    const {payments,topUps}=await f.overview()
    assert.equal((payments?.length??0)+(topUps?.length??0),1)
  }
})

test('a confirmed transfer changes the checkout balance and a cancelled hold releases back to that wallet',async()=>{
  const f=fixture()
  await f.save()
  await f.send({...transfer,amountCents:1505})
  const [pending]=(await f.overview()).topUps
  await f.send({action:'reviewTopUp',...admin,id:pending.id,decision:'confirmed'})
  const trip={action:'create',plan,...customer,token:secret(),historyToken:customer.token}
  await f.send({...trip,expectedWalletCents:0},409)
  assert.equal((await f.send({...trip,expectedWalletCents:1505})).ride.walletReservedCents,1505)
  assert.equal((await f.wallet()).walletBalanceCents,0)
  await f.send({...trip,action:'cancel'})
  assert.equal((await f.wallet()).walletBalanceCents,1505)
  assert.equal((await f.wallet()).walletReservedCents,0)
})

test('a transfer approved after pickup arrival pays the cancellation fee without charging the next trip',async()=>{
  const f=fixture()
  await f.save()
  const trip=await f.book()
  await trip.drive('accept')
  await trip.drive('arrive')
  const quote=()=>f.send({action:'cancelQuote',...trip.riderAuth})
  const first=(await quote()).cancellation
  assert.ok(first.chargeCents>0)
  assert.equal(first.walletPaidCents,0)
  await f.send(transfer)
  const [pending]=(await f.overview()).topUps
  await f.send({action:'reviewTopUp',...admin,id:pending.id,decision:'confirmed'})
  const updated=(await quote()).cancellation
  assert.equal(updated.walletPaidCents,first.chargeCents)
  const cancel={action:'cancel',...trip.riderAuth,expectedChargeCents:first.chargeCents}
  await f.send({...cancel,expectedWalletPaidCents:0},409)
  await f.send({...cancel,expectedWalletPaidCents:updated.walletPaidCents})
  const balance=transfer.amountCents-first.chargeCents
  assert.equal((await f.wallet()).walletBalanceCents,balance)
  const next=await f.book({expectedPriorFeeCents:0,expectedWalletCents:balance})
  assert.equal(next.ride.walletReservedCents,balance)
})

async function checkDriverReceipts(f,trip,expected) {
  const history=await f.send({action:'driverHistory',...driver})
  const poll=await f.send({action:'list',...driver,vehicle:0,previousId:trip.id})
  const retry=await trip.drive('collect',{method:'cash'})
  for (const receipt of [history.rides[0],poll.completedRide,retry.ride]) {
    assert.equal(receipt.id,trip.id)
    assert.deepEqual(receipt.cashTopUp,expected)
  }
}

async function checkCashRequest(f,trip,collector,status,user=customer) {
  const {ride}=await f.send({action:'cashTopUpStatus',...user,id:trip.id})
  const {topUps,rides}=await f.overview()
  const receipt=rides.find(r=>r.id===trip.id)
  const entries=topUps.filter(t=>t.id===trip.id)
  assert.equal(entries.length,1)
  const {createdAt,reviewedAt}=ride.cashTopUp
  assert.ok(Number.isSafeInteger(createdAt))
  if (status==='pending') assert.equal(reviewedAt,undefined)
  else assert.ok(Number.isSafeInteger(reviewedAt) && reviewedAt>=createdAt)
  assert.equal(ride.cashTopUp.status,status)
  assert.equal(ride.cashTopUp.amountCents,trip.request.amountCents)
  assert.deepEqual(entries[0],{
    method:'cashTopUp',id:trip.id,rideId:trip.id,reference:'Ride #'+trip.id.slice(0,8).toUpperCase(),
    riderId:receipt.riderId,rider:receipt.rider,...(collector && {collector}),amountCents:trip.request.amountCents,status,
    ...(collector!=='company' && {plate:car.plate}),createdAt,...(reviewedAt!==undefined && {reviewedAt}),
  })
  return ride.cashTopUp
}

test('only admins can verify the exact cash request on a paid personal ride',async()=>{
  const f=fixture()
  const trip=await f.book()
  await f.send(trip.request,'denied')
  await trip.complete()
  await f.send(trip.request,'denied')
  const paid=await trip.collect(201)
  await f.send(trip.confirm,'denied')
  await f.send({...trip.request,...other},'denied')
  for (const amountCents of invalidAmounts) await f.send({...trip.request,amountCents},'denied')
  for (const collector of ['bank','',null,{},['driver']]) await f.send({...trip.request,collector},'denied')
  const before=await f.funds()
  const amount=trip.request.amountCents
  const {ride}=await f.send({...trip.request,status:'confirmed',reviewedAt:1})
  assert.equal(ride.cashTopUp.collector,'driver')
  assert.deepEqual(await checkCashRequest(f,trip,'driver','pending'),ride.cashTopUp)
  assert.equal((await f.wallet()).walletBalanceCents,201)
  await checkDriverReceipts(f,trip,undefined)
  await f.send({...trip.request,amountCents:1},'denied')
  await f.send({...trip.request,collector:'company'},'denied')
  await f.send({action:'cashTopUpStatus',...other,id:trip.id},'denied')
  await f.send({action:'cashTopUpStatus',...driver,id:trip.id},'denied')
  await f.send({action:'reviewCashTopUp',...driver,id:trip.id,decision:'confirmed'},'denied',true)
  for (const invalid of [
    driver,second,{key:customer.riderKey},{key:undefined},{id:secret().slice(0,24)},
    {decision:'pending'},{collector:'company'},{collector:undefined},{collector:'unknown'},
    {amountCents:amount+1},{amountCents:undefined},{amountCents:String(amount)},
  ]) {
    await f.send({...trip.confirm,...invalid},'denied')
    await f.send({...trip.confirm,...invalid},'denied',true)
  }
  assert.deepEqual(await f.funds(),before)
  const results=await Promise.all([f.send(trip.confirm,'race'),f.send(trip.confirm,'race',true)])
  assert.deepEqual(results.sort(),[200,409])
  await f.send(trip.request,'denied')
  await f.send({...trip.confirm,decision:'rejected'},409)
  const {walletBalanceCents,rides}=await f.history(customer,{walletOnly:true})
  assert.equal(walletBalanceCents,201+amount)
  assert.deepEqual(rides[0].cashTopUp,await checkCashRequest(f,trip,'driver','confirmed'))
  assert.deepEqual(rides[0].fare,paid.fare)
  await checkDriverReceipts(f,trip,rides[0].cashTopUp)
  const after=await f.funds()
  assert.equal(after.heldCents,before.heldCents+amount)
  assert.equal(after.balanceCents,before.balanceCents+amount)
  assert.equal(after.netCents,before.netCents)
  assert.deepEqual(after.weeks,before.weeks)
  assert.deepEqual(after.months,before.months)
  assert.equal((await f.overview()).drivers[0].dueCents,after.balanceCents)
})

test('company cash credits only the rider and stays separate from transfers and driver balances',async()=>{
  const f=fixture()
  await f.save()
  const trip=await f.book()
  await trip.complete()
  await trip.collect()
  const before=await f.funds()
  await f.send(transfer)
  const [pending]=(await f.overview()).topUps
  const {ride}=await f.send({...trip.request,collector:'company'})
  assert.equal(ride.cashTopUp.collector,'company')
  await checkCashRequest(f,trip,'company','pending')
  await checkDriverReceipts(f,trip,undefined)
  const approve={...trip.confirm,collector:'company'}
  await f.send(trip.confirm,'denied')
  await f.send({...approve,id:pending.id},'denied')
  await f.send({...approve,action:'reviewTopUp'},'denied')
  await f.send({...approve,...driver},'denied',true)
  assert.equal((await f.wallet()).walletBalanceCents,0)
  assert.deepEqual(await f.send(approve),{ok:true})
  await checkCashRequest(f,trip,'company','confirmed')
  await checkDriverReceipts(f,trip,undefined)
  assert.deepEqual(await f.funds(),before)
  const overview=await f.overview()
  assert.equal(overview.drivers[0].dueCents,before.balanceCents)
  assert.equal(overview.topUps.length,2)
  assert.deepEqual(overview.topUps.find(t=>t.id===pending.id),pending)
  const history=await f.history(customer,{walletOnly:true})
  assert.equal(history.rides[0].cashTopUp.status,'confirmed')
  assert.equal(history.rides[0].cashTopUp.collector,'company')
  assert.equal(history.walletBalanceCents,trip.request.amountCents)
  assert.equal((await f.wallet(other)).walletBalanceCents,0)
  assert.equal((await f.history(other,{walletOnly:true})).rides.length,0)
  const next=await f.book({expectedWalletCents:trip.request.amountCents})
  assert.equal(next.ride.walletReservedCents,trip.request.amountCents)
  assert.equal((await f.wallet()).walletBalanceCents,0)
})

test('competing submissions and decisions cannot change the collector or post an inconsistent credit',async()=>{
  const f=fixture()
  const trip=await f.book()
  await trip.complete()
  await trip.collect()
  const before=await f.funds()
  const requests=[trip.request,{...trip.request,collector:'company',amountCents:1578}]
  const submitted=await Promise.all(requests.map(request=>f.send(request,'race')))
  assert.deepEqual([...submitted].sort(),[200,409])
  const {collector,amountCents}=requests[submitted.indexOf(200)]
  const review={...trip.confirm,collector,amountCents}
  const decisions=['confirmed','rejected']
  const reviewed=await Promise.all(decisions.map(decision=>f.send({...review,decision},'race')))
  assert.deepEqual([...reviewed].sort(),[200,409])
  const status=decisions[reviewed.indexOf(200)]
  const credit=status==='confirmed'?amountCents:0
  assert.equal((await f.wallet()).walletBalanceCents,credit)
  assert.equal((await f.funds()).heldCents,before.heldCents+(collector==='driver'?credit:0))
  const [entry]=(await f.overview()).topUps
  assert.equal(entry.status,status)
  assert.equal(entry.amountCents,amountCents)
  assert.equal(entry.collector,collector)
})

test('an older pending cash request requires a verified collector before it can be credited',async()=>{
  for (const collector of ['company','driver']) {
    const f=fixture()
    const trip=await f.book()
    await trip.complete()
    await trip.collect()
    const before=await f.funds()
    await f.send({...trip.request,collector:undefined})
    await checkCashRequest(f,trip,undefined,'pending')
    await f.send({...trip.confirm,collector:undefined},400)
    await f.send({...trip.confirm,collector:null},400)
    assert.equal((await f.wallet()).walletBalanceCents,0)
    assert.deepEqual(await f.funds(),before)
    await f.send({...trip.confirm,collector})
    await checkCashRequest(f,trip,collector,'confirmed')
    await f.send({...trip.confirm,collector:collector==='driver'?'company':'driver'},409)
    assert.equal((await f.wallet()).walletBalanceCents,trip.request.amountCents)
    assert.equal((await f.funds()).heldCents,before.heldCents+(collector==='driver'?trip.request.amountCents:0))
  }
})

test('a cash top-up rejection is final and a passenger booked for someone else cannot fund the booker',async()=>{
  const f=fixture()
  const personal=await f.book()
  await personal.complete()
  await personal.collect()
  const before=await f.funds()
  await f.send({...personal.request,collector:undefined})
  await checkCashRequest(f,personal,undefined,'pending')
  assert.deepEqual(await f.send({...personal.confirm,decision:'rejected',collector:undefined}),{ok:true})
  await checkCashRequest(f,personal,undefined,'rejected')
  await checkDriverReceipts(f,personal,undefined)
  await f.send(personal.confirm,409)
  assert.deepEqual(await f.funds(),before)
  const guest=await f.book({guest:{name:'Amna'}})
  await guest.complete()
  await guest.collect()
  await f.send(guest.request,'denied')
  await f.send({...guest.request,collector:'company'},'denied')
  await f.send(guest.confirm,'denied')
  assert.equal((await f.wallet()).walletBalanceCents,0)
})

test('a wallet-paid trip can accept separate cash without changing its original payment or earnings',async()=>{
  const f=fixture()
  await f.save()
  await f.send(transfer)
  const [pending]=(await f.overview()).topUps
  await f.send({action:'reviewTopUp',...admin,id:pending.id,decision:'confirmed'})
  const trip=await f.book({useWallet:true})
  const {fare,earnings}=await trip.complete()
  assert.equal(fare.method,'wallet')
  await f.send(trip.request)
  assert.deepEqual(await f.send(trip.confirm),{ok:true})
  const [ride]=(await f.send({action:'driverHistory',...driver})).rides
  assert.deepEqual(ride.fare,fare)
  assert.deepEqual(ride.earnings,earnings)
  assert.equal((await f.wallet()).walletBalanceCents,137+trip.request.amountCents)
  assert.equal((await f.funds()).heldCents,trip.request.amountCents)
})

test('a cash deposit on an archived personal receipt belongs to the original device history and can be spent once',async()=>{
  const root='dispatch/pk/active-v1.json'
  const files=new Map([[root,JSON.stringify({rides:[],archives:[]})]])
  const f=fixture(makeStore({
    head:async path=>({etag:hash(files.get(path))}),
    get:async path=>({stream:new Response(files.get(path)).body}),
    put:async(path,body,options)=>{
      if (files.has(path)) assert.equal(options.ifMatch,hash(files.get(path)))
      files.set(path,body)
    },
  }))
  const trip=await f.book({},local)
  await trip.complete()
  await trip.collect()
  const {rides:[receipt]}=JSON.parse(files.get(root))
  const page={path:'archive.json',ids:[trip.id],riders:[receipt.historyOwner.slice(0,8)],drivers:[receipt.driverHash.slice(0,8)]}
  files.set(page.path,JSON.stringify({rides:[receipt]}))
  files.set(root,JSON.stringify({rides:[],archives:[page]}))
  const before=await f.funds()
  await f.send(trip.request)
  // Old requests lack a collector. Old confirmations were made by drivers.
  function removeCollector() {
    const archive=JSON.parse(files.get(page.path))
    delete archive.rides[0].cashTopUp.collector
    files.set(page.path,JSON.stringify(archive))
  }
  removeCollector()
  await checkCashRequest(f,trip,undefined,'pending',local)
  assert.equal((await f.send({action:'driverHistory',...driver})).rides[0].cashTopUp,undefined)
  await f.send({...trip.confirm,collector:undefined},'denied')
  await f.send(trip.confirm)
  removeCollector()
  await checkCashRequest(f,trip,'driver','confirmed',local)
  await f.send(trip.confirm,409)
  const amount=trip.request.amountCents
  assert.equal((await f.funds()).heldCents,before.heldCents+amount)
  assert.equal((await f.send({action:'driverHistory',...driver})).rides[0].cashTopUp.amountCents,amount)
  const history=await f.history(local,{walletOnly:true})
  assert.equal(history.rides[0].cashTopUp.status,'confirmed')
  assert.equal(history.walletBalanceCents,amount)
  assert.equal((await f.wallet()).walletBalanceCents,0)
  const next=await f.book({expectedWalletCents:amount},local)
  assert.equal(next.ride.walletReservedCents,amount)
  assert.equal((await f.wallet(local)).walletBalanceCents,0)
  const {fare}=await next.complete()
  assert.equal(fare.walletPaidCents,amount)
  await next.collect()
  assert.equal((await f.wallet(local)).walletBalanceCents,0)
})
