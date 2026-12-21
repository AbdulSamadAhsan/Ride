// Service requests share the conditional dispatch write with ride and bus
// assignments. Only owner-controlled prices and stock are authoritative.
import {completeAfter,deliveryKind,marketKinds,reservationKind} from './market-kinds.mjs'
import {applyMerchant,merchantApplications,reviewMerchantApplication,approveMerchant,businesses,businessFor,businessView,managedBy,marketOrder,saveBusiness,saveListing,releaseMarketStock,confirmBooking} from './market.mjs'
import {audit} from './audit.mjs'
import {phoneInput} from './phone.mjs'
import {riderBookingError,changingMerchant,changingDriver} from './fleet-guard.mjs'
import {isLiveRide} from './customer.mjs'
import {duesPaused} from './dues.mjs'
import {isDriverBlocked} from './driver-safety.mjs'
import {onBusDuty} from './live-dispatch.mjs'

const merchants=['applyMerchant','merchantServices','merchantStep','merchantItem']
const admin=['adminMerchantApplications','reviewMerchantApplication','approveMerchant','saveBusiness','saveMarketItem','adminServices','saveGroceryShop','saveGroceryProduct','manageService']
const driver=['driverDeliveries','deliveryStep']
const reads=['adminMerchantApplications','merchantServices','serviceCatalog','riderServices','adminServices','driverDeliveries']
export const serviceActions=[...merchants,...admin,...driver,'serviceCatalog','riderServices','orderService','riderServiceStep']
const kinds=['grocery','ambulance',...marketKinds]
const terminal=o=>['cancelled','declined','completed','delivered','returned'].includes(o.status)
const integer=(n,min=0,max=100000000)=>Number.isSafeInteger(n)&&n>=min&&n<=max
const validId=s=>typeof s==='string' && /^[a-f0-9]{32}$/.test(s)
const clean=(s,max=100,min=2)=>typeof s==='string' && !/[\x00-\x08\x0b-\x1f]/.test(s) &&
  s.trim().length>=min && s.trim().length<=max ? s.trim() : ''
const phone=s=>phoneInput(clean(s,25))
const reject=(error,status=400)=>({error,status})
const changed=()=>reject('This record changed. Refresh and review it before continuing.',409)
const items=office=>office.groceryProducts??[]
const requests=office=>office.serviceOrders??[]
const shop=office=>office.groceryShop??{revision:0,enabled:false,fee:0,address:''}
const blocks=(office,o,owner)=>isDriverBlocked(office,{historyOwner:o.profile},owner)
// A delivery can overlap a ride, but never another delivery or bus duty.
function available(snapshot,owner,time,except) {
  return !changingDriver(snapshot,owner,time) && !duesPaused(snapshot.office,owner) && !onBusDuty(snapshot,owner) &&
    !requests(snapshot.office).some(o=>o!==except && o.driverHash===owner && !terminal(o))
}

function eligibleCourier(snapshot,o,d,time) {
  return !d.busOnly && !blocks(snapshot.office,o,d.owner) && available(snapshot,d.owner,time,o) &&
    !onBusDuty(snapshot,d.owner,d.plate)
}
const missingCourier=(o,drivers)=>o.status==='delivering' && !!o.driverHash && !drivers.some(d=>d.owner===o.driverHash)
const courierChoice=({id,name,plate})=>({id,name,plate})

// Older confirmations stored a free-form vehicle and plate together.
// Prefer the explicit plate on new entries, falling back to the trailing
// registration on older descriptions such as "White van ABC-431".
const plateKey=value=>value.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu,'')
function ambulancePlate(o) {
  if(o.plate)return plateKey(o.plate)
  const raw=o.vehicle.trim()
  return plateKey(raw.match(/[a-z]{1,5}[ -]*[0-9]{1,6}[a-z]?$/i)?.[0]??raw)
}
function ambulanceConflict(office,order,vehicle,time,starting=false) {
  const plate=ambulancePlate(vehicle)
  const start=starting?time:order.pickupAt
  const end=start+(vehicle.durationMinutes??60)*60000
  return requests(office).some(t=>{
    if(t===order || t.kind!=='ambulance' || !['confirmed','transporting'].includes(t.status) ||
        ambulancePlate(t)!==plate)return false
    if(t.status==='transporting')return true
    // A delayed pickup must not start on top of the next reservation.
    return start<t.pickupAt+(t.durationMinutes??60)*60000 && t.pickupAt<end
  })
}

