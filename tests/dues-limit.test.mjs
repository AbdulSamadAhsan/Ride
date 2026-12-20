import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import test from 'node:test'
import {counterEarnings} from '../shared/bids.mjs'
import {BlobNotFoundError,BlobPreconditionFailedError} from '@vercel/blob'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {fleetDriverId} from '../shared/driver-safety.mjs'
import {makeStore} from '../shared/store.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminGateway} from '../admin/api/admin.mjs'

const hex=(size=32)=>randomBytes(size).toString('hex')
const start=Date.UTC(2026,11,18,10)
const plan={pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},riders:1,vehicle:0,when:null}
const denied=[403,409]

async function post(handler,body,expected=200) {
  const res=await handler(new Request('https://test.example/api',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}))
  const data=await res.json()
  assert.ok([].concat(expected).includes(res.status),body.action+' returned '+res.status+' '+(data.error??''))
  assert.match(res.headers.get('cache-control'),/no-store/)
  assert.doesNotMatch(JSON.stringify(data),/"(?:driverHash|owner|historyOwner|sessionHash|duesHolds)"\s*:/)
  return data
}

async function register() {
  const password=hex(),storage=memoryAccounts(),now=()=>start
  const settings={adminEmail:'owner@example.test',adminPassword:await passwordRecord(password)}
  const accounts=makeAccounts({...settings,storage,now})
  const api=makeDispatch({accounts,now,read:async()=>({rides:[]})})
  const login=credentials=>post(api,{action:'loginAdmin',...credentials})
  const {key}=await login({email:settings.adminEmail,password})
  const staff={email:'support@example.test',password:hex()}
  await post(api,{action:'createStaff',key,password,newPassword:staff.password,email:staff.email,name:'Support',role:'support'})
  const {key:staffKey}=await login(staff)
  async function driver(name) {
    const profile={name,plate:'TEST-'+name,car:'White Alto',vehicle:0}
    const {key,token}=await post(api,{action:'registerDriver',driver:profile,cnic:'12345-1234567-1',
      email:name+'@example.test',password:hex()})
    const owner=(await storage.read()).data.users.find(a=>a.id===token).owner
    return {profile,owner,auth:{key,token}}
  }
  const a=await driver('ALI'),b=await driver('ZARA')
  return {settings,key,staffKey,a,b,records:(await storage.read()).data}
}
const registered=register()

