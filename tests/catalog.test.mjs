import assert from 'node:assert/strict'
import test from 'node:test'
import {defaultCatalog,normalizeCatalog,saveCategory} from '../shared/catalog.mjs'
import {calculateFare,earningsFor} from '../shared/fare.mjs'
import {canServeAirport,airportRestricted} from '../shared/airport.mjs'
import {chargeFor} from '../shared/customer.mjs'

const pickup={name:'F-7 Markaz',lat:33.7214,lon:73.0558}
const dropoff={name:'Centaurus Mall',lat:33.70778,lon:73.04964}
const airport={name:'Islamabad International Airport',lat:33.549,lon:72.8257}
const city=vehicle=>({pickup,dropoff,vehicle,when:null,riders:1})
const defaults=defaultCatalog.categories
const add=(catalog,template,changes={})=>saveCategory(catalog,{
  ...defaults[template],id:catalog.categories.length,title:'Extra '+template,...changes,
})
const edit=(catalog,id,changes)=>saveCategory(catalog,{...catalog.categories[id],...changes})

test('legacy fleet prices and custom templates retain their original charges without a write',()=>{
  const catalog=add(defaultCatalog,5,{title:'Local Plus',baseCents:8521,perKmCents:3275})
  const fields=['riderCommissionPercent','riderGstPercent','riderInsurancePercent',
    'driverCommissionPercent','driverGstPercent','driverInsurancePercent']
  const legacy=structuredClone(catalog)
  for(const c of legacy.categories) for(const field of fields) delete c[field]
  const before=structuredClone(legacy)
  const hydrated=normalizeCatalog(legacy)
  assert.deepEqual(hydrated,catalog)
  assert.deepEqual(legacy,before)
  for(const category of legacy.categories) {
    const plan=city(category.id)
    const fare=calculateFare(plan,category)
    assert.deepEqual(fare,calculateFare(plan,catalog.categories[category.id]))
    assert.deepEqual(earningsFor(category.id,fare.subtotalCents,false,category),earningsFor(category.template,fare.subtotalCents))
  }
  const revised=edit(legacy,6,{driverGstPercent:0,riderCommissionPercent:1.25})
  assert.deepEqual(revised.categories[6],{...catalog.categories[6],driverGstPercent:0,riderCommissionPercent:1.25})
  assert.equal(revised.revision,legacy.revision+1)
})

test('legacy airport rates default per category and an older form cannot reset an edited rate',()=>{
  const current=add(defaultCatalog,4,{airportEligible:true,riderGstPercent:8,driverInsurancePercent:9})
  const legacy=structuredClone(current)
  for(const category of legacy.categories) {
    delete category.riderAirportPercent
    delete category.driverAirportPercent
  }
  const before=structuredClone(legacy)
  assert.deepEqual(normalizeCatalog(legacy),current)
  assert.deepEqual(legacy,before)
  const old=legacy.categories.at(-1)
  const plan={...city(old.id),stops:[airport]}
  const fare=calculateFare(plan,old)
  assert.equal(fare.airportPercent,10)
  assert.equal(earningsFor(old.id,fare.subtotalCents,true,old).airportPercent,5)
  const edited=edit(legacy,old.id,{riderAirportPercent:3.75,driverAirportPercent:0})
  const updated=saveCategory(edited,{...old,title:'Express Bike'})
  assert.deepEqual(updated.categories[old.id],{...edited.categories[old.id],title:'Express Bike'})
  for(const field of ['riderAirportPercent','driverAirportPercent']) {
    for(const invalid of [-0.01,100.01,0.005,null,NaN,Infinity,'0',false]) {
      assert.throws(()=>edit(current,old.id,{[field]:invalid}))
    }
  }
})

test('fractional category percentages round each half-paisa up on the proper base',()=>{
  const category=edit(defaultCatalog,0,{baseCents:5000,minimumCents:0,perKmCents:0,perMinuteCents:0,
    riderCommissionPercent:1.15,riderGstPercent:0.01,riderInsurancePercent:6.55,
    driverCommissionPercent:1.15,driverGstPercent:50,driverInsurancePercent:50}).categories[0]
  const fare=calculateFare(city(0),category)
  assert.deepEqual([fare.commissionCents,fare.gstCents,fare.insuranceCents,fare.totalCents],[58,1,328,5387])
  const net=earningsFor(0,fare.subtotalCents,false,category)
  assert.deepEqual([net.feeCents,net.gstCents,net.insuranceCents,net.netCents],[58,2471,1236,1235])
})

