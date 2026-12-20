import {randomBytes,randomInt} from 'node:crypto'
import {applyBusCommission,changePayroll,driverPayroll,payrollActions,payrollView} from './bus-payroll.mjs'
import {busRefund} from './top-ups.mjs'
import {walletState} from './totals.mjs'
import {boardingSpace,standingOnLeg} from './bus-standing.mjs'
import {busAssignments,matchesRemoval,removalBlock,removalTargets} from './bus-removal.mjs'
import {canAdvanceBusEarly,departureIssue} from './bus-departure.mjs'
import {seatFare,validSegments} from './bus-fares.mjs'
import {freshFix,sharingLead} from './arrival.mjs'
import {pickupEstimate,revokeLocation,trackingSession,updateLocation} from './bus-tracking.mjs'
import {isPakistanPoint} from './region.mjs'
import {audit} from './audit.mjs'
import {isLiveRide} from './customer.mjs'
import {isDriverBlocked,label} from './driver-safety.mjs'
import {plateId} from './garage.mjs'
import {changingDriver,riderBookingError} from './fleet-guard.mjs'
import {onDelivery,pauseOffers} from './live-dispatch.mjs'
import {reservedNext} from './next-ride.mjs'

const minute=60000
const admin=[...payrollActions,'adminLiveBuses','adminBusTrips','saveBus','deleteBus','deleteBusTrip','saveBusTrip','cancelBusTrip','advanceBusTrip','reassignBusDriver']
const driver=['driverBusTrips','busLocation','startBusTrip','boardBus','nextBusStop','sellBusSeats','cancelBusBooking']
const rider=['busTickets','bookBus','cancelBusTicket']
const reads=['adminLiveBuses','adminBusPayroll','busSchedule','busTickets','driverBusTrips','adminBusTrips']
export const busActions=[...admin,...driver,...rider,'busSchedule']
const validId=value=>typeof value==='string' && /^[a-f0-9]{24}$/.test(value)
const validToken=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const between=(n,min,max)=>Number.isSafeInteger(n) && n>=min && n<=max
const stamp=(trip,index)=>trip.departsAt+trip.stops[index].minutes*minute
const end=trip=>stamp(trip,trip.stops.length-1)
const running=trip=>trip.status==='boarding'
const published=trip=>trip.status==='scheduled'||running(trip)
const order=(a,b)=>a.departsAt-b.departsAt
const sameDuty=(a,b)=>a.driverHash===b.driverHash || plateId(a.plate)===plateId(b.plate)
// Use the same decision for the manifest and each conditional start attempt.
// Never retire a trip on a read, or while a reservation or active run needs it.
const missedRun=(trip,time)=>trip.status==='scheduled' && time>=end(trip)
const emptyRun=trip=>!trip.stopIndex && trip.tickets.every(t=>t.status==='cancelled' && !t.paidAt)
function earlierDuties(trips,trip,time) {
  const release=[]
  let blocking
  for(const t of trips) {
    if(!published(t) || t.departsAt>=trip.departsAt || !sameDuty(t,trip))continue
    if(missedRun(t,time) && emptyRun(t))release.push(t)
    else if(!blocking || t.departsAt<blocking.departsAt)blocking=t
  }
  return {release,blocking}
}

function boardingInfo(trips,trip,time) {
  if(trip.status!=='scheduled')return {}
  const {blocking,release}=earlierDuties(trips,trip,time)
  if(!blocking)return release.length?{missedEmptyRuns:release.length}:{}
  // A replacement on the same bus may not see the other driver's manifest.
  if(blocking.driverHash!==trip.driverHash)return {earlierDeparturePending:true,heldByBus:true}
  return {earlierDeparturePending:true,earlierTripId:blocking.id,
    earlierTripAt:blocking.departsAt,earlierTripRunning:running(blocking),
    earlierTripReview:missedRun(blocking,time)}
}

const boardingCutoff=trip=>trip.departsAt+120*minute
const recoveryCutoff=trip=>end(trip)+120*minute
const overdue=(trip,time)=>running(trip) && time>recoveryCutoff(trip)
const boardedCount=trip=>trip.tickets.filter(t=>t.paidAt).length
function expiryCutoff(trip) {
  if(trip.status==='scheduled')return boardingCutoff(trip)
  if(running(trip) && trip.stopIndex===0 && !trip.tickets.some(t=>t.paidAt))return recoveryCutoff(trip)
  return Infinity
}

// A departure can still open at the cutoff itself. The first invalid
// millisecond drives the same policy for scheduled wakes and request reads.
export function nextBusExpiry(office) {
  let next=Infinity
  for(const trip of office?.busTrips??[])next=Math.min(next,expiryCutoff(trip)+1)
  if(Number.isFinite(next))return next
}

export function busPlateTaken(office,plate,time) {
  const number=plateId(plate)
  return !!(office?.buses?.some(bus=>plateId(bus.plate)===number) ||
    office?.busTrips?.some(t=>published(t) && time<=expiryCutoff(t) && plateId(t.plate)===number))
}
const clean=(s,n)=>typeof s==='string' && !/[\x00-\x1f\x7f-\x9f]/.test(s) &&
  between(s.trim().length,2,n) ? s.trim().replace(/\s+/g,' ') : ''
const conflict=error=>({error,status:409})
const invalid=error=>({error,status:400})
const missing=()=>({error:'Departure not found. Refresh the schedule.',status:404})

// Each departure lives in the same conditional write as regular dispatch.
// Seats can be sold again from the stop where the previous passenger exits.
function taken(trip) {
  const legs=trip.stops.slice(1).map(()=>[])
  for(const ticket of trip.tickets) {
    if(ticket.status!=='booked' && ticket.status!=='boarded')continue
    for(let i=ticket.from;i<ticket.to;i++)legs[i].push(...ticket.seats)
  }
  return legs.map(seats=>seats.sort((a,b)=>a-b))
}

