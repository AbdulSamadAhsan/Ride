import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {completeSplit,splitView} from '../shared/split-payments.mjs'
import {guestBalance,bookingWalletPaid,remainingCash,splitAmounts,splitWalletTotal,walletState} from '../shared/totals.mjs'
import {calculateFare} from '../shared/fare.mjs'
import {driverFunds} from '../shared/funds.mjs'
import {refundRide,transferView} from '../shared/top-ups.mjs'
import {financeRows,historyCSV,monthlyReceipts,spending} from '../src/ride-tools.mjs'
import {adminOverview} from '../shared/admin.mjs'
import {money} from '../admin/src/model.js'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'

const secret=()=>randomBytes(32).toString('hex')
const plan={pickup:{name:'Empress Market',lat:24.8632,lon:67.0298},
  dropoff:{name:'Clifton',lat:24.81,lon:67.03},vehicle:0,riders:3,when:null}
const high=200000
const minute=60_000

function fixture({balances=[high,high,high],guest=false}={}) {
  const riders=balances.map((_,i)=>({profile:secret(),owner:secret(),token:secret(),key:secret(),name:'Passenger '+i}))
  const drivers=['A','B'].map(name=>({owner:secret(),token:secret(),key:secret(),
    driver:{name,plate:'ISB-'+name,vehicle:0,car:'White Alto'}}))
  const auth=a=>({token:a.token,key:a.key})
  const accounts={authorize:async(role,body)=>{
    const users=role==='rider'?riders:drivers
    return users.find(u=>u.token===body.token && u.key===body.key) ?? Response.json({error:'Sign in'},{status:401})
  }}
  let time=Date.UTC(2026,11,18,9),beforeWrite
  const now=()=>time
  const topUps=riders.map((r,i)=>({id:secret(),method:'admin',profile:r.profile,status:'confirmed',amountCents:balances[i]}))
  let data={rides:[],version:0,archives:[],catalog:{...defaultCatalog,rules:{driverBonusCents:1500}},
    office:{cases:[],payments:[],topUps}}
  const dispatch=makeDispatch({accounts,now,read:async()=>structuredClone(data),
    write:async(rides,version,snapshot)=>{
      if(beforeWrite) {
        const fn=beforeWrite
        beforeWrite=undefined
        await fn()
      }
      if(version!==data.version)return false
      data=structuredClone({...snapshot,rides,version:version+1})
      return true
    }})
  const send=async(body,expected=200)=>{
    const response=await dispatch(new Request('https://roam.invalid/api/dispatch',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
    const raw=await response.text()
    assert.doesNotMatch(raw,/"(?:profile|owner|driverHash|riderKey|historyOwner|accountRequest|sessionHash|inviteHash|riderId)":/)
    const result=JSON.parse(raw)
    assert.equal(response.status,expected,body.action+' '+(result.error??''))
    return result
  }
  const customer=({token,key})=>({token,riderId:token,riderKey:key})
  const trip={...(guest?{}:customer(riders[0])),token:secret()}
  const book=(extra={},expected)=>send({action:'create',...trip,historyToken:riders[0].token,plan,splitFare:true,...extra},expected)
  const rider=(index,action,fields={},expected)=>send({action,...customer(riders[index]),...fields},expected)
  const drive=(action,fields={},expected,index=0)=>send({action,...auth(drivers[index]),id:data.rides[0].id,...fields},expected)
  const status=async()=>(await send({...trip,action:'status'})).ride
  const complete=async(fields={})=>{
    const {ride:{id}}=await book(fields)
    await drive('accept')
    await drive('arrive')
    await drive('start')
    const {otp}=await send({...trip,action:'endOtp',id})
    const result=await drive('finish',{otp})
    assert.ok(result.ride.split)
    assert.doesNotMatch(JSON.stringify(result),/inviteCode/)
    return status()
  }
  const review=async(index,inviteCode,expected)=>rider(index,'reviewSplit',{inviteCode},expected)
  const payment=async(index,inviteCode)=>{
    const {quote}=await review(index,inviteCode)
    assert.deepEqual(Object.keys(quote).sort(),['amountCents','number','reference','remainingCents','until','walletBalanceCents'])
    return {inviteCode,confirmed:true,expectedCents:quote.amountCents,expectedRemainingCents:quote.remainingCents,
      expectedBalanceCents:quote.walletBalanceCents}
  }
  const cash=(number,amount,expected)=>drive('collectSplit',{number,expectedCents:amount,confirmed:true},expected)
  const wallet=async index=>(await rider(index,'wallet')).walletBalanceCents
  return {send,rider,book,complete,drive,status,now,wallet,cash,review,payment,riders,queue:()=>data,
    race:fn=>beforeWrite=fn,advance:ms=>time+=ms}
}

test('splits preserve every paisa and put prior fees and the tip on the booking share',()=>{
  const fare={totalCents:12002,priorFeeCents:1501,bookingTipCents:500}
  assert.deepEqual(splitAmounts(fare,3),[5335,3334,3333])
  assert.equal(splitWalletTotal(fare,3),5335)
  for (let n=2;n<=6;n++)for(let amount=n;amount<100;amount++) {
    const amounts=splitAmounts({totalCents:amount},n)
    assert.equal(amounts.reduce((a,b)=>a+b),amount)
    assert.ok(Math.max(...amounts)-Math.min(...amounts)<=1)
  }
  const ride={status:'completed',splitFare:true,fare:{...fare,walletPaidCents:5900},plan,expiresAt:100}
  completeSplit(ride,100)
  assert.equal(ride.fare.walletPaidCents,5335)
  assert.equal(splitView(ride,true,101).split.shares[0].walletCents,5335)
})

test('reservation covers just the booking share and each passenger can settle their own wallet once',async()=>{
  const f=fixture()
  const total=calculateFare(plan).totalCents
  const [a,b,c]=splitAmounts({totalCents:total},3)
  await f.book({useWallet:true,expectedWalletCents:total},409)
  const ride=await f.complete({useWallet:true,expectedWalletCents:a})
  assert.equal(ride.fare.walletPaidCents,a)
  assert.equal(await f.wallet(0),high-a)
  const [,p,q]=ride.split.shares
  const history=await f.rider(0,'riderHistory')
  assert.equal(history.rides[0].split.shares[1].inviteCode,p.inviteCode)
  const pay=await f.payment(1,p.inviteCode)
  await f.rider(1,'paySplit',{...pay,expectedCents:1},409)
  await f.rider(1,'paySplit',{...pay,confirmed:false},409)
  const debit=await f.rider(1,'paySplit',pay)
  assert.equal(debit.payment.amountCents,b)
  assert.deepEqual(await f.rider(1,'paySplit',pay),debit)
  assert.equal(await f.wallet(1),high-b)
  await f.review(1,q.inviteCode,409)
  const other=await f.payment(2,q.inviteCode)
  await f.rider(2,'paySplit',other)
  assert.equal(await f.wallet(2),high-c)
  assert.equal(await f.wallet(0),high-a)
  const paid=await f.status()
  assert.equal(paid.fare.method,'wallet')
  assert.equal(paid.fare.walletPaidCents,total)
  assert.equal(bookingWalletPaid(paid.fare),a)
  assert.equal(paid.fare.paidAt,f.now())
  assert.doesNotMatch(JSON.stringify(paid),/inviteCode/)
  const entries=(await f.rider(1,'riderHistory')).topUps
  assert.equal(entries[0].method,'split')
  assert.equal(entries[0].amountCents,-b)
  assert.doesNotMatch(JSON.stringify(entries),/inviteCode|pickup|dropoff|rideId/)
  assert.equal((await f.drive('splitDriverStatus')).ride.earnings.bonusCents,1500)
  const data=f.queue()
  assert.equal(driverFunds(data.rides,[],f.now()).heldCents,0)
  assert.equal(transferView(data.office).topUps.some(t=>t.method==='split'),false)
  assert.equal(financeRows([paid])[0].total,a)
})

test('partial wallets, cash by share and covering the rest settle just the outstanding balance',async()=>{
  const f=fixture({balances:[1000,1234,0]})
  const ride=await f.complete()
  const [a,b,c]=ride.split.shares
  assert.equal(a.walletCents,1000)
  assert.equal(await f.wallet(0),0)
  const quote=await f.payment(1,b.inviteCode)
  assert.equal(quote.expectedRemainingCents,b.amountCents-1234)
  await f.rider(1,'paySplit',quote)
  assert.equal(await f.wallet(1),0)
  await f.drive('collect',{method:'cash'},409)
  await f.cash(2,b.amountCents,409)
  const cash=await f.cash(2,b.amountCents-1234)
  assert.equal(cash.ride.fare.paidAt,undefined)
  assert.deepEqual(await f.cash(2,b.amountCents-1234),cash)
  const due=remainingCash(cash.ride.fare)
  assert.equal(due,a.amountCents-1000+c.amountCents)
  const {ride:paid}=await f.cash('all',due)
  assert.equal(paid.fare.method,'cash')
  assert.equal(paid.fare.splitCashCents,ride.fare.totalCents-2234)
  assert.equal(paid.split.shares[2].covered,true)
  assert.equal(remainingCash(paid.fare),0)
  await f.cash('all',due,409)
  await f.review(2,c.inviteCode,404)
  assert.equal(driverFunds(f.queue().rides,[],f.now()).heldCents,paid.fare.splitCashCents)
  const row=financeRows([paid])[0]
  assert.equal(row.total,a.amountCents+c.amountCents)
  assert.equal(row.wallet,1000)
})

test('a racing cash confirmation and wallet payment cannot settle one share twice in either order',async()=>{
  for(const walletFirst of [true,false]){
    const f=fixture()
    const ride=await f.complete()
    const b=ride.split.shares[1]
    const fields=await f.payment(1,b.inviteCode)
    const pay=status=>f.rider(1,'paySplit',fields,status)
    const cash=status=>f.cash(2,b.amountCents,status)
    if(walletFirst) {
      f.race(()=>pay())
      await cash(409)
    } else {
      f.race(()=>cash())
      await pay(404)
    }
    const state=await f.status()
    assert.equal(remainingCash(state.fare),ride.fare.totalCents-b.amountCents)
    assert.equal(await f.wallet(1),walletFirst ? high-b.amountCents : high)
  }
})

test('only eligible riders may pay and only the assigned driver can collect, with cash available after expiry',async()=>{
  const f=fixture({guest:true})
  await f.book({plan:{...plan,riders:1}},400)
  await f.book({splitFare:'yes'},400)
  await f.book({bidPercent:95},400)
  const ride=await f.complete()
  const code=ride.split.shares[1].inviteCode
  await f.send({action:'reviewSplit',token:secret(),inviteCode:code},403)
  f.riders[1].suspended=true
  await f.review(1,code,403)
  f.riders[1].suspended=false
  await f.review(2,'unknown',400)
  await f.drive('splitDriverStatus',{},404,1)
  await f.drive('collectSplit',{number:1,expectedCents:3000,confirmed:true},404,1)
  f.advance(30*minute)
  assert.doesNotMatch(JSON.stringify(await f.status()),/inviteCode/)
  await f.review(1,code,404)
  assert.equal((await f.cash('all',ride.fare.totalCents)).ride.fare.paidAt,f.now())
})

test('the original booker cannot redeem a code and stale wallet quotes fail closed',async()=>{
  const f=fixture()
  const ride=await f.complete()
  const code=ride.split.shares[1].inviteCode
  await f.review(0,code,403)
  const fields=await f.payment(1,code)
  f.queue().office.topUps[1].amountCents-=1000
  await f.rider(1,'paySplit',fields,409)
  assert.equal(await f.wallet(1),high-1000)
  assert.equal(remainingCash((await f.status()).fare),ride.fare.totalCents)
})

test('partial and full split refunds are proportionate, guarded against duplication and never create wallet value',async()=>{
  for(const partial of [false,true]){
    const f=fixture()
    const {split,fare}=await f.complete({useWallet:true})
    for(const [index,p] of split.shares.entries())if(index) {
      await f.rider(index,'paySplit',await f.payment(index,p.inviteCode))
    }
    const {office,rides}=f.queue()
    const amount=partial ? Math.floor(fare.totalCents/3) : fare.totalCents
    const refund=()=>refundRide(office,rides[0],amount,'Review of ride fare',f.now())
    assert.equal(refund().ok,true)
    assert.equal(refund().status,409)
    const balances=f.riders.map((r,i)=>walletState(i ? [] : rides,f.now(),office.topUps,r.profile).walletBalanceCents)
    assert.equal(balances.reduce((a,b)=>a+b),3*high-fare.totalCents+amount)
    if(!partial) assert.deepEqual(balances,[high,high,high])
    assert.equal(transferView(office).topUps.filter(t=>t.method==='refund')[0].amountCents,amount)
    const personal=f.riders.flatMap(r=>transferView(office,r.profile).topUps.filter(t=>['refund','splitRefund'].includes(t.method)))
    assert.equal(personal.reduce((sum,t)=>sum+t.amountCents,0),amount)
  }
})

test('admin cash due matches the driver as split cash and passenger wallet payments arrive',async()=>{
  const f=fixture({balances:[0,high,0]})
  const initial=await f.complete()
  const [booker,passenger,cash]=initial.split.shares
  const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true},logLevel:'silent'})
  try {
    const {Details}=await server.ssrLoadModule('/admin/src/Records.jsx')
    const check=async expected=>{
      const data=adminOverview(f.queue(),f.now())
      const item=data.rides[0]
      const {ride}=await f.drive('splitDriverStatus')
      assert.equal(remainingCash(ride.fare),expected)
      assert.equal(remainingCash(item),expected)
      assert.doesNotMatch(JSON.stringify(item),/inviteCode|shares|passengerWalletCents/)
      const details=renderToStaticMarkup(createElement(Details,{
        data,selection:{kind:'ride',item},drivers:new Map(data.drivers.map(d=>[d.id,d]))
      })).replace(/<[^>]+>/g,' ').replace(/\s+/g,' ')
      assert.ok(details.includes('Cash collected '+money(item.splitCashCents)))
      if(expected)assert.ok(details.includes('Cash due '+money(expected)))
      else assert.doesNotMatch(details,/Cash due/)
    }
    await f.cash(3,cash.amountCents)
    await check(initial.fare.totalCents-cash.amountCents)
    await f.rider(1,'paySplit',await f.payment(1,passenger.inviteCode))
    await check(booker.amountCents)
    await f.cash(1,booker.amountCents)
    await check(0)
  } finally {await server.close()}
})

