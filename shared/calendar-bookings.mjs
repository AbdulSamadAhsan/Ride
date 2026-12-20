import {appointmentSlots,dateInPakistan,dayMs,overlaps,rentalModes} from './market-kinds.mjs'

const invalid=(error,status=400)=>({error,status})
const price=value=>Number.isSafeInteger(value)&&value>=1&&value<=1000000000
const field=(s,max)=>typeof s==='string' && s.trim().length>=2 && s.trim().length<=max && !/[\x00-\x1f]/.test(s)?s.trim():''
const key=s=>s.toLowerCase().replace(/[\s-]/g,'')
const clock=s=>typeof s==='string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s)
const reserved=(o,time)=>o.end>time && (o.status==='confirmed'||o.status==='cancellation'||(o.status==='ready'&&o.at>time))

// Different services by a single stylist or clinician share one diary.
// A viewing reserves both the agent and the property. Both rental rates
// reserve the same physical vehicle. Do not expose customer details.
function intervals(office,store,item,time) {
  return (office.serviceOrders??[]).filter(o=>o.businessId===store.id && reserved(o,time) &&
    (o.productId===item.id || o.resourceKey===key(item.resource))).map(o=>[o.at,o.end])
}
export function calendarView(office,store,p,time) {
  const {resource,...listing}=p
  return {...listing,...(store.kind!=='rental' && {resource}),revision:p.listing,unavailable:intervals(office,store,p,time)}
}

export function saveCalendarListing(office,store,b,old,time) {
  const name=field(b.name,80),category=field(b.category,48),unit=field(b.unit,100),resource=field(b.resource,60)
  if(!name||!category||!unit||!resource||!key(resource)||typeof b.enabled!=='boolean')
    return invalid('Check the listing details and availability.')
  const revision=b.revision+1
  const item={id:b.id,name,category,unit,resource,revision,listing:revision,enabled:b.enabled}
  if(old && (key(resource)!==key(old.resource)||name!==old.name||category!==old.category) &&
      office.serviceOrders?.some(o=>o.businessId===store.id && o.productId===old.id && reserved(o,time)))
    return invalid('This listing has upcoming bookings. Hide it and add a separate listing for a different provider or item.',409)
  if(store.kind==='rental') {
    if(!['Car','Bike'].includes(category))return invalid('Choose a car or bike.')
    const {selfPrice=null,chauffeurPrice=null}=b
    if((selfPrice===null && chauffeurPrice===null) || [selfPrice,chauffeurPrice].some(v=>v!==null&&!price(v)))
      return invalid('Enter at least one valid daily rental rate.')
    if(store.products.some(p=>p!==old && key(p.resource)===key(resource)))
      return invalid('This vehicle is already listed. Edit its existing daily rates.',409)
    Object.assign(item,{selfPrice,chauffeurPrice,price:Math.min(selfPrice??Infinity,chauffeurPrice??Infinity)})
  } else {
    const {days,opens,closes,duration}=b
    if(!price(b.price))return invalid('Enter a valid price in rupees.')
    if(!clock(opens)||!clock(closes)||opens>=closes||!Number.isInteger(duration)||duration<5||duration>480||
        pickupMinutes(closes)-pickupMinutes(opens)<duration || !Array.isArray(days)||!days.length||days.length>7||
        days.some(d=>!Number.isInteger(d)||d<0||d>6)||new Set(days).size!==days.length)
      return invalid('Select working days and hours that fit at least one appointment of 5–480 minutes.')
    if(store.kind==='doctor' && b.checked!==true)return invalid('Verify the doctor’s registration before saving.')
    if(store.kind==='property'){
      const area=field(b.area,120)
      if(!area||!Number.isInteger(b.bedrooms)||b.bedrooms<0||b.bedrooms>100)return invalid('Enter the property location and number of bedrooms.')
      Object.assign(item,{area,bedrooms:b.bedrooms})
    }
    Object.assign(item,{days,opens,closes,duration,price:b.price})
  }
  if(old)Object.assign(old,item)
  else store.products.unshift(item)
}
const pickupMinutes=s=>Number(s.slice(0,2))*60+Number(s.slice(3))

export function reserveCalendar(office,store,o,b,time) {
  const p=store.products.find(item=>item.id===b.productId)
  if(!p?.enabled||p.listing!==b.listing)return invalid('Listing changed. Refresh and review it again.',409)
  const {at}=b
  if(!Number.isSafeInteger(at)||at<=time||at>time+365*dayMs||at%60000!==0)return invalid('Choose a future time within a year.')
  const busy=intervals(office,store,p,time)
  let total,end
  if(store.kind==='rental') {
    const {mode,days}=b
    if(typeof mode!=='string'||!Object.hasOwn(rentalModes,mode)||!p[mode+'Price']||!Number.isInteger(days)||days<1||days>90)
      return invalid('Choose an available rental mode and 1–90 days.')
    end=at+days*dayMs
    if(overlaps(busy,at,end))return invalid('This vehicle is unavailable for those dates. Refresh and choose other dates.',409)
    total=p[mode+'Price']*days
    Object.assign(o,{vehicleRef:p.resource,mode,days,dailyRate:p[mode+'Price']})
  } else {
    if(!appointmentSlots(p,dateInPakistan(at),time,busy).includes(at))
      return invalid('This time is unavailable. Refresh and choose another slot.',409)
    end=at+p.duration*60000
    total=store.kind==='property'?0:p.price
    if(store.kind==='property')Object.assign(o,{monthlyRent:p.price,area:p.area,bedrooms:p.bedrooms})
    o.resource=p.resource
  }
  if(b.total!==total)return invalid('The price changed. Review the total again.',409)
  Object.assign(o,{productId:p.id,resourceKey:key(p.resource),option:p.name,category:p.category,description:p.unit,
    status:'ready',at,end,total})
}
