import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {test} from 'node:test'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {groupActions} from '../shared/groups.mjs'

const secret=()=>randomBytes(32).toString('hex')
const id=()=>secret().slice(0,32)
const rider=()=>{const token=secret();return {token,riderId:token,riderKey:secret()}}
const user=rider(),member=rider(),outsider=rider()
const riders=[user,member,outsider]
const admin={key:secret()},driver={key:secret(),token:secret()}
const profile=actor=>createHash('sha256').update('private:'+actor.token).digest('hex')
const now=Date.UTC(2026,11,18,12)
const plan={
  pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
  when:null,riders:1,vehicle:0,
}
const family={action:'createGroup',type:'family',name:'Family trips'}
const company={action:'createGroup',type:'corporate',name:'Office rides'}
const starting=15_000
function fixture(groupLimitCents=10_000) {
  const suspended=new Set()
  let state={version:0,archives:[],rides:[],catalog:{...defaultCatalog,rules:{groupLimitCents}},
    office:{payments:[],cases:[],topUps:[
      {id:id(),method:'admin',profile:profile(user),amountCents:starting,status:'confirmed',createdAt:now-1,reference:'TEST'},
      {id:id(),method:'bank',profile:profile(user),amountCents:90_000,status:'pending',createdAt:now,reference:'PENDING'},
    ]}}
  let compete
  const post=makeDispatch({
    now:()=>now,
    accounts:{
      async authorize(role,{key,token}) {
        if (role==='admin' && key===admin.key) return {}
        const actor=riders.find(r=>r.token===token && r.riderKey===key)
        if (role==='rider' && actor) return {profile:profile(actor),owner:profile(actor),suspended:suspended.has(actor),
          name:['Anam Shah','Ali Khan','Zara Ahmed'][riders.indexOf(actor)]}
        if (role==='driver' && key===driver.key && token===driver.token) return {owner:profile(driver)}
        return Response.json({error:'Unavailable.'},{status:403,headers:{'Cache-Control':'no-store'}})
      },
      async activeRider(hash) {return riders.some(actor=>profile(actor)===hash && !suspended.has(actor))},
    },
    read:async()=>structuredClone(state),
    write:async(rides,version,snapshot)=>{
      if (compete) {
        const before=compete
        compete=undefined
        await before()
      }
      if (version!==state.version) return false
      state=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
  })
  async function request(actor,fields,expected=200) {
    const response=await post(new Request('https://roam.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...actor,...fields}),
    }))
    const raw=await response.text()
    assert.match(response.headers.get('cache-control'),/no-store/)
    assert.doesNotMatch(raw,/"(?:profile|owner|driverHash|riderIdPrivate|token|key|riderKey|historyOwner|requestId|expectedBalanceCents)"\s*:/)
    for (const r of riders) {
      for (const value of [r.token,r.riderKey,profile(r)]) assert.ok(!raw.includes(value))
    }
    const result=JSON.parse(raw)
    if (expected==='race') return response.status
    assert.equal(response.status,expected,fields.action+' '+(result.error??''))
    if (!response.ok) assert.deepEqual(Object.keys(result),['error'])
    return result
  }
  const list=actor=>request(actor,{action:'riderGroups'})
  const wallet=actor=>request(actor,{action:'wallet'})
  const receipts=async actor=>(await request(actor,{action:'riderHistory',walletOnly:true})).topUps?.filter(t=>t.method==='group')??[]
  const join=(actor,inviteCode,expected)=>request(actor,{action:'joinGroup',inviteCode},expected)
  async function setup() {
    const {groups:[group]}=await request(user,family)
    const {groups:[membership]}=await join(member,group.inviteCode)
    return {action:'allocateGroupFunds',groupId:group.id,memberId:membership.memberId,requestId:id(),
      amountCents:7_500,confirmed:true,expectedBalanceCents:starting}
  }
  const book=actor=>request(actor,{action:'create',token:secret(),historyToken:actor.token,plan})
  return {request,list,wallet,receipts,join,setup,book,suspended,interrupt:fn=>{compete=fn}}
}

test('family and corporate groups require signed-in riders, one-use invitations and owner-only membership changes',async()=>{
  const f=fixture()
  for (const action of groupActions) {
    for (const actor of [driver,{token:secret()},{...user,riderKey:outsider.riderKey}]) {
      await f.request(actor,{action},403)
    }
  }
  await f.request(user,{...family,type:'driver'},400)
  await f.request(user,{...family,name:'user@example.invalid'},400)
  const {groups:[home]}=await f.request(user,family)
  assert.equal(home.ownerName,'Anam')
  const {groups}=await f.request(user,company)
  assert.deepEqual(groups.map(g=>g.type),['corporate','family'])
  assert.deepEqual((await f.list(outsider)).groups,[])
  const rotate={action:'rotateGroupInvite',groupId:home.id}
  const fresh=(await f.request(user,rotate)).groups.find(g=>g.id===home.id)
  assert.notEqual(fresh.inviteCode,home.inviteCode)
  await f.join(member,home.inviteCode,404)
  const results=await Promise.all([member,outsider].map(actor=>f.join(actor,fresh.inviteCode,'race')))
  assert.deepEqual([...results].sort(),[200,404])
  const joined=[member,outsider][results.indexOf(200)]
  const [summary]=(await f.list(joined)).groups
  assert.equal(summary.id,home.id)
  assert.equal(summary.isOwner,false)
  assert.equal(summary.inviteCode,undefined)
  assert.equal(summary.members,undefined)
  await f.request(joined,rotate,404)
  const remove={action:'removeGroupMember',groupId:home.id,memberId:summary.memberId}
  await f.request(joined,remove,404)
  await f.request(user,remove)
  assert.deepEqual((await f.list(joined)).groups,[])
  const leave={action:'leaveGroup',groupId:home.id}
  await f.request(user,leave,400)
  await f.request(user,{...leave,disband:true})
  assert.equal((await f.list(user)).groups.length,1)
  assert.equal((await f.wallet(user)).walletBalanceCents,starting)
})

