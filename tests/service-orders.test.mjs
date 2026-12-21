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
async function fixture(kind='grocery',clock=now,accountClock=clock) {
  const password=id(),email='admin@example.test'
  const storage=memoryAccounts()
  const accounts=makeAccounts({now:accountClock,storage,adminEmail:email,adminPassword:await passwordRecord(password)})
  let state={version:0,rides:[],archives:[]}
  const api=makeDispatch({accounts,now:clock,read:async()=>structuredClone(state),write:async(rides,version,snapshot)=>{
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
  const registerMerchant=async name=>{
    const {token,key}=await post(api,{action:'registerMerchant',name,email:name+'@example.test',password:'merchant'+password})
    return (action,fields={},status)=>post(api,{action,kind,merchantId:token,merchantKey:key,...fields},status)
  }
  const admin=(action,fields={},status)=>post(gateway,{action,key,kind,...fields},status)
  const customer=await rider('Sana')
  return {api,customer,admin,rider,registerMerchant,storage,password,state:()=>state}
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

async function combinedJobs() {
  const {api,admin,customer}=await fixture()
  const driver={name:'Amir',car:'White sedan',plate:'TEST-490',vehicle:0}
  const {key,token}=await post(api,{action:'registerDriver',driver,email:'amir@example.test',password:id(),cnic:'12345-1234567-1'})
  const drive=(action,fields={},expected)=>post(api,{action,key,token,...fields},expected)
  const list=()=>drive('list',{sessionAvailability:true,expectedPlate:driver.plate,vehicle:0})
  const ref=id(),item=id()
  await admin('saveGroceryShop',{address:'Saddar store',enabled:true,fee:5000,revision:0})
  await admin('saveGroceryProduct',{id:item,category:'Fruit',name:'Apples',unit:'1 kg',price:25000,stock:5,enabled:true,revision:0})
  await customer('orderService',{id:ref,...contact,items:[{id:item,quantity:1,revision:1}],total:30000,shopRevision:1})
  const order=async()=> (await customer('riderServices')).orders[0]
  const assignDelivery=async riding=>{
    const {orders:[{drivers}]}=await admin('adminServices')
    assert.equal(!!drivers[0].onRide,riding)
    await admin('manageService',{id:ref,step:'assign',revision:1,driverId:drivers[0].id})
  }
  const delivery=(step,revision,extra={})=>drive('deliveryStep',{kind:'grocery',id:ref,revision,step,...extra})
  const rider=id()+id()
  await list()
  const {ride}=await post(api,{action:'create',token:rider,plan:{pickup:{name:'Park',lat:31.77,lon:74.41},
    dropoff:{name:'Library',lat:31.80,lon:74.40},when:null,riders:1,vehicle:0}})
  const rideStep=action=>drive(action,{id:ride.id})
  const start=async()=>{
    assert.ok((await list()).rides.some(r=>r.id===ride.id))
    await rideStep('accept')
    await rideStep('arrive')
    await rideStep('start')
  }
  const finish=async()=>{
    const {otp}=await post(api,{action:'endOtp',token:rider,id:ride.id})
    await drive('finish',{id:ride.id,otp})
    const {ride:receipt}=await drive('collect',{id:ride.id,method:'cash'})
    assert.ok(receipt.fare.paidAt)
    assert.equal(receipt.fare.totalCents,ride.quoteCents)
  }
  return {start,finish,delivery,assignDelivery,order,list,admin,ride,rideStep,drive,driver,api,ref}
}

test('a driver can accept a grocery order mid-ride and collect its cash without changing the ride',async()=>{
  const f=await combinedJobs()
  await f.start()
  await f.assignDelivery(true)
  await f.delivery('accept',2)
  const active=await f.list()
  assert.equal(active.deliveryDuty,true)
  assert.equal(active.ride.status,'riding')
  assert.equal(active.ride.id,f.ride.id)
  assert.equal(active.busDuty,undefined)
  await f.delivery('pickup',3)
  await f.delivery('deliver',4,{cash:30000})
  assert.equal((await f.list()).ride.status,'riding')
  await f.finish()
  assert.equal((await f.order()).cash,30000)
})

test('a driver delivering groceries still receives ride requests and can finish the ride first',async()=>{
  const f=await combinedJobs()
  await f.assignDelivery(false)
  await f.delivery('accept',2)
  await f.delivery('pickup',3)
  const {rides}=await f.admin('adminLiveRides')
  assert.equal(rides.find(r=>r.id===f.ride.id).eligible.length,1)
  await f.start()
  await f.finish()
  assert.equal((await f.list()).deliveryDuty,true)
  assert.equal((await f.order()).status,'delivering')
  await f.delivery('deliver',4,{cash:30000})
  assert.equal((await f.order()).status,'delivered')
  assert.equal((await f.list()).deliveryDuty,undefined)
})

test('concurrent acceptances keep both jobs and returning a delivery leaves the ride assigned',async()=>{
  const f=await combinedJobs()
  await f.assignDelivery(false)
  await f.list()
  await Promise.all([f.rideStep('accept'),f.delivery('accept',2)])
  assert.equal((await f.order()).status,'collecting')
  assert.equal((await f.list()).ride.id,f.ride.id)
  await f.delivery('pass',3)
  assert.equal((await f.order()).status,'ready')
  assert.equal((await f.list()).ride.status,'accepted')
})

async function market(kind,clock,accountClock) {
  const f=await fixture(kind,clock,accountClock)
  const merchant=await f.registerMerchant('Nida')
  const store={id:id(),revision:0,enabled:true,...contact,name:'City centre',email:'nida@example.test',fee:5000,licence:'ABC-5',verified:true}
  await f.admin('saveBusiness',{...store,email:'unknown@example.test'},400)
  await f.admin('saveBusiness',store)
  const item={businessId:store.id,id:id(),name:'Option A',unit:'Standard',category:kind==='home'?'Plumbing':'Main',stock:2,
    price:10000,enabled:true,revision:0,prescription:true,origin:'Karachi',destination:'Lahore',at:now()+86400000}
  const order={id:id(),businessId:store.id,shopRevision:1,...contact}
  await f.customer('merchantItem',item,401)
  await merchant('merchantItem',item)
  return {...f,merchant,store,item,order}
}

test('restaurant access is scoped and revocable, meal preparation precedes driver assignment',async()=>{
  const {api,admin,customer,merchant,store,item,order}=await market('food')
  const publicView=await post(api,{action:'serviceCatalog',kind:'food'})
  assert.doesNotMatch(JSON.stringify(publicView),/nida|manager|licence|profile/i)
  const body={...order,items:[{id:item.id,revision:1,quantity:2}],total:25000}
  await customer('orderService',{...body,total:1},409)
  await customer('orderService',body)
  await customer('orderService',body)
  assert.equal((await merchant('merchantServices',{kind:'merchant'})).orders.length,1)
  await customer('orderService',{...body,id:id()},409)
  const op={id:order.id,revision:1,step:'prepare'}
  await customer('merchantStep',op,401)
  await admin('manageService',{...op,step:'assign'},409)
  await merchant('merchantStep',op)
  await customer('riderServiceStep',{...op,revision:2,step:'cancel'},409)
  await admin('saveBusiness',{...store,revision:1,email:''})
  assert.equal((await merchant('merchantServices',{kind:'merchant'})).orders.length,0)
  await merchant('merchantStep',{...op,step:'pack',revision:2},403)
  const {orders}=await admin('manageService',{...op,revision:2,step:'pack'})
  assert.equal(orders[0].status,'ready')
  assert.equal(orders[0].total,25000)
})

test('food delivery keeps the original restaurant pickup separate from the customer address through acceptance and refresh',async()=>{
  const {api,admin,customer,merchant,store,item,order}=await market('food')
  const {key,token}=await post(api,{action:'registerDriver',driver:{name:'Amir',car:'Silver sedan',plate:'TEST-456',vehicle:0},
    email:'amir@example.test',password:id(),cnic:'12345-1234567-1'})
  const address='Gulberg Main Street, Lahore'
  await customer('orderService',{...order,address,items:[{id:item.id,revision:1,quantity:1}],total:15000})
  await merchant('merchantStep',{id:order.id,step:'prepare',revision:1})
  await merchant('merchantStep',{id:order.id,step:'pack',revision:2})
  const {orders:[{drivers}]}=await admin('adminServices')
  await admin('manageService',{id:order.id,step:'assign',driverId:drivers[0].id,revision:3})
  const refresh=()=>post(api,{action:'driverDeliveries',kind:'grocery',token,key})
  const [assigned]=(await refresh()).orders
  assert.equal(assigned.address,undefined)
  assert.equal(assigned.store,store.address)
  const accepted=await post(api,{action:'deliveryStep',step:'accept',kind:'food',token,key,id:order.id,revision:4})
  await admin('saveBusiness',{...store,address:'Updated restaurant address',revision:1})
  for(const {orders:[order]} of [accepted,await refresh()]){
    assert.equal(order.status,'collecting')
    assert.equal(order.business,store.name)
    assert.equal(order.store,store.address)
    assert.equal(order.businessAddress,store.address)
    assert.equal(order.address,address)
    assert.ok(order.businessPhone)
  }
})

test('prescriptions need reviewed approval, stay hidden from couriers and collect exact cash',async()=>{
  const {api,admin,customer,merchant,store,item,order}=await market('medicine')
  await admin('saveBusiness',{...store,revision:1,verified:false},400)
  const {key,token}=await post(api,{action:'registerDriver',driver:{name:'Amir',car:'Silver sedan',plate:'TEST-456',vehicle:0},
    email:'amir@example.test',password:id(),cnic:'12345-1234567-1'})
  const orderId=order.id
  const body={...order,items:[{id:item.id,revision:1,quantity:1}],total:15000}
  await customer('orderService',body,400)
  await customer('orderService',{...body,consent:true})
  const op={id:orderId,revision:1,step:'pack'}
  await admin('manageService',{...op,step:'assign'},409)
  await merchant('merchantStep',op,400)
  await merchant('merchantStep',{...op,verified:true,pharmacist:'Nida'})
  const {orders:[{drivers}]}=await admin('adminServices')
  await admin('manageService',{...op,step:'assign',driverId:drivers[0].id,revision:2})
  const drive=(step,revision,extra={},s)=>post(api,{action:'deliveryStep',kind:'medicine',token,key,id:orderId,step,revision,...extra},s)
  const {orders}=await post(api,{action:'driverDeliveries',kind:'grocery',token,key})
  assert.equal(orders[0].kind,'medicine')
  assert.equal(orders[0].phone,undefined)
  assert.doesNotMatch(JSON.stringify(await drive('accept',3)),/Option A|prescription|pharmacist|reviewedAt/)
  await drive('pickup',4)
  await drive('deliver',5,{cash:5},400)
  await drive('deliver',5,{cash:15000})
  const next=id()
  await customer('orderService',{...order,id:next,list:'Private request',consent:true})
  await merchant('merchantStep',{id:next,revision:1,step:'quote',amount:30000,details:'Sealed order'})
  await customer('riderServiceStep',{id:next,revision:2,step:'approve',total:35000})
  await admin('manageService',{id:next,revision:3,step:'assign',driverId:drivers[0].id},409)
  await admin('saveMarketItem',{...item,revision:2,prescription:false})
  const otc=await customer('orderService',{...body,id:id(),items:[{id:item.id,revision:3,quantity:1}]})
  assert.equal(otc.orders[0].prescription,undefined)
  await merchant('merchantStep',{...op,id:otc.orders[0].id})
})

for(const kind of ['hotel','flight','home'])test(kind+' fixed offers, inventory, provider confirmation and quote approval',async()=>{
  const {customer,admin,merchant,order,item}=await market(kind)
  const fixed={...order,productId:item.id,listing:1,guests:2,rooms:2,checkIn:'2026-12-20',checkOut:'2026-12-22',
    passengers:2,trade:'Plumbing',at:now()+3600000,total:kind==='hotel'?40000:kind==='flight'?20000:10000}
  await customer('orderService',{...fixed,total:1},409)
  const {orders:[submitted]}=await customer('orderService',fixed)
  assert.equal(submitted.status,'ready')
  if(kind==='flight')await merchant('merchantItem',{...item,revision:2,at:item.at+60000},409)
  if(kind==='home')await customer('orderService',{...fixed,id:id(),trade:'Painting'},400)
  if(kind!=='home')await customer('orderService',{...fixed,id:id()},409)
  const confirmation={id:order.id,revision:1,step:'confirm',provider:'Company',contact:contact.phone,reference:'PK-123'}
  await merchant('merchantStep',confirmation,400)
  await merchant('merchantStep',{...confirmation,verified:true})
  await admin('manageService',{id:order.id,revision:2,step:'complete'},409)
  const result=await customer('riderServiceStep',{id:order.id,revision:2,step:'cancel'})
  assert.equal(result.orders[0].status,'cancellation')
  await admin('manageService',{id:order.id,revision:3,step:'decline',verified:true,reason:'Provider cancelled'})
  await customer('orderService',{...fixed,id:id()})
  const request={...fixed,id:id(),productId:undefined,origin:'Lahore',destination:'Karachi',notes:'Please quote'}
  await customer('orderService',request)
  await admin('manageService',{id:request.id,step:'quote',revision:1,amount:55000,details:'All fees included'})
  await customer('riderServiceStep',{id:request.id,step:'approve',revision:2,total:1},409)
  await customer('riderServiceStep',{id:request.id,step:'approve',revision:2,total:55000})
  await admin('manageService',{...confirmation,id:request.id,revision:3,verified:true,reference:'PK-234'})
  assert.equal((await customer('riderServices')).orders[0].reference,'PK-234')
})

test('a new merchant can register after business creation but only owner approval grants order access',async()=>{
  const {api,customer,admin,registerMerchant,state}=await fixture('food')
  const store={id:id(),revision:0,enabled:true,...contact,name:'River Kitchen',email:'  NEWMANAGER@example.test ',fee:5000,invite:true}
  for(const email of ['','wrong','admin@example.test'])await admin('saveBusiness',{...store,email},400)
  const saved=await admin('saveBusiness',store)
  assert.equal(saved.stores[0].pendingManager.status,'waiting')
  assert.equal(saved.stores[0].email,'newmanager@example.test')
  const request={id:store.id,revision:1,candidateId:'does-not-exist',verified:true}
  await admin('approveMerchant',request,409)
  const listing={businessId:store.id,id:id(),name:'Biryani',unit:'Plate',category:'Meals',price:10000,stock:5,enabled:true,revision:0}
  await admin('saveMarketItem',listing)
  await customer('orderService',{...contact,id:id(),businessId:store.id,shopRevision:1,
    items:[{id:listing.id,quantity:1,revision:1}],total:15000})
  const merchant=await registerMerchant('newmanager')
  const desk=()=>merchant('merchantServices',{kind:'merchant'})
  const waiting=await desk()
  assert.equal(waiting.pendingApproval,true)
  assert.deepEqual(waiting.stores,[])
  assert.deepEqual(waiting.orders,[])
  await customer('merchantServices',{kind:'merchant'},401)
  await merchant('merchantItem',{...listing,revision:2},403)
  const {pendingManager}= (await admin('adminServices')).stores[0]
  assert.equal(pendingManager.status,'registered')
  assert.equal(pendingManager.name,'newmanager')
  const approval={...request,candidateId:pendingManager.id}
  for(const view of [await post(api,{action:'serviceCatalog',kind:'food'}),await customer('riderServices'),waiting])
    assert.doesNotMatch(JSON.stringify(view),/pendingManager|newmanager|candidateId|merchantEmail/i)
  await admin('approveMerchant',{...approval,verified:false},400)
  await admin('approveMerchant',{...approval,kind:'medicine'},409)
  await admin('approveMerchant',request,409)
  await merchant('approveMerchant',approval,401)
  assert.equal((await desk()).orders.length,0)
  await admin('approveMerchant',approval)
  await admin('approveMerchant',approval,409)
  assert.equal((await desk()).orders.length,1)
  await admin('saveBusiness',{...store,invite:false,email:'',revision:2})
  assert.equal((await desk()).orders.length,0)
  assert.equal(state().office.serviceOrders.length,1)
})

test('changing or cancelling a pending registration invalidates an earlier approval',async()=>{
  const {admin,registerMerchant}=await fixture('hotel')
  const person=await registerMerchant('first')
  const store={id:id(),revision:0,enabled:true,...contact,name:'City Hotel',email:'first@example.test',invite:true}
  const saved=await admin('saveBusiness',store)
  const request={id:store.id,revision:1,candidateId:saved.stores[0].pendingManager.id,verified:true}
  await admin('saveBusiness',{...store,revision:1,email:'second@example.test'})
  await admin('approveMerchant',request,409)
  await admin('saveBusiness',{...store,invite:false,revision:2,email:''})
  await admin('approveMerchant',{...request,revision:3},409)
  const {stores,pendingApproval}=await person('merchantServices',{kind:'merchant'})
  assert.equal(stores.length,0)
  assert.equal(pendingApproval,undefined)
})

async function calendarSetup(kind) {
  let time=now()
  const f=await fixture(kind,()=>time)
  const merchant=await f.registerMerchant('Manager')
  const businessId=id()
  await f.admin('saveBusiness',{...contact,id:businessId,name:'Provider',enabled:true,revision:0,email:'manager@example.test'})
  const item={businessId,id:id(),name:'Test service',unit:'Test details',resource:'Team 1',category:'Standard',enabled:true,
    revision:0,price:150000,days:[5],opens:'09:00',closes:'17:00',duration:30,area:'Clifton, Karachi',bedrooms:2,checked:true}
  const request={businessId,shopRevision:1,id:id(),phone:contact.phone,productId:item.id,listing:1,
    at:now()+3600000,total:kind==='property'?0:item.price}
  return {...f,item,request,merchant,advance:ms=>{time+=ms}}
}
const confirmFields={step:'confirm',provider:'Business',reference:'BH-111',verified:true,contact:contact.phone}
for(const kind of ['doctor','property','salon'])test(kind+' uses PKT hours, holds a shared calendar, then releases on verified cancellation',async()=>{
  const {admin,merchant,item,request,customer,api}=await calendarSetup(kind)
  if(kind==='doctor')await merchant('merchantItem',{...item,checked:false},400)
  await merchant('merchantItem',{...item,days:[]},400)
  await merchant('merchantItem',{...item,duration:0},400)
  await merchant('merchantItem',item)
  const sibling={...item,id:id(),duration:15}
  await admin('saveMarketItem',sibling)
  await customer('orderService',{...request,at:request.at+60000},409)
  await customer('orderService',{...request,at:request.at+86400000},409)
  await customer('orderService',{...request,total:request.total+1},409)
  const {orders:[saved]}=await customer('orderService',{...request,notes:'unrequested information'})
  assert.equal(saved.notes,undefined)
  assert.equal(saved.total,request.total)
  assert.equal(saved.end,saved.at+1800000)
  if(kind==='property')assert.equal(saved.monthlyRent,item.price)
  const catalog=await post(api,{action:'serviceCatalog',kind})
  assert.equal(catalog.orders,undefined)
  assert.deepEqual(catalog.stores[0].products[0].unavailable,[[saved.at,saved.end]])
  const clash={...request,id:id(),productId:sibling.id,at:saved.at+900000}
  await customer('orderService',clash,409)
  await merchant('merchantStep',{id:request.id,revision:1,...confirmFields})
  await customer('riderServiceStep',{id:request.id,revision:2,step:'cancel'})
  await customer('orderService',clash,409)
  await admin('manageService',{id:request.id,revision:3,step:'decline',reason:'Confirmed',verified:true})
  await customer('orderService',clash)
})
test('salon completion requires the appointment end and adjacent times are reusable',async()=>{
  const {admin,item,request,customer,advance}=await calendarSetup('salon')
  await admin('saveMarketItem',item)
  await customer('orderService',request)
  await admin('manageService',{id:request.id,revision:1,...confirmFields})
  await customer('orderService',{...request,id:id(),at:request.at+1800000})
  advance(3600000)
  const done={id:request.id,revision:2,step:'complete'}
  await admin('manageService',done,409)
  advance(1800000)
  await admin('manageService',done)
})
for(const category of ['Car','Bike'])test(category+' rental modes share one vehicle, freeze daily pricing and protect overlapping days',async()=>{
  const {api,admin,item,request,customer,merchant,rider}=await calendarSetup('rental')
  const vehicle={...item,category,resource:'TEST-123',selfPrice:250000,chauffeurPrice:450000}
  await merchant('merchantItem',{...vehicle,selfPrice:null,chauffeurPrice:null},400)
  await merchant('merchantItem',vehicle)
  await admin('saveMarketItem',{...vehicle,id:id(),resource:'Test 123'},409)
  const second=await rider('Another')
  const first={...request,mode:'self',days:3,total:750000}
  const next={...request,id:id(),at:first.at+86400000,mode:'chauffeur',days:2,total:900000}
  await customer('orderService',{...first,total:1},409)
  await customer('orderService',{...first,days:0},400)
  const results=await Promise.all([customer('orderService',first,[200,409]),second('orderService',next,[200,409])])
  assert.equal(results.filter(r=>r.orders).length,1)
  const catalog=await post(api,{action:'serviceCatalog',kind:'rental'})
  assert.doesNotMatch(JSON.stringify([catalog,results]),/TEST-123|resourceKey/i)
  const {orders:[order]}=await admin('adminServices')
  assert.equal(order.vehicleRef,vehicle.resource)
  assert.equal(order.end,first.at+3*86400000)
  await admin('manageService',{id:order.id,revision:1,...confirmFields})
  await admin('saveMarketItem',{...vehicle,revision:1,selfPrice:null,chauffeurPrice:500000})
  const after={...next,at:order.end,id:id(),listing:2,total:1000000}
  await customer('orderService',{...after,mode:'self'},400)
  await customer('orderService',after)
  assert.equal((await admin('adminServices')).orders.find(o=>o.id===order.id).total,order.total)
})

test('ambulance reservations use the plate, duration, actual start and in-transit status',async()=>{
  let time=now()
  const {customer,admin,rider}=await fixture('ambulance',()=>time)
  async function request(who,minutes) {
    const ref=id()
    await who('orderService',{id:ref,...contact,nonEmergency:true,destination:'Clifton Hospital',pickupAt:now()+minutes*60000})
    await admin('manageService',{id:ref,step:'quote',revision:1,amount:120000,details:'Scheduled transport'})
    await who('riderServiceStep',{id:ref,revision:2,step:'approve',total:120000})
    return ref
  }
  const a=await request(customer,60),b=await request(await rider('Other'),149),c=await request(await rider('Third'),150)
  const confirm=(id,extra={},status)=>admin('manageService',{id,revision:3,...confirmFields,vehicle:'Van',plate:'abc 431',...extra},status)
  await confirm(a,{durationMinutes:0},400)
  await confirm(a,{durationMinutes:90,plate:'ABC-431'})
  await confirm(b,{},409)
  await confirm(c)
  assert.equal((await admin('adminServices')).orders.find(o=>o.id===c).durationMinutes,60)
  const start=(id,status)=>admin('manageService',{id,revision:4,step:'start'},status)
  time=now()+61*60000
  await start(a,409)
  await confirm(b,{plate:'ABC-432'})
  await start(b)
  await admin('manageService',{id:b,revision:5,step:'complete'})
  time=now()+150*60000
  await start(c)
  time+=61*60000
  await start(a,409)
  await admin('manageService',{id:c,revision:5,step:'complete'})
  await start(a)
})

test('legacy ambulance descriptions reserve an hour and an in-transit vehicle stays unavailable',async()=>{
  const {customer,admin,rider}=await fixture('ambulance')
  const confirm=(id,extra={},status)=>admin('manageService',{id,revision:3,...confirmFields,vehicle:'Van ABC-431',...extra},status)
  for(const [i,who] of [customer,await rider('Second')].entries()){
    const ref=id()
    await who('orderService',{id:ref,...contact,nonEmergency:true,destination:'Clifton Hospital',pickupAt:now()+(60+i*30)*60000})
    await admin('manageService',{id:ref,step:'quote',revision:1,amount:120000,details:'Scheduled transport'})
    await who('riderServiceStep',{id:ref,revision:2,step:'approve',total:120000})
    if(!i)await confirm(ref)
    else {
      await confirm(ref,{plate:'abc431'},409)
      const first=(await customer('riderServices')).orders[0]
      await admin('manageService',{id:first.id,revision:4,step:'start'})
      await confirm(ref,{plate:'abc431'},409)
    }
  }
})

async function suspendedCourier(){
  const f=await combinedJobs()
  await f.assignDelivery(false)
  await f.delivery('accept',2)
  await f.delivery('pickup',3)
  const target=(await f.admin('adminAccounts')).accounts.find(a=>a.role==='driver')
  const resolve=(step,fields={},status)=>f.admin('manageService',{id:f.ref,revision:4,step,reference:'REC-123',verified:true,...fields},status)
  await resolve('verifyDelivery',{cash:30000},409)
  await f.admin('setSuspension',{role:'driver',accountId:target.id,suspended:true,reason:'Temporary review'})
  await f.drive('deliveryStep',{id:f.ref,kind:'grocery',step:'deliver',revision:4,cash:30000},[401,403])
  return {...f,resolve}
}

test('verified delivery requires exact cash and can only settle once after suspension',async()=>{
  const f=await suspendedCourier()
  await f.resolve('verifyDelivery',{cash:30001},400)
  await f.resolve('verifyDelivery',{cash:30000,verified:false},400)
  const settle=()=>f.resolve('verifyDelivery',{cash:30000},[200,409])
  const results=await Promise.all([settle(),settle()])
  assert.equal(results.filter(r=>r.error).length,1)
  const o=await f.order()
  assert.equal(o.status,'delivered')
  assert.equal(o.cash,30000)
  assert.equal(o.recovery,undefined)
  const {orders:[admin]}=await f.admin('adminServices')
  assert.equal(admin.recovery.length,1)
  assert.equal(admin.recovery[0].reference,'REC-123')
})

test('fleet can transfer collected goods to an eligible driver without a second pickup or new stock hold',async()=>{
  const f=await suspendedCourier()
  const driver={name:'Bilal',car:'Red sedan',plate:'TEST-980',vehicle:0}
  const {key,token}=await post(f.api,{action:'registerDriver',driver,email:'bilal@example.test',password:id(),cnic:'12345-1234567-2'})
  const {orders:[{replacements}]}=await f.admin('adminServices')
  assert.deepEqual(replacements.map(d=>d.name),['Bilal'])
  const driverId=replacements[0].id
  await f.resolve('handoff',{driverId,verified:false},400)
  await f.resolve('handoff',{driverId,reference:''},400)
  await f.resolve('handoff',{driverId:'unavailable'},409)
  await f.resolve('handoff',{driverId})
  const o=await f.order()
  assert.equal(o.status,'delivering')
  assert.equal(o.plate,driver.plate)
  assert.equal(o.recovery,undefined)
  assert.equal(o.replacements,undefined)
  await f.resolve('returned',{reason:'Stale'},409)
  await post(f.api,{action:'deliveryStep',kind:'grocery',id:f.ref,revision:5,step:'deliver',cash:30000,key,token})
  assert.equal((await f.order()).status,'delivered')
  assert.equal((await f.admin('adminServices')).products[0].stock,4)
})

test('accepted courier cannot change plate until delivery is resolved',async()=>{
  const f=await combinedJobs()
  await f.assignDelivery(false)
  const driver={...f.driver,plate:'XYZ-771'},expectedPlate=f.driver.plate
  await f.drive('addVehicle',{expectedPlate,driver})
  await f.delivery('accept',2)
  const change=status=>f.drive('switchVehicle',{expectedPlate,plate:driver.plate},status)
  await change(409)
  await f.drive('updateDriver',{driver:{...driver,plate:'XYZ-772'},expectedPlate},409)
  await f.delivery('pickup',3)
  await change(409)
  assert.equal((await f.order()).plate,expectedPlate)
  await f.delivery('deliver',4,{cash:30000})
  await change()
})

test('hotel completion waits for checkout, including the final night',async()=>{
  let time=now()
  const {order,item,customer,merchant,admin}=await market('hotel',()=>time,now)
  const {orders:[stay]}=await customer('orderService',{...order,productId:item.id,listing:1,guests:2,rooms:2,checkIn:'2026-12-18',checkOut:'2026-12-20',total:40000})
  await merchant('merchantStep',{id:order.id,revision:1,...confirmFields})
  const complete={id:order.id,revision:2,step:'complete'}
  time=stay.at
  await merchant('merchantStep',complete,409)
  time=stay.end-1
  await admin('manageService',complete,409)
  time=stay.end
  await merchant('merchantStep',complete)
  assert.equal((await customer('riderServices')).orders[0].status,'completed')
  await merchant('merchantItem',{...item,stock:1,revision:1})
})

test('hotel capacity accounts for concurrent holds and pending cancellation, allowing back-to-back stays',async()=>{
  const {order,item,customer,merchant,admin,rider}=await market('hotel')
  const fixed={...order,productId:item.id,listing:1,guests:1,rooms:1,checkIn:'2026-12-20',checkOut:'2026-12-22',total:20000}
  await customer('orderService',fixed)
  await merchant('merchantStep',{id:order.id,revision:1,...confirmFields})
  await (await rider('Guest'))('orderService',{...fixed,id:id(),checkIn:'2026-12-21',checkOut:'2026-12-23'})
  const edit={...item,stock:1,revision:1}
  await merchant('merchantItem',edit,409)
  await customer('riderServiceStep',{id:order.id,revision:2,step:'cancel'})
  await admin('saveMarketItem',edit,409)
  await admin('manageService',{id:order.id,revision:3,step:'decline',verified:true,reason:'Provider cancelled'})
  await customer('orderService',{...fixed,id:id(),checkIn:'2026-12-19',checkOut:'2026-12-21'})
  await merchant('merchantItem',edit)
})

test('self-registration is private until owner approval and cannot overwrite or grant another account a business',async()=>{
  const {api,admin,registerMerchant}=await fixture('food')
  const customer=await registerMerchant('Shop'),other=await registerMerchant('Zoya')
  const desk={kind:'merchant'}
  const form={id:id(),revision:0,...contact,name:'Garden Kitchen',fee:7500,email:'zoya@example.test',enabled:true,status:'approved'}
  const {applications:[record],stores}=await customer('applyMerchant',form)
  assert.equal(record.email,'shop@example.test')
  assert.equal(record.status,'pending')
  assert.equal(stores.length,0)
  assert.doesNotMatch(JSON.stringify(record),/"profile"/)
  assert.equal((await other('merchantServices',desk)).applications.length,0)
  await customer('applyMerchant',{...form,id:id()},409)
  await customer('merchantItem',{businessId:form.id},403)
  const catalog=()=>post(api,{action:'serviceCatalog',kind:'food'})
  assert.deepEqual((await catalog()).stores,[])
  assert.equal((await catalog()).applications,undefined)
  const review={...desk,id:form.id,revision:1,decision:'approve',verified:true}
  await customer('reviewMerchantApplication',review,401)
  await admin('reviewMerchantApplication',{...review,verified:false},400)
  assert.equal((await admin('adminMerchantApplications',desk)).applications.length,1)
  assert.equal((await admin('adminOverview')).pendingMerchants,1)
  const results=await Promise.all([1,2].map(()=>admin('reviewMerchantApplication',review,[200,409])))
  assert.equal(results.filter(r=>r.applications).length,1)
  const approved=await customer('merchantServices',desk)
  assert.equal(approved.stores.length,1)
  assert.equal(approved.stores[0].id,approved.applications[0].businessId)
  assert.equal(approved.stores[0].fee,7500)
  assert.equal((await other('merchantServices',desk)).stores.length,0)
  assert.equal((await catalog()).stores.length,1)
  assert.doesNotMatch(JSON.stringify(await catalog()),/example.test|applicant|profile|manager/i)
  await customer('applyMerchant',{...form,revision:2},409)
  assert.equal((await admin('adminOverview')).pendingMerchants,undefined)
})

test('rejected merchants can correct and resubmit, and pharmacy approval requires licence review',async()=>{
  const {admin,registerMerchant}=await fixture('medicine')
  const customer=await registerMerchant('Shop'),other=await registerMerchant('Saira')
  const form={id:id(),revision:0,...contact,name:'Health Pharmacy',fee:0}
  await customer('applyMerchant',form,400)
  const fields={...form,licence:'R-415'}
  await customer('applyMerchant',fields)
  const review={kind:'merchant',id:form.id,revision:1,decision:'reject'}
  await admin('reviewMerchantApplication',review,400)
  await admin('reviewMerchantApplication',{...review,reason:'Correct the address'})
  const result=await customer('merchantServices',{kind:'merchant'})
  assert.equal(result.applications[0].reason,'Correct the address')
  assert.equal(result.stores.length,0)
  await other('applyMerchant',{...fields,revision:2},409)
  await customer('applyMerchant',{...fields,revision:2,address:'North Street, Karachi'})
  const approve={...review,decision:'approve',verified:true,licenceVerified:true}
  await admin('reviewMerchantApplication',approve,409)
  await admin('reviewMerchantApplication',{...approve,revision:3,licenceVerified:false},400)
  await admin('reviewMerchantApplication',{...approve,revision:3})
  const {stores:[store]}=await admin('adminServices')
  assert.equal(store.licence,'R-415')
  assert.equal(store.address,'North Street, Karachi')
})

test('riders and merchants require distinct emails with independent credentials, sessions and suspensions',async()=>{
  const {api,admin,customer,password}=await fixture('food')
  const email='merchant@example.test',businessPassword=id()
  const rider=await post(api,{action:'loginRider',email:'sana@example.test',password})
  await post(api,{action:'registerMerchant',email:' Sana@EXAMPLE.test ',password:businessPassword},409)
  await post(api,{action:'activateMerchant',email:'sana@example.test',password,newPassword:businessPassword},401)
  const store={id:id(),revision:0,enabled:true,...contact,name:'New cafe',email,fee:0}
  await admin('saveBusiness',store,400)
  const merchant=await post(api,{action:'registerMerchant',email,password:businessPassword})
  await post(api,{action:'registerRider',email:' MERCHANT@example.test ',password},409)
  const desk={action:'merchantServices',kind:'merchant',merchantId:merchant.token,merchantKey:merchant.key}
  const ride={action:'riderServices',kind:'food',riderId:rider.token,riderKey:rider.key}
  assert.notEqual(merchant.token,rider.token)
  await post(api,{action:'loginMerchant',email,password},401)
  await post(api,{action:'loginRider',email:'sana@example.test',password:businessPassword},401)
  await post(api,{...desk,merchantId:rider.token,merchantKey:rider.key},401)
  await post(api,{...ride,riderId:merchant.token,riderKey:merchant.key},401)
  const {accounts}=await admin('adminAccounts')
  assert.equal(accounts.length,2)
  const manager=accounts.find(a=>a.role==='merchant')
  const person=accounts.find(a=>a.role==='rider')
  assert.notEqual(person.id,manager.id)
  await admin('saveBusiness',store)
  await admin('setSuspension',{role:'merchant',accountId:manager.id,suspended:true,reason:'Business review'})
  await post(api,desk,403)
  await post(api,ride)
  await admin('setSuspension',{role:'merchant',accountId:manager.id,suspended:false})
  await admin('setSuspension',{role:'rider',accountId:person.id,suspended:true,reason:'Rider review'})
  assert.equal((await post(api,desk)).stores.length,1)
  await post(api,{action:'logoutMerchant',key:merchant.key,token:merchant.token})
  await post(api,desk,401)
  await admin('setSuspension',{role:'rider',accountId:person.id,suspended:false})
  await customer('riderServices')
})

test('a legacy manager confirms the existing login once, preserving grants, applications and history',async()=>{
  const {api,admin,customer,storage,state,password}=await fixture('food')
  const {data}=await storage.read(false)
  const {profile,email}=data.riders[0]
  const store={id:id(),revision:0,enabled:true,...contact,name:'Legacy cafe',email,fee:0,invite:true}
  await admin('saveBusiness',store,400)
  // Model the stored assignment from before the separate merchant role.
  state().office={cases:[],payments:[],businesses:[{...store,kind:'food',invite:false,revision:1,manager:profile,products:[]}]}
  await admin('saveBusiness',{...store,invite:false,revision:1})
  const office=state().office
  office.merchantApplications=[{id:id(),revision:1,kind:'food',profile,email,status:'pending'}]
  office.serviceOrders=[{id:id(),kind:'food',businessId:store.id,status:'delivered',total:10000}]
  const before=structuredClone(office)
  const credentials={email,password,newPassword:id()}
  await customer('merchantServices',{kind:'merchant'},401)
  await post(api,{action:'registerMerchant',email,password:id()},409)
  await post(api,{action:'activateMerchant',...credentials,password:id()},401)
  await post(api,{action:'activateMerchant',...credentials,newPassword:password},400)
  const m=await post(api,{action:'activateMerchant',...credentials})
  const desk=await post(api,{action:'merchantServices',kind:'merchant',merchantId:m.token,merchantKey:m.key})
  assert.equal(desk.orders[0].id,office.serviceOrders[0].id)
  assert.equal(desk.stores[0].id,store.id)
  assert.equal(desk.applications[0].id,office.merchantApplications[0].id)
  assert.deepEqual(state().office,before)
  await post(api,{action:'activateMerchant',...credentials},409)
  await post(api,{action:'loginMerchant',email,password},401)
  await post(api,{action:'loginMerchant',email,password:credentials.newPassword})
  await post(api,{action:'loginRider',email,password})
  await customer('riderServices')
})
