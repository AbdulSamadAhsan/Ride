import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {before,test} from 'node:test'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {calculateFare} from '../shared/fare.mjs'

const secret=(bytes=32)=>randomBytes(bytes).toString('hex')
const start=Date.UTC(2026,11,18,12)
const admin={email:'admin@example.test',password:secret()}
const note='Courtesy credit approved by support'
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:null,riders:1,vehicle:0,
}
const fare=calculateFare(plan).totalCents
const riderAuth=({token,key})=>({riderId:token,riderKey:key})
const balance=(walletBalanceCents=0,walletReservedCents=0)=>({walletBalanceCents,walletReservedCents})

// Snapshot synthetic registrations once. Each test restores an independent
// account store, session set and versioned ledger. The gateway stays in-process.
let adminPassword,seed
async function fixture() {
  const storage=memoryAccounts()
  if (seed) await storage.write(seed.accounts,0)
  let state={rides:[],version:0,archives:[]},time=start,dispatch
  function restart() {
    const now=()=>time
    dispatch=makeDispatch({
      accounts:makeAccounts({storage,adminEmail:admin.email,adminPassword,now}),now,
      read:async()=>structuredClone(state),
      write:async(rides,version,snapshot)=>{
        if (version!==state.version) return false
        state=structuredClone({...snapshot,rides,version:version+1})
        return true
      },
    })
  }
  restart()
  const gateway=adminGateway((url,init)=>dispatch(new Request(url,init)))
  async function send(body,expected=200,post=dispatch) {
    const res=await post(new Request('https://roam.invalid/api',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }))
    assert.match(res.headers.get('cache-control'),/no-store/)
    const raw=await res.text()
    assert.doesNotMatch(raw,/"(?:owner|historyOwner|profile|driverHash|passwordHash|cookieHash)"\s*:/)
    if (seed) {
      for (const s of [seed.key,seed.r.key,seed.r.token,seed.d.key,seed.d.token,
        ...seed.accounts.riders.flatMap(r=>[r.owner,r.profile])]) {
        assert.ok(!raw.includes(s),body.action+' exposed credentials or internal owner IDs')
      }
      if (!['adminCreditWallet','adminOverview'].includes(body.action) || !res.ok) {
        assert.ok(!raw.includes(note),body.action+' exposed the internal credit note')
      }
    }
    const data=JSON.parse(raw)
    if (expected==='race') return res.status
    if (expected==='denied') assert.ok(res.status>=400 && res.status<500,body.action+' returned '+res.status)
    else assert.equal(res.status,expected,body.action+' '+(data.error??''))
    return data
  }
  if (!seed) {
    const {key}=await send({action:'loginAdmin',...admin},200,gateway)
    const register=email=>send({action:'registerRider',email,password:secret(),name:'Ali'})
    const r=await register('ali@example.test'),other=await register('ali2@example.test')
    const d=await send({action:'registerDriver',cnic:'12345-1234567-1',email:r.email,password:secret(),
      driver:{name:'Ali',car:'Silver Alto',plate:'TEST-311',vehicle:0}})
    const {accounts}=await send({action:'adminAccounts',key},200,gateway)
    const account=(role,email)=>accounts.find(a=>a.role===role&&a.email===email).id
    seed={key,r,d,other,accountId:account('rider',r.email),otherId:account('rider',other.email),
      driverId:account('driver',d.email),accounts:(await storage.read(false)).data}
  }
  const {key,r,d,other,accountId,otherId,driverId}=seed
  const office=(body,expected)=>send({key,...body},expected,gateway)
  const inspect=(id=accountId)=>office({action:'adminWallet',accountId:id})
  const credit=(amountCents,expectedBalanceCents=0)=>({
    action:'adminCreditWallet',accountId,id:secret(16),amountCents,expectedBalanceCents,
  })
  const wallet=(user=r)=>send({action:'wallet',token:user.token,...riderAuth(user)})
  const activity=(user=r)=>send({action:'riderHistory',token:user.token,...riderAuth(user),walletOnly:true})
  const entries=async()=>(await office({action:'adminOverview'})).topUps??[]
  return {r,d,other,key,accountId,otherId,driverId,send,office,inspect,credit,wallet,activity,entries,
    restart,advance:ms=>{time+=ms},writes:()=>state.version}
}

