import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminGateway} from '../admin/api/admin.mjs'
import {bankReferenceUsed,cashReferenceUsed} from '../shared/top-ups.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {withdrawalCents,withdrawalInput} from '../shared/change-recipient.mjs'

const hex=(size=32)=>randomBytes(size).toString('hex')
const monday=Date.parse('2026-12-14T00:00:00+05:00')
const day=86400000,week=7*day
const request=body=>new Request('https://test.example/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
const plan={revision:0,enabled:true,target:2,minRating:4.5,amountCents:50_000}
const daily={vehicle:0,period:'day',periodStart:monday,amountCents:12500}

function setup() {
  const key=hex(),adminKey=hex(),staffKey=hex()
  const a=hex(),b=hex(),driverHash=hex(),otherHash=hex()
  const driver={name:'Test Driver',plate:'ABC-000',vehicle:0}
  let now=monday+3600000,version=0
  const hot=[],archive=[]
  const state={}
  let office={payments:[],cases:[]}
  const receipt=(at,rating,fields={},target=hot)=>{
    const ride={id:hex(12),driver,driverHash,status:'completed',createdAt:at-900000,expiresAt:at-1,rating,
      riderName:'Private rider',owner:hex(),historyOwner:hex(),plan:{pickup:{name:'Park'},dropoff:{name:'Clifton'}},
      fare:{totalCents:12500,subtotalCents:10000,paidAt:at,method:'cash'},earnings:{netCents:6500},...fields}
    target.push(ride)
    return ride
  }
  const post=makeDispatch({
    now:()=>now,
    accounts:{async authorize(role,body) {
      if(role==='admin' && body.key===adminKey)return {}
      if(role==='admin' && body.key===staffKey)return {staffRole:'finance'}
      if(role==='driver' && body.key===key && [a,b].includes(body.token))return {
        owner:body.token===a?driverHash:otherHash,driver:{...driver,busOnly:!!state.busOnly},suspended:state.suspended}
      return Response.json({error:'Denied.'},{status:401,headers:{'Cache-Control':'no-store'}})
    }},
    async read(writing,{action}) {
      const history=['driverHistory','adminOverview'].includes(action)
      assert.ok(!writing || !history)
      return structuredClone({writing,version,office,catalog:state.catalog,rides:history?[...hot,...archive]:hot,archives:[{ids:archive.map(r=>r.id)}]})
    },
    async write(rides,expected,snapshot) {
      assert.equal(snapshot.writing,true)
      if(expected!==version)return false
      assert.deepEqual(rides,hot)
      office=structuredClone(snapshot.office)
      version++
      return true
    },
  })
  const gateway=adminGateway((url,options)=>post(new Request(url,options)))
  async function send(response) {
    const res=await response
    const data=await res.json()
    if(res.ok)assert.match(res.headers.get('Cache-Control'),/no-store/)
    assert.doesNotMatch(JSON.stringify(data),/Private rider|"(?:owner|historyOwner|driverHash|key|token|riderName|sessionHash|office|fare|earnings)":/)
    return {status:res.status,data}
  }
  const admin=(action='adminRewards',body={})=>send(gateway(request({action,key:adminKey,...body})))
  const dispatch=(action='driverRewards',body={})=>send(post(request({action,key,token:a,...body})))
  return {a,b,key,adminKey,staffKey,otherHash,admin,dispatch,receipt,archive,state,office:()=>office,
    time:t=>now=t,now:()=>now,save:fields=>admin('saveWeeklyChallenge',{...plan,...fields}),
    claim:(weekStart=monday)=>dispatch('claimWeeklyReward',{weekStart,amountCents:9999999}),
    saveCategory:fields=>admin('saveCategoryChallenge',{...daily,revision:0,catalogRevision:0,enabled:true,target:1,...fields}),
    claimCategory:fields=>dispatch('claimCategoryReward',{...daily,...fields}),
    paid:(vehicle,at=now,fields={},list)=>receipt(at,5,{plan:{vehicle},...fields},list),
    submit:(ride,fields={})=>dispatch('submitDriverExpense',{rideId:ride.id,amountCents:28000,kind:'toll',reference:'T-784',...fields}),
    review:({id,amountCents},fields={})=>admin('reviewDriverExpense',{id,amountCents,decision:'approved',...fields}),
    reviewReward:({id,amountCents},fields={})=>admin('reviewDriverReward',{id,amountCents,decision:'approved',...fields}),
    pay:({id,amountCents},reference='OUT-007',fields={})=>admin('payDriverReward',{id,amountCents,reference,...fields})}
}

async function checkWallet(f,balanceCents,pendingCents=0,paidCents=0,token=f.a) {
  const funds=await f.dispatch('driverFunds',{token})
  const rewards=await f.dispatch('driverRewards',{token})
  assert.equal(funds.status,200)
  assert.equal(rewards.status,200)
  const wallet=funds.data.rewardWallet
  assert.deepEqual(wallet,rewards.data.rewardWallet)
  assert.equal(wallet.balanceCents,balanceCents)
  assert.equal(wallet.pendingCents,pendingCents)
  assert.equal(wallet.paidCents,paidCents)
  assert.ok(wallet.items.every(item=>['weekly','category'].includes(item.kind)))
  return wallet.items
}

test('weekly challenges start off, require owner authorization and reject stale and invalid rules',async()=>{
  const f=setup()
  const {data}=await f.dispatch()
  assert.equal(data.current.enabled,false)
  assert.deepEqual(data.challenges,[])
  assert.equal((await f.claim()).status,409)
  assert.equal((await f.dispatch('adminRewards')).status,401)
  assert.equal((await f.admin('adminRewards',{key:f.staffKey})).status,403)
  assert.equal((await f.admin('claimWeeklyReward')).status,400)
  assert.equal((await f.dispatch('driverRewards',{key:f.adminKey})).status,401)
  for (const change of [{enabled:1},{target:0},{target:1.5},{target:1001},{amountCents:0},{amountCents:10_000_001},
    {minRating:0.5},{minRating:4.89},{minRating:5.1},{minRating:'4'}])assert.equal((await f.save(change)).status,400)
  const result=await Promise.all([f.save(),f.save()])
  assert.deepEqual(result.map(r=>r.status).sort(),[200,409])
  const {current,revision,next}=result.find(r=>r.status===200).data
  assert.equal(current.startsAt,f.now())
  assert.equal(current.weekStart,monday)
  assert.equal(current.weekEnd,monday+week)
  assert.equal(next.startsAt,monday+week)
  assert.equal(revision,1)
  assert.equal(f.office().audit.length,1)
  assert.equal((await f.save({key:f.staffKey,revision})).status,403)
  f.state.busOnly=true
  assert.equal((await f.dispatch()).status,403)
})

test('paid rides, ownership, archived ratings and exact PKT periods govern a single fixed reward',async()=>{
  const f=setup()
  const at=f.now()
  f.receipt(at-1,5)
  assert.equal((await f.save()).status,200)
  f.receipt(at,5,{driverHash:f.otherHash})
  f.receipt(at,5,{status:'cancelled'})
  f.receipt(at,5,{fare:{}})
  const first=f.receipt(at,undefined,{},f.archive)
  const second=f.receipt(at+1,undefined)
  assert.equal((await f.dispatch()).data.challenges[0].count,1)
  f.time(at+1)
  const [unrated]=(await f.dispatch()).data.challenges
  assert.equal(unrated.count,2)
  assert.equal(unrated.avgRating,null)
  assert.equal(unrated.eligible,false)
  first.rating=3
  second.rating=5
  assert.equal((await f.claim()).status,409)
  first.rating=4
  assert.equal((await f.claim(monday-week)).status,409)
  const both=await Promise.all([f.claim(),f.claim()])
  assert.deepEqual(both.map(res=>res.status).sort(),[200,409])
  const {items:[award],challenges:[progress]}=both.find(res=>res.status===200).data
  assert.equal(progress.claimed,true)
  assert.equal(progress.eligible,false)
  assert.equal(award.amountCents,plan.amountCents)
  assert.equal(award.kind,'weekly')
  assert.equal(award.status,'pending')
  assert.equal(award.avgRating,4.5)
  assert.equal(award.count,2)
  first.rating=1
  assert.equal((await f.dispatch()).data.items[0].avgRating,4.5)
  assert.equal((await f.review(award)).status,409)
  assert.equal((await f.pay(award)).status,409)
  assert.equal((await f.reviewReward(award)).status,200)
  await checkWallet(f,plan.amountCents)
  assert.equal((await f.pay(award)).status,200)
  await checkWallet(f,0,0,plan.amountCents)
  assert.equal((await f.claim()).status,409)
  assert.deepEqual((await f.dispatch('driverRewards',{token:f.b})).data.items,[])
})

test('weekly edits apply next Monday PKT, earlier unclaimed awards remain available, disabled terms stop new awards',async()=>{
  const f=setup()
  await f.save({target:1,minRating:0})
  const at=monday+week
  f.time(at-1)
  f.receipt(at-1)
  const {current,next}= (await f.save({revision:1,target:1,minRating:0,amountCents:40000})).data
  assert.equal(current.amountCents,50000)
  assert.equal(next.amountCents,40000)
  f.time(at)
  f.receipt(at)
  const {challenges}=(await f.dispatch()).data
  assert.deepEqual(challenges.map(c=>[c.weekStart,c.amountCents,c.count]),[[at,40000,1],[monday,50000,1]])
  assert.equal((await f.save({revision:2,weekStart:monday,enabled:false})).status,409)
  assert.equal((await f.save({revision:2,weekStart:at,enabled:false})).status,200)
  f.time(at+week)
  f.receipt(at+week,5)
  assert.equal((await f.claim(at+week)).status,409)
  assert.equal((await f.claim(monday)).data.items[0].amountCents,50000)
  assert.equal((await f.claim(at)).data.items[0].amountCents,40000)
  assert.equal((await f.dispatch()).data.challenges.length,0)
})

test('toll and parking require own completed rides, receipt references and an owner approval before settlement',async()=>{
  const f=setup()
  const archived=f.receipt(f.now(),4,{},f.archive)
  const other=f.receipt(f.now(),4,{driverHash:f.otherHash})
  const active=f.receipt(f.now(),4,{status:'riding'})
  assert.deepEqual((await f.dispatch()).data.rides.map(r=>r.id),[archived.id])
  assert.equal((await f.submit(other)).status,404)
  assert.equal((await f.submit(active)).status,404)
  f.state.suspended=true
  assert.equal((await f.submit(archived)).status,403)
  f.state.suspended=false
  for(const fields of [{kind:'weekly'},{kind:'tax'},{amountCents:1.1},{amountCents:-1},{amountCents:'300'},
    {reference:'ABC 02'},{reference:'03001234567'},{reference:'PK36SCBL0000001123456702'},{reference:'-/-'},{note:'x'.repeat(241)}])
    assert.equal((await f.submit(archived,fields)).status,400)
  const funds=(await f.dispatch('driverFunds')).data
  const results=await Promise.all([f.submit(archived,{status:'paid'}),f.submit(archived)])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  const [claim]=(await f.admin()).data.items
  assert.equal(claim.status,'pending')
  assert.equal((await f.reviewReward(claim)).status,409)
  assert.equal((await f.submit(archived,{kind:'parking',reference:'t7/84'})).status,409)
  assert.equal((await f.pay(claim)).status,409)
  assert.equal((await f.review(claim,{amountCents:1})).status,409)
  assert.equal((await f.review(claim,{decision:'rejected',note:'No'})).status,400)
  assert.equal((await f.review(claim,{decision:'rejected',note:'Please check the amount.'})).status,200)
  assert.equal((await f.review(claim)).status,409)
  const corrected=(await f.submit(archived,{amountCents:15000})).data.items[0]
  const parking=(await f.submit(archived,{kind:'parking',reference:'P-123'})).data.items[0]
  assert.equal((await f.review(corrected,{key:f.staffKey})).status,403)
  assert.equal((await f.review(corrected)).status,200)
  assert.equal((await f.review(parking)).status,200)
  assert.deepEqual(await checkWallet(f,0),[])
  assert.equal((await f.pay(corrected,'03001234567')).status,400)
  assert.equal((await f.pay(corrected,'OUT-321',{amountCents:15100})).status,409)
  const paid=await Promise.all([f.pay(corrected),f.pay(corrected)])
  assert.deepEqual(paid.map(r=>r.status).sort(),[200,409])
  assert.equal((await f.pay(parking,'out_007')).status,409)
  assert.equal((await f.pay(parking,'PARK-PAY')).status,200)
  const items=(await f.dispatch()).data.items
  assert.deepEqual(items.map(i=>i.status),['paid','paid','rejected'])
  assert.equal(items[1].paymentReference,'OUT-007')
  assert.equal(items[1].paidAt,f.now())
  assert.equal(items[2].reviewNote,'Please check the amount.')
  assert.deepEqual((await f.dispatch('driverFunds')).data,funds)
  assert.deepEqual((await f.dispatch('driverRewards',{token:f.b})).data.items,[])
  assert.ok(bankReferenceUsed(f.office(),'park.pay'))
  assert.ok(cashReferenceUsed(f.office(),'out/007'))
})

test('company payment references cannot also settle other payroll, transfer or cash records',async()=>{
  const f=setup()
  f.office().busPayroll=[{payments:[{reference:'BUS/PAY'}]}]
  f.office().topUps=[{method:'bank',status:'confirmed',reference:'BANK.0101'}]
  f.office().payments=[{method:'cash',status:'confirmed',reference:'CASH001'}]
  const ride=f.receipt(f.now(),5)
  const item=(await f.submit(ride)).data.items[0]
  await f.review(item)
  for (const ref of ['bus-pay','BANK_01/01','cash-001'])assert.equal((await f.pay(item,ref)).status,409)
  assert.equal((await f.pay(item)).status,200)
})

test('only the owner can start category targets, with validated settings and current revisions',async()=>{
  const f=setup()
  const {categoryTargets,categoryRevision,catalogRevision}= (await f.admin()).data
  assert.equal(categoryRevision,0)
  assert.equal(catalogRevision,0)
  assert.deepEqual(categoryTargets.map(c=>c.title),defaultCatalog.categories.map(c=>c.title))
  assert.ok(categoryTargets.every(c=>!c.day.enabled&&!c.week.enabled))
  assert.deepEqual((await f.dispatch()).data.categoryChallenges,[])
  assert.equal((await f.saveCategory({key:f.staffKey})).status,403)
  assert.equal((await f.dispatch('saveCategoryChallenge')).status,401)
  assert.equal((await f.admin('claimCategoryReward')).status,400)
  for (const fields of [{period:'month'},{vehicle:99},{vehicle:-1},{vehicle:'0'},{enabled:'yes'},
    {target:0},{target:1001},{target:1.5},{amountCents:0},{amountCents:10_000_001},{amountCents:1.2},{amountCents:'100'}])
    assert.equal((await f.saveCategory(fields)).status,400)
  for (const fields of [{periodStart:monday-day},{revision:1},{catalogRevision:1}])
    assert.equal((await f.saveCategory(fields)).status,409)
  const concurrent=await Promise.all([f.saveCategory(),f.saveCategory()])
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409])
  const saved=concurrent.find(r=>r.status===200).data
  assert.equal(saved.categoryRevision,1)
  assert.equal(saved.revision,0)
  const row=saved.categoryTargets.find(c=>c.vehicle===0)
  assert.equal(row.day.startsAt,f.now())
  assert.equal(row.day.periodEnd,monday+day)
  assert.equal(row.week.enabled,false)
  assert.deepEqual(f.office().audit.map(r=>r.action),['saveCategoryChallenge'])
})

