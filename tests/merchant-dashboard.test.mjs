import test from 'node:test'
import assert from 'node:assert/strict'
import {businessOrders,searchOrders} from '../src/merchant-orders.mjs'

test('merchant summaries isolate each business and count only fulfilled value',()=>{
  const orders=['pending','preparing','delivered','completed','cancelled','declined','returned'].map((status,i)=>({
    id:'order'+i,businessId:'a',status,total:(i+1)*100
  }))
  orders.push({businessId:'b',kind:'property',status:'completed',monthlyRent:2500000})
  const a=businessOrders(orders,'a')
  assert.deepEqual(a.active,orders.slice(0,2))
  assert.deepEqual(a.history,orders.slice(2,7))
  assert.equal(a.total,700)
  assert.equal(a.fulfilled,2)
  assert.equal(businessOrders(orders,'b').total,0)
  assert.equal(businessOrders(orders,undefined).history.length,0)
})

test('merchant search matches displayed references, customer, provider and menu fields',()=>{
  const first={id:'987600abcdef',items:[{name:'Chicken biryani'}],name:'Nadia'}
  const second={id:'bbbbabcd1234',option:'Garden room',reference:'ABC-101'}
  const orders=[first,second]
  for(const q of [' #00ABCDEF ','nadia','BIRYANI'])assert.deepEqual(searchOrders(orders,q),[first])
  for(const q of ['room','abc-101'])assert.deepEqual(searchOrders(orders,q),[second])
  assert.deepEqual(searchOrders(orders,'   '),orders)
  assert.deepEqual(searchOrders(orders,'no match'),[])
})