before(async()=>{
  adminPassword=await passwordRecord(admin.password)
  await fixture()
})

test('only a signed-in admin can inspect or credit a registered rider wallet',async()=>{
  const f=await fixture()
  const inspect={action:'adminWallet',accountId:f.accountId}
  const credit=f.credit(100)
  for (const action of [inspect,credit]) {
    for (const key of [undefined,secret(),f.r.key,f.d.key]) {
      await f.send({...action,key,token:f.r.token,...riderAuth(f.r)},'denied')
      await f.office({...action,key},'denied')
    }
    // A driver with the same email and a rider's session ID are not wallet targets.
    for (const accountId of [undefined,f.r.token,f.driverId,secret(8),[f.accountId]]) {
      await f.office({...action,accountId},'denied')
      await f.send({...action,accountId,key:f.key},'denied')
    }
  }
  assert.deepEqual(await f.inspect(),{accountId:f.accountId,...balance()})
  assert.equal(f.writes(),0)
  await f.office({action:'setSuspension',role:'rider',accountId:f.accountId,suspended:true,reason:'Review required'})
  // Suspensions reserve and release the rider in dispatch. Only these
  // two writes are expected. Denied credit requests must stay read-only.
  assert.equal(f.writes(),2)
  await f.office(credit,'denied')
  await f.send({...credit,key:f.key,suspended:false},'denied')
  await f.office({action:'setSuspension',role:'rider',accountId:f.accountId,suspended:false})
  assert.deepEqual(await f.wallet(),balance())
  assert.deepEqual(await f.entries(),[])
  await f.office({action:'logoutAdmin'})
  await f.office(inspect,'denied')
  await f.office(credit,'denied')
  assert.equal(f.writes(),2)
})

test('credit validation rejects malformed input and requires an unchanged available balance',async()=>{
  const f=await fixture()
  const request=f.credit(1)
  for (const invalid of [
    ...[undefined,0,-1,0.5,100_000_000,'100',null].map(amountCents=>({amountCents})),
    ...[undefined,null,-1,0.5,'0'].map(expectedBalanceCents=>({expectedBalanceCents})),
    ...[undefined,secret(),secret(15),'g'.repeat(32),[request.id]].map(id=>({id})),
    ...['x'.repeat(161),'line\nbreak','a\tb',['note']].map(note=>({note})),
  ]) {
    await f.office({...request,...invalid},'denied')
    await f.send({...request,key:f.key,...invalid},'denied')
  }
  await f.office({...request,expectedBalanceCents:100},409)
  assert.equal(f.writes(),0)
  assert.deepEqual(await f.entries(),[])
  await f.office(request)
  await f.office({...f.credit(99_999_999),accountId:f.otherId,note:'x'.repeat(160)})
  assert.deepEqual(await f.wallet(),balance(1))
  assert.deepEqual(await f.wallet(f.other),balance(99_999_999))
})

test('one credit is visible in admin and rider activity, with the note private and account isolated',async()=>{
  const f=await fixture()
  const request={...f.credit(12_345),note:'  '+note+'  '}
  const result=await f.office(request)
  assert.equal(result.ok,true)
  assert.equal(result.accountId,f.accountId)
  assert.equal(result.walletBalanceCents,12_345)
  assert.equal(result.walletReservedCents,0)
  const {credit}=result
  assert.equal(credit.id,request.id)
  assert.equal(credit.method,'admin')
  assert.equal(credit.status,'confirmed')
  assert.equal(credit.riderId,f.accountId)
  assert.equal(credit.amountCents,12_345)
  assert.equal(credit.createdAt,start)
  assert.equal(credit.reviewedAt,start)
  assert.equal(credit.note,note)
  assert.ok(credit.reference)
  assert.deepEqual(await f.entries(),[credit])
  assert.deepEqual(await f.inspect(),{accountId:f.accountId,...balance(12_345)})
  const history=await f.activity()
  assert.equal(history.walletBalanceCents,12_345)
  assert.deepEqual(history.rides,[])
  assert.equal(history.topUps.length,1)
  const [entry]=history.topUps
  for (const field of ['method','status','amountCents','reference','createdAt']) assert.equal(entry[field],credit[field])
  assert.equal(entry.note,undefined)
  assert.equal(entry.riderId,undefined)
  assert.deepEqual(await f.wallet(f.other),balance())
  assert.deepEqual((await f.activity(f.other)).topUps??[],[])
  await f.office({action:'reviewTopUp',id:credit.id,decision:'rejected'},'denied')
  assert.deepEqual(await f.wallet(),balance(12_345))
  assert.equal(f.writes(),1)
})