function catalog(office) {
  const {enabled,revision,fee}=shop(office)
  return {shop:{enabled,revision,fee},products:enabled?items(office).filter(i=>i.enabled).map(p=>({...p,revision:p.listing})):[]}
}
function view(snapshot,role,identity,time,kind,drivers) {
  const office=snapshot.office??{}
  if(role==='admin'&&kind==='merchant')return {applications:merchantApplications(office,role,identity),now:time}
  const market=marketKinds.includes(kind)||role==='merchant'
  const stores=market && role!=='driver' ? businessView(office,role,kind,identity,time) : []
  if(role==='public')return market?{stores,now:time}:catalog(office)
  const orders=[]
  const riding=role==='admin' && deliveryKind(kind)
    ? new Set(snapshot.rides.filter(r=>r.driverHash && isLiveRide(r,time)).map(r=>r.driverHash)) : null
  for(const o of requests(office)) {
    if(role==='merchant' ? !stores.some(s=>s.id===o.businessId) :
       role==='driver' ? !deliveryKind(o.kind) : o.kind!==kind)continue
    if((role==='rider' && o.profile!==identity.profile) ||
      (role==='driver' && o.driverHash!==identity.owner))continue
    const {driverHash,profile,driverId,resourceKey,recovery,...data}=o
    if(role==='admin' && deliveryKind(kind)) {
      if(recovery)data.recovery=recovery
      if(missingCourier(o,drivers))data.replacements=drivers.filter(d=>eligibleCourier(snapshot,o,d,time)).map(courierChoice)
    }
    if(role==='admin' && deliveryKind(kind) && ['ready','assigned'].includes(o.status))
      data.drivers=drivers.filter(d=>eligibleCourier(snapshot,o,d,time))
        .map(({id,name,plate,owner})=>({id,name,plate,...(riding.has(owner)&&{onRide:true})}))
    if(role==='driver' && (o.status==='assigned'||terminal(o))) {
      delete data.phone
      delete data.name
      delete data.address
      delete data.list
      delete data.details
      delete data.items
    }
    if(role==='driver' && o.kind==='medicine'){
      for(const field of ['items','list','pharmacist','reviewedAt','prescription','details','reason'])delete data[field]
    }
    if(role==='rider'){delete data.store;delete data.vehicleRef}
    if(role==='merchant' && deliveryKind(o.kind)){
      delete data.address
      if(!o.prescription || terminal(o))delete data.phone
    }
    orders.push(data)
  }
  if(market && role!=='driver')return {stores,orders,now:time,
    ...(role==='merchant' && {applications:merchantApplications(office,role,identity)}),
    ...(role==='merchant' && identity.merchantEmail && businesses(office).some(s=>!s.manager && s.email===identity.merchantEmail) && {pendingApproval:true})}
  if(kind!=='grocery' || role==='driver')return {orders,now:time}
  return {orders,now:time,...(role==='admin'?{shop:shop(office),products:items(office)}:catalog(office))}
}

