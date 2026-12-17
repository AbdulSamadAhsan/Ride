import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminGateway} from '../admin/api/admin.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {calculateFare,earningsFor} from '../shared/fare.mjs'
import {referralCode} from '../shared/rewards.mjs'
import {validateRules} from '../shared/rules.mjs'

const token=()=>randomBytes(32).toString('hex')
const account=()=>{const id=token();return {token:id,riderId:id,riderKey:token()}}
const rider=account(),friend=account(),admin={key:token()},driver={token:token(),key:token()}
const standard=0,bike=4,premium=6
const categories=[...defaultCatalog.categories,{...defaultCatalog.categories[standard],id:premium,title:'Premium'}]
const terms=validateRules({
  loyaltyCents:300,referralCents:5000,driverBonusCents:500,riderPassCents:19900,riderPassPercent:11,
  promotions:[{code:'FRIDAY12',percent:12,cap:15000,first:false,schedule:'friday'}],
})
const custom={loyaltyCents:625,referralCents:8250,driverBonusCents:1050,
  promotions:[{code:'ROAM10',percent:22,cap:1150},{code:'FRIDAY12',percent:16}]}
const plan=vehicle=>({pickup:{name:'Markaz',lat:33.7214,lon:73.0558},
  dropoff:{name:'Mall',lat:33.70778,lon:73.04964},riders:1,when:null,vehicle})
const friday=Date.UTC(2026,11,18,8)
const initialBalance=500000

function fixture(vehicle=premium) {
  let time=friday
  const profile=token(),inviter=token(),owner=token()
  let state={rides:[],archives:[],version:0,catalog:{revision:0,categories,rules:terms},
    office:{cases:[],payments:[],topUps:[{id:token().slice(0,32),method:'admin',reference:'TEST',
      profile,amountCents:initialBalance,status:'confirmed',createdAt:time-1}]}}
  const post=makeDispatch({
    now:()=>time,read:async()=>structuredClone(state),
    write:async(rides,version,snapshot)=>{
      if(version!==state.version)return false
      state=structuredClone({...snapshot,rides,version:version+1})
      return true
    },
    accounts:{
      async authorize(role,body){
        if(role==='admin'&&body.key===admin.key)return {}
        if(role==='driver'&&body.token===driver.token&&body.key===driver.key)
          return {owner,driver:{name:'Test',plate:'TEST-01',car:'Silver',vehicle}}
        if(role==='rider')for(const [actor,id] of [[rider,profile],[friend,inviter]]){
          if(actor.token===body.token&&actor.riderKey===body.key)return {profile:id,owner:id}
        }
        return Response.json({error:'Denied'},{status:403})
      },
      referrer:async code=>code===referralCode(inviter)?inviter:undefined,
    },
  })
  const gateway=adminGateway((url,init)=>post(new Request(url,init)))
  async function send(actor,action,fields={},expected=200){
    const service=actor===admin?gateway:post
    const response=await service(new Request('https://roam.invalid/api/dispatch',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...actor,...fields})}))
    const body=await response.json()
    assert.ok([expected].flat().includes(response.status),action+' HTTP '+response.status+' '+(body.error??''))
    return body
  }
  const save=(id,programs,revision=state.catalog.revision,status)=>send(admin,'saveCategoryPrograms',{vehicle:id,programs,revision},status)
  const book=(id,fields={},status)=>send(rider,'create',{plan:plan(id),token:token(),historyToken:rider.token,
    catalogRevision:state.catalog.revision,useWallet:true,...fields},status)
  const checkout=id=>send(rider,'wallet',{checkout:true,vehicle:id})
  const history=actor=>send(actor,'riderHistory')
  async function finish(id,trip){
    await send(driver,'accept',{id})
    await send(driver,'arrive',{id})
    await send(driver,'start',{id})
    const {otp}=await send(rider,'endOtp',{token:trip,id})
    return (await send(driver,'finish',{id,otp})).ride
  }
  return {send,save,book,checkout,history,finish,setTime:t=>{time=t},catalog:()=>state.catalog}
}

