import assert from 'node:assert/strict'
import test from 'node:test'
import {defaultCatalog,normalizeCatalog,saveCategory} from '../shared/catalog.mjs'
import {adminGateway} from '../admin/api/admin.mjs'

const standard=defaultCatalog.categories[0]
const custom={...standard,id:defaultCatalog.categories.length,title:'City Express'}
const enabled={waitFreeMinutes:3,waitPerMinuteCents:1525}

function legacy({waitFreeMinutes,waitPerMinuteCents,...rest}) {
  return rest
}

test('existing and new categories start without a pickup waiting fee',()=>{
  const current=saveCategory(defaultCatalog,legacy(custom))
  for(const category of current.categories) {
    assert.equal(category.waitFreeMinutes,0)
    assert.equal(category.waitPerMinuteCents,0)
  }
  const old={revision:current.revision,categories:current.categories.map(legacy)}
  const before=structuredClone(old)
  assert.deepEqual(normalizeCatalog(old),current)
  assert.deepEqual(old,before)
})

test('category waiting settings survive older edits and do not alter other categories or booked rates',()=>{
  const first=saveCategory(defaultCatalog,{...standard,...enabled})
  const second=saveCategory(first,{...legacy(custom),waitPerMinuteCents:1})
  const booked=second.categories[0]
  const third=saveCategory(second,{...legacy(standard),perMinuteCents:1234})
  assert.deepEqual(third.categories[0],{...booked,perMinuteCents:1234})
  assert.deepEqual(third.categories[custom.id],{...custom,waitPerMinuteCents:1})
  const fourth=saveCategory(third,{...legacy(third.categories[0]),waitPerMinuteCents:0})
  assert.deepEqual(fourth.categories[0],{...third.categories[0],waitPerMinuteCents:0})
  assert.deepEqual(booked,{...standard,...enabled})
  assert.equal(fourth.revision,4)
})

test('waiting rates require whole nonnegative minutes and integer paisa within the category rate limit',()=>{
  for(const field of ['waitFreeMinutes','waitPerMinuteCents']) {
    for(const value of [-1,0.1,null,false,'1',NaN,Infinity,Number.MAX_SAFE_INTEGER+1]) {
      assert.throws(()=>saveCategory(defaultCatalog,{...standard,[field]:value}),/waiting/)
    }
  }
  assert.throws(()=>saveCategory(defaultCatalog,{...standard,waitFreeMinutes:361}),/waiting/)
  assert.throws(()=>saveCategory(defaultCatalog,{...standard,waitPerMinuteCents:10_000_001}),/waiting/)
  const updated=saveCategory(defaultCatalog,{...standard,waitFreeMinutes:0,waitPerMinuteCents:10_000_000})
  assert.equal(updated.categories[0].waitPerMinuteCents,10_000_000)
})

test('the admin gateway forwards only supplied waiting settings, including an explicit zero rate',async()=>{
  const gateway=adminGateway(async(_,init)=>Response.json(JSON.parse(init.body).category))
  for(const category of [{...standard,...enabled},standard,legacy(standard)]) {
    const response=await gateway(new Request('https://admin.example/api/admin',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action:'saveCategory',key:'local-fixture',revision:0,category:{...category,waitCents:900}}),
    }))
    assert.equal(response.status,200)
    assert.deepEqual(await response.json(),category)
  }
})