function saveShop(office,b) {
  if(b.revision!==shop(office).revision)return changed()
  const address=clean(b.address,180)
  if(!address || typeof b.enabled!=='boolean' || !integer(b.fee,0,10000000))
    return reject('Enter the store pickup address and a valid delivery fee.')
  office.groceryShop={address,enabled:b.enabled,fee:b.fee,revision:b.revision+1}
}
function saveProduct(office,b) {
  const products=office.groceryProducts??=[]
  const old=products.find(p=>p.id===b.id)
  if(!validId(b.id) || (old?.revision??0)!==b.revision)return changed()
  const name=clean(b.name,60),unit=clean(b.unit,30,1),category=clean(b.category,32)
  if(!name||!unit||!category||!integer(b.price,1)||!integer(b.stock,0,1000000)||typeof b.enabled!=='boolean')
    return reject('Check the product name, category, unit, price and stock.')
  const product={id:b.id,revision:b.revision+1,listing:b.revision+1,name,unit,category,price:b.price,stock:b.stock,enabled:b.enabled}
  if(old)Object.assign(old,product)
  else products.unshift(product)
}
function order(office,b,identity,time) {
  if(!validId(b.id))return reject('Invalid request reference.')
  const orders=office.serviceOrders??=[]
  const prior=orders.find(o=>o.id===b.id)
  if(prior)return prior.profile===identity.profile && prior.kind===b.kind?{duplicate:true}:changed()
  const contact=phone(b.phone),address=clean(b.address,180,5)
  if(!contact || (!reservationKind(b.kind) && !address))return reject('Enter a valid contact number and full address.')
  const o={id:b.id,kind:b.kind,profile:identity.profile,name:identity.name,phone:contact,address,
    createdAt:time,updatedAt:time,status:'requested',revision:1}
  if(marketKinds.includes(b.kind)) {
    delete o.address
    const error=marketOrder(office,o,b,time)
    if(error)return error
  } else if(b.kind==='grocery') {
    const settings=shop(office)
    if(!settings.enabled || b.shopRevision!==settings.revision)return reject('Store settings changed. Refresh before ordering.',409)
    o.store=settings.address
    o.fee=settings.fee
    if(b.list!==undefined) {
      o.list=clean(b.list,1000,3)
      if(!o.list || b.items!==undefined)return reject('Send a shopping list with the quantities you need.')
    } else {
      if(!Array.isArray(b.items)||!b.items.length||b.items.length>30)return reject('Choose 1–30 different products.')
      const seen=new Set()
      o.items=[]
      o.subtotal=0
      for(const line of b.items) {
        const p=items(office).find(p=>p.id===line?.id)
        if(!p?.enabled||seen.has(p.id)||!integer(line.quantity,1,99)||p.stock<line.quantity||p.listing!==line.revision)return reject('Cart details or stock changed. Refresh and review your cart.',409)
        seen.add(p.id)
        const {id,name,unit,price}=p
        o.items.push({id,name,unit,price,quantity:line.quantity})
        o.subtotal+=price*line.quantity
      }
      if(!integer(o.subtotal,1) || b.total!==o.subtotal+o.fee)return reject('Check the order total and delivery fee.')
      o.total=b.total
      o.status='ready'
      for(const line of o.items) {
        const product=items(office).find(p=>p.id===line.id)
        product.stock-=line.quantity
        product.revision++
      }
    }
  } else {
    const destination=clean(b.destination,180,3)
    if(!destination || destination.toLowerCase()===address.toLowerCase() || b.nonEmergency!==true ||
       !integer(b.pickupAt,time+1,time+180*86400000))
      return reject('Confirm non-emergency transport, a different destination and a future pickup within 180 days.')
    Object.assign(o,{pickupAt:b.pickupAt,destination})
  }
  orders.unshift(o)
}
function restoreStock(office,o) {
  if(o.businessId)return releaseMarketStock(office,o)
  for(const line of o.items??[]) {
    const p=items(office).find(p=>p.id===line.id)
    if(p){p.stock+=line.quantity;p.revision++}
  }
}

