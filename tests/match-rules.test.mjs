import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminGateway} from '../admin/api/admin.mjs'
import {defaultCatalog} from '../shared/catalog.mjs'
import {emptyRules,validateRules,effectiveCategory,served} from '../shared/rules.mjs'
import {canMatch} from '../shared/matching.mjs'
import {audit,recentActivity} from '../shared/audit.mjs'

const secret=()=>randomBytes(32).toString('hex')
const auth=()=>({key:secret(),token:secret()})
const admin={key:secret()},rider={token:secret()},a=auth(),b=auth()
const plan={pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},when:null,riders:1,vehicle:0}
const start=Date.UTC(2026,11,17,12,0,0)
function fixture(){
  let data={version:0,rides:[],archives:[]},time=start
  const server=makeDispatch({
    now:()=>time,read:async()=>structuredClone(data),
    write:async(rides,ver,snapshot)=>{
      if(data.version!==ver)return false
      data=structuredClone({...snapshot,version:ver+1,rides})
      return true
    },
    accounts:{authorize:(role,{key,token})=>{
      if(role==='admin'&&key===admin.key)return {}
      if(role==='driver'&&[a,b].some(d=>d.key===key&&d.token===token))
        return {owner:token,driver:{car:'Silver',vehicle:0,plate:'CAR',name:'Test'}}
      return Response.json({error:'Denied'},{status:403})
    }},
  })
  const gateway=adminGateway((url,init)=>server(new Request(url,init)))
  const send=async(action,who,body={},status=200)=>{
    const response=await (who===admin?gateway:server)(new Request('https://example.invalid/api/test',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...who,...body})}))
    const text=await response.text()
    assert.equal(response.status,status,action+' '+(response.ok?'':text))
    for(const s of [a.token,b.token,admin.key,rider.token])assert.ok(!text.includes(s))
    return JSON.parse(text)
  }
  return {send,advance:ms=>{time+=ms},list:async who=>(await send('list',who)).rides}
}

test('scheduled dispatch holds offers and direct acceptance until the 15-minute lead',async()=>{
  const {send,list,advance}=fixture()
  const {ride}=await send('create',rider,{plan:{...plan,when:start+3600000},autoDispatch:true})
  assert.equal(ride.dispatchAt,start+2700000)
  advance(2699999)
  assert.deepEqual(await list(a),[])
  await send('accept',a,{id:ride.id},409)
  advance(1)
  assert.equal((await list(a))[0].acceptBy,start+2730000)
  assert.equal((await send('accept',a,{id:ride.id})).ride.status,'accepted')
})
test('GPS priority opens up after a rejection and the self-declared women-only filter still applies',async()=>{
  const {send,list,advance}=fixture()
  const prefs={nearby:true,women:true,lat:33.72,lon:73.055}
  await send('presence',a,prefs)
  await send('presence',b,{...prefs,lat:33.69})
  const {ride:{id}}=await send('create',rider,{plan,priority:'nearby',womenOnly:true})
  assert.equal((await list(a)).length,1)
  assert.equal((await list(b)).length,0)
  await send('accept',b,{id},409)
  await send('reject',a,{id})
  assert.equal((await list(b)).length,1)
  await send('presence',b,{nearby:false,women:false})
  await send('accept',b,{id},409)
  await send('presence',b,{nearby:false,women:true})
  assert.equal((await send('adminOverview',admin)).availableDrivers.length,1)
  advance(90000)
  assert.deepEqual(await list(b),[])
  assert.equal((await send('adminOverview',admin)).availableDrivers,undefined)
})
test('favourite priority is temporary, blocks and explicit matching requirements are permanent for this request',()=>{
  const ride={plan,priority:'favourite',historyOwner:'rider',searchStartedAt:start}
  const office={driverFavourites:[{profile:'rider',driverHash:'fav'}],driverBlocks:[{profile:'rider',driverHash:'blocked'}]}
  const snapshot={office,rides:[ride]}
  assert.equal(canMatch(snapshot,ride,'fav',start),true)
  assert.equal(canMatch(snapshot,ride,'other',start+29999),false)
  assert.equal(canMatch(snapshot,ride,'other',start+30000),true)
  assert.equal(canMatch(snapshot,ride,'blocked',start+30000),false)
})
test('all financial programs default off and the public catalog never enables them by mistake',async()=>{
  const {send}=fixture()
  const category=defaultCatalog.categories[0]
  assert.deepEqual(validateRules({}),emptyRules)
  assert.equal(effectiveCategory(category,plan,emptyRules,start),category)
  assert.equal(served(plan.pickup,emptyRules),true)
  for(const rules of [{surgePercent:-1},{surgePercent:101},{x:2},{riderPassCents:10},{driverPassPercent:1},{limitArea:true},
    {promotions:[{code:'PASS',percent:10,first:false,cap:100}]}])assert.throws(()=>validateRules(rules))
  await send('saveRules',a,{revision:0,rules:emptyRules},403)
  await send('create',rider,{plan,promoCode:'PASS'},409)
})
test('admin PKT peak hours, pickup changes and custom promotions are versioned and survive category edits',async()=>{
  const {send}=fixture()
  const rules={surgePercent:20,limitArea:true,areas:[{name:'F-7',lat:33.72,lon:73.055,radiusKm:1,percent:10}],
    promotions:[{code:'summer',percent:10,first:false,cap:100}]}
  const {catalog}=await send('saveRules',admin,{revision:0,rules})
  assert.equal(catalog.revision,1)
  await send('saveRules',admin,{revision:0,rules},409)
  await send('create',rider,{plan},409)
  await send('create',rider,{plan:{...plan,pickup:plan.dropoff,dropoff:plan.pickup},catalogRevision:1},400)
  const {ride}=await send('create',rider,{plan,catalogRevision:1,promoCode:'summer'})
  assert.equal(ride.category.baseCents,Math.round(defaultCatalog.categories[0].baseCents*1.32))
  assert.equal(ride.quoteDiscountCents,100)
  const {catalog:edited}=await send('saveCategory',admin,{revision:1,category:catalog.categories[0]})
  assert.deepEqual(edited.rules,catalog.rules)
  const {activity}=await send('adminOverview',admin)
  assert.deepEqual(activity.map(e=>e.action),['saveCategory','saveRules'])
  assert.equal((await send('catalog',{})).activity,undefined)
})
test('admin audit keeps only short references for 200 successful actions and omits private fields',()=>{
  const book={}
  for(let i=0;i<205;i++)audit(book,{action:'reviewDocument',id:'a'.repeat(32),decision:'approved',password:'secret',reason:'private'},i,{staffRole:'verification',staffId:'b'.repeat(64)})
  const {activity}=recentActivity(book)
  assert.equal(activity.length,200)
  assert.deepEqual(activity[0],{role:'verification',staffRef:'bbbbbbbb',at:204,action:'reviewDocument',ref:'aaaaaaaa',result:'approved'})
})