// Explicit projections keep passenger identities, codes, login handles and
// private driver identifiers out of route searches and other users' tickets.
function routeView(trip) {
  const {id,revision,name,city,capacity,fareCents,departsAt,stops,status,stopIndex}=trip
  return {id,revision,name,city,capacity,fareCents,departsAt,stops,status,stopIndex,
    ...(trip.segmentCents && {segmentCents:trip.segmentCents})}
}
// Live fleet coordinates require an active driver session and explicit
// consent from the sharing client. Manifests never carry GPS positions.
function liveBuses(trips,identity,now) {
  const visible=trips.filter(t=>running(t) || (t.status==='scheduled' && now>=t.departsAt-sharingLead))
  return {now,trips:visible.sort(order).map(trip=>{
    const {id,revision,city,name,stops,status,stopIndex,departsAt,driverName,plate,capacity}=trip
    const item={id,revision,city,name,stops,status,stopIndex,departsAt,driverName,plate,capacity}
    if(trip.shareWithFleet===true && freshFix(trip.busPosition,now) &&
       identity.canTrackBus(trip.driverHash,trip.locationSession)) {
      const {lat,lon,at,accuracy}=trip.busPosition
      item.busPosition={lat,lon,at,accuracy}
    }
    return item
  })}
}

function manifestTicket(ticket,includeReason=false) {
  const {id,from,to,seats,name,totalCents,status,bookedAt,paidAt,cancelledAt,walletPaidCents,walletRefundedAt}=ticket
  return {id,from,to,seats,name,totalCents,status,bookedAt,paidAt,cancelledAt,walletPaidCents,walletRefundedAt,
    ...(ticket.walkIn && {walkIn:true}),
    ...(ticket.standingCount && {standingCount:ticket.standingCount}),
    ...(ticket.cancelDriverHash && {cancelledByDriver:true,...(includeReason && {cancelReason:ticket.cancelReason})})}
}
function myTicket(trip,ticket,identity,time) {
  const active=published(trip) && (ticket.status==='booked' || ticket.status==='boarded')
  const position=active && freshFix(trip.busPosition,time) && identity?.canTrackBus?.(trip.driverHash,trip.locationSession)
    ? trip.busPosition : undefined
  return {...manifestTicket(ticket),...(position && {busPosition:position}),
    ...(active && ticket.status==='booked' && {pickupEta:pickupEstimate(trip,ticket.from,position)}),...(ticket.status==='booked' && {code:ticket.code}),
    trip:{...routeView(trip),plate:trip.plate,driverName:!active&&ticket.boardingDriverName||trip.driverName}}
}
// The original driver screen treats every ticket total as cash to collect.
// Keep an already-open tab safe until it refreshes to the wallet-aware UI.
function cashTicket(ticket) {
  const {walletPaidCents=0,walletRefundedAt,...view}=manifestTicket(ticket,true)
  return {...view,totalCents:view.totalCents-walletPaidCents}
}
function manifest(trip,owner,time,session,walletTickets) {
  const cashOnly=!owner && !walletTickets
  const tickets=trip.tickets.map(ticket=>cashOnly?cashTicket(ticket):manifestTicket(ticket,true))
  return {...routeView(trip),plate:trip.plate,driverName:trip.driverName,...standingFields(trip.standingCapacity),...(owner
    ? {driverId:trip.driverId,busId:trip.busId,busRevision:trip.busRevision,
      ...(trip.repeat && {repeat:trip.repeat}),...(trip.series && {series:trip.series}),
      ...(trip.driverChanges && {driverChanges:trip.driverChanges}),
      ...(trip.autoCancelledAt && {autoCancelledAt:trip.autoCancelledAt})}
    : {...(trip.driverChanges?.length && {reassigned:true}),locationVersion:trip.locationVersion??0,sharingLocation:freshFix(trip.busPosition,time),
      ...(trip.locationSession && trip.locationSession!==session && {locationOnOtherDevice:true})}),
    ...(trip.stopArrivals && {stopArrivals:trip.stopArrivals}),
    ...(trip.status==='completed' && trip.stopReportedAt && {arrivedAt:trip.stopReportedAt}),
    tickets,
    walletCollectedCents:tickets.reduce((sum,t)=>sum+(t.paidAt?t.walletPaidCents??0:0),0),
    collectedCents:tickets.reduce((sum,t)=>sum+(t.paidAt?t.totalCents:0),0)}
}
// Build the same candidate set for the owner's preview and the conditional
// handoff write. A new booking, driver block, or regular ride can change it.
function replacements(snapshot,trips,drivers,time) {
  const busy=new Set(),plates=new Set(),duties=new Map()
  function occupy(owner,driver) {
    busy.add(owner)
    if(driver?.plate)plates.add(plateId(driver.plate))
  }
  for(const ride of snapshot.rides) {
    if(ride.driverHash && isLiveRide(ride,time))occupy(ride.driverHash,ride.driver)
    const next=reservedNext(ride,time)
    if(next)occupy(next.owner,next.driver)
  }
  for(const trip of trips) {
    if(running(trip))busy.add(trip.driverHash)
    if(trip.status!=='scheduled')continue
    if(!duties.has(trip.driverHash))duties.set(trip.driverHash,[])
    duties.get(trip.driverHash).push(trip)
  }
  const pool=drivers.filter(d=>!onDelivery(snapshot,d.owner) && !busy.has(d.owner) && !changingDriver(snapshot,d.owner,time))
  return trip=>{
    if(!published(trip) || plates.has(plateId(trip.plate)))return []
    const passengers=trip.tickets.filter(t=>!t.walkIn && (t.status==='booked'||t.status==='boarded'))
    const start=running(trip)?Math.min(trip.departsAt,time):trip.departsAt
    const finish=Math.max(end(trip),time+1)
    return pool.filter(d=>d.owner!==trip.driverHash &&
      !duties.get(d.owner)?.some(t=>(start<end(t) && t.departsAt<finish) || (running(trip) && t.departsAt<start)) &&
      !passengers.some(t=>isDriverBlocked(snapshot.office,{historyOwner:t.profile},d.owner)))
  }
}

const standingFields=standingCapacity=>standingCapacity?{standingCapacity}:{}