function update(snapshot,role,identity,drivers,b,time) {
  const office=snapshot.office
  const o=requests(office).find(o=>o.id===b.id && o.kind===b.kind)
  if(!o || (role==='rider' && o.profile!==identity.profile) || (role==='driver' && o.driverHash!==identity.owner))
    return reject('Request unavailable.',404)
  if(terminal(o)||o.revision!==b.revision)return changed()
  const {step}=b
  const delivery=deliveryKind(o.kind),booking=reservationKind(o.kind)
  const operator=role==='admin'||role==='merchant'
  if(role==='merchant' && !managedBy(businessFor(office,o.businessId),identity))return reject('Business unavailable.',403)
  const old=o.status
  const beforePickup=['requested','quoted','ready','assigned','confirmed','pending','preparing','cancellation'].includes(old)
  const clearDriver=()=>{
    delete o.driverHash
    delete o.driverId
    delete o.courier
    delete o.plate
  }
  if(role==='rider' && step==='cancel' && booking && old==='confirmed') {
    o.status='cancellation'
  } else if(role==='rider' && step==='cancel' && beforePickup && !['preparing','cancellation'].includes(old) &&
    !(o.kind==='food' && ['ready','assigned'].includes(old))) {
    restoreStock(office,o)
    o.status='cancelled'
    clearDriver()
  } else if(role==='admin' && delivery && ['handoff','verifyDelivery'].includes(step) && old==='delivering') {
    if(!missingCourier(o,drivers) || changingDriver(snapshot,o.driverHash,time))
      return reject('Refresh the order. Only unavailable couriers need a fleet resolution.',409)
    const reference=clean(b.reference,80,3)
    if(!reference||b.verified!==true)return reject('Verify the physical handover and enter a reference.')
    const record={step,reference,at:time,from:o.courier,plate:o.plate,driverId:o.driverId}
    if(step==='handoff') {
      const d=drivers.find(d=>d.id===b.driverId)
      if(!d || !eligibleCourier(snapshot,o,d,time))return reject('Choose an eligible replacement courier.',409)
      Object.assign(record,{to:d.name,toPlate:d.plate,toId:d.id})
      // The replacement has the goods already. Never reserve inventory again.
      Object.assign(o,{driverHash:d.owner,driverId:d.id,courier:d.name,plate:d.plate})
    } else {
      if(b.cash!==o.total)return reject('Confirm the exact cash total before completing this order.')
      o.cash=b.cash
      o.status='delivered'
    }
    o.recovery??=[]
    o.recovery.push(record)
  } else if(role==='admin' && delivery && step==='returned' && old==='delivering') {
    if(!clean(b.reason,180))return reject('Explain why this delivery was returned.')
    o.reason=clean(b.reason,180)
    // Returned meals and medicines must not go back into saleable inventory.
    if(o.kind==='grocery')restoreStock(office,o)
    o.status='returned'
  } else if(operator && step==='decline' && (beforePickup || old==='collecting') &&
      (role==='admin'||!['assigned','collecting'].includes(old))) {
    if(booking && ['confirmed','cancellation'].includes(old) && b.verified!==true)return reject('Verify cancellation with the provider first.')
    o.reason=clean(b.reason,180)
    if(!o.reason)return reject('Provide the customer with a reason.')
    if(!(o.kind==='food' && ['preparing','ready','assigned','collecting'].includes(old)))restoreStock(office,o)
    o.status=old==='cancellation'?'cancelled':'declined'
    clearDriver()
  } else if(booking && operator && old==='cancellation' && step==='keep' && clean(b.reason,180)) {
    o.reason=clean(b.reason,180)
    o.status='confirmed'
  } else if(booking && operator && old==='confirmed' && step==='complete') {
    if(time<completeAfter(o))return reject('Wait until the scheduled completion time.',409)
    o.status='completed'
  } else if(booking && o.at<=time) {
    return reject('This date has passed. Close the request and choose another date.',409)
  } else if(booking && operator && old==='ready' && step==='confirm') {
    const error=confirmBooking(office,o,b,time)
    if(error)return error
  } else if(operator && o.kind==='food' && step==='prepare' && old==='pending') {
    o.status='preparing'
  } else if(operator && o.kind==='food' && step==='pack' && old==='preparing') {
    o.status='ready'
  } else if(operator && o.kind==='medicine' && step==='pack' && old==='pending') {
    if(o.prescription) {
      if(b.verified!==true || !clean(b.pharmacist,100,3))return reject('Record the pharmacist’s prescription check before dispatch.')
      o.pharmacist=clean(b.pharmacist,100,3)
      o.reviewedAt=time
    }
    o.status='ready'
  } else if(o.kind==='ambulance' && o.pickupAt<=time && !['confirmed','transporting'].includes(old)) {
    return reject('This pickup time has passed. Close this request and arrange another time.',409)
  } else if(operator && step==='quote' && old==='requested') {
    if(!integer(b.amount,1) || !clean(b.details,500))return reject('Add a valid price and describe what it includes.')
    o.details=clean(b.details,500)
    o.subtotal=b.amount
    o.total=b.amount+(o.fee??0)
    o.status='quoted'
  } else if(role==='rider' && step==='approve' && old==='quoted' && b.total===o.total) {
    o.status=o.prescription?'pending':'ready'
    o.approvedAt=time
  } else if(o.kind==='ambulance' && role==='admin' && step==='confirm' && old==='ready') {
    const provider=clean(b.provider),vehicle=clean(b.vehicle,60),contact=phone(b.contact)
    if(!provider || !contact || !vehicle)return reject('Enter the confirmed provider, contact number and vehicle details.')
    const durationMinutes=b.durationMinutes===undefined?60:b.durationMinutes
    const plate=b.plate===undefined?undefined:clean(b.plate,20)
    if(!integer(durationMinutes,1,1440))return reject('Enter an expected duration of 1–1440 minutes.')
    if(b.plate!==undefined && (!plate || plateKey(plate).length<2))return reject('Enter the ambulance number plate.')
    const booking={provider,contact,vehicle,durationMinutes,...(plate&&{plate})}
    if(ambulanceConflict(office,o,booking,time))return reject('This ambulance is in transit or reserved for an overlapping time.',409)
    Object.assign(o,booking,{status:'confirmed'})
  } else if(o.kind==='ambulance' && role==='admin' && step==='start' && old==='confirmed') {
    if(ambulanceConflict(office,o,o,time,true))
      return reject('This ambulance is in transit or the transfer would overlap another booking.',409)
    o.status='transporting'
  } else if(o.kind==='ambulance' && role==='admin' && step==='complete' && old==='transporting') {
    o.status='completed'
  } else if(delivery && role==='admin' && step==='assign' && ['ready','assigned'].includes(old)) {
    const d=drivers.find(d=>d.id===b.driverId && !d.busOnly)
    if(!d || !eligibleCourier(snapshot,o,d,time))
      return reject('Choose an eligible driver who is free for delivery.',409)
    Object.assign(o,{driverHash:d.owner,driverId:d.id,courier:d.name,plate:d.plate,status:'assigned'})
  } else if(delivery && ((role==='driver' && step==='pass') || (role==='admin' && step==='release')) &&
    ['assigned','collecting'].includes(old)) {
    clearDriver()
    o.status='ready'
  } else if(delivery && role==='driver' && step==='accept' && old==='assigned') {
    if(!available(snapshot,identity.owner,time,o) || onBusDuty(snapshot,identity.owner,identity.driver.plate) ||
      blocks(office,o,identity.owner))return reject('Delivery unavailable. Check other deliveries, bus duty and account status.',409)
    Object.assign(o,{status:'collecting',plate:identity.driver.plate,courier:identity.driver.name})
  } else if(delivery && role==='driver' && step==='pickup' && old==='collecting') {
    o.status='delivering'
  } else if(delivery && role==='driver' && step==='deliver' && old==='delivering') {
    if(b.cash!==o.total)return reject('Confirm the exact cash total before completing this order.')
    o.cash=b.cash
    o.status='delivered'
  } else return reject('This action is unavailable. Refresh and check the current status.',409)
  o.revision++
  o.updatedAt=time
}

