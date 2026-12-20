import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {makeDispatch} from '../api/dispatch.mjs'
import {adminGateway} from '../admin/api/admin.mjs'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'
import {onDelivery} from '../shared/live-dispatch.mjs'

const id=()=>randomBytes(16).toString('hex')
const now=()=>Date.UTC(2026,11,18,4)
async function post(fn,body,expected=200) {
  const res=await fn(new Request('https://test.local/',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}))
  const json=await res.json()
  assert.ok([].concat(expected).includes(res.status),body.action+' '+body.step+' '+res.status+' '+json.error)
  if(json.orders)assert.doesNotMatch(JSON.stringify(json),/"(profile|owner|driverHash|riderKey|token|password)":/)
  return json
}
async function fixture(kind='grocery') {
  const password=id(),email='admin@example.test'
  const accounts=makeAccounts({now,storage:memoryAccounts(),adminEmail:email,adminPassword:await passwordRecord(password)})
  let state={version:0,rides:[],archives:[]}
  const api=makeDispatch({accounts,now,read:async()=>structuredClone(state),write:async(rides,version,snapshot)=>{
    if(version!==state.version)return false
    state=structuredClone({...snapshot,rides,version:version+1})
    return true
  }})
  const gateway=adminGateway((url,init)=>api(new Request(url,init)))
  const {key}=await post(gateway,{action:'loginAdmin',email,password})
  const rider=async name=>{
    const {token,key}=await post(api,{action:'registerRider',name,email:name+'@example.test',password})
    return (action,fields={},status)=>post(api,{action,kind,riderId:token,riderKey:key,...fields},status)
  }
  const admin=(action,fields={},status)=>post(gateway,{action,key,kind,...fields},status)
  const customer=await rider('Sana')
  return {api,customer,admin,rider,state:()=>state}
}
const contact={address:'Saddar, Karachi',phone:'03001234567'}
test('catalog controls stock atomically, protects orders and restores stock once',async()=>{
  const {api,admin,customer,rider}=await fixture()
  const other=await rider('Adil')
  const item={id:id(),name:'Milk',category:'Dairy',unit:'1 litre',stock:1,price:23000,enabled:true,revision:0}
  await admin('saveGroceryShop',{address:'Store on Main Street',enabled:true,fee:5000,revision:0})
  await admin('saveGroceryProduct',item)
  const catalog=await post(api,{action:'serviceCatalog',kind:'grocery'})
  assert.equal(catalog.shop.address,undefined)
  const body={id:id(),...contact,items:[{id:item.id,revision:1,quantity:1}],total:28000,shopRevision:1}
  await customer('orderService',{...body,total:1},400)
  const results=await Promise.all([body,{...body,id:id()}].map(data=>customer('orderService',data,[200,409])))
  assert.equal(results.filter(r=>r.orders).length,1)
  const {orders:[o],products:[p]}=await customer('riderServices')
  assert.equal(p.stock,0)
  assert.equal((await customer('orderService',{...body,id:o.id})).orders.length,1)
  assert.equal((await other('riderServices')).orders.length,0)
  const cancel={id:o.id,revision:o.revision,step:'cancel'}
  await other('riderServiceStep',cancel,404)
  await customer('riderServiceStep',cancel)
  await customer('riderServiceStep',cancel,409)
  assert.equal((await admin('adminServices')).products[0].stock,1)
})
test('custom list requires quote approval before driver assignment and exact cash on delivery',async()=>{
  const {api,admin,customer,state}=await fixture()
  const {key,token}=await post(api,{action:'registerDriver',driver:{name:'Amir',car:'Silver sedan',plate:'TEST-456',vehicle:0},
    email:'amir@example.test',password:id(),cnic:'12345-1234567-1'})
  const drive=(step,revision,extra={},status)=>post(api,{kind:'grocery',action:'deliveryStep',id:ref,step,revision,token,key,...extra},status)
  const ref=id()
  await admin('saveGroceryShop',{address:'Test shop',enabled:true,fee:5000,revision:0})
  await customer('orderService',{...contact,id:ref,list:'2 kg potatoes',shopRevision:1})
  await admin('manageService',{id:ref,step:'quote',revision:1,amount:30000,details:'2 kg potatoes'})
  await admin('manageService',{id:ref,step:'assign',revision:2},409)
  await customer('riderServiceStep',{id:ref,step:'approve',revision:2,total:35000})
  const {orders:[{drivers}]}=await admin('adminServices')
  await admin('manageService',{id:ref,step:'assign',driverId:drivers[0].id,revision:3})
  const [pending]=(await post(api,{kind:'grocery',action:'driverDeliveries',token,key})).orders
  assert.equal(pending.phone,undefined)
  const {orders:[accepted]}=await drive('accept',4)
  assert.equal(accepted.address,contact.address)
  assert.ok(onDelivery(state(),state().office.serviceOrders[0].driverHash))
  await drive('pickup',5)
  await drive('deliver',6,{cash:1},400)
  await drive('deliver',6,{cash:35000})
  await drive('deliver',6,{cash:35000},409)
  assert.equal((await customer('riderServices')).orders[0].status,'delivered')
  assert.ok(!onDelivery(state(),state().office.serviceOrders[0].driverHash))
})
test('scheduled non-emergency transport needs consent, a future time and provider confirmation',async()=>{
  const {api,customer,admin}=await fixture('ambulance')
  const body={id:id(),...contact,nonEmergency:true,destination:'Clifton Hospital',pickupAt:now()+3600000}
  await customer('orderService',{...body,nonEmergency:false},400)
  await customer('orderService',{...body,pickupAt:now()-1},400)
  await post(api,{action:'adminServices',kind:'ambulance'},401)
  await customer('orderService',body)
  const step=(step,revision,extra={},status)=>admin('manageService',{id:body.id,step,revision,...extra},status)
  await step('confirm',1,{},409)
  await step('quote',1,{amount:120000,details:'Scheduled transport'})
  await customer('riderServiceStep',{id:body.id,revision:2,step:'approve',total:120000})
  await step('confirm',3,{},400)
  await step('confirm',3,{provider:'Test provider',contact:contact.phone,vehicle:'ABC-431'})
  assert.equal((await customer('riderServices')).orders[0].vehicle,'ABC-431')
  await step('start',4)
  await step('complete',5)
  assert.equal((await customer('riderServices')).orders[0].status,'completed')
})