test('category eligibility follows the paid booking, including archives, and excludes pre-activation and other drivers',async()=>{
  const f=setup(),at=f.now()
  f.paid(0,at-1)
  await f.saveCategory({target:2})
  f.paid(0,at,{},f.archive)
  f.paid(1)
  f.paid(0,at,{fare:{}})
  f.paid(0,at,{status:'cancelled'})
  f.paid(0,at,{driverHash:f.otherHash})
  f.paid(0,at+1)
  const [progress]=(await f.dispatch()).data.categoryChallenges
  assert.equal(progress.count,1)
  assert.equal(progress.eligible,false)
  assert.equal((await f.claimCategory()).status,409)
  f.time(at+1)
  assert.equal((await f.claimCategory({token:f.b})).status,409)
  assert.equal((await f.claimCategory({amountCents:1})).status,409)
  assert.equal((await f.claimCategory({vehicle:1})).status,409)
  f.state.suspended=true
  assert.equal((await f.claimCategory()).status,403)
  f.state.suspended=false
  f.state.busOnly=true
  assert.equal((await f.claimCategory()).status,403)
  f.state.busOnly=false
  const both=await Promise.all([f.claimCategory(),f.claimCategory()])
  assert.deepEqual(both.map(r=>r.status).sort(),[200,409])
  const {items:[award],categoryChallenges:[goal]}=both.find(r=>r.status===200).data
  assert.equal(goal.claimed,true)
  assert.equal(goal.eligible,false)
  assert.equal(award.kind,'category')
  assert.equal(award.status,'pending')
  assert.equal(award.categoryTitle,'Standard')
  assert.equal(award.periodEnd,monday+day)
  assert.equal(award.count,2)
  assert.equal(award.target,2)
  assert.equal(award.amountCents,daily.amountCents)
  await checkWallet(f,0,daily.amountCents)
  assert.deepEqual((await f.dispatch('driverRewards',{token:f.b})).data.items,[])
})