export async function handleServices({body:b,request,accounts,read,write,now,fail,reply}) {
  const {action,kind}=b
  const role=admin.includes(action)?'admin':merchants.includes(action)?'merchant':driver.includes(action)?'driver':action==='serviceCatalog'?'public':'rider'
  const writing=!reads.includes(action)
  if((['merchantServices','adminMerchantApplications','reviewMerchantApplication'].includes(action)?kind!=='merchant':!kinds.includes(kind)) ||
    (role==='driver'&&!deliveryKind(kind)) || (role==='public'&&kind==='ambulance') ||
    (action.startsWith('saveGrocery') && kind!=='grocery') ||
    (['applyMerchant','merchantItem','merchantStep','saveMarketItem','saveBusiness','approveMerchant'].includes(action)&&!marketKinds.includes(kind)))
    return fail('Choose a valid service.',400)
  for(let attempt=0;attempt<6;attempt++) {
    let identity,drivers=[]
    if(role!=='public') {
      const auth=role==='merchant'?{action,token:b.merchantId,key:b.merchantKey}:
        role==='rider'?{action,token:b.riderId,key:b.riderKey}:b
      if(!auth.key || (role!=='admin' && !auth.token))return fail('Sign in to continue.',401)
      identity=await accounts.authorize(role,auth,request)
      if(identity instanceof Response)return identity
      if(!identity || identity.staffRole || (['rider','merchant'].includes(role) && !identity.profile) ||
        (role==='driver' && (!identity.driver || identity.driver.busOnly)))return fail('Access denied.',403)
      if(identity.suspended && (writing || role==='driver' || role==='merchant'))return fail('This account is suspended.',403)
    }
    const snapshot=await read(writing,{action:'list'})
    const office=snapshot.office??={cases:[],payments:[]}
    const time=now()
    if(role==='admin' && deliveryKind(kind)) {
      drivers=await accounts.busDrivers(b,request)
      if(drivers instanceof Response)return drivers
    }
    const output=()=>view(snapshot,role,identity,time,kind,drivers)
    if(!writing)return reply(output())
    if(role==='merchant') {
      if(changingMerchant(snapshot,identity.profile,time))return fail('Merchant access is changing. Refresh and try again.',409)
      const latest=await accounts.authorize('merchant',{action,token:b.merchantId,key:b.merchantKey},request)
      if(latest instanceof Response)return latest
      if(!latest?.profile||latest.profile!==identity.profile)return fail('Sign in as a merchant.',401)
      if(latest.suspended)return fail('This account is suspended.',403)
    }
    if(role==='rider' && (action==='orderService'||b.step!=='cancel')) {
      const error=await riderBookingError({snapshot,identity,body:b,request,accounts,time,fail})
      if(error)return error
    }
    if(role==='driver') {
      if(changingDriver(snapshot,identity.owner,time))return fail('This driver is unavailable.',409)
      // Re-read after the queue snapshot so a vehicle change just before
      // acceptance cannot attach a stale plate to this delivery.
      const current=await accounts.activeDriver(identity.owner)
      if(!current)return fail('This driver is unavailable.',409)
      identity={...identity,driver:current}
    }
    const result=action==='applyMerchant'?applyMerchant(office,b,identity,time):
      action==='reviewMerchantApplication'?reviewMerchantApplication(office,b,identity,time):
      action==='approveMerchant'?approveMerchant(office,b,identity):
      action==='saveBusiness'?saveBusiness(office,b,identity):
      ['saveMarketItem','merchantItem'].includes(action)?saveListing(office,b,identity,role==='merchant',time):
      action==='saveGroceryShop'?saveShop(office,b):
      action==='saveGroceryProduct'?saveProduct(office,b):
      action==='orderService'?order(office,b,identity,time):update(snapshot,role,identity,drivers,b,time)
    if(result?.error)return fail(result.error,result.status)
    if(result?.duplicate)return reply(output())
    if(role==='admin'||role==='merchant')audit(office,{action,id:b.id,...(action==='reviewMerchantApplication'&&{decision:b.decision})},time,role==='merchant'?{staffRole:'merchant'}:undefined)
    if(await write(snapshot.rides,snapshot.version,snapshot))return reply(output())
  }
  return fail('Requests changed. Refresh and try again.',409)
}