function overview(trips,buses,role,identity,time,snapshot,walletTickets,includePayHistory) {
  const {office}=snapshot
  if(role==='admin') {
    const active=new Set(identity.map(driver=>driver.id))
    const eligible=replacements(snapshot,trips,identity,time)
    return {now:time,scheduleVersion:2,trips:trips.filter(t=>!t.deletedAt).map(t=>({...manifest(t,true),
      ...(published(t) && {eligibleDriverIds:eligible(t).map(d=>d.id)}),
      ...(overdue(t,time) && {overdue:true}),
      ...(missedRun(t,time) && !emptyRun(t) && {missedWithBookings:true}),
      ...(published(t) && !active.has(t.driverId) && {driverUnavailable:true})})).sort(order),
      buses:buses.map(({id,revision,plate,capacity,standingCapacity,driverId,driverName})=>({
        id,revision,plate,capacity,...standingFields(standingCapacity),driverId,driverName,
        ...(driverId && !active.has(driverId) && {driverUnavailable:true}),
      })),
      drivers:identity.map(({id,name,plate,busOnly})=>({id,name,plate,busOnly}))}
  }
  if(role==='driver') {
    const session=trackingSession(identity.sessionHash)
    return {now:time,...driverPayroll(office,identity,time,includePayHistory),trips:trips.filter(t=>t.status!=='draft' && (!t.deletedAt || t.tickets.length || t.status==='completed') && t.driverHash===identity.owner)
      .map(t=>({...manifest(t,false,time,session,walletTickets),
        ...boardingInfo(trips,t,time)})).sort(order),
      buses:buses.filter(b=>b.driverHash===identity.owner).map(({plate,capacity,standingCapacity})=>({plate,capacity,...standingFields(standingCapacity)}))}
  }
  return {now:time,tickets:trips.flatMap(trip=>trip.tickets
    .filter(t=>t.profile===identity.profile).map(t=>myTicket(trip,t,identity,time))).sort((a,b)=>b.bookedAt-a.bookedAt)}
}

// Default assignments belong to vehicles. Each departure retains its own
// driver and seat inventory, including after reassignment or a later edit.
function saveBus(buses,trips,input,drivers) {
  if(!validId(input?.id) || !between(input.revision,0,Number.MAX_SAFE_INTEGER-1))
    return invalid('Check the bus reference.')
  const {id,revision,capacity}=input
  const index=buses.findIndex(b=>b.id===id)
  const old=buses[index]
  if((old?.revision??0)!==revision)return conflict('This bus changed. Refresh Buses before editing it.')
  if(!old && trips.some(t=>t.busId===id))return conflict('Register this bus with a new reference.')
  const plate=clean(input.plate,20).toUpperCase()
  const number=plateId(plate)
  if(!plate || plate.length>20 || number.length<2 || !/^[\p{L}\p{N}]+$/u.test(number))
    return invalid('Enter a bus plate of 2–20 characters using letters, numbers, spaces or hyphens.')
  if(!between(capacity,1,80))return invalid('Enter a seating capacity from 1 to 80.')
  if(buses.some(b=>b!==old && plateId(b.plate)===number))
    return conflict('This bus plate is already registered.')
  const driverId=input.driverId===undefined ? old?.driverId??'' : input.driverId
  const driver=drivers.find(d=>d.busOnly && d.id===driverId)
  if(driverId!=='' && !driver)return invalid('Select an active bus driver or leave the bus unassigned.')
  if(old && (plate!==old.plate || capacity!==old.capacity) &&
      trips.some(t=>published(t) && (t.busId===id || plateId(t.plate)===plateId(old.plate))))
    return conflict('This bus is scheduled or boarding. The number plate and seat count cannot change right now.')
  if(trips.some(t=>published(t) && plateId(t.plate)===number && t.capacity>capacity))
    return conflict('A scheduled departure for this plate has more seats. Check the capacity.')
  const sameVehicle=old && number===plateId(old.plate) && capacity===old.capacity
  const standingCapacity=input.standingCapacity===undefined ? (sameVehicle?old.standingCapacity??0:0) : input.standingCapacity
  if(!Number.isSafeInteger(standingCapacity)||standingCapacity<0)
    return invalid('Enter the approved standing capacity as a whole number, or zero to disable standing.')
  // A registered vehicle is the sole authority for standing places. An
  // earlier manual assignment must match both the plate and seated capacity.
  const runs=trips.filter(t=>published(t) && plateId(t.plate)===number && capacity===t.capacity &&
    (!t.busId||t.busId===id))
  if(runs.some(t=>running(t) && standingOnLeg(t,t.stopIndex)>standingCapacity))
    return conflict('Standing passengers are already on board. Wait until enough have left before reducing capacity.')
  for(const t of runs) {
    if(standingCapacity)t.standingCapacity=standingCapacity
    else delete t.standingCapacity
  }
  const next={id,revision:revision+1,plate,capacity,...standingFields(standingCapacity),driverId,driverHash:driver?.owner,driverName:driver?.name??''}
  if(old)buses[index]=next
  else buses.push(next)
  return {changed:true}
}

// Expand a series in a single conditional write. Validate every date,
// including collisions against existing departures, before publishing any.
function save(trips,buses,input,drivers,time) {
  if(input?.repeat===undefined)return saveOne(trips,buses,input,drivers,time)
  const {frequency,count}=input.repeat??{}
  const days=frequency==='daily'?1:frequency==='weekly'?7:0
  const step=days*86400000
  if(!days || !between(count,2,30))return invalid('Choose 2–30 daily or weekly departures.')
  const issue=departureIssue(input.departsAt,time,{draft:input.status==='draft',last:input.departsAt+(count-1)*step})
  if(issue)return invalid(issue)
  const old=trips.find(t=>t.id===input.id)
  if(old && old.status!=='draft')return conflict('Duplicate a departure to create a new series.')
  if(input.status==='draft') {
    const result=saveOne(trips,buses,input,drivers,time)
    if(result.changed)trips.find(t=>t.id===input.id).repeat={frequency,count}
    return result
  }
  const draft=trips.slice()
  const seriesId=randomBytes(12).toString('hex')
  for(let i=0;i<count;i++) {
    const occurrence=i===0?input:{...input,id:randomBytes(12).toString('hex'),revision:0,departsAt:input.departsAt+i*step}
    const result=saveOne(draft,buses,occurrence,drivers,time)
    if(!result.changed)return {...result,error:'Departure '+(i+1)+' of '+count+' · '+result.error}
    draft.find(t=>t.id===occurrence.id).series={id:seriesId,frequency,count,number:i+1}
  }
  trips.splice(0,trips.length,...draft)
  return {changed:true}
}

