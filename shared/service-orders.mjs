// Service requests share the conditional dispatch write with ride and bus
// assignments. Only owner-controlled prices and stock are authoritative.
import {audit} from './audit.mjs'
import {phoneInput} from './phone.mjs'
import {riderBookingError,changingDriver} from './fleet-guard.mjs'
import {isLiveRide} from './customer.mjs'
import {duesPaused} from './dues.mjs'
import {isDriverBlocked} from './driver-safety.mjs'
import {onBusDuty} from './live-dispatch.mjs'

const admin=['adminServices','saveGroceryShop','saveGroceryProduct','manageService']
const driver=['driverDeliveries','deliveryStep']
const reads=['serviceCatalog','riderServices','adminServices','driverDeliveries']
export const serviceActions=[...admin,...driver,'serviceCatalog','riderServices','orderService','riderServiceStep']
const kinds=['grocery','ambulance']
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

function catalog(office) {
  const {enabled,revision,fee}=shop(office)
  return {shop:{enabled,revision,fee},products:enabled?items(office).filter(i=>i.enabled).map(p=>({...p,revision:p.listing})):[]}
}
function view(snapshot,role,identity,time,kind,drivers) {
  const office=snapshot.office??{}
  if(role==='public')return catalog(office)
  const orders=[]
  const riding=role==='admin' && kind==='grocery'
    ? new Set(snapshot.rides.filter(r=>r.driverHash && isLiveRide(r,time)).map(r=>r.driverHash)) : null
  for(const o of requests(office)) {
    if(o.kind!==kind || (role==='rider' && o.profile!==identity.profile) ||
      (role==='driver' && o.driverHash!==identity.owner))continue
    const {driverHash,profile,driverId,...data}=o
    if(role==='admin' && kind==='grocery' && ['ready','assigned'].includes(o.status))
      data.drivers=drivers.filter(d=>!d.busOnly && !onBusDuty(snapshot,d.owner,d.plate) && !blocks(office,o,d.owner) && available(snapshot,d.owner,time,o))
        .map(({id,name,plate,owner})=>({id,name,plate,...(riding.has(owner)&&{onRide:true})}))
    if(role==='driver' && (o.status==='assigned'||terminal(o))) {
      delete data.phone
      delete data.name
      delete data.address
      delete data.list
      delete data.details
      delete data.items
    }
    if(role==='rider')delete data.store
    orders.push(data)
  }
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
  if(!contact || !address)return reject('Enter a valid contact number and full address.')
  const o={id:b.id,kind:b.kind,profile:identity.profile,name:identity.name,phone:contact,address,
    createdAt:time,updatedAt:time,status:'requested',revision:1}
  if(b.kind==='grocery') {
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
  const grocery=o.kind==='grocery'
  const old=o.status
  const beforePickup=['requested','quoted','ready','assigned','confirmed'].includes(old)
  const clearDriver=()=>{
    delete o.driverHash
    delete o.driverId
    delete o.courier
    delete o.plate
  }
  if(role==='rider' && step==='cancel' && beforePickup) {
    restoreStock(office,o)
    o.status='cancelled'
    clearDriver()
  } else if(role==='admin' && grocery && step==='returned' && old==='delivering') {
    if(!clean(b.reason,180))return reject('Explain why this delivery was returned.')
    o.reason=clean(b.reason,180)
    restoreStock(office,o)
    o.status='returned'
  } else if(role==='admin' && step==='decline' && (beforePickup || old==='collecting')) {
    o.reason=clean(b.reason,180)
    if(!o.reason)return reject('Provide the customer with a reason.')
    restoreStock(office,o)
    o.status='declined'
    clearDriver()
  } else if(!grocery && o.pickupAt<=time && !['confirmed','transporting'].includes(old)) {
    return reject('This pickup time has passed. Close this request and arrange another time.',409)
  } else if(role==='admin' && step==='quote' && old==='requested') {
    if(!integer(b.amount,1) || !clean(b.details,500))return reject('Add a valid price and describe what it includes.')
    o.details=clean(b.details,500)
    o.subtotal=b.amount
    o.total=b.amount+(o.fee??0)
    o.status='quoted'
  } else if(role==='rider' && step==='approve' && old==='quoted' && b.total===o.total) {
    o.status='ready'
    o.approvedAt=time
  } else if(!grocery && role==='admin' && step==='confirm' && old==='ready') {
    const provider=clean(b.provider),vehicle=clean(b.vehicle,60),contact=phone(b.contact)
    if(!provider || !contact || !vehicle)return reject('Enter the confirmed provider, contact number and vehicle details.')
    const duplicate=requests(office).some(t=>t!==o && t.status==='confirmed' &&
      t.pickupAt===o.pickupAt && t.vehicle.toLowerCase()===vehicle.toLowerCase())
    if(duplicate)return reject('This vehicle is already confirmed for that time.',409)
    Object.assign(o,{provider,contact,vehicle,status:'confirmed'})
  } else if(!grocery && role==='admin' && step==='start' && old==='confirmed') {
    o.status='transporting'
  } else if(!grocery && role==='admin' && step==='complete' && old==='transporting') {
    o.status='completed'
  } else if(grocery && role==='admin' && step==='assign' && ['ready','assigned'].includes(old)) {
    const d=drivers.find(d=>d.id===b.driverId && !d.busOnly)
    if(!d || blocks(office,o,d.owner) || !available(snapshot,d.owner,time,o) || onBusDuty(snapshot,d.owner,d.plate))
      return reject('Choose an eligible driver who is free for delivery.',409)
    Object.assign(o,{driverHash:d.owner,driverId:d.id,courier:d.name,plate:d.plate,status:'assigned'})
  } else if(grocery && ((role==='driver' && step==='pass') || (role==='admin' && step==='release')) &&
    ['assigned','collecting'].includes(old)) {
    clearDriver()
    o.status='ready'
  } else if(grocery && role==='driver' && step==='accept' && old==='assigned') {
    if(!available(snapshot,identity.owner,time,o) || onBusDuty(snapshot,identity.owner,identity.driver.plate) ||
      blocks(office,o,identity.owner))return reject('Delivery unavailable. Check other deliveries, bus duty and account status.',409)
    Object.assign(o,{status:'collecting',plate:identity.driver.plate,courier:identity.driver.name})
  } else if(grocery && role==='driver' && step==='pickup' && old==='collecting') {
    o.status='delivering'
  } else if(grocery && role==='driver' && step==='deliver' && old==='delivering') {
    if(b.cash!==o.total)return reject('Confirm the exact cash total before completing this order.')
    o.cash=b.cash
    o.status='delivered'
  } else return reject('This action is unavailable. Refresh and check the current status.',409)
  o.revision++
  o.updatedAt=time
}

export async function handleServices({body:b,request,accounts,read,write,now,fail,reply}) {
  const {action,kind}=b
  const role=admin.includes(action)?'admin':driver.includes(action)?'driver':action==='serviceCatalog'?'public':'rider'
  const writing=!reads.includes(action)
  if(!kinds.includes(kind) || (kind!=='grocery' && (role==='driver' || role==='public' || action.startsWith('saveGrocery'))))
    return fail('Choose a valid service.',400)
  for(let attempt=0;attempt<6;attempt++) {
    let identity,drivers=[]
    if(role!=='public') {
      const auth=role==='rider'?{action,token:b.riderId,key:b.riderKey}:b
      if(!auth.key || (role!=='admin' && !auth.token))return fail('Sign in to continue.',401)
      identity=await accounts.authorize(role,auth,request)
      if(identity instanceof Response)return identity
      if(!identity || identity.staffRole || (role==='rider' && !identity.profile) ||
        (role==='driver' && (!identity.driver || identity.driver.busOnly)))return fail('Access denied.',403)
      if(identity.suspended && (writing || role==='driver'))return fail('This account is suspended.',403)
    }
    const snapshot=await read(writing,{action:'list'})
    const office=snapshot.office??={cases:[],payments:[]}
    const time=now()
    if(role==='admin' && kind==='grocery') {
      drivers=await accounts.busDrivers(b,request)
      if(drivers instanceof Response)return drivers
    }
    const output=()=>view(snapshot,role,identity,time,kind,drivers)
    if(!writing)return reply(output())
    if(role==='rider' && (action==='orderService'||b.step!=='cancel')) {
      const error=await riderBookingError({snapshot,identity,body:b,request,accounts,time,fail})
      if(error)return error
    }
    if(role==='driver' && (changingDriver(snapshot,identity.owner,time)||!await accounts.busDriverActive(identity.owner)))
      return fail('This driver is unavailable.',409)
    const result=action==='saveGroceryShop'?saveShop(office,b):
      action==='saveGroceryProduct'?saveProduct(office,b):
      action==='orderService'?order(office,b,identity,time):update(snapshot,role,identity,drivers,b,time)
    if(result?.error)return fail(result.error,result.status)
    if(result?.duplicate)return reply(output())
    if(role==='admin')audit(office,{action,id:b.id},time)
    if(await write(snapshot.rides,snapshot.version,snapshot))return reply(output())
  }
  return fail('Requests changed. Refresh and try again.',409)
}