// Use the dispatch store's actual page selection and independent page versions.
// The older receipt and any new payments can live on different pages.
async function fixture({paid=true,archived=false,cashTopUp}={}) {
  const {settings,key,staffKey,a,b,records}=await registered
  const storage=memoryAccounts()
  await storage.write(records,0)
  let time=start,beforeWrite,onAnyPage=false
  const now=()=>time
  const receipt={id:hex(12),owner:hex(),historyOwner:hex(),riderName:'Rider',plan,
    cashTopUp,driverHash:a.owner,driver:a.profile,status:'completed',createdAt:start-9000000,expiresAt:start-8000000,
    fare:{subtotalCents:10000,totalCents:12500,...(paid&&{method:'cash',paidAt:start-8000000})},
    earnings:{feeCents:1500,netCents:6500}}
  const office={payments:[],cases:[],driverRewardItems:[{id:hex(12),driverHash:a.owner,
    kind:'weekly',amountCents:6000,createdAt:start-2,reviewedAt:start-1,status:'approved'}]}
  const page={path:'archive/one',drivers:[a.owner.slice(0,8)],riders:[receipt.historyOwner.slice(0,8)],ids:[receipt.id]}
  const root='dispatch/pk/active-v1.json'
  const files=new Map([[root,{etag:'root',body:JSON.stringify({
    rides:archived?[]:[receipt],archives:archived?[page]:[],office})}],
    [page.path,{etag:'archive',body:JSON.stringify({rides:[receipt]})}]])
  const store=makeStore({now,
    async head(path) {
      if(!files.has(path))throw new BlobNotFoundError()
      return {etag:files.get(path).etag}
    },
    async get(path){return files.has(path)?{stream:new Response(files.get(path).body).body}:null},
    async put(path,body,{ifMatch}) {
      if(beforeWrite && (path===root || onAnyPage)) {
        const race=beforeWrite
        beforeWrite=undefined
        await race()
      }
      if(ifMatch!==files.get(path)?.etag)throw new BlobPreconditionFailedError()
      files.set(path,{etag:hex(),body})
    }})
  const dispatch=makeDispatch({...store,now,accounts:makeAccounts({...settings,storage,now})})
  const gateway=adminGateway((url,options)=>dispatch(new Request(url,options)))
  const admin=(action,fields={},status)=>post(gateway,{action,key,...fields},status)
  const drive=(action,fields={},status,who=a)=>post(dispatch,{action,...who.auth,...fields},status)
  const set=(limitCents,revision=0,status)=>admin('saveDuesLimit',{limitCents,revision},status)
  const book=async(extra={})=>{
    const token=hex()
    const rider=(action,fields={},status)=>post(dispatch,{action,token,...fields},status)
    const {ride}=await rider('create',{plan,...extra})
    return {id:ride.id,rider}
  }
  const pay=async amountCents=>{
    const reference=hex(8)
    const {payments}=await drive('payCompany',{method:'transfer',amountCents,reference})
    return payments.find(p=>p.reference===reference).id
  }
  const review=(id,decision='confirmed')=>admin('reviewPayment',{id,decision})
  async function check(balanceCents,paused,limitCents=5000) {
    const status=limitCents===null?undefined:{balanceCents,limitCents,paused}
    const funds=await drive('driverFunds')
    assert.equal(funds.balanceCents,balanceCents)
    assert.deepEqual(funds.duesStatus,status)
    const inbox=await drive('list',{sessionAvailability:true})
    assert.deepEqual(inbox.duesStatus,status)
    const overview=await admin('adminOverview')
    const driver=overview.drivers.find(d=>d.id===fleetDriverId(a.owner))
    assert.equal(driver.dueCents,balanceCents)
    if(limitCents!==null)assert.equal(driver.duesPaused,paused)
    return inbox
  }
  return {admin,drive,set,book,pay,review,check,staffKey,a,b,receipt,
    archivePath:()=>JSON.parse(files.get(root).body).archives[0]?.path,
    advance:()=>{time++},intercept:(fn,anyPage=false)=>{beforeWrite=fn;onAnyPage=anyPage},
    collect:()=>drive('collect',{id:receipt.id,method:'cash'})}
}

test('only the owner can change the optional fleet limit, with validated integer paisa and revision checks',async()=>{
  const f=await fixture()
  const policy=async()=>(await f.admin('adminOverview')).duesPolicy
  assert.equal(await policy(),undefined)
  await f.check(6000,false,null)
  await f.admin('saveDuesLimit',{key:f.staffKey,limitCents:1000,revision:0},401)
  await f.drive('saveDuesLimit',{limitCents:1000,revision:0},[401,403])
  for(const invalid of [-1,0,1.1,'1000',1000000001,undefined])await f.set(invalid,0,400)
  assert.equal((await f.set(6000)).ok,true)
  await f.set(1,0,409)
  assert.deepEqual(await policy(),{limitCents:6000,revision:1})
  await f.check(6000,false,6000)
  await f.set(5999,1)
  await f.check(6000,true,5999)
  await f.set(null,2)
  assert.deepEqual(await policy(),{limitCents:null,revision:3})
  await f.check(6000,false,null)
})

