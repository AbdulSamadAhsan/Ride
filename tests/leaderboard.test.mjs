import assert from 'node:assert/strict'
import test from 'node:test'
import { driverPerformance, leaders, periodStart, rankDrivers } from '../admin/src/leaderboard.js'
import { adminOverview } from '../shared/admin.mjs'

const now=Date.parse('2026-12-17T00:30:00+05:00')
const midnight=Date.parse('2026-12-17T00:00:00+05:00')
const drivers=new Map(['a','b','c','d'].map(id=>[id,{id,name:id==='c'?'Sana':'Ali',plate:'KHI-'+id}]))
const booking=(driverId,fields={})=>({driverId,status:'completed',vehicle:0,createdAt:midnight-1000,
  expiresAt:midnight,paidAt:now,netCents:75000,...fields})
const scores=(rides,period='all',category='')=>driverPerformance({rides,now},drivers,period,category)

test('periods start at Pakistan midnight, with Monday weeks across calendar years',()=>{
  assert.equal(periodStart(now,'today'),midnight)
  assert.equal(periodStart(now,'week'),Date.parse('2026-12-14T00:00:00+05:00'))
  assert.equal(periodStart(now,'month'),Date.parse('2026-12-01T00:00:00+05:00'))
  const newYear=Date.parse('2026-12-31T19:00:00Z')
  assert.equal(periodStart(newYear,'month'),newYear)
  assert.equal(periodStart(newYear,'week'),Date.parse('2026-12-27T19:00:00Z'))
  assert.equal(periodStart(newYear,'all'),0)
})

test('completion and rating use the end date while earnings follow collection, independently',()=>{
  const rows=scores([
    booking('a',{paidAt:undefined,rating:5}),
    booking('b',{expiresAt:midnight-1,rating:3}),
    booking('c',{expiresAt:now+1,paidAt:now+1}),
    booking('d',{expiresAt:midnight-2,paidAt:midnight-1}),
  ],'today')
  assert.deepEqual(rows,[
    {driver:drivers.get('a'),completed:1,rating:5,reviews:1,netCents:null,collected:0},
    {driver:drivers.get('b'),completed:null,rating:null,reviews:0,netCents:75000,collected:1},
  ])
  assert.deepEqual(rankDrivers(rows,'completed').map(d=>[d.driver.id,d.rank]),[['a',1],['b',null]])
  assert.deepEqual(rankDrivers(rows,'netCents').map(d=>[d.driver.id,d.rank]),[['b',1],['a',null]])
})

test('exclude non-completions, unmatched records and default ratings',()=>{
  assert.deepEqual(scores(['riding','arrived','accepted','searching','expired','cancelled'].map(status=>booking('a',{status}))),[])
  assert.deepEqual(scores([booking('unknown'),booking(undefined)]),[])
  const rows=scores([undefined,0,6,4.9].map(rating=>booking('a',{rating,riderRating:5,driverScore:5})))
  assert.equal(rows[0].completed,4)
  assert.equal(rows[0].rating,null)
  assert.equal(rows[0].reviews,0)
  assert.deepEqual(leaders(rows,'rating'),{first:null,count:0})
  assert.equal(rankDrivers(rows,'rating')[0].rank,null)
  assert.deepEqual(rankDrivers([],'completed'),[])
})

test('account IDs keep namesakes separate and category filters use each booking',()=>{
  const rides=[booking('a',{rating:2}),booking('a',{vehicle:1,rating:4}),booking('b',{rating:5})]
  const all=scores(rides)
  assert.equal(all.length,2)
  assert.equal(all[0].rating,3)
  assert.equal(all[0].netCents,150000)
  assert.equal(all[1].rating,5)
  assert.equal(scores(rides,'all','0')[0].rating,2)
  assert.equal(scores(rides,'all','1')[0].rating,4)
  assert.deepEqual(scores(rides,'all','2'),[])
})

test('ties have stable shared places and missing values stay behind real scores including zero',()=>{
  const rows=scores([booking('d',{rating:5}),booking('b',{rating:5}),booking('c',{rating:3,netCents:0}),
    booking('a',{paidAt:undefined}),booking('c',{rating:4,paidAt:undefined}),booking('c',{rating:4,paidAt:undefined})])
  const original=structuredClone(rows)
  const byRating=rankDrivers(rows,'rating')
  assert.deepEqual(byRating.map(d=>[d.driver.id,d.rank]),[['b',1],['d',1],['c',3],['a',null]])
  assert.equal(byRating[2].rating,3.67)
  assert.equal(leaders(rows,'rating').count,2)
  assert.equal(leaders(rows,'completed').first.driver.id,'c')
  assert.deepEqual(rankDrivers(rows,'netCents').map(d=>d.rank),[1,1,3,null])
  assert.deepEqual(rankDrivers([...rows].reverse(),'completed'),rankDrivers(rows,'completed'))
  assert.deepEqual(rows,original)
})

test('admin receipts reconcile paid net including tips, shared bookings and split fares',()=>{
  const driverHash='a'.repeat(64)
  const rides=[1,2,3].map(i=>({
    id:String(i),driverHash,driver:{name:'Sana',plate:'KHI-1',car:'City'},owner:'rider'+i,
    createdAt:midnight-i*100,status:'completed',expiresAt:midnight,
    fare:{paidAt:now,method:'wallet',totalCents:10000,subtotalCents:8000,walletPaidCents:10000},
    earnings:{netCents:6500},rating:i===3?undefined:5,
    ...(i===3?{split:{count:2}}:{pool:{id:'one-car'}}),
  }))
  const office={tips:[{rideId:'3',driverHash,profile:'rider3',amountCents:500,driverTipCents:400}]}
  const data=adminOverview({rides,office},now)
  const [driver]=data.drivers
  const [row]=driverPerformance(data,new Map([[driver.id,driver]]),'today','')
  assert.equal(row.completed,3)
  assert.equal(row.reviews,2)
  assert.equal(row.collected,3)
  assert.equal(row.netCents,19900)
  assert.equal(row.netCents,driver.netCents)
})
