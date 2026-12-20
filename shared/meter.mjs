import {randomBytes} from 'node:crypto'
import {earningsWithBonus} from './rewards.mjs'
import {calculateFare,segmentMetres,maxKm} from './fare.mjs'
import {isPakistanPoint} from './region.mjs'
import {airportRestricted,isAirport,canServeAirport} from './airport.mjs'
import {reprice} from './route-change.mjs'

// Billing never enables live sharing. Retain just the last accepted fix and
// the distance anchor, not a location history or a client-supplied total.
const gapMs=45_000
const fixError='Use an accurate GPS location in Pakistan (within 50 metres).'
function position(fix,time) {
  if (!Number.isFinite(fix?.lat) || !Number.isFinite(fix.lon) || !Number.isFinite(fix.accuracy)
    || fix.accuracy<=0 || fix.accuracy>50 || !isPakistanPoint(fix))return
  return {lat:fix.lat,lon:fix.lon,accuracy:fix.accuracy,at:time}
}

// Store odometer readings as integer tenths of a kilometre. Only the rider
// can authorise a proposed reading. Never silently switch a GPS trip.
const readingAllowed=value=>Number.isSafeInteger(value) && value>=0 && value<=99_999_999

export function startMeter(ride,body,time,fail) {
  if(body.odometerEnd!==undefined)return fail('Enter only the starting reading.')
  if(body.odometerStart!==undefined) {
    if(body.fix!==undefined || !readingAllowed(body.odometerStart))
      return fail('Use one valid starting odometer reading or GPS.')
    ride.meter={mode:'odometer',startedAt:time,metres:0,odometerStart:body.odometerStart}
    return
  }
  const fix=position(body.fix,time)
  if(!fix)return fail(fixError)
  if(segmentMetres(ride.plan.pickup,fix)>1000)return fail('Move closer to the pickup before starting the meter.',409)
  ride.meter={startedAt:time,metres:0,last:fix,anchor:fix,gap:false}
}

function reading(meter,time) {
  const minutes=Math.max(1,Math.ceil(((meter.stoppedAt??time)-meter.startedAt)/60_000))
  return {minutes,measuredTenths:Math.round(meter.metres/100)}
}

export function meterView(ride,time,isRider) {
  const m=ride.meter
  const {minutes,measuredTenths}=reading(m,time)
  if(m.mode==='odometer') {
    const {odometerStart,odometerEnd,stoppedAt,startedAt,declinedId,proposalId,confirmed}=m
    const km=measuredTenths/10
    return {mode:'odometer',startedAt,minutes,km,gap:false,odometerStart,odometerEnd,stoppedAt,
      ...(confirmed && {confirmed:true}),
      ...(declinedId && {declined:true,declinedId}),
      ...(proposalId && {proposal:{id:proposalId,km,odometerEnd,airportDropoff:!!m.airport,
        totalCents:ride.fare.totalCents,...(!isRider && {netCents:earningsWithBonus(ride).netCents})}})}
  }
  return {mode:'gps',startedAt:m.startedAt,minutes,km:measuredTenths/10,
    gap:m.gap || (!m.stoppedAt && time-m.last.at>gapMs),
    ...(m.stoppedAt && {stoppedAt:m.stoppedAt})}
}

function priced(ride,time,bookedEarnings) {
  const {minutes,measuredTenths}=reading(ride.meter,time)
  const base=calculateFare(ride.plan,ride.category,{measuredTenths,bookedMinutes:minutes,meterAirport:ride.meter.airport})
  return reprice(ride,ride.plan,bookedEarnings,base)
}

// The saved minimum and existing wallet hold stay unchanged until drop-off.
export function meterPreview(ride,time,bookedEarnings) {
  if(ride.status!=='riding' || (ride.meter.stoppedAt && (ride.meter.mode!=='odometer' || ride.meter.confirmed)))return ride
  const {fare,earnings}=priced(ride,time,bookedEarnings)
  return {...ride,fare,earnings}
}

function measure(m,point,time,stop,fail) {
  const dt=time-m.last.at
  if(!stop && dt<4000)return fail('Wait a few seconds for the next meter reading.',429)
  if(dt<0)return fail('Refresh the meter before trying again.',409)
  if(!point) {
    if(!stop)return fail(fixError)
    m.gap=true
    return
  }
  const travel=segmentMetres(m.last,point)
  // Allow for GPS uncertainty. A long outage never becomes a billable
  // straight line. A jump from a bad fix must not move the anchor either.
  if(travel>55*dt/1000+point.accuracy+m.last.accuracy)
    return fail('GPS jumped too far. Wait for a fresh location and try again.',409)
  if(dt>gapMs) {
    m.gap=true
    m.anchor=point
  } else {
    const metres=segmentMetres(m.anchor,point)
    if(metres>Math.max(12,m.anchor.accuracy+point.accuracy)) {
      m.metres+=metres
      m.anchor=point
    }
  }
  m.last=point
}

