import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decisionStats, localDay, preferences, progress, readTools, saveTools, shiftStatus, sortedOffers, toolsKey, tripSummary } from '../src/DriverTools.mjs'

test('driver tools isolate preferences and costs by account and discard credentials and invalid fields',()=>{
  const data=new Map()
  const storage={getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value)}
  const a='a'.repeat(64), b='b'.repeat(64)
  assert.notEqual(toolsKey(a),toolsKey(b))
  const cost={id:'12345678',day:'2026-02-28',cents:12250,type:'Fuel'}
  const reminder={id:'98765432',day:'2026-03-01',title:'Oil change'}
  const badDate={...cost,day:'2026-02-30'}
  const result=saveTools(a,{daily:5000,weekly:-20,rest:60,idle:13,destination:' Gulberg ',key:'password',
    expenses:[{...cost,token:'private'},badDate,{...cost,cents:NaN}],services:[reminder,{...reminder,title:'  '}],
    decisions:{'aaaabbbb':'accept','ccccdddd':'rider data'}},storage)
  assert.deepEqual(result,{...preferences(),daily:5000,rest:60,destination:'Gulberg',expenses:[cost],services:[reminder],decisions:{'aaaabbbb':'accept'}})
  assert.deepEqual(readTools(a,storage),result)
  assert.deepEqual(readTools(b,storage),preferences())
  assert.doesNotMatch(data.get(toolsKey(a)),/password|private|rider data/)
  assert.throws(()=>saveTools('',result,storage))
})

test('targets use paid net earnings, Pakistan midnight and Monday and leave accounting unchanged',()=>{
  const now=Date.parse('2026-02-03T03:00:00Z')
  const payment=(at,netCents)=>({status:'completed',fare:{paidAt:Date.parse(at),subtotalCents:99999},earnings:{netCents}})
  const rides=[
    payment('2026-02-01T18:59:59Z',10000),payment('2026-02-01T19:00:00Z',4000),
    payment('2026-02-02T19:00:00Z',6500),payment('2026-02-03T04:00:00Z',5000),
    {status:'cancelled',fare:{paidAt:now,subtotalCents:500}},{status:'completed',fare:{subtotalCents:100}},
  ]
  const original=structuredClone(rides)
  const costs=[{day:'2026-02-03',cents:750},{day:'2026-02-02',cents:3000},{day:'2026-02-01',cents:15}]
  assert.equal(localDay(Date.parse('2026-02-02T19:00:00Z')),'2026-02-03')
  assert.deepEqual(progress(rides,costs,now),{
    daily:{count:1,netCents:6500,spent:750,remaining:5750},
    weekly:{count:2,netCents:10500,spent:3750,remaining:6750},
  })
  assert.deepEqual(rides,original)
})

test('acceptance uses explicit decisions and cancellation uses the accepted subset',()=>{
  const empty=decisionStats({})
  assert.equal(empty.acceptance,undefined)
  assert.equal(empty.cancellation,undefined)
  assert.deepEqual(decisionStats({one:'accept',two:'cancelDriver',three:'reject'}),{
    accepted:2,rejected:1,cancelled:1,acceptance:67,cancellation:50,
  })
})

test('destination preferences only reorder matching drop-offs and preserve every offer and countdown',()=>{
  const names=['Saddar','Gulberg Road','Station','GULBERG']
  const offers=names.map((name,i)=>({plan:{dropoff:{name}},acceptBy:123+i}))
  assert.deepEqual(sortedOffers(offers,'gulberg'),[offers[1],offers[3],offers[0],offers[2]])
  assert.equal(sortedOffers(offers,''),offers)
  assert.deepEqual(offers.map(r=>r.acceptBy),[123,124,125,126])
})

test('existing idle settings opt into reminders only and stay independent of break reminders',()=>{
  const driver='a'.repeat(64)
  const settings={getItem:key=>key===toolsKey(driver)?'{"idle":15,"rest":30}':null}
  const {idle,rest}=readTools(driver,settings)
  assert.deepEqual({idle,rest},{idle:15,rest:30})
  const shift={online:true,lastInput:0,started:0,idle,rest}
  assert.deepEqual(shiftStatus({...shift,now:15*60_000-1}),{takeBreak:false,inactive:false})
  assert.deepEqual(shiftStatus({...shift,now:15*60_000}),{takeBreak:false,inactive:true})
  assert.deepEqual(shiftStatus({...shift,now:30*60_000,lastInput:25*60_000}),{takeBreak:true,inactive:false})
  assert.deepEqual(shiftStatus({...shift,idle:preferences().idle,now:60*60_000}),{takeBreak:true,inactive:false})
})

test('inactivity reminders never interrupt an assignment or pending action',()=>{
  const online={online:true,now:30*60_000,lastInput:0,started:0,rest:30,idle:15}
  assert.deepEqual(shiftStatus(online),{takeBreak:true,inactive:true})
  for (const change of [{trip:'ride'},{busy:true},{lastInput:online.now-100},{idle:0}])
    assert.equal(shiftStatus({...online,...change}).inactive,false)
  assert.deepEqual(shiftStatus({...online,online:false}),{takeBreak:false,inactive:false})
})

test('driver sharing previews only the active route, car, plate and abbreviated reference',()=>{
  const trip={id:'aaaabbbbccccdddd',status:'accepted',driver:{car:'Alto',plate:'ABC123',name:'Private'},
    plan:{pickup:{name:'A',lat:20.22},stops:[{name:'B'}],dropoff:{name:'C'}},
    pickupNote:'private note',guest:{phone:'555-123'},messages:['Secret'],endOtp:'123456'}
  assert.equal(tripSummary(trip),'My Roam ride AAAABBBB\nA → B → C\nAlto · ABC123')
  for (const status of ['cancelled','completed','searching','expired']) assert.equal(tripSummary({...trip,status}),'')
})