test('category reward changes require admin rights and the current catalog revision',async()=>{
  const f=fixture()
  const edit={vehicle:bike,programs:custom,revision:0}
  await f.send(driver,'saveCategoryPrograms',edit,403)
  await f.send(admin,'saveCategoryPrograms',{...edit,key:driver.key},403)
  for(const vehicle of [-1,7,'4',1.5])await f.save(vehicle,custom,0,400)
  for(const programs of [{loyaltyCents:-1},{referralCents:0.5},{driverBonusCents:'500'},{surgePercent:2},
    {promotions:[{code:'PASS',percent:50}]},{promotions:[{code:'UNKNOWN',disabled:true}]},
    {promotions:[{code:'ROAM10',percent:100}]},{promotions:[{code:'ROAM10',cap:-1}]},
    {promotions:[{code:'WELCOME20',first:false,percent:2}]},{promotions:[{code:'FRIDAY12',schedule:'always',percent:50}]}]){
    await f.save(bike,programs,0,400)
  }
  assert.equal(f.catalog().revision,0)
  await f.save(bike,custom)
  await f.save(standard,custom,0,409)
  await f.book(standard,{catalogRevision:0},409)
  assert.equal(f.catalog().revision,1)
  assert.deepEqual(f.catalog().categories,categories)
  assert.deepEqual(f.catalog().rules,terms)
  assert.deepEqual((await f.send(admin,'adminOverview')).catalog,f.catalog())
})

test('same-template categories use independent offers and settle the accepted terms once through repricing',async()=>{
  const f=fixture()
  await f.save(premium,custom)
  const {rewards:base}=await f.checkout(standard)
  const {rewards:premiumTerms}=await f.checkout(premium)
  assert.deepEqual([base.loyaltyCents,base.referralCents],[300,5000])
  assert.deepEqual([premiumTerms.loyaltyCents,premiumTerms.referralCents],[625,8250])
  const {rewards:invitation}=await f.history(friend)
  assert.equal(invitation.referralByCategory.find(row=>row.title==='Premium').referralCents,8250)
  assert.equal(invitation.referralByCategory.find(row=>row.title==='Standard').referralCents,5000)
  const trip=token()
  const {ride}=await f.book(premium,{token:trip,promoCode:'ROAM10',referralCode:invitation.code,
    vehicle:standard,loyaltyCents:1,driverBonusCents:999999,discountCents:1})
  const fare=calculateFare(plan(premium),categories[premium])
  assert.equal(ride.quoteDiscountCents,1150)
  assert.equal(ride.quoteCents,fare.totalCents-1150)
  assert.equal((await f.checkout(premium)).walletReservedCents,ride.quoteCents)
  await f.save(premium,{})
  const net=earningsFor(premium,fare.subtotalCents,false,categories[premium]).netCents+1050
  const [offer]=(await f.send(driver,'list')).rides
  assert.equal(offer.earnings.netCents,net)
  assert.equal(offer.earnings.bonusCents,1050)
  const paid=await f.finish(ride.id,trip)
  assert.equal(paid.earnings.netCents,net)
  assert.equal(paid.fare.discountCents,1150)
  const receipt=await f.history(rider)
  assert.equal(receipt.rides[0].fare.loyaltyCents,625)
  assert.equal(receipt.walletBalanceCents,initialBalance-ride.quoteCents+625)
  assert.equal((await f.history(friend)).walletBalanceCents,8250)
  assert.equal((await f.send(driver,'driverFunds')).netCents,net)
  assert.equal((await f.checkout(premium)).rewards.loyaltyCents,300)
  const next=await f.book(premium,{promoCode:'ROAM10'})
  assert.equal(next.ride.quoteDiscountCents,Math.round(fare.totalCents*0.10))
  assert.equal((await f.send(driver,'list')).rides[0].earnings.bonusCents,500)
})

test('zero rewards and disabled codes affect only the chosen category and leave PASS independent',async()=>{
  const f=fixture(bike)
  await f.save(bike,{loyaltyCents:0,driverBonusCents:0,referralCents:0,promotions:[{code:'ROAM10',disabled:true}]})
  const rewards=(await f.checkout(bike)).rewards
  assert.ok(!rewards?.loyaltyCents&&!rewards?.referralCents&&!rewards?.eligible)
  assert.equal((await f.checkout(standard)).rewards.referralCents,5000)
  await f.book(bike,{referralCode:(await f.history(friend)).rewards.code},400)
  await f.book(bike,{promoCode:'ROAM10'},[400,409])
  await f.send(rider,'buyRiderPass',{amountCents:19900,percent:11,confirmed:true,requestId:token().slice(0,32),expectedBalanceCents:initialBalance})
  const trip=token()
  const {ride}=await f.book(bike,{token:trip,promoCode:'PASS'})
  assert.equal(ride.quoteDiscountCents,Math.round(calculateFare(plan(bike)).totalCents*0.11))
  const paid=await f.finish(ride.id,trip)
  assert.ok(!paid.earnings.bonusCents)
  assert.equal((await f.checkout(bike)).walletBalanceCents,initialBalance-19900-ride.quoteCents)
  const next=await f.book(standard,{promoCode:'ROAM10'})
  assert.equal(next.ride.quoteDiscountCents,Math.round(calculateFare(plan(standard)).totalCents*0.10))
})