test('simultaneous retries credit once and conflicting requests cannot reuse a receipt or stale preview',async()=>{
  const f=await fixture()
  const request={...f.credit(4_567),note}
  const [a,b]=await Promise.all([f.office(request),f.office(request)])
  assert.deepEqual(a.credit,b.credit)
  assert.equal(f.writes(),1)
  for (const altered of [{amountCents:4_568},{accountId:f.otherId},{note:'Different reason'},{expectedBalanceCents:4_567}]) {
    await f.office({...request,...altered},409)
  }
  assert.deepEqual(await f.wallet(f.other),balance())
  const competing=[f.credit(100,4_567),f.credit(200,4_567)]
  const statuses=await Promise.all(competing.map(c=>f.office(c,'race')))
  const winner=competing[statuses.indexOf(200)]
  assert.deepEqual(statuses.sort(),[200,409])
  assert.equal(f.writes(),2)
  assert.equal((await f.entries()).length,2)
  assert.deepEqual(await f.wallet(),balance(4_567+winner.amountCents))
})

test('admin credit preserves an existing fare hold and retrying after payment cannot restore spent money',async()=>{
  const f=await fixture()
  const funded=f.credit(fare+30)
  await f.office(funded)
  const token=secret()
  const {ride}=await f.send({action:'create',token,...riderAuth(f.r),historyToken:f.r.token,
    plan,useWallet:true,expectedWalletCents:fare})
  assert.equal(ride.walletReservedCents,fare)
  assert.deepEqual(await f.inspect(),{accountId:f.accountId,...balance(30,fare)})
  await f.office(f.credit(250,fare+30),409)
  const next=await f.office(f.credit(250,30))
  assert.equal(next.walletReservedCents,fare)
  assert.deepEqual(await f.wallet(),balance(280,fare))
  const drive=(action,extra)=>f.send({action,key:f.d.key,token:f.d.token,id:ride.id,...extra})
  for(const action of ['accept','arrive','start']) await drive(action)
  const {otp}=await f.send({action:'endOtp',token,id:ride.id,...riderAuth(f.r)})
  const {ride:paid}=await drive('finish',{otp})
  assert.equal(paid.fare.method,'wallet')
  assert.equal(paid.fare.walletPaidCents,fare)
  const writes=f.writes()
  f.advance(120_000)
  f.restart()
  assert.equal((await f.office(funded)).credit.id,funded.id)
  assert.equal(f.writes(),writes)
  assert.deepEqual(await f.wallet(),balance(280))
  assert.deepEqual(await f.inspect(),{accountId:f.accountId,...balance(280)})
  assert.equal((await f.activity()).topUps.length,2)
})

test('a direct credit stays independent of a pending rider transfer and its later verification',async()=>{
  const f=await fixture()
  const bank={title:'Test Fleet',bank:'Test Bank',number:'123456789'}
  await f.office({action:'saveTopUpAccounts',accounts:{revision:0,bank}})
  const transfer={action:'requestTopUp',...riderAuth(f.r),token:f.r.token,
    method:'bank',revision:1,amountCents:9_000,reference:'Bank-112'}
  await f.send({...transfer,method:'admin',status:'confirmed'},'denied')
  await f.send(transfer)
  const [pending]=await f.entries()
  assert.equal(pending.status,'pending')
  await f.office({...f.credit(100),id:pending.id},'denied')
  const {credit}=await f.office(f.credit(100))
  assert.deepEqual(await f.wallet(),balance(100))
  assert.deepEqual((await f.entries()).find(e=>e.id===pending.id),pending)
  await f.office({action:'reviewTopUp',id:credit.id,decision:'confirmed'},'denied')
  await f.office({action:'reviewTopUp',id:pending.id,decision:'confirmed'})
  assert.deepEqual(await f.wallet(),balance(9_100))
  assert.equal((await f.entries()).length,2)
})
