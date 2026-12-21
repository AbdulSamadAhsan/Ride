import {randomUUID} from 'node:crypto'
import {calendarView,reserveCalendar,saveCalendarListing} from './calendar-bookings.mjs'
import {calendarKinds,deliveryKind,marketKinds,trades} from './market-kinds.mjs'
import {phoneInput} from './phone.mjs'
import {pickupTimestamp} from './pakistan-time.mjs'

const day=86400000
const validId=id=>typeof id==='string' && /^[0-9a-f]{32}$/.test(id)
const integer=(n,min=1,max=100000000)=>Number.isSafeInteger(n)&&n>=min&&n<=max
const text=(value,max=100,min=2)=>typeof value==='string' && !/[\x00-\x08\x0b-\x1f]/.test(value) &&
  value.trim().length>=min && value.trim().length<=max ? value.trim() : ''
const invalid=(error,status=400)=>({error,status})
const stale=()=>invalid('This listing changed. Refresh and review the latest price and availability.',409)
const upcoming=(at,time)=>integer(at,time+1,time+365*day)
export const businesses=office=>office.businesses??[]
export const businessFor=(office,id)=>businesses(office).find(s=>s.id===id)
export const managedBy=(s,identity)=>!!s?.manager && s.manager===identity?.profile

function pendingManager(identity,email) {
  // Never serialize the account profile used to authorize merchant actions.
  const {status,id,name}=identity.merchantCandidate(email)
  return {pendingManager:{status,id,name}}
}

export function approveMerchant(office,b,identity) {
  const store=businessFor(office,b.id)
  if(!store || store.kind!==b.kind || store.revision!==b.revision || !store.email || store.manager)return stale()
  const candidate=identity.merchantCandidate(store.email)
  if(candidate.status!=='registered' || !candidate.profile || candidate.id!==b.candidateId)
    return invalid('Refresh and check the registered merchant account before granting access.',409)
  if(b.verified!==true)return invalid('Verify the merchant’s identity before granting access.')
  store.manager=candidate.profile
  store.revision++
}

export function businessView(office,role,kind,identity,time) {
  const customer=['public','rider'].includes(role)
  return businesses(office).filter(s=>role==='merchant'?managedBy(s,identity):s.kind===kind && (!customer||s.enabled))
    .map(({manager,email,licence,products,...s})=>({...s,
      ...(role==='admin' && {email,licence,...(email&&!manager&&pendingManager(identity,email))}),
      products:customer?products.filter(p=>p.enabled && (!p.at||p.at>time)).map(p=>calendarKinds.includes(kind)?calendarView(office,s,p,time):({...p,revision:p.listing})):products}))
}

function businessDetails(b) {
  const name=text(b.name,80),address=text(b.address,180,5),phone=phoneInput(text(b.phone,25))
  const fee=deliveryKind(b.kind)?b.fee:0
  if(!name||!address||!phone||!integer(fee,0,10000000))
    return invalid('Enter the business name, address, contact number and delivery fee.')
  const licence=text(b.licence,80)
  if(b.kind==='medicine'&&!licence)return invalid('Enter the pharmacy licence reference.')
  return {kind:b.kind,name,address,phone,fee,...(b.kind==='medicine'&&{licence})}
}