test('stock changes leave other carts valid, price edits require review and a return can only restock once',async()=>{
  const {api,admin,customer,state}=await fixture()
  const credentials=await post(api,{action:'registerDriver',driver:{name:'Ali',car:'Silver sedan',plate:'NEW-456',vehicle:0},
    email:'driver@example.test',password:id(),cnic:'12345-1234567-1'})
  const auth={key:credentials.key,token:credentials.token}
  const item={id:id(),name:'Rice',category:'Grains',unit:'1 kg',stock:4,price:30000,enabled:true,revision:0}
  await admin('saveGroceryShop',{address:'Test store',fee:5000,enabled:true,revision:0})
  await admin('saveGroceryProduct',item)
  const buy={id:id(),...contact,items:[{id:item.id,quantity:1,revision:1}],total:35000,shopRevision:1}
  await customer('orderService',buy)
  await customer('orderService',{...buy,id:id()})
  const {products,orders}=await admin('adminServices')
  const driverId=orders[0].drivers[0].id
  assert.equal(products[0].stock,2)
  await admin('saveGroceryProduct',{...products[0],price:40000})
  await customer('orderService',{...buy,id:id()},409)
  const ref=buy.id
  await admin('manageService',{id:ref,step:'assign',driverId,revision:1})
  const run=(step,revision)=>post(api,{...auth,kind:'grocery',action:'deliveryStep',step,revision,id:ref})
  await run('accept',2)
  const active=await post(api,{action:'list',...auth,vehicle:0})
  assert.equal(active.deliveryDuty,true)
  assert.deepEqual(active.rides,[])
  await admin('manageService',{id:orders[0].id,step:'assign',driverId,revision:1},409)
  const trip={id:id().slice(0,24),name:'Test route',city:'Karachi',plate:'TEST-009',capacity:12,status:'scheduled',
    driverId,revision:0,fareCents:15000,departsAt:now()+3600000,stops:[{name:'Avenue',minutes:0},{name:'Main stop',minutes:10}]}
  await admin('saveBusTrip',{trip})
  await post(api,{...auth,action:'startBusTrip',id:trip.id,revision:1},409)
  await run('pickup',3)
  await customer('riderServiceStep',{id:ref,step:'cancel',revision:4},409)
  const recover={step:'returned',reason:'Returned all items',id:ref,revision:4}
  await admin('manageService',recover)
  await admin('manageService',recover,409)
  assert.equal(state().office.groceryProducts[0].stock,3)
  await post(api,{...auth,action:'startBusTrip',id:trip.id,revision:1})
})