test('allowances stay off by default and reject unconfirmed, stale, over-limit and suspended transfers',async()=>{
  const off=fixture(0)
  const disabled=await off.setup()
  await off.request(user,disabled,409)
  assert.equal((await off.wallet(member)).walletBalanceCents,0)
  const f=fixture()
  const transfer=await f.setup()
  for (const fields of [{confirmed:'true'},{confirmed:false},{requestId:null},{memberId:'bad'},
    ...[null,-1,0,1.5,'100'].map(amountCents=>({amountCents}))]) {
    await f.request(user,{...transfer,...fields},400)
  }
  for (const actor of [member,outsider]) await f.request(actor,transfer,404)
  await f.request(user,{...transfer,memberId:id()},404)
  await f.request(user,{...transfer,expectedBalanceCents:0},409)
  await f.request(user,{...transfer,amountCents:10_001},409)
  f.suspended.add(member)
  await f.request(user,transfer,409)
  f.suspended.clear()
  f.suspended.add(user)
  await f.request(user,transfer,403)
  await f.request(user,{action:'riderGroups'},403)
  f.suspended.clear()
  assert.equal((await f.wallet(user)).walletBalanceCents,starting)
  assert.equal((await f.wallet(member)).walletBalanceCents,0)
  assert.deepEqual(await f.receipts(user),[])
})

test('one atomic transfer has paired signed receipts and no extra charges, even if retried after spending or leaving',async()=>{
  const f=fixture()
  const transfer=await f.setup()
  const attempts=await Promise.all([f.request(user,transfer),f.request(user,transfer)])
  assert.equal(attempts[0].transfer.reference,attempts[1].transfer.reference)
  assert.equal(attempts.filter(x=>x.transfer.duplicate).length,1)
  await f.request(user,{...transfer,amountCents:1},409)
  await f.request(user,{...transfer,memberId:id()},409)
  assert.equal((await f.wallet(user)).walletBalanceCents,starting-transfer.amountCents)
  assert.equal((await f.wallet(member)).walletBalanceCents,transfer.amountCents)
  const [sent]=await f.receipts(user)
  const [received]=await f.receipts(member)
  assert.equal(sent.reference,received.reference)
  assert.equal(sent.amountCents,-transfer.amountCents)
  assert.equal(sent.counterpart,'Ali')
  assert.equal(received.amountCents,transfer.amountCents)
  assert.equal(received.counterpart,'Anam')
  assert.equal(received.groupName,family.name)
  assert.deepEqual(await f.receipts(outsider),[])
  for (const result of [await f.request(admin,{action:'adminOverview'}),await f.list(outsider),await f.request(driver,{action:'driverHistory'})]) {
    const raw=JSON.stringify(result)
    for (const value of [family.name,transfer.memberId,transfer.groupId,received.reference]) assert.ok(!raw.includes(value))
  }
  assert.equal((await f.book(member)).ride.walletReservedCents,transfer.amountCents)
  await f.request(member,{action:'leaveGroup',groupId:transfer.groupId,memberId:transfer.memberId})
  assert.deepEqual((await f.list(member)).groups,[])
  assert.equal((await f.request(user,transfer)).transfer.duplicate,true)
  assert.equal((await f.wallet(member)).walletBalanceCents,0)
  assert.deepEqual(await f.receipts(member),[received])
  await f.request(user,{...transfer,requestId:id()},404)
})

test('booking holds, concurrent removals and competing transfers all recheck the same ledger before commit',async()=>{
  for (const action of ['book','remove','send']) {
    const f=fixture(99_999)
    const transfer=await f.setup()
    await f.request(user,{...transfer,amountCents:starting+1},409)
    f.interrupt(async()=>{
      if (action==='book') await f.book(user)
      if (action==='remove') await f.request(user,{action:'removeGroupMember',groupId:transfer.groupId,memberId:transfer.memberId})
      if (action==='send') await f.request(user,{...transfer,amountCents:starting,requestId:id()})
    })
    await f.request(user,transfer,action==='remove'?404:409)
    const balance=await f.wallet(user)
    assert.equal(balance.walletReservedCents,action==='book'?starting:0)
    assert.equal(balance.walletBalanceCents,action==='remove'?starting:0)
    assert.equal((await f.wallet(member)).walletBalanceCents,action==='send'?starting:0)
    assert.equal((await f.receipts(user)).length,action==='send'?1:0)
  }
})