test('default catalog reproduces the six established PKR tariffs, including half-paisa rounding and minimums',()=>{
  assert.equal(defaultCatalog.revision,0)
  // Islamabad, 2.1 km and 5 min. Original tariff totals include GST and insurance.
  const reference=[
    // Name, seats, base, distance charge, time charge, subtotal, total, short-trip minimum.
    ['Standard',4,10000,7350,2000,19350,24188,18000],
    ['Comfort',4,12700,9335,2540,24575,30719,22860],
    ['XL',6,15700,11540,3140,30380,37975,28260],
    ['Electric',4,11000,8085,2200,21285,26606,19800],
    ['Bike',1,5500,4043,1100,10643,13304,9900],
    ['Rickshaw',3,7500,5513,1500,14513,18142,13500],
  ]
  assert.equal(defaults.length,reference.length)
  for(const [id,[title,seats,base,distance,time,subtotal,total,minimum]] of reference.entries()) {
    const category=defaults[id]
    assert.deepEqual([category.riderAirportPercent,category.driverAirportPercent],[10,5])
    assert.deepEqual([category.id,category.template,category.title,category.seats,category.cancelPercent],[id,id,title,seats,10])
    const plan=city(id)
    const fare=calculateFare(plan,category)
    assert.deepEqual(fare,calculateFare(plan))
    assert.deepEqual([fare.baseCents,fare.distanceCents,fare.timeCents,fare.subtotalCents,fare.totalCents],
      [base,distance,time,subtotal,total])
    const short={...plan,dropoff:{...pickup,lat:pickup.lat+.0001}}
    assert.equal(calculateFare(short,category).subtotalCents,minimum)
    assert.deepEqual(earningsFor(id,subtotal,false,category),earningsFor(id,subtotal))
  }
})

test('add and edit keep existing IDs, old catalog snapshots and immutable templates',()=>{
  const before=structuredClone(defaultCatalog)
  const draft={...defaults[3],id:defaults.length,title:'Electric Plus',ignored:'private'}
  const first=saveCategory(defaultCatalog,draft)
  assert.equal(first.categories[6].ignored,undefined)
  draft.title='Different draft'
  assert.equal(first.categories[6].title,'Electric Plus')
  const second=add(first,2,{title:'Family'})
  const edited=edit(second,6,{title:'Electric Plus Max',perMinuteCents:601})
  assert.deepEqual(defaultCatalog,before)
  assert.deepEqual([first.revision,second.revision,edited.revision],[1,2,3])
  assert.equal(first.categories.length,7)
  assert.equal(second.categories[6].title,'Electric Plus')
  assert.equal(edited.categories[6].title,'Electric Plus Max')
  assert.equal(edited.categories[6].perMinuteCents,601)
  assert.deepEqual(edited.categories.map(c=>c.id),[0,1,2,3,4,5,6,7])
  assert.deepEqual(edited.categories.slice(0,6),defaults)
  assert.deepEqual(edited.categories[7],second.categories[7])
  assert.throws(()=>edit(edited,6,{template:1}))
  assert.throws(()=>edit(edited,0,{template:2}))
})

test('custom rates replace the fare components directly, then minimum, GST and insurance apply',()=>{
  const amounts={baseCents:1054,perKmCents:3505,perMinuteCents:327,minimumCents:0}
  const changed=edit(defaultCatalog,1,amounts)
  const fare=calculateFare(city(1),changed.categories[1])
  // 2.1 * 3505 = 7360.5 paisa. The resulting 10050 paisa subtotal also produces a half-paisa GST.
  assert.deepEqual([fare.baseCents,fare.distanceCents,fare.timeCents,fare.minimumCents],[1054,7361,1635,0])
  assert.deepEqual([fare.subtotalCents,fare.gstCents,fare.insuranceCents,fare.totalCents],[10050,1307,1206,12563])
  const raised=edit(changed,1,{minimumCents:20100})
  const minimum=calculateFare(city(1),raised.categories[1])
  assert.equal(minimum.minimumCents,10050)
  assert.equal(minimum.subtotalCents,20100)
  assert.equal(minimum.totalCents,25125)
  assert.deepEqual(calculateFare(city(1),changed.categories[1]),fare)
  assert.equal(calculateFare(city(1)).totalCents,30719)
})