test('Karachi pickup rates apply inside 20 km, exempt airport pickups and keep peak pricing independent',()=>{
  const pickup={name:'Mazar-e-Quaid',lat:24.8745,lon:67.0404}
  const airport={name:'Jinnah International Airport',lat:24.9011,lon:67.1679}
  const zone={...pickup,name:'Karachi',radiusKm:20,percent:5,excludeAirports:true}
  const rules=validateRules({areas:[zone],surgeStart:17,surgeEnd:20,surgePercent:10})
  const category={...defaultCatalog.categories[0],baseCents:12000}
  const rate=(point,when=start,policy=rules)=>effectiveCategory(category,{...plan,pickup:point,when},policy,start)
  assert.equal(rate(pickup).baseCents,13860)
  assert.equal(rate({...pickup,lat:pickup.lat+.179},start-1).baseCents,12600)
  assert.equal(rate({...pickup,lat:pickup.lat+.181},start-1).baseCents,12000)
  assert.equal(rate(airport).baseCents,13200)
  assert.equal(rate(airport,start-1).baseCents,12000)
  assert.equal(rate(airport,start-1,{...rules,areas:[{...zone,excludeAirports:false}]}).baseCents,12600)
  assert.equal(rate(airport).riderAirportPercent,category.riderAirportPercent)
  assert.equal(rate(pickup,start+3*3600000).baseCents,12600)
  assert.equal(served(airport,{...rules,limitArea:true}),true)
  assert.equal(served(plan.pickup,rules),true)
  assert.throws(()=>validateRules({areas:[{...zone,excludeAirports:'yes'}]}))
})

test('admin settings keep schedules, airport exemptions and driver share on reload and prevent incomplete updates',async()=>{
  const {send}=fixture()
  const rules={driverTipPercent:85,builtInPromotions:emptyRules.builtInPromotions.map(p=>({...p,schedule:'always'})),
    promotions:[{code:'EID15',percent:15,cap:20000,first:false,schedule:'paused'}],
    areas:[{name:'Karachi',lat:24.8745,lon:67.0404,radiusKm:20,percent:5,excludeAirports:true}]}
  const {catalog}=await send('saveRules',admin,{revision:0,rules})
  assert.deepEqual((await send('adminOverview',admin)).catalog,catalog)
  for(const missing of [{driverTipPercent:undefined},{builtInPromotions:undefined},
    {promotions:[{...rules.promotions[0],schedule:undefined}]},{areas:[{...rules.areas[0],excludeAirports:undefined}]}]){
    await send('saveRules',admin,{revision:1,rules:{...rules,...missing}},409)
  }
  const changed=await send('saveRules',admin,{revision:1,rules:{...rules,driverTipPercent:100,
    promotions:[{...rules.promotions[0],schedule:'always'}]}})
  assert.equal(changed.catalog.rules.promotions[0].schedule,'always')
  assert.equal(changed.catalog.rules.driverTipPercent,100)
  for(const override of [{driverTipPercent:0},{driverTipPercent:101},{driverTipPercent:30.5},
    {builtInPromotions:[]},{builtInPromotions:[...rules.builtInPromotions].reverse()},
    {promotions:[{...rules.promotions[0],schedule:'anyday'}]}])assert.throws(()=>validateRules({...rules,...override}))
})