test('daily and weekly bonuses stack across categories and with the separate fleet challenge',async()=>{
  const f=setup()
  await f.saveCategory()
  await f.saveCategory({revision:1,period:'week',amountCents:80000})
  await f.saveCategory({revision:2,vehicle:4,amountCents:6000})
  await f.save({target:2})
  f.paid(0)
  f.paid(4)
  const {rewardWallet:empty,...funds}=(await f.dispatch('driverFunds')).data
  assert.equal(empty.balanceCents,0)
  const awards=await Promise.all([f.claim(),f.claimCategory(),f.claimCategory({period:'week',amountCents:80000}),
    f.claimCategory({vehicle:4,amountCents:6000})])
  assert.ok(awards.every(r=>r.status===200))
  const {items}= (await f.admin()).data
  assert.equal(items.length,4)
  assert.equal(items.filter(i=>i.kind==='weekly').length,1)
  const total=plan.amountCents+daily.amountCents+80000+6000
  await checkWallet(f,0,total)
  const dailyAward=items.find(i=>i.vehicle===0&&i.period==='day')
  const bikeAward=items.find(i=>i.vehicle===4)
  assert.equal(bikeAward.categoryTitle,'Bike')
  assert.equal((await f.review(bikeAward)).status,409)
  assert.equal((await f.pay(bikeAward)).status,409)
  const reviews=await Promise.all(items.map(item=>f.reviewReward(item)))
  assert.ok(reviews.every(r=>r.status===200))
  await checkWallet(f,total)
  assert.equal((await f.pay(bikeAward)).status,200)
  assert.equal((await f.pay(dailyAward,'out_007')).status,409)
  await checkWallet(f,total-6000,0,6000)
  assert.equal((await f.pay(dailyAward,'DAY-123')).status,200)
  const {rewardWallet,...after}=(await f.dispatch('driverFunds')).data
  assert.equal(rewardWallet.balanceCents,plan.amountCents+80000)
  assert.deepEqual(after,funds)
  assert.equal((await f.claimCategory()).status,409)
  assert.equal((await f.claim()).status,409)
})

test('daily targets reset at midnight and weekly targets on Monday in Pakistan, with past rewards still claimable',async()=>{
  const f=setup()
  await f.saveCategory()
  await f.saveCategory({period:'week',target:2,revision:1})
  f.paid(0,monday+day-1)
  f.time(monday+day)
  assert.equal((await f.saveCategory({revision:2})).status,409)
  const progress=async()=> (await f.dispatch()).data.categoryChallenges
  const tuesday=await progress()
  assert.equal(tuesday.find(c=>c.period==='week').count,1)
  assert.equal(tuesday.find(c=>c.periodStart===monday+day).count,0)
  f.paid(0,monday+week-1,{},f.archive)
  f.time(monday+week)
  f.paid(0)
  const next=await progress()
  const current=next.filter(c=>c.periodStart===monday+week)
  assert.equal(current.length,2)
  assert.ok(current.every(c=>c.count===1&&c.startsAt===monday+week))
  assert.equal(current.find(c=>c.period==='week').eligible,false)
  assert.equal((await f.claimCategory()).status,200)
  assert.equal((await f.claimCategory({period:'week'})).status,200)
  assert.equal((await f.claimCategory({periodStart:monday+week-day})).status,200)
  assert.equal((await f.claimCategory({periodStart:monday+week})).status,200)
  assert.equal((await f.claimCategory({period:'week',periodStart:monday+week})).status,409)
})

test('edits restart only unearned progress for that goal and preserve earned, disabled and paid rewards',async()=>{
  const f=setup(),at=f.now()
  await f.saveCategory({target:2})
  await f.saveCategory({period:'week',target:2,revision:1})
  f.paid(0)
  f.paid(0,at,{driverHash:f.otherHash})
  f.paid(0,at,{driverHash:f.otherHash})
  f.time(at+1)
  await f.saveCategory({revision:2,amountCents:3500})
  const {categoryChallenges}= (await f.dispatch()).data
  assert.equal(categoryChallenges.find(c=>c.period==='day').count,0)
  assert.equal(categoryChallenges.find(c=>c.period==='week').count,1)
  f.paid(0)
  f.paid(0,at+1,{driverHash:f.otherHash})
  f.time(at+2)
  await f.saveCategory({revision:3,enabled:false})
  assert.equal((await f.claimCategory({token:f.b})).status,200)
  assert.equal((await f.claimCategory({token:f.b,amountCents:3500})).status,409)
  const {items:[award]}=(await f.claimCategory({amountCents:3500})).data
  assert.equal(award.amountCents,3500)
  assert.equal((await f.reviewReward(award)).status,200)
  await checkWallet(f,3500)
  await checkWallet(f,0,daily.amountCents,0,f.b)
  assert.equal((await f.pay(award)).status,200)
  f.time(at+3)
  await f.saveCategory({revision:4,amountCents:4000})
  f.paid(0)
  assert.equal((await f.claimCategory({amountCents:4000})).status,409)
  assert.equal((await f.claimCategory({period:'week'})).status,200)
  assert.equal((await f.admin()).data.items.find(i=>i.id===award.id).status,'paid')
})