test('custom vehicles default to their template for airport trips and driver deductions',()=>{
  for(const template of defaults.keys()) {
    const catalog=add(defaultCatalog,template,{baseCents:11111,airportEligible:undefined})
    const category=catalog.categories.at(-1)
    const id=category.id
    const allowed=template<4
    assert.equal(defaults[template].airportEligible,allowed)
    assert.equal(category.airportEligible,allowed)
    assert.equal(canServeAirport(id,category),allowed)
    assert.equal(canServeAirport(id,defaults[template]),false)
    assert.throws(()=>calculateFare(city(id),defaults[template]))
    assert.throws(()=>earningsFor(id,12345,false,defaults[template]))
    assert.equal(airportRestricted(city(id),category),false)
    assert.equal(calculateFare(city(id),category).baseCents,11111)
    assert.deepEqual(earningsFor(id,12345,false,category),earningsFor(template,12345))
    for(const changes of [{pickup:airport},{dropoff:airport},{stops:[airport]}]) {
      const plan={...city(id),...changes}
      assert.equal(airportRestricted(plan,category),!allowed)
      if(!allowed) {
        assert.throws(()=>calculateFare(plan,category))
        assert.throws(()=>earningsFor(id,12345,true,category))
      } else {
        const fare=calculateFare(plan,category)
        assert.equal(fare.airportCents,Math.round(fare.subtotalCents/10))
        assert.deepEqual(earningsFor(id,fare.subtotalCents,true,category),earningsFor(template,fare.subtotalCents,true))
      }
    }
  }
})

test('airport overrides work in either direction for every template and leave city fares alone',()=>{
  for(const template of defaults.keys()) {
    const inherited=add(defaultCatalog,template)
    const original=inherited.categories.at(-1)
    const {id}=original
    const enabledCatalog=edit(inherited,id,{airportEligible:true})
    const enabled=enabledCatalog.categories[id]
    const disabled=edit(inherited,id,{airportEligible:false}).categories[id]
    assert.deepEqual(calculateFare(city(id),enabled),calculateFare(city(id),disabled))
    assert.deepEqual(earningsFor(id,12345,false,enabled),earningsFor(id,12345,false,disabled))
    const plan={...city(id),stops:[airport]}
    assert.equal(airportRestricted(plan,enabled),false)
    assert.equal(airportRestricted(plan,disabled),true)
    assert.equal(calculateFare(plan,enabled).airportPercent,10)
    assert.equal(earningsFor(id,12345,true,enabled).airportPercent,5)
    assert.throws(()=>calculateFare(plan,disabled))
    assert.throws(()=>earningsFor(id,12345,true,disabled))
    // Older catalog files and confirmed ride snapshots lack the setting.
    const legacy=structuredClone(inherited)
    delete legacy.categories[id].airportEligible
    assert.equal(airportRestricted(plan,legacy.categories[id]),template>=4)
    assert.deepEqual(normalizeCatalog(legacy),inherited)
    assert.deepEqual(saveCategory(enabledCatalog,legacy.categories[id]).categories[id],enabled)
    assert.ok(!Object.hasOwn(legacy.categories[id],'airportEligible'))
  }
})

test('arrival or elapsed grace triggers the booked cancellation fee, excluding prior debt',()=>{
  const ride={status:'accepted',feeStartsAt:120000,fare:{totalCents:12500,priorFeeCents:1500}}
  assert.equal(chargeFor(ride,120000),1100)
  // Legacy trips booked without cancellation terms remain free after arrival.
  assert.equal(chargeFor({status:'arrived',fare:ride.fare},180000),0)
  const original=edit(defaultCatalog,0,{cancelPercent:0.35})
  const changed=edit(original,0,{cancelPercent:0,cancelFlatCents:2534})
  for(const [category,fee] of [[original.categories[0],39],[changed.categories[0],2534],[edit(defaultCatalog,0,{cancelPercent:0}).categories[0],0]]) {
    const booked={...ride,category}
    assert.equal(chargeFor(booked,119999),0)
    assert.equal(chargeFor(booked,120000),fee)
    assert.equal(chargeFor(booked,180000),fee)
    const arrived={...booked,status:'arrived'}
    assert.equal(chargeFor(arrived,1),fee)
    assert.equal(chargeFor(arrived,180000),fee)
    for(const status of ['searching','riding','cancelled','expired','completed']) {
      assert.equal(chargeFor({...booked,status},180000),0)
    }
  }
})