test('the full archived company balance pauses new rides until confirmed settlement even after a partial payment',async()=>{
  const f=await fixture({archived:true})
  const {id}=await f.book()
  assert.equal((await f.drive('list',{sessionAvailability:true})).rides[0].id,id)
  await f.set(5000)
  const paused=await f.check(6000,true)
  assert.deepEqual(paused.rides,[])
  assert.equal((await f.drive('list',{countOnly:true})).offerCount,0)
  assert.equal((await f.drive('list',{},200,f.b)).rides[0].id,id)
  const [open]=(await f.admin('adminLiveRides')).rides
  const driverId=fleetDriverId(f.a.owner)
  assert.ok(!open.eligible.includes(driverId))
  for(const mode of ['direct','offer'])await f.admin('adminAssignDriver',{mode,id,driverId,
    expectedPlate:f.a.profile.plate,expectedVersion:open.version},denied)
  await f.drive('accept',{id},denied)
  const rejected=await f.pay(6000)
  await f.check(6000,true)
  await f.review(rejected,'rejected')
  await f.check(6000,true)
  await f.review(await f.pay(2000))
  await f.check(4000,true)
  await f.set(9000,1)
  await f.check(4000,true,9000)
  f.advance()
  const remainder=await f.pay(4000)
  await f.check(4000,true,9000)
  await f.review(remainder)
  assert.equal((await f.check(0,false,9000)).rides[0].id,id)
  await f.drive('accept',{id})
})

for(const archived of [false,true])test('a new cash collection on '+(archived?'an archived':'a recent')+' receipt activates the pause exactly once',async()=>{
  const f=await fixture({archived,paid:false})
  await f.set(5000)
  await f.check(0,false)
  const before=f.archivePath()
  await f.collect()
  if(archived)assert.notEqual(f.archivePath(),before)
  await f.collect()
  await f.check(6000,true)
  await f.review(await f.pay(3000))
  await f.check(3000,true)
  await f.review(await f.pay(3000))
  await f.check(0,false)
})

test('a limit change does not interrupt an accepted trip, and collecting its fare updates the full amount to settle',async()=>{
  const f=await fixture()
  const {id,rider}=await f.book()
  await f.drive('accept',{id})
  await f.set(5000)
  assert.equal((await f.check(6000,true)).ride.id,id)
  await f.drive('arrive',{id})
  await f.drive('start',{id})
  const {otp}=await rider('endOtp',{id})
  await f.drive('finish',{id,otp})
  await f.drive('collect',{id,method:'cash'})
  const {balanceCents}=await f.drive('driverFunds')
  assert.ok(balanceCents>6000)
  await f.check(balanceCents,true)
  await f.review(await f.pay(balanceCents))
  await f.check(0,false)
})

test('approved reward offsets release the pause, while a reserved withdrawal leaves the whole debt due',async()=>{
  const f=await fixture({archived:true})
  await f.set(5000)
  const {rewardWallet}=await f.drive('requestRewardWithdrawal',{requestId:hex(),amountCents:6000,
    method:'easypaisa',accountTitle:'Test Driver',accountNumber:'03001234567'})
  await f.check(6000,true)
  const {id,amountCents,status}=rewardWallet.withdrawals[0]
  await f.admin('reviewRewardWithdrawal',{id,amountCents,expectedStatus:status,expectedOffsetCents:6000,decision:'approved'})
  await f.check(0,false)
  assert.equal((await f.drive('driverFunds')).rewardWallet.balanceCents,0)
})

test('a competing limit save invalidates an in-flight acceptance on the storage retry',async()=>{
  const f=await fixture()
  const {id}=await f.book()
  f.intercept(()=>f.set(5000))
  await f.drive('accept',{id},denied)
  assert.equal((await f.admin('adminLiveRides')).rides[0].status,'searching')
  await f.check(6000,true)
})

test('an approved archived cash top-up pauses only the driver who collected the deposit',async()=>{
  for(const collector of ['company','driver']) {
    const fields={collector,amountCents:10000}
    const f=await fixture({archived:true,cashTopUp:{...fields,status:'pending',createdAt:start-1}})
    await f.set(6000)
    await f.check(6000,false,6000)
    await f.admin('reviewCashTopUp',{id:f.receipt.id,decision:'confirmed',...fields})
    await f.check(collector==='driver'?16000:6000,collector==='driver',6000)
  }
})

