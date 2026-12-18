import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {makeAccounts,memoryAccounts} from '../shared/accounts.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {emptyRules} from '../shared/rules.mjs'
import {bookRewards,rewardOffer,referralCode,withRewards} from '../shared/rewards.mjs'
import {walletState} from '../shared/totals.mjs'
import {makeStore} from '../shared/store.mjs'

const secret=()=>randomBytes(32).toString('hex')
const time=Date.UTC(2026,10,1)
const enabled={...emptyRules,loyaltyCents:1210,driverBonusCents:2345,referralCents:4321}
const plan={pickup:{name:'Private pickup',lat:31.77,lon:74.41},dropoff:{name:'Library',lat:31.80,lon:74.40},when:null,riders:1,vehicle:0}
const rider=({token,key})=>({riderId:token,riderKey:key})
const account=s=>({...rider(s),token:s.token})

async function setup() {
  let version=0,rides=[],office,catalog={...defaultCatalog,rules:enabled}
  const storage=memoryAccounts()
  const accounts=makeAccounts({storage,now:()=>time})
  const service=makeDispatch({accounts,now:()=>time,
    read:async()=>structuredClone({rides,office,catalog,version,archives:[]}),
    write:async(next,expected,snapshot)=>{
      if(expected!==version) return false
      rides=structuredClone(next)
      office=structuredClone(snapshot.office)
      version++
      return true
    }})
  async function send(body,status=200) {
    const response=await service(new Request('https://dispatch.invalid/api/dispatch',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}))
    const raw=await response.text()
    assert.equal(response.status,status,body.action+' '+JSON.parse(raw).error)
    assert.doesNotMatch(raw,/"(?:referrer|profile|historyOwner|driverHash|owner)":/)
    return JSON.parse(raw)
  }
  const register=name=>send({action:'registerRider',name,email:name+'@example.test',password:secret()})
  const a=await register('Sana'), b=await register('Ali')
  const d=await send({action:'registerDriver',cnic:'12345-1234567-1',email:'driver@example.test',password:secret(),
    driver:{name:'Sam',car:'Silver Alto',plate:'LHR-104',vehicle:0}})
  const history=(s,extra={})=>send({action:'riderHistory',...account(s),...extra})
  const wallet=s=>send({action:'wallet',...account(s),checkout:true})
  const book=(s,token,extra={},status)=>send({action:'create',token,plan,...rider(s),historyToken:s.token,...extra},status)
  const drive=(action,id,extra={})=>send({action,id,token:d.token,key:d.key,...extra})
  const finish=async(s,token,id)=>{
    await drive('arrive',id)
    await drive('start',id)
    const {otp}=await send({action:'endOtp',...rider(s),token,id})
    return (await drive('finish',id,{otp})).ride
  }
  const setRules=rules=>{catalog={...catalog,rules}}
  const fund=async(s,amountCents)=>{
    const profile=(await storage.read(false)).data.riders.find(r=>r.id===s.token).profile
    office={payments:[],cases:[],topUps:[{profile,method:'bank',status:'confirmed',amountCents}]}
  }
  return {a,b,send,wallet,book,history,finish,drive,setRules,fund,records:()=>structuredClone(rides)}
}

test('paid collection credits eligible parties once using the booking terms and no private identifiers',async()=>{
  const f=await setup()
  const {a,b}=f
  const {rewards}=await f.history(b)
  assert.match(rewards.code,/^RM[A-F0-9]{12}$/)
  const token=secret()
  const {ride:{id,quoteCents}}=await f.book(a,token,{referralCode:rewards.code.toLowerCase(),driverBonusCents:9e5})
  const [raw]=f.records()
  const quoted=raw.earnings.netCents+enabled.driverBonusCents
  assert.equal(raw.earnings.bonusCents,undefined)
  assert.equal((await f.book(a,token)).ride.id,id)
  assert.equal((await f.wallet(a)).rewards.eligible,false)
  const accepted=await f.drive('accept',id)
  assert.equal(accepted.ride.earnings.netCents,quoted)
  assert.equal(accepted.ride.earnings.bonusCents,enabled.driverBonusCents)
  f.setRules(emptyRules)
  const unpaid=await f.finish(a,token,id)
  assert.equal(unpaid.fare.totalCents,quoteCents)
  assert.equal(unpaid.fare.paidAt,undefined)
  assert.equal((await f.drive('driverFunds')).netCents,0)
  assert.equal((await f.wallet(a)).walletBalanceCents,0)
  assert.equal((await f.wallet(b)).walletBalanceCents,0)
  const collect=()=>f.drive('collect',id,{method:'cash'})
  const [one,two]=await Promise.all([collect(),collect()])
  assert.deepEqual(one,two)
  assert.equal(one.ride.earnings.netCents,quoted)
  assert.equal(one.ride.fare.loyaltyCents,undefined)
  assert.equal((await f.drive('driverFunds')).weeks[0].bonusCents,enabled.driverBonusCents)
  assert.equal((await f.drive('driverFunds')).netCents,quoted)
  const invited=await f.history(a,{walletOnly:true})
  assert.equal(invited.walletBalanceCents,enabled.loyaltyCents)
  assert.equal(invited.rides[0].fare.loyaltyCents,enabled.loyaltyCents)
  assert.equal(invited.rides[0].fare.referralRewardCents,enabled.referralCents)
  const referrer=await f.history(b,{walletOnly:true})
  assert.equal(referrer.walletBalanceCents,enabled.referralCents)
  assert.deepEqual(referrer.referralCredits,[{status:'referral',amountCents:enabled.referralCents,createdAt:time}])
  assert.deepEqual(referrer.rides,[])
  assert.equal(referrer.rewards,undefined)
  assert.ok(!JSON.stringify(referrer).includes(id))
  f.setRules(enabled)
  assert.equal((await f.wallet(a)).rewards.eligible,false)
  await f.book(a,secret(),{referralCode:rewards.code},400)
  const next=await f.book(b,secret())
  assert.equal(next.ride.walletReservedCents,enabled.referralCents)
  assert.equal((await f.wallet(b)).walletBalanceCents,0)
})