test('reject invalid identifiers, text, duplicate names and seat counts without changing the catalog',()=>{
  const before=structuredClone(defaultCatalog)
  const invalid=[
    {id:-1},{id:7},{id:0.5},{id:'0'},{title:defaults[1].title},{title:'  COMFORT  '},{title:' '},{title:'a'.repeat(31)},
    {description:''},{description:'a'.repeat(71)},{story:' '},{story:'a'.repeat(261)},
    {seats:0},{seats:7},{seats:1.5},{seats:'3'},
    {airportEligible:0},{airportEligible:1},{airportEligible:'false'},{airportEligible:null},
  ]
  for(const fields of invalid) assert.throws(()=>edit(defaultCatalog,0,fields),JSON.stringify(fields))
  for(const template of [-1,6,2.5,'1']) assert.throws(()=>add(defaultCatalog,0,{template}))
  assert.throws(()=>add(defaultCatalog,4,{seats:2}))
  assert.throws(()=>add(defaultCatalog,5,{seats:4}))
  assert.doesNotThrow(()=>add(defaultCatalog,5,{seats:2}))
  assert.doesNotThrow(()=>edit(defaultCatalog,0,{seats:6,title:'a'.repeat(30),description:'b'.repeat(70),story:'c'.repeat(260)}))
  assert.deepEqual(defaultCatalog,before)
})

test('money is in whole paisa, with a positive tariff and exactly one late fee calculation',()=>{
  const zero={baseCents:0,perKmCents:0,perMinuteCents:0,minimumCents:0}
  assert.throws(()=>edit(defaultCatalog,0,zero))
  for(const field of [...Object.keys(zero),'cancelFlatCents']) {
    for(const invalid of [-1,0.1,10_000_001,NaN,Infinity,'5']) {
      assert.throws(()=>edit(defaultCatalog,0,{cancelPercent:0,[field]:invalid}),field+' '+invalid)
    }
    assert.doesNotThrow(()=>edit(defaultCatalog,0,{cancelPercent:0,[field]:10_000_000}))
  }
  for(const invalid of [-0.01,100.01,0.123,Infinity,NaN,'1']) {
    assert.throws(()=>edit(defaultCatalog,0,{cancelPercent:invalid}))
  }
  assert.throws(()=>edit(defaultCatalog,0,{cancelPercent:10,cancelFlatCents:100}))
  assert.doesNotThrow(()=>edit(defaultCatalog,0,{...zero,minimumCents:1,cancelPercent:100}))
})

test('category timers support explicit resets, legacy rate edits and independent custom templates',()=>{
  const first=edit(defaultCatalog,0,{driverOfferSeconds:10,riderCounterSeconds:600})
  const next=add(first,0,{driverOfferSeconds:42})
  const extra=defaults.length
  assert.equal(next.categories[extra].driverOfferSeconds,42)
  assert.equal(next.categories[extra].riderCounterSeconds,undefined)
  assert.equal(next.categories[0].driverOfferSeconds,10)
  assert.equal(next.categories[0].riderCounterSeconds,600)
  // An old editor does not know about timers. Saving rates must not clear them.
  const older=saveCategory(next,{...defaults[0],baseCents:13000})
  assert.deepEqual(older.categories[0],{...first.categories[0],baseCents:13000})
  const reset=saveCategory(older,{...defaults[0],riderCounterSeconds:null})
  assert.deepEqual(reset.categories[0],{...defaults[0],driverOfferSeconds:10})
  assert.deepEqual(edit(reset,0,{driverOfferSeconds:null}).categories[0],defaults[0])
  assert.deepEqual(reset.categories[extra],next.categories[extra])
  assert.equal(first.categories[0].riderCounterSeconds,600)
  for(const field of ['riderCounterSeconds','driverOfferSeconds']) {
    for(const value of [false,0,9,601,25.5,'60','',NaN,Infinity,[],{}]) {
      assert.throws(()=>edit(first,0,{[field]:value}),/seconds/)
    }
  }
})