test('payment order breaks timestamp ties and the first earned bonus survives a second qualification',async()=>{
  const f=setup()
  f.paid(0)
  await f.saveCategory({target:2})
  f.paid(0)
  assert.equal((await f.dispatch()).data.categoryChallenges[0].count,1)
  assert.equal((await f.saveCategory({revision:1,target:2})).status,409)
  f.paid(0)
  assert.equal((await f.saveCategory({revision:1,target:1,amountCents:30000})).status,200)
  f.paid(0)
  const {categoryChallenges:goals}= (await f.dispatch()).data
  assert.equal(goals.length,1)
  assert.equal(goals[0].count,2)
  assert.equal(goals[0].amountCents,daily.amountCents)
  assert.equal((await f.claimCategory({amountCents:30000})).status,409)
  assert.equal((await f.claimCategory()).status,200)
  assert.equal((await f.claimCategory({amountCents:30000})).status,409)
})

test('custom categories retain a separate target from their vehicle template and preserve receipt labels',async()=>{
  const f=setup()
  const custom={...defaultCatalog.categories[0],id:6,title:'City Mini'}
  f.state.catalog={revision:8,categories:[...defaultCatalog.categories,custom]}
  const fields={vehicle:6,catalogRevision:8}
  const {data}=await f.saveCategory(fields)
  assert.equal(data.categoryTargets.find(c=>c.vehicle===6).day.enabled,true)
  f.paid(0)
  assert.equal((await f.claimCategory({vehicle:6})).status,409)
  f.paid(6)
  const {data:{items:[award]}}=await f.claimCategory({vehicle:6})
  assert.equal(award.categoryTitle,'City Mini')
  custom.title='City Plus'
  f.state.catalog.revision++
  assert.equal((await f.saveCategory({...fields,revision:1,target:2})).status,409)
  assert.equal((await f.admin()).data.items[0].categoryTitle,'City Mini')
  f.time(monday+day)
  f.paid(6)
  const renamed=await f.claimCategory({vehicle:6,periodStart:monday+day})
  assert.equal(renamed.status,200)
  assert.equal(renamed.data.items[0].categoryTitle,'City Plus')
  assert.equal(renamed.data.items[1].categoryTitle,'City Mini')
})

test('owner approval credits a cash earning driver once, independently of commission and fare settlements',async()=>{
  const f=setup()
  await f.saveCategory()
  f.paid(0,f.now(),{earnings:{netCents:6500,feeCents:1500}})
  const {rewardWallet,...original}=(await f.dispatch('driverFunds')).data
  assert.equal(original.balanceCents,6000)
  assert.equal(rewardWallet.balanceCents,0)
  const {data:{items:[item]}}=await f.claimCategory({status:'approved',reviewedAt:f.now()})
  assert.equal(item.status,'pending')
  assert.equal(item.reviewedAt,undefined)
  assert.equal((await f.reviewReward(item,{key:f.staffKey})).status,403)
  assert.equal((await f.dispatch('reviewDriverReward',{id:item.id,decision:'approved',amountCents:item.amountCents})).status,401)
  assert.equal((await f.reviewReward(item,{amountCents:1})).status,409)
  assert.equal((await f.reviewReward(item,{decision:'paid'})).status,400)
  assert.equal((await f.reviewReward(item,{decision:'rejected',note:'No'})).status,400)
  assert.equal((await f.pay(item)).status,409)
  await checkWallet(f,0,item.amountCents)
  f.time(f.now()+day)
  const reviews=await Promise.all([f.reviewReward(item),f.reviewReward(item)])
  assert.deepEqual(reviews.map(r=>r.status).sort(),[200,409])
  const [credit]=await checkWallet(f,item.amountCents)
  assert.equal(credit.id,item.id)
  assert.equal(credit.status,'approved')
  assert.equal(credit.reviewedAt,f.now())
  assert.deepEqual(await checkWallet(f,0,0,0,f.b),[])
  assert.equal(f.office().audit.filter(row=>row.action==='reviewDriverReward').length,1)
  assert.equal((await f.reviewReward(item,{decision:'rejected',note:'Late review'})).status,409)
  assert.equal((await f.pay(item,'')).status,400)
  assert.equal((await f.pay(item,'OUT-908',{key:f.staffKey})).status,403)
  assert.equal((await f.pay(item,'OUT-908',{amountCents:1})).status,409)
  await checkWallet(f,item.amountCents)
  f.time(f.now()+week)
  const results=await Promise.all([f.pay(item,'OUT-908'),f.pay(item,'OUT-909')])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  const [settled]=await checkWallet(f,0,0,item.amountCents)
  assert.equal(settled.status,'paid')
  assert.equal(settled.paidAt,f.now())
  assert.equal(settled.paymentReference,results[0].status===200?'OUT-908':'OUT-909')
  assert.equal((await f.reviewReward(item)).status,409)
  assert.equal((await f.claimCategory()).status,409)
  const {rewardWallet:paid,...after}=(await f.dispatch('driverFunds')).data
  // The clock has crossed a Monday, so compare the original statement by date.
  assert.deepEqual(after.weeks.find(s=>s.start===monday),original.weeks[0])
  assert.equal(after.netCents,original.netCents)
  assert.equal(after.balanceCents,original.balanceCents)
  assert.equal(after.availableCents,original.availableCents)
  assert.deepEqual(after.payments,[])
  assert.equal(paid.paidCents,item.amountCents)
})

test('rejected challenge claims never credit the wallet and cannot be settled, approved again or resubmitted',async()=>{
  const f=setup()
  await f.save({target:1})
  await f.saveCategory()
  f.paid(0)
  await f.claim()
  await f.claimCategory()
  const reason='Ride review needs a correction.'
  for (const claim of (await f.admin()).data.items) {
    assert.equal((await f.reviewReward(claim,{decision:'rejected',note:reason})).status,200)
    assert.equal((await f.reviewReward(claim)).status,409)
    assert.equal((await f.pay(claim)).status,409)
  }
  const history=await checkWallet(f,0)
  const {items}=(await f.dispatch()).data
  for (const records of [history,items]) {
    assert.equal(records.length,2)
    assert.ok(records.every(i=>i.status==='rejected' && i.reviewNote===reason))
  }
  assert.equal((await f.claim()).status,409)
  assert.equal((await f.claimCategory()).status,409)
})

test('old automatic approvals must be reviewed while old paid rewards keep their history and references',async()=>{
  const f=setup()
  await f.save({target:1})
  await f.saveCategory()
  await f.saveCategory({revision:1,period:'week',amountCents:8000})
  f.paid(0)
  await f.claim()
  await f.claimCategory()
  await f.claimCategory({period:'week',amountCents:8000})
  const [paid,dailyClaim,fleetClaim]=f.office().driverRewardItems
  Object.assign(paid,{status:'paid',paidAt:f.now(),paymentReference:'LEGACY-001'})
  dailyClaim.status=fleetClaim.status='approved'
  const before=structuredClone(f.office())
  const {items}=(await f.admin()).data
  for(const record of [dailyClaim,fleetClaim]){
    const shown=items.find(i=>i.id===record.id)
    assert.equal(shown.status,'pending')
    assert.equal(shown.legacyReview,true)
    assert.equal((await f.pay(record)).status,409)
    assert.equal((await f.review(record)).status,409)
  }
  const shown=await checkWallet(f,0,plan.amountCents+daily.amountCents,paid.amountCents)
  assert.equal(shown.filter(i=>i.status==='pending').length,2)
  assert.equal(shown.find(i=>i.status==='paid').paymentReference,paid.paymentReference)
  assert.equal((await f.reviewReward(paid)).status,409)
  assert.equal((await f.pay(paid)).status,409)
  assert.deepEqual(f.office(),before)
  f.time(f.now()+week)
  assert.equal((await f.reviewReward(dailyClaim)).status,200)
  await checkWallet(f,daily.amountCents,plan.amountCents,paid.amountCents)
  assert.equal((await f.reviewReward(fleetClaim,{decision:'rejected',note:'Incorrect submission'})).status,200)
  assert.equal((await f.pay(dailyClaim,'legacy_001')).status,409)
  assert.equal((await f.pay(dailyClaim,'NEW-001')).status,200)
  await checkWallet(f,0,0,paid.amountCents+daily.amountCents)
  assert.deepEqual(f.office().driverRewardItems.find(i=>i.id===paid.id),before.driverRewardItems[0])
})