test('crossing the limit withdraws a private offer, releases the request and prevents stale acceptance',async()=>{
  const f=await fixture()
  const {id}=await f.book()
  await f.drive('list',{sessionAvailability:true})
  const [open]=(await f.admin('adminLiveRides')).rides
  await f.admin('adminAssignDriver',{id,mode:'offer',expectedPlate:f.a.profile.plate,
    expectedVersion:open.version,driverId:fleetDriverId(f.a.owner)})
  const [offer]=(await f.drive('list')).rides
  assert.ok(offer.manualOfferId)
  await f.set(5000)
  await f.drive('accept',{id,manualOfferId:offer.manualOfferId,offerRound:0,matchRound:0},denied)
  assert.equal((await f.drive('list',{},200,f.b)).rides[0].id,id)
  assert.equal((await f.admin('adminLiveRides')).rides[0].manualOffer,undefined)
})

test('an in-progress trip survives a hold but a next-ride reservation goes back to other drivers',async()=>{
  const f=await fixture()
  const {id:currentId}=await f.book()
  for(const action of ['accept','arrive','start'])await f.drive(action,{id:currentId})
  const {id}=await f.book()
  const options={previousId:currentId,includeNext:true}
  await f.drive('list',options)
  const accept={id,currentId,matchRound:0,offerRound:0,expectedPlate:f.a.profile.plate}
  await f.drive('acceptNext',accept)
  assert.equal((await f.drive('list',options)).queuedRide.id,id)
  await f.set(5000)
  const paused=await f.drive('list',options)
  assert.equal(paused.ride.id,currentId)
  assert.equal(paused.queuedRide,undefined)
  assert.deepEqual(paused.rides,[])
  await f.drive('acceptNext',accept,denied)
  assert.equal((await f.drive('list',{},200,f.b)).rides[0].id,id)
  await f.review(await f.pay(6000))
  const restored=await f.drive('list',options)
  assert.equal(restored.ride.id,currentId)
  assert.equal(restored.queuedRide,undefined)
  assert.equal(restored.rides[0].id,id)
  await f.drive('acceptNext',{...accept,offerRound:restored.rides[0].offerRound??0,
    matchRound:restored.rides[0].matchRound??0})
  assert.equal((await f.drive('list',options)).queuedRide.id,id)
})

test('a stale rider counteroffer cannot assign a driver after admin enables the limit',async()=>{
  const f=await fixture()
  const {id,rider}=await f.book({bidPercent:90})
  const [request]=(await f.drive('list',{sessionAvailability:true})).rides
  const bid={id,matchRound:0,offerRound:0,expectedPlate:f.a.profile.plate,bidPercent:105,
    expectedNetCents:counterEarnings(request,105).netCents}
  await f.drive('counterFare',bid)
  const [counter]=(await rider('status')).ride.counterOffers
  await f.set(5000)
  await rider('takeCounter',{id,matchRound:0,counterId:counter.id,expectedTotalCents:counter.totalCents},denied)
  await f.drive('counterFare',bid,denied)
  assert.equal((await rider('status')).ride.status,'searching')
})

test('an archived collection losing the root write retries against the new limit without publishing a stale pause',async()=>{
  const f=await fixture({archived:true,paid:false})
  await f.set(5000)
  const original=f.archivePath()
  let raced=false
  f.intercept(async()=>{
    raced=true
    assert.equal(f.archivePath(),original)
    await f.check(0,false)
    await f.set(6000,1)
  })
  await f.collect()
  assert.ok(raced)
  assert.notEqual(f.archivePath(),original)
  await f.check(6000,false,6000)
  await f.set(5999,2)
  await f.check(6000,true,5999)
})

test('first activation between an archived cash collection read and its write cannot miss the debt',async()=>{
  const f=await fixture({archived:true,paid:false})
  await f.check(0,false,null)
  let raced=false
  f.intercept(async()=>{
    raced=true
    await f.set(5000)
    assert.equal((await f.drive('driverFunds')).balanceCents,0)
  },true)
  await f.collect()
  assert.ok(raced)
  await f.check(6000,true)
})