function saveOne(trips,buses,input,drivers,time) {
  if(!validId(input?.id) || !between(input.revision,0,Number.MAX_SAFE_INTEGER) ||
    !['draft','scheduled'].includes(input.status))return invalid('Check the departure details.')
  const old=trips.find(t=>t.id===input.id)
  if(old?.deletedAt)return missing()
  if((old?.revision??0)!==input.revision)return conflict('Departure changed. Refresh the schedule and try again.')
  // Older open admin tabs do not know how to preserve these settings.
  if(input.scheduleVersion!==2 && ((old?.segmentCents && !input.segmentCents) || (old?.repeat && !input.repeat)))
    return conflict('Reload the admin panel before changing stop fares or recurring departures.')
  if(old && (old.tickets.length || !['draft','scheduled'].includes(old.status)))
    return conflict('This departure is locked. Duplicate it to schedule a new one.')
  const {id,status,capacity,fareCents,departsAt}=input
  const name=clean(input.name,60),city=clean(input.city,40)
  if(!name || !city || !between(capacity,1,80) || !between(fareCents,100,10000000))
    return invalid('Enter a route, city, 1–80 seats and a fare from Rs 1 to Rs 100,000.')
  const issue=departureIssue(departsAt,time,{draft:status==='draft'})
  if(issue)return invalid(issue)
  if(!Array.isArray(input.stops) || !between(input.stops.length,2,20))return invalid('Add 2–20 stops.')
  if(!validSegments(input))return invalid('Enter at least Rs 1 for each segment. The prices must add up to the full route fare.')
  const stops=[]
  for(const stop of input.stops) {
    const name=clean(stop?.name,80), minutes=stop?.minutes
    if(!name || stops.some(s=>s.name.toLowerCase()===name.toLowerCase()) ||
      !(stops.length?between(minutes,stops.at(-1).minutes+1,720):minutes===0))
      return invalid('Use unique stop names and increasing minute offsets from 0 to 720.')
    const pinned=stop.lat!==undefined || stop.lon!==undefined
    if(pinned && !isPakistanPoint(stop))return invalid('Provide both coordinates for a stop in Pakistan or remove its pin.')
    stops.push({name,minutes,...(pinned && {lat:+stop.lat.toFixed(5),lon:+stop.lon.toFixed(5)})})
  }
  const plate=clean(input.plate,20).toUpperCase()
  const assigned=drivers.find(d=>d.id===input.driverId)
  if((input.plate || status==='scheduled') && (!plate || !/^[\p{L}\p{N}]+$/u.test(plateId(plate))))
    return invalid('Enter the bus registration plate.')
  if((input.driverId || status==='scheduled') && !assigned)return invalid('Select an active, registered driver.')
  // Preserve manual entry for unregistered vehicles. A manually typed
  // registered plate must respect the same capacity and overlap checks.
  const linked=input.busId!==undefined || input.busRevision!==undefined
  const bus=linked ? buses.find(b=>b.id===input.busId) : buses.find(b=>plateId(b.plate)===plateId(plate))
  if(linked && (!bus || input.busRevision!==bus.revision || plateId(bus.plate)!==plateId(plate)))
    return conflict('The selected bus changed. Select it again to review the latest details.')
  if(!linked && old?.busId && plateId(old.plate)===plateId(plate) &&
      (!bus || old.busId!==bus.id || old.busRevision!==bus.revision))
    return conflict('The bus assigned to this departure changed. Select the registered bus again.')
  const unchangedLegacy=!linked && old && !old.busId && old.plate===plate && old.capacity===capacity
  if(bus && capacity!==bus.capacity && !(unchangedLegacy && capacity<bus.capacity))
    return conflict('The seat count must match the registered bus. Select it from Registered bus.')
  const next={id,status,revision:input.revision+1,name,city,plate:unchangedLegacy?plate:bus?.plate??plate,capacity,fareCents,departsAt,stops,stopIndex:0,tickets:[],
    ...(input.segmentCents && {segmentCents:input.segmentCents}),
    ...(bus && bus.capacity===capacity && standingFields(bus.standingCapacity)),
    ...(old?.series && {series:old.series}),
    ...(old?.driverChanges && {driverChanges:old.driverChanges}),
    ...(bus && !unchangedLegacy && {busId:bus.id,busRevision:bus.revision}),
    driverId:assigned?.id??'',driverName:assigned?.name??'',driverHash:assigned?.owner}
  if(status==='scheduled' && trips.some(t=>t!==old && published(t) &&
    (sameDuty(next,t) || (bus && t.busId===bus.id)) && departsAt<end(t) && (running(t) || t.departsAt<end(next))))
    return conflict('The driver or bus is already scheduled at that time.')
  if(old)trips[trips.indexOf(old)]=next
  else trips.push(next)
  return {changed:true}
}

function refundWallet(ticket,time,office) {
  if(!ticket.walletPaidCents || ticket.walletRefundedAt || ticket.paidAt)return
  const debit=office.topUps.find(t=>t.method==='bus' && t.ticketId===ticket.id && t.profile===ticket.profile)
  if(!debit || -debit.amountCents!==ticket.walletPaidCents)throw new Error('Missing bus ticket debit')
  delete debit.autoRefundAt
  office.topUps.unshift(busRefund(debit,time))
  ticket.walletRefundedAt=time
}

function cancel(ticket,time,office) {
  refundWallet(ticket,time,office)
  ticket.status='cancelled'
  ticket.cancelledAt=time
  delete ticket.code
  delete ticket.attempts
}

function closeUnused(trip,cutoff,office) {
  trip.autoCancelledAt=cutoff
  trip.status='cancelled'
  revokeLocation(trip)
  trip.revision++
  for(const ticket of trip.tickets)if(ticket.status==='booked')cancel(ticket,trip.autoCancelledAt,office)
}