test('offer timers validate independently and an outdated form cannot reset custom durations',async()=>{
  const {send}=fixture()
  const first=await send('saveRules',admin,{revision:0,rules:{driverOfferSeconds:10,driverBonusCents:500}})
  assert.equal(first.catalog.rules.driverOfferSeconds,10)
  assert.equal(first.catalog.rules.riderCounterSeconds,60)
  const second={...first.catalog.rules,riderCounterSeconds:600}
  for(const key of ['driverOfferSeconds','riderCounterSeconds']) {
    for(const invalid of [null,false,'30',0,-1,9,10.5,601]) {
      await send('saveRules',admin,{revision:1,rules:{...second,[key]:invalid}},400)
    }
  }
  assert.deepEqual((await send('catalog',{})).catalog,first.catalog)
  await send('saveRules',a,{revision:1,rules:second},403)
  await send('saveRules',admin,{revision:0,rules:second},409)
  const {catalog}=await send('saveRules',admin,{revision:1,rules:second})
  assert.deepEqual(catalog.rules,second)
  for(const key of ['driverOfferSeconds','riderCounterSeconds']) {
    await send('saveRules',admin,{revision:2,rules:{...second,[key]:undefined}},409)
  }
  const changed=await send('saveCategory',admin,{revision:2,category:catalog.categories[0]})
  assert.deepEqual(changed.catalog.rules,second)
  const restored=await send('saveRules',admin,{revision:3,rules:{...second,driverOfferSeconds:30}})
  assert.equal(restored.catalog.rules.riderCounterSeconds,600)
  assert.equal(restored.catalog.rules.driverOfferSeconds,30)
  assert.equal(restored.catalog.rules.driverBonusCents,500)
  assert.deepEqual((await send('adminOverview',admin)).catalog,restored.catalog)
})

test('admin category timers independently follow fleet revisions, with explicit resets and no change to booked fares',async()=>{
  const {send}=fixture()
  const rules={driverOfferSeconds:25,riderCounterSeconds:85,driverBonusCents:900}
  await send('saveRules',admin,{revision:0,rules})
  const standard=defaultCatalog.categories[0]
  const category={...standard,driverOfferSeconds:25}
  await send('saveCategory',a,{revision:1,category},403)
  await send('saveCategory',admin,{revision:1,category:{...category,riderCounterSeconds:0}},400)
  await send('saveCategory',admin,{revision:1,category})
  const changed={...rules,driverOfferSeconds:90,riderCounterSeconds:130}
  await send('saveRules',admin,{revision:2,rules:changed})
  const extra={...standard,id:defaultCatalog.categories.length,title:'City Plus',riderCounterSeconds:55}
  const {catalog}=await send('saveCategory',admin,{revision:3,category:extra})
  assert.deepEqual((await send('adminOverview',admin)).catalog,catalog)
  assert.equal(catalog.categories[0].driverOfferSeconds,25)
  assert.equal(catalog.rules.driverOfferSeconds,90)
  assert.equal(catalog.categories[1].driverOfferSeconds,undefined)
  const book=async(vehicle,catalogRevision,who={token:secret()})=>(await send('create',who,{
    plan:{...plan,vehicle},catalogRevision,bidPercent:100,driverOfferSeconds:600,riderCounterSeconds:10,
  })).ride
  const check=(ride,driver,customer)=>assert.deepEqual([ride.driverOfferSeconds,ride.riderCounterSeconds],[driver,customer])
  const original=await book(0,4,rider)
  check(original,25,130)
  check(await book(1,4),90,130)
  check(await book(extra.id,4),90,55)
  const reset={...category,driverOfferSeconds:null,riderCounterSeconds:72}
  await send('saveCategory',admin,{revision:3,category:reset},409)
  const {catalog:after}=await send('saveCategory',admin,{revision:4,category:reset})
  assert.deepEqual(after.rules,catalog.rules)
  assert.deepEqual(after.categories[0],{...standard,riderCounterSeconds:72})
  assert.deepEqual(after.categories.slice(1),catalog.categories.slice(1))
  check((await send('status',rider)).ride,25,130)
  const fresh=await book(0,5)
  check(fresh,90,72)
  assert.equal(fresh.quoteCents,original.quoteCents)
})
