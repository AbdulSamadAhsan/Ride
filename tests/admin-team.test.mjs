import test from 'node:test'
import assert from 'node:assert/strict'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'

const owner={email:'owner@example.test',password:'test-owner-only'}
const ownerHash=passwordRecord(owner.password)
const memberPassword='test-member-only'
const roleNames=['verification','support','finance']
const now=()=>Date.UTC(2026,11,18,12)
const synthetic={type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQAAAABazTCJAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC'}
const rideId='a'.repeat(24)
const office={
  cases:[],
  payments:[{id:'payment',plate:'ABC-990',method:'cash',reference:'Cash-receipt',amountCents:1200,status:'pending',createdAt:now()},
    {id:'private-payment',plate:'ABC-999',method:'cash',reference:'private-ref',amountCents:1234,status:'confirmed'}],
  driverReports:[{id:'report',rideId,driver:'Driver',driverHash:'b'.repeat(64),plate:'ABC-990',topic:'conduct',
    status:'pending',description:'Driver conduct report',createdAt:now()}],
  topUps:[{id:'request',profile:'abcdefg',amountCents:2200,method:'bank',reference:'Bank-ref',status:'pending',createdAt:now(),
    note:'private-note',account:{title:'Company account',bank:'Test Bank',number:'123456789'}},
    {id:'private-topup',profile:'abcdefg',amountCents:1200,method:'admin',status:'confirmed',note:'private-note'}],
}
async function fixture(){
  let time=Date.UTC(2026,11,18,12)
  const now=()=>time
  const storage=memoryAccounts()
  const state={version:0,rides:[{id:rideId,status:'cancelled',riderName:'Test Rider',plan:{vehicle:0},createdAt:now(),expiresAt:now()}],office:structuredClone(office)}
  const accounts=makeAccounts({storage,adminEmail:owner.email,adminPassword:await ownerHash,now})
  const dispatch=makeDispatch({accounts,now,read:async()=>structuredClone(state),write:async(rides,version,snapshot)=>{
    if(version!==state.version)return false
    state.version++
    state.rides=rides
    state.office=snapshot.office
    return true
  }})
  const gateway=adminGateway((url,options)=>dispatch(new Request(url,options)))
  async function send(body,expected=200,direct=false){
    const res=await (direct?dispatch:gateway)(new Request('https://local.invalid/api',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
    }))
    const raw=await res.text()
    assert.ok([].concat(expected).includes(res.status),body.action+' HTTP '+res.status)
    assert.doesNotMatch(raw,/passwordHash|sessionHash|ciphertext|test-member-only|test-owner-only|private-note|private-payment|private-topup|driverHash|adminSecurity|cookieHash/)
    if(!['registerDriver','loginAdmin'].includes(body.action))assert.doesNotMatch(raw,/"(token|key|password|secret|sealed)"/)
    assert.match(res.headers.get('cache-control'),/no-store/)
    return JSON.parse(raw)
  }
  const {key}=await send({action:'loginAdmin',...owner})
  const team=role=>({action:'createStaff',key,role,name:'QA '+role,email:role+'@example.test',password:owner.password,newPassword:memberPassword})
  const login=role=>({action:'loginAdmin',email:team(role).email,password:memberPassword})
  async function add(role){
    const {staff}=await send(team(role))
    const user=staff.find(s=>s.role===role)
    assert.deepEqual(Object.keys(user).sort(),['createdAt','email','id','name','role'])
    const auth=await send(login(role))
    assert.equal(auth.staffRole,role)
    assert.equal(auth.name,user.name)
    return {...user,key:auth.key}
  }
  return {send,add,team,login,key,state,nextMinute:()=>{time+=60001}}
}