test('a wallet-paid ride pays instantly, a cancellation restores eligibility, and guest or self referrals fail',async()=>{
  const f=await setup()
  const {a,b}=f
  const code=(await f.wallet(b)).rewards.code
  const self=(await f.wallet(a)).rewards.code
  for(const referralCode of [self,'invalid','RM000000000000',42]) await f.book(a,secret(),{referralCode},400)
  await f.book(a,secret(),{guest:{name:'Amna'},referralCode:code},400)
  await f.send({action:'create',token:secret(),plan,referralCode:code},400)
  f.setRules(emptyRules)
  await f.book(a,secret(),{referralCode:code},400)
  assert.equal((await f.wallet(a)).rewards,undefined)
  f.setRules(enabled)
  const first=secret(), token=secret()
  await f.book(a,first,{referralCode:code})
  await f.send({action:'cancel',token:first,...rider(a)})
  assert.equal((await f.wallet(a)).rewards.eligible,true)
  assert.equal((await f.wallet(b)).walletBalanceCents,0)
  await f.fund(a,1000000)
  const {ride:{id,quoteCents}}=await f.book(a,token,{referralCode:code,useWallet:true})
  await f.drive('accept',id)
  const paid=await f.finish(a,token,id)
  assert.equal(paid.fare.method,'wallet')
  assert.equal(paid.earnings.bonusCents,enabled.driverBonusCents)
  assert.equal((await f.wallet(a)).walletBalanceCents,1000000-quoteCents+enabled.loyaltyCents)
  assert.equal((await f.wallet(b)).walletBalanceCents,enabled.referralCents)
  await f.drive('collect',id,{method:'cash'})
  assert.equal((await f.wallet(b)).walletBalanceCents,enabled.referralCents)
})

test('programs default off, previous guest bookings are separate from first personal trips',async()=>{
  const profile=secret(),friend=secret()
  const records=[{status:'completed',guest:{name:'Passenger'}}]
  assert.equal(rewardOffer(undefined,profile,records,time),undefined)
  assert.deepEqual(await bookRewards({profile,records,time}),{})
  assert.deepEqual(await bookRewards({rules:enabled,records,time}),{rewards:{driverBonusCents:enabled.driverBonusCents}})
  const resolve=async()=>friend
  const booking=await bookRewards({profile,records,time,rules:enabled,code:referralCode(friend),resolve})
  assert.equal(booking.rewards.referrer,friend)
  assert.equal(rewardOffer(enabled,profile,[{status:'completed'}],time).eligible,false)
})

test('a referral remains payable and discoverable when the source receipt archives before cash collection',async()=>{
  const referrer=secret(),invitee=secret(),stranger=secret()
  const id=secret().slice(0,24)
  const root='dispatch/pk/active-v1.json'
  const files=new Map([[root,JSON.stringify({archives:[],rides:[]})]])
  const store=makeStore({
    get:async path=>({stream:new Response(files.get(path)).body}),
    put:async (path,body)=>{files.set(path,body)},
    head:async()=>({etag:'version'}),now:()=>time})
  const snapshot=await store.read(true)
  const ride={id,historyOwner:invitee,status:'completed',expiresAt:1,fare:{},rewards:{referrer,referralCents:700}}
  const others=Array.from({length:256},(_,i)=>({id:String(i),status:'expired',expiresAt:i+2,historyOwner:stranger}))
  assert.ok(await store.write([ride,...others],snapshot.version,snapshot))
  const balance=async profile=>{
    const {rides}=await store.read(false,{action:'riderHistory',profile})
    return walletState(withRewards([],rides,profile),time).walletBalanceCents
  }
  assert.equal(await balance(referrer),0)
  const archive=await store.read(true,{action:'collect',id})
  assert.notEqual(archive.path,root)
  archive.rides.find(r=>r.id===id).fare.paidAt=time
  assert.ok(await store.write(archive.rides,archive.version,archive))
  assert.equal(await balance(referrer),700)
  assert.equal(await balance(stranger),0)
})