const destination={method:'easypaisa',accountTitle:'Payment Recipient',accountNumber:'03001234567'}
const bank={method:'bank',bankName:'Example Bank',accountNumber:'123456789012'}
const rejected={decision:'rejected',note:'Transfer was unsuccessful.'}
const maskCheck=data=>assert.doesNotMatch(JSON.stringify(data),
  /Payment Recipient|03001234567|03111234890|123456789012|PK91TEST0000000000007777|"(?:accountNumber|accountTitle|requestId)":/)

async function withdrawalFixture() {
  const f=setup()
  await f.saveCategory()
  await f.save({target:1})
  const ride=f.paid(0,f.now(),{earnings:{feeCents:1500,netCents:6500}})
  ride.fare.walletPaidCents=6000 // Cash collected exactly covers the driver's net earnings.
  assert.equal((await f.dispatch('driverFunds')).data.balanceCents,0)
  const claim=(await f.claimCategory()).data.items[0]
  assert.equal((await f.reviewReward(claim)).status,200)
  const wallet=async(token=f.a)=>{
    const {data}=await f.dispatch('driverFunds',{token})
    const rewards=await f.dispatch('driverRewards',{token})
    assert.deepEqual(data.rewardWallet,rewards.data.rewardWallet)
    maskCheck([data,rewards.data])
    const view=data.rewardWallet
    assert.equal(view.balanceCents,view.availableCents+view.reservedCents)
    return view
  }
  const withdraw=async(amountCents,fields={})=>{
    const reply=await f.dispatch('requestRewardWithdrawal',{requestId:hex(),amountCents,...destination,...fields})
    maskCheck(reply)
    return reply
  }
  const reviewWithdrawal=({id,amountCents,status},fields={})=>f.admin('reviewRewardWithdrawal',
    {id,amountCents,expectedStatus:status,decision:'approved',expectedOffsetCents:0,...fields})
  const payWithdrawal=({id,amountCents},fields={})=>f.admin('payRewardWithdrawal',
    {id,amountCents,verified:true,reference:'REWARD-701',...fields})
  const details=(id,fields={})=>f.admin('rewardWithdrawalDetails',{id,...fields})
  return {...f,claimItem:claim,ride,wallet,withdraw,reviewWithdrawal,payWithdrawal,details}
}

test('reward withdrawals accept Pakistani payout methods and reveal unmasked details only to the owner for open requests',async()=>{
  for (const input of [destination,{method:'jazzcash',accountNumber:'03111234890'},bank,
    {...bank,accountNumber:'PK91TEST0000000000007777'}]) {
    const f=await withdrawalFixture()
    const requested=await f.withdraw(2000,{...input,status:'paid',driverHash:f.otherHash})
    assert.equal(requested.status,200)
    const view=await f.wallet()
    const [item]=view.withdrawals
    assert.equal(item.status,'pending')
    assert.equal(item.method,input.method)
    assert.equal(item.accountLast4,input.accountNumber.slice(-4))
    assert.equal((await f.wallet(f.b)).withdrawals.length,0)
    const admin=await f.admin()
    maskCheck(admin)
    assert.equal(admin.data.withdrawals[0].id,item.id)
    assert.equal(admin.data.withdrawals[0].accountLast4,item.accountLast4)
    assert.equal((await f.details(item.id,{key:f.staffKey})).status,403)
    assert.equal((await f.dispatch('rewardWithdrawalDetails',{id:item.id})).status,401)
    for (const status of ['pending','approved']) {
      const {data:{withdrawal}}=await f.details(item.id)
      assert.equal(withdrawal.status,status)
      assert.equal(withdrawal.accountTitle,destination.accountTitle)
      assert.equal(withdrawal.accountNumber,input.accountNumber)
      if(input.method==='bank')assert.equal(withdrawal.bankName,input.bankName)
      if(status==='pending')assert.equal((await f.reviewWithdrawal(item)).status,200)
    }
    assert.equal((await f.payWithdrawal(item)).status,200)
    assert.ok((await f.details(item.id)).status>=400)
    const [paid]=(await f.wallet()).withdrawals
    assert.equal(paid.status,'paid')
    assert.equal(paid.accountLast4,item.accountLast4)
    maskCheck([await f.admin(),f.office().audit])
    assert.equal(f.office().rewardWithdrawals[0].destination,undefined)
  }
})

test('reward withdrawals reject malformed details and cannot spend unapproved rewards or expense claims',async()=>{
  const f=await withdrawalFixture()
  await f.claim()
  const expense=(await f.submit(f.ride)).data.items[0]
  await f.review(expense)
  const before=await f.wallet()
  assert.equal(before.availableCents,daily.amountCents)
  assert.equal(before.pendingCents,plan.amountCents)
  for (const amount of [0,-1,1.1,'100',null,daily.amountCents+1])
    assert.ok((await f.withdraw(amount)).status>=400)
  for (const fields of [{requestId:'abc'},{requestId:'g'.repeat(64)},{method:'cash'},{method:''},
    {accountTitle:' '},{accountTitle:'a'},{accountTitle:'x'.repeat(81)},{accountNumber:'12345'},
    {method:'jazzcash',accountNumber:'+441234567890'},{...bank,bankName:''},{...bank,bankName:'a'},
    {...bank,bankName:'x'.repeat(81)},{...bank,accountNumber:'12345'},{...bank,accountNumber:'0'.repeat(25)},
    {...bank,accountNumber:'PK90TEST0000000000007777'}])assert.ok((await f.withdraw(123,fields)).status>=400)
  assert.equal((await f.withdraw(20,{key:f.adminKey})).status,401)
  assert.ok((await f.withdraw(20,{token:f.b})).status>=400)
  assert.equal((await f.admin('requestRewardWithdrawal')).status,400)
  f.state.suspended=true
  assert.equal((await f.withdraw(123)).status,403)
  f.state.suspended=false
  f.state.busOnly=true
  assert.equal((await f.withdraw(123)).status,403)
  f.state.busOnly=false
  assert.deepEqual(await f.wallet(),before)
})

test('a reward withdrawal holds the oldest approvals first and preserves a partial remainder for direct payment',async()=>{
  const f=await withdrawalFixture()
  f.time(f.now()+1)
  const fleet=(await f.claim()).data.items.find(i=>i.kind==='weekly')
  await f.reviewReward(fleet)
  const {rewardWallet:before,...company}=(await f.dispatch('driverFunds')).data
  const total=daily.amountCents+plan.amountCents
  const amount=daily.amountCents+400
  assert.equal(before.availableCents,total)
  const result=await f.withdraw(amount)
  const [item]=result.data.rewardWallet.withdrawals
  for (const status of ['pending','approved']) {
    const held=await f.wallet()
    assert.equal(held.withdrawals[0].status,status)
    assert.equal(held.balanceCents,total)
    assert.equal(held.reservedCents,amount)
    assert.equal(held.items.find(i=>i.id===f.claimItem.id).reservedCents,daily.amountCents)
    assert.equal(held.items.find(i=>i.id===fleet.id).reservedCents,400)
    assert.equal((await f.pay(f.claimItem)).status,409)
    assert.equal((await f.pay(fleet)).status,409)
    assert.equal((await f.pay(fleet,'DIRECT-002',{amountCents:total-amount})).status,409)
    if(status==='pending')assert.equal((await f.reviewWithdrawal(item)).status,200)
  }
  assert.equal((await f.payWithdrawal(item)).status,200)
  const partial=await f.wallet()
  assert.equal(partial.reservedCents,0)
  assert.equal(partial.availableCents,total-amount)
  assert.equal(partial.paidCents,amount)
  assert.equal(partial.items.find(i=>i.id===f.claimItem.id).status,'paid')
  const remaining=partial.items.find(i=>i.id===fleet.id)
  assert.equal(remaining.status,'approved')
  assert.equal(remaining.remainingCents,total-amount)
  assert.equal((await f.pay(fleet)).status,409)
  assert.equal((await f.pay(fleet,'reward/701',{amountCents:total-amount})).status,409)
  assert.equal((await f.pay(fleet,'DIRECT-003',{amountCents:total-amount})).status,200)
  const {rewardWallet:after,...finalCompany}=(await f.dispatch('driverFunds')).data
  assert.equal(after.paidCents,total)
  assert.equal(after.balanceCents,0)
  assert.deepEqual(finalCompany,company)
  assert.ok(bankReferenceUsed(f.office(),'reward.701'))
  assert.ok(cashReferenceUsed(f.office(),'direct/003'))
  assert.equal((await f.claim()).status,409)
  assert.equal((await f.claimCategory()).status,409)
})

