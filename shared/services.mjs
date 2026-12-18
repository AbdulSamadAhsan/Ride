import {isRoundTrip,reservedWaitMinutes,returnSchedule,returnTimeError} from './round-trip.mjs'
import {calculateFare,estimateTrip,routePoints} from './fare.mjs'
import {phoneInput} from './phone.mjs'

// The booking window limits the reservation, not the time to confirm arrival.
export const maxRentalHours=9
export const minimumRentalHours=plan=>Math.max(1,Math.ceil(estimateTrip(routePoints(plan)).minutes/60))
export const packages=Object.freeze({envelope:'Envelope',bag:'Small bag',box:'Small box'})

function shortText(value,limit) {
  return typeof value==='string' && value.trim().length>0 && value.length<=limit &&
    !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(value)
}

export function serviceError(service,plan,now) {
  if(service===undefined)return
  if(isRoundTrip(service))return returnTimeError(plan,service.returnAt,now)
  if(service?.type==='rental') {
    const min=minimumRentalHours(plan)
    if(!Number.isInteger(service.hours) || service.hours<min || service.hours>maxRentalHours)
      return 'Choose a rental of '+min+' to '+maxRentalHours+' hours to cover this route.'
    return
  }
  if(service?.type!=='parcel')return 'Choose a valid booking type.'
  if(plan.riders!==1)return 'Set the rider count to 1 to send a parcel. No passengers travel with the parcel.'
  const {size='box',description,recipient,phone,confirmed}=service
  if(typeof size!=='string' || !Object.hasOwn(packages,size))return 'Choose a parcel size.'
  if(!shortText(description,100))return 'Describe the parcel in 100 characters or fewer.'
  if(!shortText(recipient,40))return 'Enter the recipient’s first name.'
  if(!shortText(phone,30) || !phoneInput(phone))return 'Enter the recipient’s phone number, including the area or mobile code.'
  if(confirmed!==true)return 'Confirm the parcel contents and permission to share the recipient’s details.'
}

// Copy only the reviewed terms. A client cannot set the clock or the fare.
export function normalizeService(service,plan,now) {
  const error=serviceError(service,plan,now)
  if(error)throw new RangeError(error)
  if(!service)return
  if(isRoundTrip(service))return {type:service.type,returnAt:service.returnAt,
    reservedWaitMinutes:reservedWaitMinutes(plan,service.returnAt,now)}
  // Freeze the terms on new rentals. Existing reservations retain their cap.
  if(service.type==='rental')return {type:'rental',hours:service.hours,overtime:true}
  return {type:'parcel',size:service.size??'box',description:service.description.trim(),
    recipient:service.recipient.trim(),phone:phoneInput(service.phone),confirmed:true}
}

// Draft parcel details do not affect the fare. The booking endpoint validates
// all fields before accepting a request, even if the preview was unchanged.
export function serviceFare(plan,category,service) {
  return calculateFare(plan,category,service?.type==='rental' ? {bookedMinutes:service.hours*60} : undefined)
}

export function serviceView(ride,role,now) {
  const {service,status}=ride
  if(isRoundTrip(service)) {
    return {type:service.type,...returnSchedule(service),...(status==='riding' && {serverNow:now})}
  }
  if(service?.type==='rental') {
    const {hours,startedAt,overtime}=service
    const adjustment=ride.fare?.rentalAdjustment
    return {type:'rental',hours,...(overtime===true && {overtime:true}),
      ...(status==='riding' && Number.isSafeInteger(startedAt) && {startedAt,serverNow:now}),
      ...(status==='riding' && adjustment?.extraMinutes>0 &&
        {extraMinutes:adjustment.extraMinutes,extraCents:adjustment.extraCents})}
  }
  if(service?.type!=='parcel')return
  const {size,description,recipient,phone}=service
  // Offers, past assignments and receipts never include free text or contacts.
  const assigned=['accepted','arrived','riding'].includes(status)
  const visible=role==='rider' && (status==='searching'||assigned) || role==='driver' && assigned && ride.driver
  return {type:'parcel',size,...(visible && {description,recipient,phone})}
}