// A scheduled trip expires two hours past departure. A driver may have
// opened boarding and then abandoned it, so allow two hours past the final
// scheduled stop before closing an untouched service. Never discard a fare
// or auto-close after a stop advance. Active delays need owner review.
export function expireBuses(office,time) {
  let changed=false
  for(const trip of office?.busTrips??[]) {
    const cutoff=expiryCutoff(trip)
    if(!(time>cutoff))continue
    closeUnused(trip,cutoff,office)
    changed=true
  }
  return changed
}

// Rider reservations and driver sales share both the fare and seat inventory.
// Check for a retried request before treating its own seats as occupied.
function selection(trip,{from,to,seats,requestId,standingCount},walkIn=false) {
  if(standingCount!==undefined) {
    if(!walkIn || !between(standingCount,1,6) || !Array.isArray(seats) || seats.length ||
       !validToken(requestId) || !between(from,0,trip.stops.length-2) || !between(to,from+1,trip.stops.length-1))
      return invalid('Choose a valid stop and 1–6 standing passengers without seat numbers.')
    return {sorted:[],totalCents:seatFare(trip,from,to)*standingCount}
  }
  if(!validToken(requestId) || !between(from,0,trip.stops.length-2) || !between(to,from+1,trip.stops.length-1) ||
      !Array.isArray(seats) || !between(seats.length,1,6) || new Set(seats).size!==seats.length ||
      seats.some(s=>!between(s,1,trip.capacity)))return invalid('Choose two stops in route order and 1–6 available seats.')
  const sorted=seats.slice().sort((a,b)=>a-b)
  const totalCents=seatFare(trip,from,to)*seats.length
  return {sorted,totalCents}
}

function checkSeats(trip,{from,to,seats}) {
  const occupied=new Set(taken(trip).slice(from,to).flat())
  if(seats.some(s=>occupied.has(s)))return conflict('One of those seats was just booked. Choose an available seat.')
}

function book(trip,body,identity,office,time,available) {
  const {from,to,expectedTotalCents,requestId,revision}=body
  const quote=selection(trip,body)
  if(quote.error)return quote
  const {sorted,totalCents}=quote
  if(expectedTotalCents!==totalCents || trip.revision!==revision)return conflict('The schedule or price changed. Review this departure again.')
  const {useWallet=false,expectedWalletCents=0}=body
  if(typeof useWallet!=='boolean' || (useWallet?!between(expectedWalletCents,1,totalCents):expectedWalletCents!==0))
    return invalid('Choose cash or confirm the wallet payment.')
  const mine=trip.tickets.filter(t=>t.profile===identity.profile)
  const prior=mine.find(t=>t.requestId===requestId)
  if(prior)return prior.from===from && prior.to===to && prior.seats.join()===sorted.join() &&
    (prior.walletPaidCents??0)===expectedWalletCents
    ? {ticket:myTicket(trip,prior)} : conflict('This request was used for another ticket.')
  if(!published(trip) || trip.stopIndex>from || stamp(trip,from)<=time)
    return conflict('Booking has closed for this stop.')
  if(isDriverBlocked(office,{historyOwner:identity.profile},trip.driverHash))
    return {error:'Choose a departure with a different driver.',status:403}
  if(mine.some(t=>t.status!=='cancelled'))return conflict('You already have a ticket for this departure. Check My tickets.')
  const occupied=checkSeats(trip,body)
  if(occupied)return occupied
  const walletPaidCents=useWallet?Math.min(totalCents,available):0
  if(walletPaidCents!==expectedWalletCents)return conflict('Your wallet balance changed. Review your payment again.')
  let code
  do {code=String(randomInt(100000,1000000))} while(trip.tickets.some(t=>t.code===code))
  const ticket={id:randomBytes(12).toString('hex'),profile:identity.profile,name:label(identity.name,'Rider'),
    from,to,seats:sorted,requestId,totalCents,status:'booked',bookedAt:time,code}
  if(walletPaidCents) {
    ticket.walletPaidCents=walletPaidCents
    const entries=office.topUps??=[]
    entries.unshift({id:randomBytes(16).toString('hex'),profile:identity.profile,method:'bus',ticketId:ticket.id,
      reference:'Bus #'+ticket.id.slice(0,8).toUpperCase(),amountCents:-walletPaidCents,status:'confirmed',
      createdAt:time,reviewedAt:time,...(!running(trip) && {autoRefundAt:boardingCutoff(trip)})})
  }
  trip.tickets.push(ticket)
  return {changed:true,ticket:myTicket(trip,ticket)}
}

function collect(trip,ticket,time,office) {
  ticket.status='boarded'
  ticket.paidAt=time
  applyBusCommission(office,trip,ticket)
  delete ticket.code
  delete ticket.attempts
}

// A cash sale boards the passenger immediately. No rider account, QR code
// or wallet debit is created. Boarding is the sole payroll recognition event.
function walkIn(trip,body,time,office) {
  const {from,to,requestId,cashCents}=body
  const name=label(clean(body.name,60))
  if(!name)return invalid('Enter a passenger name of 2–60 characters without contact details.')
  const quote=selection(trip,body,true)
  if(quote.error)return quote
  const {sorted,totalCents}=quote
  if(cashCents!==totalCents || body.useWallet || body.expectedWalletCents)
    return invalid('Confirm the full walk-in fare collected in cash.')
  const prior=trip.tickets.find(t=>t.walkIn && t.requestId===requestId)
  if(prior)return prior.from===from && prior.to===to && prior.seats.join()===sorted.join() &&
    prior.standingCount===body.standingCount && prior.name===name && prior.totalCents===totalCents && prior.collectorHash===trip.driverHash
    ? {sale:prior} : conflict('This request was used for another sale.')
  if(!running(trip) || trip.stopIndex!==from || overdue(trip,time))
    return conflict('Sell seats only while boarding at the current stop.')
  const {standingCount}=body
  if(standingCount) {
    const {seatsFull,freeStanding}=boardingSpace(trip)
    if(!seatsFull)return conflict('Choose a seat first. Standing is available only when all seats are taken at this stop.')
    if(standingCount>freeStanding)return conflict('Not enough approved standing places remain. Refresh and check capacity.')
  } else {
    const occupied=checkSeats(trip,body)
    if(occupied)return occupied
  }
  const ticket={id:randomBytes(12).toString('hex'),walkIn:true,requestId,name,...(standingCount && {standingCount}),
    from,to,seats:sorted,totalCents,bookedAt:time,collectorHash:trip.driverHash}
  collect(trip,ticket,time,office)
  trip.tickets.push(ticket)
  return {changed:true,sale:ticket}
}