test('withdrawal retries and competing reservations cannot double-spend a reward and rejection releases the full hold',async()=>{
  const f=await withdrawalFixture()
  const requestId=hex(),amount=daily.amountCents
  const retry=()=>f.withdraw(amount,{requestId})
  const pair=await Promise.all([retry(),retry()])
  assert.equal(pair[0].status,200)
  assert.equal(pair[1].status,200)
  const held=await f.wallet()
  assert.equal(held.withdrawals.length,1)
  assert.equal(held.availableCents,0)
  const [pending]=held.withdrawals
  assert.equal((await f.withdraw(1,{requestId})).status,409)
  assert.equal((await f.withdraw(amount,{requestId,method:'jazzcash'})).status,409)
  assert.equal((await f.reviewWithdrawal(pending,{key:f.staffKey})).status,403)
  assert.equal((await f.reviewWithdrawal(pending,{amountCents:1})).status,409)
  assert.equal((await f.reviewWithdrawal(pending,{expectedOffsetCents:1})).status,409)
  assert.ok((await f.reviewWithdrawal(pending,{expectedOffsetCents:undefined})).status>=400)
  assert.ok((await f.reviewWithdrawal(pending,{...rejected,note:'No'})).status>=400)
  assert.equal((await f.payWithdrawal(pending)).status,409)
  assert.equal((await f.reviewWithdrawal(pending,rejected)).status,200)
  assert.ok((await f.details(pending.id)).status>=400)
  assert.equal((await f.reviewWithdrawal(pending)).status,409)
  assert.equal((await f.payWithdrawal(pending)).status,409)
  await retry()
  const released=await f.wallet()
  assert.equal(released.withdrawals.length,1)
  assert.equal(released.withdrawals[0].status,'rejected')
  assert.equal(released.availableCents,amount)
  const competing=await Promise.all([f.withdraw(amount),f.withdraw(amount)])
  assert.deepEqual(competing.map(r=>r.status).sort(),[200,409])
  const next=(await f.wallet()).withdrawals.find(i=>i.status==='pending')
  assert.equal((await f.reviewWithdrawal(next)).status,200)
  assert.equal((await f.reviewWithdrawal(next,rejected)).status,409)
  assert.equal((await f.reviewWithdrawal(next,{...rejected,expectedStatus:'approved'})).status,200)
  assert.equal((await f.wallet()).availableCents,amount)
  assert.equal((await f.pay(f.claimItem)).status,200)
  await checkWallet(f,0,0,amount)
})

test('only the owner can verify a reward transfer and only a unique payment can settle an approved withdrawal',async()=>{
  const f=await withdrawalFixture()
  const amount=daily.amountCents
  const [item]=(await f.withdraw(amount,{...bank})).data.rewardWallet.withdrawals
  const approvals=await Promise.all([f.reviewWithdrawal(item),f.reviewWithdrawal(item)])
  assert.deepEqual(approvals.map(r=>r.status).sort(),[200,409])
  f.office().busPayroll=[{payments:[{reference:'BUS/PAY'}]}]
  f.office().topUps=[{method:'bank',status:'confirmed',reference:'BANK.0101'}]
  assert.equal((await f.payWithdrawal(item,{key:f.staffKey})).status,403)
  for (const fields of [{amountCents:1},{verified:false},{verified:undefined},{reference:''},
    {reference:'03001234567'},{reference:bank.accountNumber},{reference:'BUS_PAY'},{reference:'bank/0101'}])
    assert.ok((await f.payWithdrawal(item,fields)).status>=400)
  assert.equal((await f.wallet()).reservedCents,amount)
  const results=await Promise.all([f.payWithdrawal(item),f.payWithdrawal(item,{reference:'OTHER-002'})])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  const paid=await f.wallet()
  assert.equal(paid.balanceCents,0)
  assert.equal(paid.reservedCents,0)
  assert.equal(paid.paidCents,amount)
  assert.equal(paid.withdrawals[0].status,'paid')
  assert.equal((await f.pay(f.claimItem)).status,409)
  assert.equal((await f.reviewWithdrawal(item,{...rejected,expectedStatus:'approved'})).status,409)
  assert.ok((await f.withdraw(amount)).status>=400)
})

test('a simultaneous direct payment and withdrawal cannot both consume the same approved reward',async()=>{
  const f=await withdrawalFixture()
  const amount=daily.amountCents
  const [request,payment]=await Promise.all([f.withdraw(amount),f.pay(f.claimItem)])
  assert.deepEqual([request.status,payment.status].sort(),[200,409])
  const wallet=await f.wallet()
  assert.equal(wallet.availableCents,0)
  assert.equal(wallet.reservedCents,request.status===200?amount:0)
  assert.equal(wallet.paidCents,payment.status===200?amount:0)
  assert.equal(wallet.withdrawals.length,request.status===200?1:0)
})

async function previewWithdrawal(f,amountCents,companyDueCents) {
  const result=await f.withdraw(amountCents)
  assert.equal(result.status,200)
  const [row]=result.data.rewardWallet.withdrawals
  const {data:{withdrawal}}=await f.details(row.id)
  assert.equal(withdrawal.companyDueCents,companyDueCents)
  assert.equal(withdrawal.offsetCents,Math.min(companyDueCents,amountCents))
  assert.equal(withdrawal.transferCents,amountCents-withdrawal.offsetCents)
  assert.equal((await f.wallet()).offsetCents,0)
  return row
}