test('passenger expenses come from their own wallet, independent of the booker’s ride and later cash collection',async()=>{
  const f=fixture({balances:[1000,high,0]})
  const initial=await f.complete()
  const [a,b,c]=initial.split.shares
  await f.rider(1,'paySplit',await f.payment(1,b.inviteCode))
  const expenses=async index=>{
    const page=await f.rider(index,'riderHistory')
    return financeRows(page.rides,page.topUps)
  }
  const passenger=await expenses(1)
  assert.equal(spending(passenger,[]).wallet,b.amountCents)
  assert.equal(spending(passenger,[]).total,high-await f.wallet(1))
  assert.ok(historyCSV(passenger,[]).includes(initial.id.slice(0,8).toUpperCase()))
  assert.doesNotMatch(JSON.stringify(passenger),/pickup|dropoff|riders|inviteCode|plan|plate|walletBalance/)
  assert.equal(spending(await expenses(0),[],'2026-12').total,1000)
  f.advance(minute)
  await f.cash(1,a.amountCents-1000)
  const before=spending(await expenses(0),[],'2026-12')
  assert.equal(before.total,a.amountCents)
  f.advance(15*24*60*minute)
  await f.cash('all',c.amountCents)
  const booker=await expenses(0)
  assert.deepEqual(spending(booker,[],'2026-12'),before)
  assert.equal(spending(booker,[],'2027-01').total,c.amountCents)
  assert.equal(spending(booker,[]).total+b.amountCents,initial.fare.totalCents)
  assert.equal(monthlyReceipts(booker,'2026-12').length,1)
  assert.deepEqual(await expenses(1),passenger)
})

test('guest tracking shows a single balance only on unsplit rides, including wallet reservations',()=>{
  const ride={guest:{name:'Sam'},quoteCents:69000,plan:{riders:2}}
  assert.equal(guestBalance(ride),69000)
  assert.equal(guestBalance({...ride,walletReservedCents:12000}),57000)
  assert.equal(guestBalance({...ride,walletReservedCents:69000}),0)
  for(const walletReservedCents of [0,12000,34500]) {
    assert.equal(guestBalance({...ride,splitFare:true,walletReservedCents}),undefined)
  }
  assert.equal(guestBalance({...ride,quoteCents:undefined}),undefined)
})