test('owner controls named staff creation, permissions are server-side and revocation ends all access',async()=>{
  const {send,key,team,login,add,nextMinute}=await fixture()
  assert.deepEqual((await send({action:'adminTeam',key})).staff,[])
  await send(team('owner'),400)
  await send({...team('support'),password:'incorrect'},400)
  await send({...team('support'),newPassword:'short'},400)
  await send({...team('support'),email:owner.email},409)
  for(const role of roleNames) {
    nextMinute()
    const member=await add(role)
    const resumed=await send({action:'resumeAdmin',key:member.key,staffRole:'owner'})
    assert.equal(resumed.staffRole,role)
    assert.equal(resumed.name,member.name)
    assert.equal(resumed.key,undefined)
    for(const action of ['adminOverview','adminAccounts','adminRegisterDriver','adminWallet','adminCreditWallet','adminEndOtp','adminFinish',
      'setSuspension','saveCategory','saveRules','saveCategoryPrograms','adminRefundRide','reviewPayout','reviewCase','saveTopUpAccounts','publishBulletin',
      'adminSecurity','adminTeam','changeAdminPassword','createStaff','revokeStaff','startAdminTotp','disableAdminTotp']) {
      await send({action,key:member.key,accountId:'a'.repeat(16),staffRole:'owner',password:owner.password},[401,403],true)
    }
    await send({action:'office',key:member.key},[401,403],true)
    const another=await send(login(role))
    await send({action:'revokeStaff',key,id:member.id,password:owner.password})
    await send({action:'resumeAdmin',key:member.key},401)
    for(const session of [member,another])await send({action:role==='verification'?'adminDocuments':'staffQueue',key:session.key},[401,403])
    await send(login(role),401)
  }
  assert.equal((await send({action:'adminTeam',key})).staff.length,0)
})

test('support and finance receive separate pending queues and no unrelated fields from their decision endpoints',async()=>{
  const {send,add}=await fixture()
  const support=await add('support'),finance=await add('finance')
  const queue=member=>send({action:'staffQueue',key:member.key,staffRole:'owner'},200,true)
  const supportQueue=await queue(support)
  assert.deepEqual(Object.keys(supportQueue),['driverReports'])
  assert.equal(supportQueue.driverReports.length,1)
  const financeQueue=await queue(finance)
  assert.deepEqual(Object.keys(financeQueue).sort(),['payments','topUps'])
  assert.equal(financeQueue.topUps.length,1)
  assert.equal(financeQueue.payments.length,1)
  assert.ok(!JSON.stringify(financeQueue).includes('Driver conduct'))
  for(const member of [finance,support]) {
    for(const action of ['adminDocuments','viewDocument','reviewDocument'])await send({action,key:member.key},401)
  }
  const report={action:'reviewDriverReport',id:'report',decision:'resolved',resolution:'Issue reviewed with the driver.'}
  const payment={action:'reviewPayment',id:'payment',decision:'confirmed'}
  const topUp={action:'reviewTopUp',id:'request',decision:'confirmed'}
  await send({...report,key:finance.key},401)
  for(const item of [payment,topUp,{action:'reviewCashTopUp'}])await send({...item,key:support.key},401)
  assert.deepEqual(await send({...report,key:support.key}),{ok:true})
  assert.deepEqual(await send({...payment,key:finance.key}),{ok:true})
  assert.deepEqual(await send({...topUp,key:finance.key}),{ok:true})
  assert.deepEqual(await queue(support),{driverReports:[]})
  assert.deepEqual(await queue(finance),{payments:[],topUps:[]})
})

test('verification reviewers can view pending documents only and cannot access finance or driver reports',async()=>{
  const {send,add,key:ownerKey}=await fixture()
  const {key}=await add('verification')
  const driver=await send({action:'registerDriver',cnic:'12345-1234567-1',email:'driver@example.test',password:'test-driver-only',
    driver:{name:'QA',car:'Blue vehicle',plate:'ABC-490',vehicle:0}},200,true)
  const upload=await send({action:'uploadDocument',kind:'cnic',token:driver.token,key:driver.key,files:[synthetic]},200,true)
  const {id}=upload.documents[0]
  const list=await send({action:'adminDocuments',key})
  assert.equal(list.documents.length,1)
  assert.ok(!JSON.stringify(list).includes(synthetic.data))
  assert.deepEqual(await send({action:'viewDocument',key,id,index:0}),synthetic)
  for(const action of ['staffQueue','reviewPayment','reviewDriverReport','reviewTopUp','reviewCashTopUp'])await send({action,key},401)
  await send({action:'reviewDocument',key,id,decision:'approved'})
  assert.equal((await send({action:'adminDocuments',key})).documents.length,0)
  await send({action:'viewDocument',key,id,index:0},404)
  assert.deepEqual(await send({action:'viewDocument',key:ownerKey,id,index:0}),synthetic)
})