test('approval alone offsets archived company dues, excluding pending remittances and other drivers',async()=>{
  const f=await withdrawalFixture()
  f.paid(0,f.now(),{earnings:{feeCents:1500,netCents:6500}},f.archive)
  f.paid(0,f.now(),{driverHash:f.otherHash},f.archive)
  const remittance=await f.dispatch('payCompany',{amountCents:2000,method:'transfer',reference:'DR-001'})
  assert.equal(remittance.status,200)
  const [pending]=remittance.data.payments
  const row=await previewWithdrawal(f,daily.amountCents,4000)
  assert.equal((await f.dispatch('driverFunds')).data.balanceCents,6000)
  assert.equal((await f.reviewWithdrawal(row,{expectedOffsetCents:4000})).status,200)
  const {data:funds}=await f.dispatch('driverFunds')
  assert.equal(funds.balanceCents,2000)
  assert.equal(funds.availableCents,0)
  assert.equal(funds.pendingCents,2000)
  assert.equal(funds.commissionWallet.balanceCents,0)
  const wallet=await f.wallet()
  const [approved]=wallet.withdrawals
  assert.equal(approved.status,'approved')
  assert.equal(approved.offsetCents,4000)
  assert.equal(approved.transferCents,8500)
  assert.ok(approved.offsetReference)
  assert.equal(approved.paymentReference,undefined)
  assert.equal(wallet.offsetCents,4000)
  assert.equal(wallet.paidCents,0)
  assert.equal(wallet.balanceCents,8500)
  assert.equal(wallet.reservedCents,8500)
  const credit=funds.payments.find(p=>p.method==='reward')
  assert.equal(credit.status,'confirmed')
  assert.equal(credit.amountCents,4000)
  assert.equal(credit.reference,approved.offsetReference)
  assert.equal((await f.admin('reviewPayment',{id:pending.id,decision:'confirmed',key:f.staffKey})).status,200)
  assert.equal((await f.payWithdrawal(approved,{reference:credit.reference})).status,409)
  assert.equal((await f.payWithdrawal(approved)).status,200)
  const {data:final}=await f.dispatch('driverFunds')
  assert.equal(final.balanceCents,0)
  assert.equal(final.confirmedCents,6000)
  assert.equal(final.rewardWallet.balanceCents,0)
  assert.equal(final.rewardWallet.offsetCents,4000)
  assert.equal(final.rewardWallet.paidCents,8500)
  assert.equal(final.rewardWallet.withdrawals[0].paymentReference,'REWARD-701')
  assert.equal((await f.dispatch('driverFunds',{token:f.b})).data.balanceCents,6000)
})

test('full offset is final without a bank transfer, even when the company is owed more',async()=>{
  const f=await withdrawalFixture()
  f.paid(0)
  const row=await previewWithdrawal(f,5000,6000)
  const approve=()=>f.reviewWithdrawal(row,{expectedOffsetCents:5000})
  const results=await Promise.all([approve(),approve()])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  const {data:funds}=await f.dispatch('driverFunds')
  assert.equal(funds.balanceCents,1000)
  assert.equal(funds.payments.length,1)
  const wallet=await f.wallet()
  const [paid]=wallet.withdrawals
  assert.equal(paid.status,'paid')
  assert.equal(paid.transferCents,0)
  assert.equal(paid.offsetCents,5000)
  assert.equal(paid.offsetReference,funds.payments[0].reference)
  assert.equal(paid.paymentReference,undefined)
  assert.equal(wallet.paidCents,0)
  assert.equal(wallet.offsetCents,5000)
  assert.equal(wallet.reservedCents,0)
  assert.equal(wallet.availableCents,7500)
  assert.equal((await f.payWithdrawal(row)).status,409)
  assert.equal((await f.details(row.id)).status,409)
  assert.equal((await f.reviewWithdrawal(row,rejected)).status,409)
  assert.equal(f.office().rewardWithdrawals[0].destination,undefined)
})

test('a failed external payment releases only the transfer amount and preserves the company offset',async()=>{
  const f=await withdrawalFixture()
  f.paid(0)
  const row=await previewWithdrawal(f,daily.amountCents,6000)
  assert.equal((await f.reviewWithdrawal(row,{expectedOffsetCents:6000})).status,200)
  const [approved]=(await f.wallet()).withdrawals
  assert.equal((await f.reviewWithdrawal(approved,rejected)).status,200)
  const released=await f.wallet()
  assert.equal(released.withdrawals[0].status,'rejected')
  assert.equal(released.withdrawals[0].offsetReference,approved.offsetReference)
  assert.equal(released.availableCents,6500)
  assert.equal(released.reservedCents,0)
  assert.equal(released.paidCents,0)
  assert.equal(released.offsetCents,6000)
  assert.equal((await f.payWithdrawal(approved)).status,409)
  assert.equal((await f.pay(f.claimItem)).status,409)
  assert.equal((await f.pay(f.claimItem,'DIRECT-982',{amountCents:6500})).status,200)
  assert.equal((await f.wallet()).paidCents,6500)
  assert.equal((await f.dispatch('driverFunds')).data.balanceCents,0)
})

test('a stale approval must be reviewed again after a new remittance changes the preview',async()=>{
  const f=await withdrawalFixture()
  f.paid(0)
  const row=await previewWithdrawal(f,7500,6000)
  const cash=await f.dispatch('payCompany',{method:'cash',amountCents:3500,reference:'CASH-005'})
  assert.equal(cash.status,200)
  assert.equal((await f.reviewWithdrawal(row,{expectedOffsetCents:6000})).status,409)
  assert.equal((await f.wallet()).reservedCents,7500)
  assert.equal(f.office().payments.length,1)
  const {data:{withdrawal}}=await f.details(row.id)
  assert.equal(withdrawal.offsetCents,2500)
  assert.equal(withdrawal.transferCents,5000)
  assert.equal((await f.reviewWithdrawal(row,{expectedOffsetCents:2500})).status,200)
  assert.equal((await f.wallet()).offsetCents,2500)
  assert.equal((await f.wallet()).reservedCents,5000)
})

test('concurrent company remittance and withdrawal approval cannot both settle the same debt',async()=>{
  const f=await withdrawalFixture()
  f.paid(0)
  const row=await previewWithdrawal(f,7000,6000)
  const [approval,payment]=await Promise.all([
    f.reviewWithdrawal(row,{expectedOffsetCents:6000}),
    f.dispatch('payCompany',{method:'transfer',amountCents:6000,reference:'REMIT-123'}),
  ])
  assert.deepEqual([approval.status,payment.status].sort(),[200,409])
  const {data:funds}=await f.dispatch('driverFunds')
  assert.equal(funds.payments.length,1)
  assert.equal(funds.availableCents,0)
  assert.equal(funds.pendingCents+funds.rewardWallet.offsetCents,6000)
  assert.equal(funds.balanceCents,payment.status===200?6000:0)
  assert.equal(funds.rewardWallet.reservedCents,approval.status===200?1000:7000)
})

test('a negative company balance and its pending driver payout stay separate from rewards',async()=>{
  const f=await withdrawalFixture()
  f.paid(0,f.now(),{fare:{totalCents:12500,method:'wallet',walletPaidCents:12500,paidAt:f.now()}})
  const pending=await f.dispatch('requestPayout',{requestId:hex(16),amountCents:1500})
  assert.equal(pending.status,200)
  const row=await previewWithdrawal(f,3000,0)
  assert.equal((await f.reviewWithdrawal(row)).status,200)
  assert.equal((await f.payWithdrawal(row)).status,200)
  const {data:funds}=await f.dispatch('driverFunds')
  assert.equal(funds.balanceCents,-6500)
  assert.equal(funds.pendingPayoutCents,1500)
  assert.equal(funds.payments.length,0)
  assert.equal(funds.rewardWallet.offsetCents,0)
  assert.equal(funds.rewardWallet.paidCents,3000)
})

const setMinimum=(f,minimumCents,revision=0)=>f.admin('saveWithdrawalMinimum',{minimumCents,revision})

test('only the owner may set a valid withdrawal minimum using the latest independent revision',async()=>{
  const f=setup()
  const initial={minimumCents:0,revision:0}
  assert.deepEqual((await f.admin()).data.withdrawalMinimum,initial)
  const change={minimumCents:2750,revision:0}
  assert.equal((await f.dispatch('saveWithdrawalMinimum',change)).status,401)
  assert.equal((await f.admin('saveWithdrawalMinimum',{...change,key:f.staffKey})).status,403)
  for (const invalid of [undefined,null,'1200',false,-1,12.5,Number.MAX_SAFE_INTEGER+1])
    assert.equal((await setMinimum(f,invalid)).status,400)
  for (const revision of [undefined,null,'0',-1,0.5])
    assert.ok((await f.admin('saveWithdrawalMinimum',{...change,revision})).status>=400)
  assert.deepEqual((await f.admin()).data.withdrawalMinimum,initial)
  const saves=await Promise.all([setMinimum(f,2750),setMinimum(f,2750)])
  assert.deepEqual(saves.map(r=>r.status).sort(),[200,409])
  const first={minimumCents:2750,revision:1}
  assert.deepEqual(saves.find(r=>r.status===200).data.withdrawalMinimum,first)
  assert.equal((await setMinimum(f,0)).status,409)
  assert.deepEqual((await f.save()).data.withdrawalMinimum,first)
  assert.deepEqual((await f.admin()).data.withdrawalMinimum,first)
  const disabled=await setMinimum(f,0,1)
  assert.deepEqual(disabled.data.withdrawalMinimum,{minimumCents:0,revision:2})
  assert.equal(disabled.data.revision,1)
})