test('custom discount inherits schedule and revised cap while unrelated category edits preserve overrides',async()=>{
  const f=fixture()
  await f.save(premium,custom)
  f.setTime(friday-86400000)
  await f.book(premium,{promoCode:'FRIDAY12'},409)
  await f.send(admin,'saveCategory',{revision:1,category:{...categories[premium],title:'Executive'}})
  await f.send(admin,'saveRules',{revision:2,rules:{...terms,promotions:[{...terms.promotions[0],cap:567}]}})
  f.setTime(friday)
  assert.equal((await f.checkout(premium)).rewards.loyaltyCents,625)
  const {ride}=await f.book(premium,{promoCode:'FRIDAY12'})
  assert.equal(ride.quoteDiscountCents,567)
})

test('first-ride discount can change for a category without resetting eligibility on a different category',async()=>{
  const f=fixture(standard)
  await f.save(standard,{promotions:[{code:'WELCOME20',percent:14}]})
  const trip=token()
  const {ride}=await f.book(standard,{token:trip,promoCode:'welcome20'})
  assert.equal(ride.quoteDiscountCents,Math.round(calculateFare(plan(standard)).totalCents*0.14))
  await f.finish(ride.id,trip)
  await f.book(bike,{promoCode:'WELCOME20'},409)
})

test('category referrals can be the only active invitation, even with the fleet reward switched off',async()=>{
  const f=fixture()
  await f.send(admin,'saveRules',{revision:0,rules:{...terms,referralCents:0,loyaltyCents:0}})
  await f.save(premium,{referralCents:3000})
  const {rewards}=await f.history(friend)
  assert.ok(rewards.code)
  assert.equal(rewards.referralByCategory.find(r=>r.title==='Premium').referralCents,3000)
  assert.equal(rewards.referralByCategory.find(r=>r.title==='Bike').referralCents,0)
  await f.book(bike,{referralCode:rewards.code},400)
  const trip=token()
  const {ride}=await f.book(premium,{token:trip,referralCode:rewards.code})
  await f.finish(ride.id,trip)
  assert.equal((await f.history(friend)).walletBalanceCents,3000)
})

test('deleting and reusing a campaign code drops its old override while other fields continue to follow the fleet',async()=>{
  const f=fixture()
  await f.save(premium,{driverBonusCents:111,promotions:[{code:'FRIDAY12',disabled:true},{code:'WELCOME20',cap:999}]})
  await f.send(admin,'saveRules',{revision:1,rules:{...terms,loyaltyCents:200,promotions:[]}})
  const {catalog}=await f.send(admin,'saveRules',{revision:2,rules:terms})
  assert.deepEqual(catalog.categoryPrograms[premium],{driverBonusCents:111,promotions:[{code:'WELCOME20',cap:999}]})
  const {ride}=await f.book(premium,{promoCode:'FRIDAY12'})
  assert.equal(ride.quoteDiscountCents,Math.round(calculateFare(plan(premium),categories[premium]).totalCents*0.12))
  assert.equal((await f.send(driver,'list')).rides[0].earnings.bonusCents,111)
})

test('simultaneous owner edits share a revision and only one can commit before refreshing',async()=>{
  const f=fixture()
  const save=id=>f.save(id,custom,0,[200,409])
  const [first,second]=await Promise.all([save(bike),save(premium)])
  assert.equal([first,second].filter(r=>r.catalog).length,1)
  assert.equal(f.catalog().revision,1)
  assert.equal(Object.keys(f.catalog().categoryPrograms).length,1)
  await f.save(first.catalog?premium:bike,custom)
  assert.equal(f.catalog().revision,2)
  assert.equal(Object.keys(f.catalog().categoryPrograms).length,2)
  await f.save(premium,{})
  assert.equal((await f.checkout(bike)).rewards.loyaltyCents,625)
  assert.equal((await f.checkout(premium)).rewards.loyaltyCents,300)
})