function cancelBooking(trip,body,time,office) {
  const {ticketId,expectedWalletCents}=body
  const reason=label(clean(body.reason,160))
  if(!reason)return invalid('Enter a reason of 2–160 characters without contact details.')
  const ticket=trip.tickets.find(t=>t.id===ticketId)
  if(!ticket)return {error:'Ticket not found on this bus.',status:404}
  if(expectedWalletCents!==(ticket.walletPaidCents??0))
    return conflict('Review the current ticket and confirm the wallet refund.')
  if(ticket.status==='cancelled' && ticket.cancelDriverHash===trip.driverHash && ticket.cancelReason===reason)
    return {}
  if(!published(trip) || ticket.status!=='booked' || ticket.paidAt || ticket.from<trip.stopIndex)
    return conflict('Only an unboarded reservation can be cancelled.')
  cancel(ticket,time,office)
  ticket.cancelDriverHash=trip.driverHash
  ticket.cancelReason=reason
  return {changed:true}
}

function board(trip,body,time,office) {
  const ticket=trip.tickets.find(t=>t.id===body.ticketId)
  if(!ticket)return {error:'Ticket not found on this bus.',status:404}
  if(ticket.totalCents-(ticket.walletPaidCents??0)!==body.cashCents)return invalid('Confirm the exact cash fare shown on the ticket.')
  if(typeof body.code!=='string' || !/^\d{6}$/.test(body.code))return invalid('Enter the six-digit boarding code.')
  if(ticket.paidAt)return conflict('This ticket was already boarded.')
  if(!running(trip) || ticket.status!=='booked' || ticket.from!==trip.stopIndex)
    return conflict('This ticket is not available for boarding at the current stop.')
  if(ticket.attempts?.until>time && ticket.attempts.count>=5)
    return {error:'Too many incorrect codes. Wait a minute before trying again.',status:429}
  if(body.code!==ticket.code) {
    if(!(ticket.attempts?.until>time))ticket.attempts={count:0,until:time+minute}
    ticket.attempts.count++
    return {...invalid('Incorrect boarding code. Check the passenger’s ticket.'),changed:true}
  }
  collect(trip,ticket,time,office)
  return {changed:true}
}

function advance(trip,body,time,office) {
  if(!running(trip) || body.stopIndex!==trip.stopIndex)return conflict('The stop changed. Refresh your departure.')
  if(time<stamp(trip,trip.stopIndex)) {
    if(body.action!=='nextBusStop')
      return conflict('Wait until the scheduled time at the current stop.')
    if(!canAdvanceBusEarly(trip))
      return conflict('Check in all waiting passengers or wait until the scheduled pickup time.')
  }
  for(const t of trip.tickets) {
    if(t.status==='booked' && t.from===trip.stopIndex) {
      refundWallet(t,time,office)
      t.status='missed'
      delete t.code
      delete t.attempts
    }
    if(t.status==='boarded' && t.to===trip.stopIndex+1)t.status='completed'
  }
  trip.stopIndex++
  trip.stopReportedAt=time
  if(trip.stopIndex===trip.stops.length-1) {
    trip.status='completed'
    revokeLocation(trip)
  } else {
    trip.stopArrivals??={}
    trip.stopArrivals[trip.stopIndex]=time
  }
  return {changed:true}
}