test('driver wallet enforces the same exact minimum for Easypaisa, JazzCash and bank withdrawals',async()=>{
  const f=await withdrawalFixture()
  assert.equal((await f.wallet()).minimumCents,0)
  const limit=2501
  assert.equal((await setMinimum(f,limit)).status,200)
  assert.equal((await f.wallet()).minimumCents,limit)
  assert.equal((await f.wallet(f.b)).minimumCents,limit)
  for (const method of [destination,{method:'jazzcash'},bank]) {
    const before=await f.wallet()
    assert.equal((await f.withdraw(limit-1,{...method,minimumCents:0})).status,409)
    assert.deepEqual(await f.wallet(),before)
    const accepted=await f.withdraw(limit,method)
    assert.equal(accepted.status,200)
    assert.equal(accepted.data.rewardWallet.minimumCents,limit)
    assert.equal(accepted.data.rewardWallet.reservedCents,before.reservedCents+limit)
  }
  assert.equal((await setMinimum(f,0,1)).status,200)
  assert.equal((await f.wallet()).minimumCents,0)
  assert.equal((await f.withdraw(1)).status,200)
})

test('raising the withdrawal minimum preserves retries, pending requests, approvals and paid receipts',async()=>{
  const f=await withdrawalFixture()
  const [paid]=(await f.withdraw(1000)).data.rewardWallet.withdrawals
  await f.reviewWithdrawal(paid)
  await f.payWithdrawal(paid)
  const [approved]=(await f.withdraw(2000)).data.rewardWallet.withdrawals
  await f.reviewWithdrawal(approved)
  const requestId=hex()
  const [pending]=(await f.withdraw(1500,{requestId})).data.rewardWallet.withdrawals
  const before=await f.wallet()
  assert.deepEqual(before.withdrawals.map(r=>r.status),['pending','approved','paid'])
  const minimumCents=daily.amountCents+1
  assert.equal((await setMinimum(f,minimumCents)).status,200)
  assert.equal((await f.withdraw(1500,{requestId})).status,200)
  assert.equal((await f.withdraw(1500)).status,409)
  assert.deepEqual(await f.wallet(),{...before,minimumCents})
  assert.equal((await f.reviewWithdrawal(pending)).status,200)
  assert.equal((await f.payWithdrawal(approved,{reference:'OUT-202'})).status,200)
  assert.equal((await f.payWithdrawal(pending,{reference:'OUT-203'})).status,200)
  assert.equal((await f.withdraw(1500,{requestId})).status,200)
  const after=await f.wallet()
  assert.equal(after.withdrawals.length,3)
  assert.deepEqual(after.withdrawals[2],before.withdrawals[2])
  assert.equal(after.paidCents,4500)
  assert.equal(after.reservedCents,0)
})

test('the minimum applies before company offsets and leaves direct reward payments available',async()=>{
  const f=await withdrawalFixture()
  f.paid(0)
  assert.equal((await setMinimum(f,7500)).status,200)
  const request=await previewWithdrawal(f,7500,6000)
  assert.equal((await f.reviewWithdrawal(request,{expectedOffsetCents:6000})).status,200)
  assert.equal((await f.payWithdrawal(request)).status,200)
  const wallet=await f.wallet()
  assert.equal(wallet.offsetCents,6000)
  assert.equal(wallet.paidCents,1500)
  assert.equal(wallet.availableCents,5000)
  assert.equal((await f.withdraw(5000)).status,409)
  assert.equal((await f.pay(f.claimItem,'DIRECT-304',{amountCents:5000})).status,200)
  assert.equal((await f.wallet()).paidCents,6500)
  assert.equal((await f.wallet()).balanceCents,0)
})

test('withdrawal settings and driver amounts share exact PKR input in English and Urdu',()=>{
  for (const value of ['150.25','۱۵۰٫۲۵','١٥٠.٢٥','150,25'])assert.equal(withdrawalCents(value),15025)
  for (const cents of [0,1,101,15025,100000001,Number.MAX_SAFE_INTEGER])
    assert.equal(withdrawalCents(withdrawalInput(cents)),cents)
  for (const value of ['','-1','1.999','1e2','1,500','90071992547409.92'])
    assert.equal(withdrawalCents(value),undefined)
})

test('fleet and category targets agree on payments saved within the activation millisecond',async()=>{
  const f=setup()
  const at=f.now()
  const earlier=[f.paid(0),f.paid(0,at,{},f.archive)]
  await f.save({target:2})
  await f.saveCategory({period:'week',target:2})
  async function progress(count,eligible) {
    const {data}=await f.dispatch()
    const [fleet]=data.challenges
    const [category]=data.categoryChallenges
    for(const row of [fleet,category]) {
      assert.equal(row.count,count)
      assert.equal(row.eligible,eligible)
    }
    for(const response of [data,(await f.admin()).data]) {
      for(const terms of [response.current,response.next,...response.challenges??[]])
        assert.equal(Object.hasOwn(terms,'paidBefore'),false)
    }
  }
  await progress(0,false)
  assert.equal((await f.claim()).status,409)
  f.paid(0)
  await progress(1,false)
  f.paid(0,at,{},f.archive)
  await progress(2,true)
  assert.deepEqual(new Set(f.office().weeklyChallenges[0].paidBefore),new Set(earlier.map(r=>r.id)))
  // Both rules continue into the next calendar week. Payments exactly at
  // midnight belong to the new week, even when the launch had tied receipts.
  f.time(monday+week)
  f.paid(0)
  await progress(1,false)
  assert.equal((await f.claim(monday)).status,200)
  assert.equal((await f.claimCategory({period:'week'})).status,200)
})

test('weekly ratings just below a target are displayed below it and cannot qualify by rounding',async()=>{
  const f=setup()
  await f.save({target:1,minRating:4.5})
  for(let i=0;i<201;i++)f.receipt(f.now(),i%2?5:4)
  const [below]=(await f.dispatch()).data.challenges
  assert.equal(below.avgRating,904/201)
  assert.equal(below.avgRating.toFixed(2),'4.50')
  assert.equal(below.ratingDisplay,'4.498')
  assert.equal(below.eligible,false)
  assert.equal((await f.claim()).status,409)
  f.receipt(f.now(),5)
  const [exact]=(await f.dispatch()).data.challenges
  assert.equal(exact.eligible,true)
  assert.equal(exact.ratingDisplay,'4.50')
  const {data:{items:[item]}}=await f.claim()
  assert.equal(item.ratingDisplay,'4.50')
  // A legacy receipt carries only its original average. Render it consistently
  // for the driver and the reviewer without changing the stored award.
  const claim=f.office().driverRewardItems[0]
  Object.assign(claim,{avgRating:below.avgRating,ratedCount:below.ratedCount})
  const stored=structuredClone(claim)
  assert.equal((await f.admin()).data.items[0].ratingDisplay,below.ratingDisplay)
  assert.equal((await f.dispatch()).data.items[0].ratingDisplay,below.ratingDisplay)
  assert.deepEqual(claim,stored)
})