// Applications live outside the bookable catalogue. Only the owner can turn
// a reviewed snapshot into a new business, never a grant on an existing one.
export function merchantApplications(office,role,identity) {
  return (office.merchantApplications??[])
    .filter(a=>role==='admin' || (role==='merchant' && a.profile===identity.profile))
    .map(({profile,...record})=>record)
}
function sameBusiness(a,b) {
  return a.kind===b.kind && a.name.toLowerCase()===b.name.toLowerCase() && a.address.toLowerCase()===b.address.toLowerCase()
}
export function applyMerchant(office,b,identity,time) {
  const list=office.merchantApplications??=[]
  const old=list.find(a=>a.id===b.id)
  if(!validId(b.id) || !identity.merchantEmail || (old?.revision??0)!==b.revision ||
    (old && (old.profile!==identity.profile || old.status!=='rejected')))
    return invalid('Application unavailable. Refresh and check your submissions.',409)
  const details=businessDetails(b)
  if(details.error)return details
  if(list.some(a=>a.profile===identity.profile && a.status==='pending' && sameBusiness(a,details)) ||
    businesses(office).some(s=>managedBy(s,identity) && sameBusiness(s,details)))
    return invalid('You already have this business or a pending application for it.',409)
  const application={id:b.id,revision:b.revision+1,...details,profile:identity.profile,email:identity.merchantEmail,
    applicant:identity.name,submittedAt:time,status:'pending'}
  if(old)list.splice(list.indexOf(old),1)
  list.unshift(application)
}
export function reviewMerchantApplication(office,b,identity,time) {
  const application=office.merchantApplications?.find(a=>a.id===b.id)
  if(!application || application.status!=='pending' || application.revision!==b.revision)
    return invalid('This application changed. Refresh before reviewing it.',409)
  if(b.decision==='reject'){
    const reason=text(b.reason,300,3)
    if(!reason)return invalid('Enter a reason for the merchant.')
    Object.assign(application,{status:'rejected',reason})
  }else if(b.decision==='approve'){
    if(b.verified!==true)return invalid('Verify the applicant and business details first.')
    const candidate=identity.merchantCandidate(application.email)
    if(candidate.status!=='registered'||candidate.profile!==application.profile)
      return invalid('The applicant must have the same active Roam account. Check Accounts before approving.',409)
    if(businesses(office).some(s=>sameBusiness(s,application)))
      return invalid('A business with this name and address already exists. Review it before proceeding.',409)
    const id=randomUUID().replaceAll('-','')
    const result=saveBusiness(office,{...application,id,revision:0,enabled:true,verified:b.licenceVerified},identity)
    if(result?.error)return result
    Object.assign(application,{status:'approved',businessId:id})
  }else return invalid('Choose approve or reject.')
  application.reviewedAt=time
  application.revision++
}

export function saveBusiness(office,b,identity) {
  const old=businessFor(office,b.id)
  if(!validId(b.id) || !marketKinds.includes(b.kind) || (old && old.kind!==b.kind) || (old?.revision??0)!==b.revision)return stale()
  const details=businessDetails(b)
  if(details.error)return details
  if(typeof b.enabled!=='boolean'||typeof b.email!=='string')return invalid('Choose the business status and manager.')
  const email=b.email.trim().toLowerCase()
  if(b.invite!==undefined && typeof b.invite!=='boolean')return invalid('Choose a valid manager option.')
  if(b.invite&&!email)return invalid('Enter the merchant’s registration email.')
  const candidate=email?identity.merchantCandidate(email):null
  if(candidate?.status==='invalid')return invalid('Enter a valid merchant email address.')
  if(candidate?.status==='reserved')return invalid('This email belongs to the fleet owner. Choose Admin only or use another email for the merchant.')
  if(candidate?.status==='suspended')return invalid('This account is suspended. Restore it under Accounts or choose Admin only.')
  // An admin editing a legacy store can keep the current assignment
  // during setup. A different email always needs a merchant account.
  const existing=old?.email===email && email && old.manager
  if(candidate?.status==='rider' && (!existing||b.invite))
    return invalid('Use a separate merchant email. Existing managers can complete setup in the merchant dashboard.')
  if(email&&!b.invite&&!candidate?.profile&&!existing)
    return invalid('This email has no merchant account yet. Choose New merchant to save now and approve access after registration.')
  const manager=b.invite||!email?null:candidate?.profile??existing??null
  if(b.kind==='medicine' && b.verified!==true)return invalid('Verify the pharmacy licence before saving this business.')
  const store={id:b.id,...details,email,manager,enabled:b.enabled,revision:b.revision+1,products:old?.products??[]}
  if(old)Object.assign(old,store)
  else (office.businesses??=[]).unshift(store)
}