function change(snapshot,trips,buses,body,role,identity,time,available) {
  const {action,id}=body
  if(action==='deleteBus') {
    if(!validId(id))return invalid('Check the bus reference.')
    const index=buses.findIndex(bus=>bus.id===id)
    const bus=buses[index]
    if(!bus || bus.revision!==body.revision)return conflict('This bus changed. Refresh Buses before deleting it.')
    if(busAssignments(trips,bus).length)
      return conflict('This bus is still assigned. Check drafts and active departures in Bus routes.')
    buses.splice(index,1)
    return {changed:true}
  }
  if(action==='saveBus')return saveBus(buses,trips,body.bus,identity)
  if(action==='saveBusTrip')return save(trips,buses,body.trip,identity,time)
  if(!validId(id))return invalid('Check the bus reference.')
  if(action==='cancelBusTicket') {
    for(const trip of trips) {
      const ticket=trip.tickets.find(t=>t.id===id && t.profile===identity.profile)
      if(!ticket)continue
      if(ticket.status==='cancelled')return {ticket:myTicket(trip,ticket)}
      if(ticket.status!=='booked' || stamp(trip,ticket.from)<=time)return conflict('This ticket can no longer be cancelled.')
      cancel(ticket,time,snapshot.office)
      return {changed:true,ticket:myTicket(trip,ticket)}
    }
    return {error:'Ticket not found.',status:404}
  }
  const trip=trips.find(t=>t.id===id)
  if(!trip || trip.deletedAt || (role==='rider' && trip.status==='draft'))return missing()
  if(action==='deleteBusTrip') {
    const targets=removalTargets(trips,trip,body.scope)
    if(!matchesRemoval(targets,body.expected))
      return conflict('Departures or bookings changed. Review the dates again before deleting.')
    for(const item of targets) {
      const reason=removalBlock(item)
      if(reason)return conflict(reason)
    }
    // Preserve the original tickets, receipts, payroll and incident references.
    // The entire selection is retired in a single conditional queue write.
    for(const item of targets) {
      if(item.status==='scheduled')item.status='cancelled'
      item.deletedAt=time
      item.revision++
      revokeLocation(item)
      audit(snapshot.office,{action,id:item.id},time)
    }
    return {changed:true}
  }
  if(action==='bookBus')return book(trip,body,identity,snapshot.office,time,available)
  if(role==='driver' && (trip.status==='draft' || trip.driverHash!==identity.owner))return missing()
  if(action==='sellBusSeats' || action==='cancelBusBooking') {
    if(body.revision!==trip.revision)return conflict('This driver assignment changed. Refresh the departure.')
    return action==='sellBusSeats' ? walkIn(trip,body,time,snapshot.office) : cancelBooking(trip,body,time,snapshot.office)
  }
  // The two registration directories can contain older duplicate plates.
  // Exclude live assignments by driver AND physical vehicle in this same
  // versioned queue, even if the other service just won a concurrent write.
  const occupiesBus=(owner,driver)=>owner===trip.driverHash ||
    (driver?.plate && plateId(driver.plate)===plateId(trip.plate))
  const otherDuty=()=>onDelivery(snapshot,trip.driverHash) || trips.some(t=>t!==trip && running(t) && sameDuty(t,trip)) ||
    snapshot.rides.some(r=>{
      const next=reservedNext(r,time)
      return (r.driverHash && isLiveRide(r,time) && occupiesBus(r.driverHash,r.driver)) ||
        (next && occupiesBus(next.owner,next.driver))
    })
  if(action==='reassignBusDriver') {
    if(!published(trip) || body.expectedStatus!==trip.status || body.revision!==trip.revision || body.stopIndex!==trip.stopIndex ||
       body.expectedTicketCount!==trip.tickets.length || body.expectedBoardedCount!==boardedCount(trip))
      return conflict('The departure changed. Refresh the ticket list before changing drivers.')
    const driver=replacements(snapshot,trips,identity,time)(trip).find(d=>d.id===body.driverId)
    if(!driver)return conflict('Choose an eligible replacement driver. Refresh the departure to check availability.')
    // Older receipts only kept a driver on the departure. Pin each actual
    // collection before the first change so it can never move between payrolls.
    for(const ticket of trip.tickets)if(ticket.paidAt) {
      ticket.collectorHash??=trip.driverHash
      ticket.boardingDriverName??=trip.driverName
    }
    const changes=trip.driverChanges??=[]
    changes.push({at:time,previousDriverName:trip.driverName,driverName:driver.name,stopIndex:trip.stopIndex})
    revokeLocation(trip)
    if(running(trip))pauseOffers(snapshot,driver.owner,trip.id)
    trip.driverHash=driver.owner
    trip.driverId=driver.id
    trip.driverName=driver.name
    trip.revision++
    return {changed:true}
  }
  if(['advanceBusTrip','boardBus','nextBusStop'].includes(action) &&
     (body.revision!==undefined || trip.driverChanges?.length) && body.revision!==trip.revision)
    return conflict('This driver assignment changed. Refresh the departure.')
  if(action==='advanceBusTrip' && body.expectedBoardedCount!==undefined && body.expectedBoardedCount!==boardedCount(trip))
    return conflict('The passenger list changed. Refresh before continuing.')
  if(action==='busLocation') {
    const otherShares=trips.filter(t=>t!==trip && sameDuty(t,trip) && t.locationSession)
    const result=updateLocation(trip,body,time,identity,()=>otherDuty() || otherShares.some(t=>freshFix(t.busPosition,time)))
    if(result.changed && body.stop!==true)for(const prior of otherShares)revokeLocation(prior)
    return result
  }
  if(['cancelBusTrip','advanceBusTrip','nextBusStop'].includes(action) && body.expectedTicketCount!==undefined &&
     trip.tickets.length!==body.expectedTicketCount)return conflict('The passenger list changed. Refresh before continuing.')
  if(action==='cancelBusTrip') {
    if(body.revision!==trip.revision || !['draft','scheduled','boarding'].includes(trip.status) || trip.tickets.some(t=>t.paidAt))
      return conflict('Refresh the departure. A bus with boarded passengers cannot be cancelled.')
    trip.status='cancelled'
    revokeLocation(trip)
    trip.revision++
    for(const ticket of trip.tickets)if(ticket.status==='booked')cancel(ticket,time,snapshot.office)
    return {changed:true}
  }
  if(action==='advanceBusTrip')return advance(trip,body,time,snapshot.office)
  if(action==='startBusTrip') {
    if(trip.status!=='scheduled' || body.revision!==trip.revision)return conflict('Refresh the departure before opening boarding.')
    if(otherDuty())
      return conflict('Finish the current ride or bus journey before starting another one.')
    const {blocking,release}=earlierDuties(trips,trip,time)
    if(blocking)
      return conflict('An earlier departure needs this bus or driver. Complete it first or contact your fleet admin.')
    // Commit the release and the new boarding together, after all duty checks.
    for(const missed of release)closeUnused(missed,time,snapshot.office)
    pauseOffers(snapshot,identity.owner,trip.id)
    // A different driver may have shared this same vehicle for a later run.
    for(const t of trips)if(t!==trip && t.locationSession && sameDuty(t,trip))revokeLocation(t)
    // Once boarding opens, a paid ticket stays debited until cancellation
    // or a missed pickup, even if the journey lasts more than two hours.
    const tickets=new Set(trip.tickets.filter(t=>t.walletPaidCents).map(t=>t.id))
    if(tickets.size)for(const t of snapshot.office.topUps??[])
      if(t.method==='bus' && tickets.has(t.ticketId))delete t.autoRefundAt
    trip.status='boarding'
    trip.stopReportedAt=time
    return {changed:true}
  }
  if(action==='boardBus')return board(trip,body,time,snapshot.office)
  if(action==='nextBusStop')return advance(trip,body,time,snapshot.office)
  return invalid('Unknown bus action.')
}