function settleMeter(ride,time,bookedEarnings) {
  const {fare,earnings,walletCents}=priced(ride,time,bookedEarnings)
  const m=ride.meter
  ride.fare={...fare,price:'Rs '+(fare.totalCents/100).toFixed(2),metered:true,
    meterSource:m.mode??'gps',meterGap:!!m.gap,
    ...(m.confirmed && {odometerStart:m.odometerStart,odometerEnd:m.odometerEnd,confirmedAt:m.confirmedAt})}
  ride.earnings=earnings
  if(walletCents)ride.walletReservedCents=walletCents
  else delete ride.walletReservedCents
  delete m.last
  delete m.anchor
}

function proposeReading(ride,body,time,fail) {
  const m=ride.meter
  if(body.action!=='stopMeter' || m.confirmed || m.proposalId || body.previousProposalId!==m.declinedId)
    return fail('Refresh the meter to check the current reading.',409)
  const {odometerEnd,airportDropoff=false}=body
  if(body.fix!==undefined || body.odometerStart!==undefined || !readingAllowed(odometerEnd) ||
    odometerEnd<m.odometerStart || typeof airportDropoff!=='boolean')
    return fail('Enter a valid final odometer reading at or above the starting reading.')
  if(airportDropoff && !canServeAirport(ride.plan.vehicle,ride.category))
    return fail('This category cannot drop off at an airport. Stop outside the airport area.',409)
  const metres=(odometerEnd-m.odometerStart)*100
  const stoppedAt=m.stoppedAt??time
  if(metres>maxKm*1000 || metres>55*(stoppedAt-m.startedAt)/1000+100)
    return fail('The distance is too long for this trip. Check the odometer reading.')
  // Stop once even if a correction is requested. No time or distance can
  // accrue while the passenger is reviewing the fare.
  Object.assign(m,{stoppedAt,odometerEnd,metres,airport:airportDropoff,proposalId:randomBytes(16).toString('hex')})
  delete m.declinedId
}

export function decideMeter(ride,body,time,bookedEarnings,fail) {
  const m=ride.meter
  if(ride.status!=='riding' || m?.mode!=='odometer' || !m.proposalId || body.proposalId!==m.proposalId)
    return fail('This reading is no longer pending. Review the latest fare.',409)
  if(body.decision==='declined') {
    m.declinedId=m.proposalId
    m.metres=0
    delete m.airport
  } else if(body.decision==='accepted') {
    m.confirmed=true
    m.confirmedAt=time
    settleMeter(ride,time,bookedEarnings)
  } else return fail('Confirm the reading or request a correction.')
  delete m.proposalId
}

export function updateMeter(ride,body,time,bookedEarnings,fail) {
  const m=ride.meter
  if(ride.status==='riding' && m?.mode==='odometer')return proposeReading(ride,body,time,fail)
  if(body.odometerEnd!==undefined || body.odometerStart!==undefined)return fail('This ride uses GPS.')
  if(!ride.plan.pickupOnly || ride.status!=='riding' || !m || m.stoppedAt)
    return fail('The meter is not running. Refresh the ride.',409)
  const stop=body.action==='stopMeter'
  const fix=position(body.fix,time)
  if(!fix && body.fix!==undefined)return fail(fixError)
  const issue=measure(m,fix,time,stop,fail)
  if(issue || !stop)return issue
  // Keep the last coordinates private. Only the airport classification is
  // relevant to pricing and the receipt. A pass through a terminal is free.
  const endpoint=fix ?? (time-m.last.at<=gapMs ? m.last : undefined)
  if(isAirport(endpoint)) {
    const plan={...ride.plan,dropoff:{name:'Airport drop-off',kind:'airport'}}
    if(airportRestricted(plan,ride.category))return fail('This category cannot drop off at an airport. Stop outside the airport area.',409)
    m.airport=true
  }
  m.stoppedAt=time
  settleMeter(ride,time,bookedEarnings)
}

export function checkMeterEnd(ride,fail) {
  if(ride.meter?.mode==='odometer' && !ride.meter.confirmed)
    return fail('The rider must confirm the odometer distance before the end OTP is available.',409)
  if(ride.plan.pickupOnly && !ride.meter?.stoppedAt)
    return fail('The driver must stop the meter at drop-off before the end OTP is available.',409)
}