// Count occupied nights, including unconfirmed holds and cancellations
// still awaiting the provider. Adjacent stays share a checkout boundary.
function reservedRooms(office,store,id,time) {
  const changes=new Map()
  const add=(at,n)=>changes.set(at,(changes.get(at)??0)+n)
  for(const o of office.serviceOrders??[]) {
    if(o.businessId!==store.id||o.productId!==id||['cancelled','declined'].includes(o.status)||!(o.end>time))continue
    add(Math.max(o.at,time),o.rooms)
    add(o.end,-o.rooms)
  }
  let peak=0,count=0
  for(const t of [...changes.keys()].sort((a,b)=>a-b)){
    count+=changes.get(t)
    peak=Math.max(peak,count)
  }
  return peak
}

export function saveListing(office,b,identity,merchant,time) {
  const store=businessFor(office,b.businessId)
  if(!store||store.kind!==b.kind||(merchant&&!managedBy(store,identity)))return invalid('Business unavailable.',403)
  const old=store.products.find(p=>p.id===b.id)
  if(!validId(b.id)||(old?.revision??0)!==b.revision)return stale()
  if(calendarKinds.includes(store.kind))return saveCalendarListing(office,store,b,old,time)
  const name=text(b.name,80),unit=text(b.unit,100,1),category=text(b.category,48)
  if(!name||!category||!unit||!integer(b.price)||!integer(b.stock,0,1000000)||typeof b.enabled!=='boolean')
    return invalid('Check the name, category, description, price and availability.')
  const product={id:b.id,name,unit,category,price:b.price,stock:b.stock,enabled:b.enabled,listing:b.revision+1,revision:b.revision+1}
  if(b.kind==='medicine') {
    if(typeof b.prescription!=='boolean')return invalid('Choose the prescription requirement.')
    product.prescription=b.prescription
  }
  if(b.kind==='home'&&!trades.includes(category))return invalid('Choose the maintenance service for this listing.')
  if(b.kind==='hotel' && old && b.stock<old.stock) {
    const held=reservedRooms(office,store,old.id,time)
    if(b.stock<held)return invalid('Existing reservations need '+held+' rooms on the busiest night. Keep at least that many or hide this listing.',409)
  }
  if(b.kind==='flight') {
    const origin=text(b.origin,80),destination=text(b.destination,80)
    if(!origin||!destination||origin.toLowerCase()===destination.toLowerCase()||
        !(upcoming(b.at,time)||(!b.enabled && old && old.at===b.at)))return invalid('Enter different cities and a future departure within a year.')
    if(old && (old.at!==b.at||old.origin!==origin||old.destination!==destination) &&
        office.serviceOrders?.some(o=>o.businessId===store.id && o.productId===old.id && !['cancelled','declined','completed'].includes(o.status)))
      return invalid('This departure has reservations. Hide it and create a separate flight for the new schedule.',409)
    Object.assign(product,{origin,destination,at:b.at})
  }
  if(old)Object.assign(old,product)
  else store.products.unshift(product)
}

function reserve(p,count) {
  p.stock-=count
  p.revision++
}
export function releaseMarketStock(office,o) {
  const store=businessFor(office,o.businessId)
  if(!store)return
  for(const line of o.items??[]) {
    const p=store.products.find(p=>p.id===line.id)
    if(p){p.stock+=line.quantity;p.revision++}
  }
}

function delivery(store,o,b) {
  o.store=store.address
  o.fee=store.fee
  o.address=text(b.address,180,5)
  if(!o.address)return invalid('Enter your full delivery address.')
  if(o.kind==='medicine' && b.list!==undefined) {
    const list=text(b.list,500,3)
    if(!list||b.items!==undefined||b.consent!==true)return invalid('Describe your request and consent to pharmacy review.')
    Object.assign(o,{list,prescription:true})
    return
  }
  if(!Array.isArray(b.items)||!b.items.length||b.items.length>30)return invalid('Choose up to 30 different items.')
  const seen=new Set()
  o.items=[]
  o.subtotal=0
  for(const line of b.items) {
    const p=store.products.find(p=>p.id===line?.id)
    if(!p?.enabled||seen.has(p.id)||p.listing!==line.revision||!integer(line.quantity,1,99)||line.quantity>p.stock)return stale()
    seen.add(p.id)
    const {id,name,unit,price}=p
    o.items.push({id,name,unit,price,quantity:line.quantity})
    if(p.prescription)o.prescription=true
    o.subtotal+=price*line.quantity
  }
  if(o.prescription && b.consent!==true)return invalid('Consent to prescription review before ordering.')
  if(!integer(o.subtotal)||o.subtotal+o.fee!==b.total)return stale()
  o.total=b.total
  o.status='pending'
  for(const line of o.items)reserve(store.products.find(p=>p.id===line.id),line.quantity)
}