export async function handleBus({body,request,accounts,read,write,now,fail,reply,matchingRides}) {
  const {action,token,riderId,riderKey}=body
  const signedSchedule=action==='busSchedule' && (riderId!==undefined || riderKey!==undefined)
  const role=admin.includes(action)?'admin':driver.includes(action)?'driver':(rider.includes(action)||signedSchedule)?'rider':'public'
  const writing=!reads.includes(action)
  const payroll=payrollActions.includes(action)
  for(let attempt=0;attempt<6;attempt++) {
    let identity
    if(action==='adminLiveBuses') {
      identity=await accounts.authorize('admin',body,request)
      if(identity instanceof Response)return identity
      if(identity?.staffRole || typeof identity?.canTrackBus!=='function')return fail('Fleet owner access required.',403)
    } else if(role==='admin') {
      identity=await accounts.busDrivers(body,request,payroll)
      if(identity instanceof Response)return identity
    } else if(role==='driver' && typeof body.key==='string' && body.key.startsWith('as_')) {
      // The signed-in member determines the assignment on every retry.
      // Neither an owner session nor a client-supplied driver ID grants this access.
      identity=await accounts.authorize('admin',body,request)
      if(identity instanceof Response)return identity
      if(identity?.staffRole!=='busDriver' || !identity.owner || !identity.driver)
        return fail('Bus driver access required.',403)
    } else if(role!=='public') {
      const passenger=role==='rider'
      if(!validToken(token) || (passenger && (!riderKey || !riderId)))return fail('Sign in to continue.',401)
      if(passenger && token!==riderId)return fail('Check the rider account.',403)
      identity=await accounts.authorize(role,passenger?{action,token:riderId,key:riderKey}:body,request)
      if(identity instanceof Response)return identity
      if(!identity?.owner || (passenger?!identity.profile:!identity.driver))return fail('Sign in to continue.',401)
      if(identity.suspended && !['busSchedule','busTickets','cancelBusTicket'].includes(action))return fail('This account is suspended.',403)
    }
    const snapshot=await read(writing,{action:'list'})
    const time=now()
    const trips=snapshot.office?.busTrips??[]
    const buses=snapshot.office?.buses??[]
    expireBuses(snapshot.office,time)
    for(const trip of trips)if(trip.busPosition && !freshFix(trip.busPosition,time))delete trip.busPosition
    if(action==='adminLiveBuses')return reply(liveBuses(trips,identity,time))
    if(action==='busSchedule') {
      const visible=trips.filter(t=>published(t) && stamp(t,t.stops.length-2)>time && !changingDriver(snapshot,t.driverHash,time) &&
        (!signedSchedule || !isDriverBlocked(snapshot.office,{historyOwner:identity.profile},t.driverHash)))
      if(!visible.length)return reply({now:time,trips:[]})
      const active=await accounts.activeBusDrivers()
      return reply({now:time,trips:visible.filter(t=>active.has(t.driverHash))
        .map(t=>({...routeView(t),taken:taken(t),
          ...(signedSchedule && t.tickets.some(x=>x.profile===identity.profile && x.status!=='cancelled') && {hasTicket:true})})).sort(order)})
    }
    // A suspension reserves the driver in this queue before updating the
    // directory. Check both in this order on every conditional write retry.
    const unavailable=async owner=>changingDriver(snapshot,owner,time) || !await accounts.busDriverActive(owner)
    if(role==='driver' && writing && await unavailable(identity.owner))
      return fail('Driver access changed. Refresh your departures.',409)
    if(action==='reassignBusDriver') {
      const driver=identity.find(d=>d.id===body.driverId)
      if(!driver || await unavailable(driver.owner))return fail('The replacement driver is unavailable. Refresh the departure.',409)
    }
    if(action==='saveBus' || action==='saveBusTrip') {
      let driverId=action==='saveBusTrip'?body.trip?.driverId:body.bus?.driverId
      if(action==='saveBus' && driverId===undefined)driverId=buses.find(b=>b.id===body.bus?.id)?.driverId
      const driver=identity.find(d=>d.id===driverId)
      if(driver && await unavailable(driver.owner))return fail('The driver is unavailable. Refresh and choose another driver.',409)
    }
    let claim
    if(action==='saveBus' || (action==='saveBusTrip' && body.trip?.status==='scheduled')) {
      const fleet=action==='saveBus'
      const input=fleet?body.bus:body.trip
      const old=(fleet?buses:trips).find(item=>item.id===input?.id)
      const plate=clean(input?.plate,20)
      const existing=old && (fleet || published(old)) && plateId(old.plate)===plateId(plate)
      if(plate && !existing)claim=plate
      if(claim && !accounts.protectBusPlate && await accounts.ridePlateTaken?.(plate))
        return fail('This plate belongs to a registered ride vehicle. Choose another bus plate.',409)
    }
    const view=()=>payroll?payrollView(snapshot.office,identity,time):overview(trips,buses,role,identity,time,snapshot,
      body.walletTickets===true,action==='driverBusTrips' && body.includePayHistory===true)
    if(!writing)return reply(view())
    let available=0
    if(action==='bookBus') {
      const error=await riderBookingError({snapshot,identity,body,request,accounts,time,fail})
      if(error)return error
      const trip=trips.find(t=>t.id===body.id && published(t))
      if(trip && await unavailable(trip.driverHash))return fail('This driver is unavailable. Choose another departure.',409)
      if(body.useWallet===true) {
        const records=await matchingRides(read,{action:'riderHistory',owner:identity.owner,profile:identity.profile},snapshot)
        available=walletState(records,time,snapshot.office?.topUps,identity.profile).walletBalanceCents
      }
    }
    const result=payroll?changePayroll(snapshot,identity,body,time):change(snapshot,trips,buses,body,role,identity,time,available)
    if(result.changed) {
      const office=snapshot.office??={cases:[],payments:[]}
      office.busTrips=trips
      if(action==='saveBus' || action==='deleteBus')office.buses=buses
      if(role==='admin' && action!=='deleteBusTrip')audit(office,{action,id:payroll?body.driverId:action==='saveBus'?body.bus.id:action==='saveBusTrip'?body.trip.id:body.id},time)
      const save=()=>write(snapshot.rides,snapshot.version,snapshot)
      const saved=claim && !result.error && accounts.protectBusPlate ? await accounts.protectBusPlate(claim,save) : await save()
      if(saved==='unavailable')return fail('This plate is already in use. Choose another bus plate.',409)
      if(!saved)continue
    }
    if(result.error)return fail(result.error,result.status)
    if(result.location)return reply(result.location)
    if(result.sale)return reply({...view(),ticket:manifestTicket(result.sale)})
    return reply(result.ticket?{now:time,ticket:result.ticket}:view())
  }
  return fail('The departure changed. Refresh and try again.',409)
}
