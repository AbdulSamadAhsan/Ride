import {pickupFields,pickupTimestamp,pakistanOffset} from './pakistan-time.mjs'

export const calendarKinds=['doctor','property','salon','rental']
export const marketKinds=['food','medicine','hotel','flight','home',...calendarKinds]
export const deliveryKind=k=>['grocery','food','medicine'].includes(k)
export const reservationKind=k=>['hotel','flight','home',...calendarKinds].includes(k)
export const serviceNames={
  food:'Food delivery',medicine:'Medicine delivery',hotel:'Hotels',flight:'Flights',home:'Home maintenance',
  grocery:'Groceries',ambulance:'Ambulance',merchant:'Merchant dashboard',
  doctor:'Doctor appointments',property:'Property rentals',salon:'Beauty & salon',rental:'Car & bike rentals',
}
export const businessNames={food:'Restaurant',medicine:'Pharmacy',hotel:'Hotel',flight:'Travel agency',home:'Home service provider',
  doctor:'Clinic',property:'Owner or agency',salon:'Salon',rental:'Rental provider'}
export const trades=['Plumbing','Electrical','AC service','Appliance repair','Carpentry','Painting','Cleaning','Other']
export const bookingDate={hotel:'Check-in',flight:'Departure',home:'Visit',doctor:'Appointment',salon:'Appointment',property:'Viewing',rental:'Pickup'}
export const rentalModes={self:'Self-drive',chauffeur:'Chauffeur-driven'}
export const weekdays=['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
export const dayMs=86400000
export const overlaps=(ranges,at,end)=>ranges.some(([a,b])=>at<b && end>a)
export const completeAfter=o=>o.kind==='hotel'?(o.end??o.at):calendarKinds.includes(o.kind)?o.end:o.at

// Each business publishes office hours in Pakistan time. Use the same grid
// in the customer picker and when checking a request in the queue transaction.
export function appointmentSlots(item,date,time,ranges=item.unavailable??[]) {
  const start=pickupTimestamp(date,item.opens)
  const close=pickupTimestamp(date,item.closes)
  if(!item.days.includes(new Date(start+pakistanOffset).getUTCDay()))return []
  const length=item.duration*60000
  if(!Number.isSafeInteger(length)||length<60000)return []
  const result=[]
  for(let at=start;at+length<=close;at+=length)
    if(at>time && at<=time+365*dayMs && !overlaps(ranges,at,at+length))result.push(at)
  return result
}
export const dateInPakistan=at=>pickupFields(at).slice(0,10)