function reservation(office,store,o,b,time) {
  if(calendarKinds.includes(store.kind))return reserveCalendar(office,store,o,b,time)
  const fixed=b.productId!==undefined
  const item=fixed?store.products.find(p=>p.id===b.productId):null
  if(fixed&&(!item?.enabled||item.listing!==b.listing||!item.stock))return stale()
  o.notes=text(b.notes,350,1)
  if(!fixed&&!o.notes)return invalid('Describe what you need for the quote.')
  let units=1, multiplier=1
  if(o.kind==='hotel'){
    const at=pickupTimestamp(b.checkIn,'14:00'),end=pickupTimestamp(b.checkOut,'14:00')
    if(!upcoming(at,time)||!integer((end-at)/day,1,90)||!integer(b.rooms,1,20)||!integer(b.guests,b.rooms,100))
      return invalid('Choose future check-in and check-out dates, rooms and guests for a stay of up to 90 nights.')
    Object.assign(o,{at,end,rooms:b.rooms,guests:b.guests})
    units=b.rooms
    multiplier=(end-at)/day
    if(fixed) {
      // Nightly inventory is shared only by overlapping stays for this room type.
      for(let night=at;night<end;night+=day) {
        const held=(office.serviceOrders??[]).filter(r=>r.businessId===store.id && r.productId===item.id &&
          !['cancelled','declined'].includes(r.status) && r.at<=night && night<r.end)
          .reduce((sum,r)=>sum+r.rooms,0)
        if(held+units>item.stock)return invalid('Insufficient rooms for these dates. Choose another stay.',409)
      }
    }
  } else if(o.kind==='flight') {
    const origin=item?.origin??text(b.origin,80),destination=item?.destination??text(b.destination,80)
    const at=item?.at??b.at
    if(!origin||!destination||origin.toLowerCase()===destination.toLowerCase()||!upcoming(at,time)||!integer(b.passengers,1,9))
      return invalid('Choose different cities, a future departure and 1–9 passengers.')
    Object.assign(o,{origin,destination,at,passengers:b.passengers})
    units=b.passengers
  } else {
    const address=text(b.address,180,5)
    if(!address||!upcoming(b.at,time)||!trades.includes(b.trade)||(item&&item.category!==b.trade))return invalid('Enter the repair type, address and future visit time.')
    Object.assign(o,{address,trade:b.trade,at:b.at})
  }
  if(fixed) {
    const total=item.price*units*multiplier
    if(!integer(total)||total!==b.total||item.stock<units)return stale()
    Object.assign(o,{total,status:'ready',productId:item.id,option:item.name,description:item.unit})
    if(o.kind!=='hotel') {
      o.items=[{id:item.id,quantity:units,name:item.name,unit:item.unit,price:item.price}]
      reserve(item,units)
    }
  }
}

export function marketOrder(office,o,b,time) {
  const store=businessFor(office,b.businessId)
  if(!store?.enabled||store.kind!==b.kind||b.shopRevision!==store.revision)return stale()
  Object.assign(o,{businessId:store.id,business:store.name,businessPhone:store.phone,businessAddress:store.address})
  return deliveryKind(b.kind)?delivery(store,o,b):reservation(office,store,o,b,time)
}

export function confirmBooking(office,o,b,time) {
  const reference=text(b.reference,80,3),provider=text(b.provider,100),contact=phoneInput(text(b.contact,25))
  if(!reference||!provider||!contact||b.verified!==true)return invalid('Verify availability and enter a provider, phone and booking reference.')
  if(office.serviceOrders.some(r=>r.businessId===o.businessId && r.reference?.toLowerCase()===reference.toLowerCase() && r.id!==o.id))
    return invalid('That confirmation reference has already been used.',409)
  Object.assign(o,{reference,provider,contact,confirmedAt:time,status:'confirmed'})
}
