import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown, ArrowRight, ArrowUp, BusFront, Clock3, ChevronRight, CircleAlert, Copy, Pencil,
  Plus, RefreshCw, Search, SquareCheck, Trash2, UserRoundPlus, UserRoundCheck,
} from 'lucide-react'
import { pickupFields, pickupTimestamp } from '../../shared/pakistan-time.mjs'
import { matchesRemoval, removalBlock, removalKeys, removalTargets } from '../../shared/bus-removal.mjs'
import { departureIssue, tomorrowAt } from '../../shared/bus-departure.mjs'
import { standingOnLeg } from '../../shared/bus-standing.mjs'
import { fareRange, seatFare } from '../../shared/bus-fares.mjs'
import { AccessError, busTrips } from './client.js'
import { Dialog } from './Dialog.jsx'
import { BusStopLocation, stopCoordinates } from './BusStopLocation.jsx'
import { RegisterDriver } from './RegisterDriver.jsx'
import { busDriverGroups, busDriverRef, day, matches, money, ref, stamp, sum, time } from './model.js'
import './bus-routes.css'

const statuses={boarding:'Boarding',scheduled:'Scheduled',draft:'Draft',completed:'Completed',cancelled:'Cancelled'}
const ticketStatus={booked:'Booked',boarded:'Boarded',missed:'Missed',completed:'Completed',cancelled:'Cancelled'}
const colors={boarding:'confirmed',scheduled:'accepted',booked:'accepted',boarded:'confirmed',missed:'pending'}
const active=t=>t.status==='scheduled'||t.status==='boarding'
const needsReview=t=>active(t)&&(t.overdue||t.driverUnavailable||t.missedWithBookings)
const boardedCount=t=>t.tickets.filter(ticket=>ticket.paidAt).length
const editable=t=>t.status==='draft'||(t.status==='scheduled'&&!t.tickets.length)
const cancellable=t=>(active(t)||t.status==='draft')&&!t.collectedCents
const stopTime=(t,stop)=>t.departsAt+stop.minutes*60_000
const weekday=new Intl.DateTimeFormat('en-GB',{weekday:'short',day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Karachi'})
const seriesLabel=trip=>{
  const series=trip.series??trip.repeat
  if(!series)return ''
  const kind=series.frequency==='daily'?'Daily':'Weekly'
  return kind+' · '+(series.number?series.number+' of '+series.count:series.count+' departures')
}

function datesFor(form,when) {
  const count=Number(form.count)
  if(!form.frequency||!Number.isSafeInteger(when)||!Number.isInteger(count)||count<2||count>30)return []
  const interval=form.frequency==='daily'?day:7*day
  return Array.from({length:count},(_,i)=>when+i*interval)
}

function RepeatFields({form,field,dates}) {
  return <>
    <label className={form.frequency?'':'bus-choice'}>Repeat departure
      <select {...field('frequency')}>
        <option value="">Once</option>
        <option value="daily">Daily</option>
        <option value="weekly">Weekly</option>
      </select>
    </label>
    {form.frequency&&<label>Total departures<input type="number" inputMode="numeric" min={2} max={30}
      required {...field('count')}/></label>}
    {dates.length>0&&<details className="bus-choice bus-series">
        <summary>{dates.length} departures at {time(dates[0])} PKT
          <span>{weekday.format(dates[0])} – {weekday.format(dates.at(-1))}</span>
        </summary>
        <ol>{dates.map(date=><li key={date}>{weekday.format(date)}</li>)}</ol>
      </details>}
  </>
}

function fareLabel(trip) {
  const {minCents,maxCents}=fareRange(trip)
  return minCents===maxCents?money(maxCents):money(minCents)+' – '+money(maxCents)
}

// Match prices to ordered pairs of stops, not list positions. A new
// connection created by moving or removing a stop requires its own price.
const edges=stops=>stops.slice(1).map((stop,i)=>stops[i].uid+'-'+stop.uid)
const toCents=amount=>Math.round(Number(amount)*100)

function SegmentFields({form,update,fareCents,complete}) {
  const {stops,prices}=form
  const place=i=>stops[i].name.trim()||'Stop '+(i+1)
  return <section className="bus-segments" aria-label="Stop-to-stop prices">
    <h3>Stop-to-stop prices</h3>
    <p>Enter a fare per seat for each stretch. Riders pay the sum of the fares between their pickup and drop-off.</p>
    {edges(stops).map((key,i)=><label key={key}>
      <span><bdi>{place(i)}</bdi> <ArrowRight size={15} aria-label="to"/> <bdi>{place(i+1)}</bdi></span>
      <span>Rs<input type="number" inputMode="decimal" step=".01" min={1} max={100000} required
        aria-label={'Fare from stop '+(i+1)+' to stop '+(i+2)+' (Rs)'} value={prices[key]??''}
        onChange={e=>update({prices:{...prices,[key]:e.target.value}})}/></span>
    </label>)}
    <div aria-live="polite"><span>Full route per seat</span><strong>{complete?money(fareCents):'—'}</strong></div>
    {complete&&fareCents>10000000&&<p className="form-error">The full route fare cannot exceed Rs 100,000 per seat.</p>}
  </section>
}

function Status({value}) {
  return <span className={'status s-'+(colors[value]??value)}>{statuses[value]??ticketStatus[value]}</span>
}

function vehicleFields(bus) {
  return {
    busId:bus?.id??'',busRevision:bus?.revision,plate:bus?.plate??'',capacity:bus?.capacity??'',
    driverId:bus && !bus.driverUnavailable ? bus.driverId : '',
  }
}

function initialTrip({now,buses},trip,copy,driverId,busId) {
  const nextDay=trip ? trip.departsAt+Math.max(1,Math.ceil((now+3600000-trip.departsAt)/day))*day :
    Math.ceil((now+3600000)/1800000)*1800000
  const dateTime=pickupFields(copy||!trip ? nextDay : trip.departsAt)
  const assigned=driverId?buses.filter(b=>b.driverId===driverId && !b.driverUnavailable):[]
  const bus=buses.find(b=>b.id===(trip?.busId??busId))??(assigned.length===1?assigned[0]:undefined)
  const vehicle=vehicleFields(bus)
  if(trip && (!copy || !bus)) {
    // Editing an existing departure never silently replaces its driver.
    Object.assign(vehicle,{plate:trip.plate,capacity:trip.capacity,driverId:trip.driverId})
    if(trip.busId && (bus?.plate!==trip.plate || bus?.capacity!==trip.capacity)) {
      vehicle.busId=trip.busId
      vehicle.busRevision=trip.busRevision
    }
  } else if(driverId)vehicle.driverId=driverId
  const stops=(trip?.stops??[{name:'',minutes:0},{name:'',minutes:15}]).map(s=>({...s,uid:crypto.randomUUID()}))
  const repeat=!copy&&trip?.status==='draft'?trip.repeat:undefined
  return {
    id:!copy&&trip ? trip.id : crypto.randomUUID().replaceAll('-','').slice(0,24),
    revision:!copy&&trip ? trip.revision : 0,
    name:trip?.name??'',city:trip?.city??'',...vehicle,fare:trip ? trip.fareCents/100 : '',
    date:dateTime.slice(0,10),time:dateTime.slice(11),
    frequency:repeat?.frequency??'',count:repeat?.count??2,
    stops,pricing:trip?.segmentCents?'segments':'flat',
    prices:trip?.segmentCents?Object.fromEntries(edges(stops).map((key,i)=>[key,trip.segmentCents[i]/100])):{},
  }
}

function DriverOptions({drivers}) {
  const {busDrivers,rideDrivers}=busDriverGroups(drivers)
  return <>
    {busDrivers.length>0&&<optgroup label="Bus drivers">
      {busDrivers.map(d=><option key={d.id} value={d.id}>{d.name} · Bus driver {busDriverRef(d.id)}</option>)}
    </optgroup>}
    {rideDrivers.length>0&&<optgroup label="Ride drivers">
      {rideDrivers.map(d=><option key={d.id} value={d.id}>{d.name} · {d.plate}</option>)}
    </optgroup>}
  </>
}

// Advance the dispatch clock between feed refreshes, independent of the phone clock.
const serverTime=feed=>feed.now+Math.floor(performance.now()-feed.receivedAt)

function Editor({trip,copy,driverId,busId,feed,submit,busy,close,register}) {
  const [form,setForm]=useState(()=>initialTrip(feed,trip,copy,driverId,busId))
  const [error,setError]=useState('')
  const published=trip?.status==='scheduled'&&!copy
  const {stops}=form
  const when=pickupTimestamp(form.date,form.time)
  const dates=datesFor(form,when)
  const dateInput=useRef(null)
  const review=useRef(null)
  const [,tick]=useState(0)
  const now=serverTime(feed)
  useEffect(()=>{
    const timer=setTimeout(()=>tick(n=>n+1),60000-now%60000)
    return ()=>clearTimeout(timer)
  },[now])
  const last=dates.at(-1)
  const issue=departureIssue(when,now,{last})
  const tomorrow=tomorrowAt(now,form.time)
  const missed=when<=now
  const segmentCents=form.pricing==='segments'?edges(stops).map(key=>toCents(form.prices[key])):undefined
  const complete=segmentCents?.every(cents=>Number.isSafeInteger(cents)&&cents>=100)
  const fareCents=segmentCents?sum(segmentCents,n=>n):toCents(form.fare)
  const update=change=>{setError('');setForm({...form,...change})}
  const field=key=>({value:form[key],onChange:e=>update({[key]:e.target.value})})
  const editStop=(i,change)=>update({stops:stops.map((s,k)=>k===i ? {...s,...change} : s)})
  const swap=(a,b)=>update({stops:stops.map((s,i)=>i===a||i===b ? {...stops[i===a?b:a],minutes:s.minutes} : s)})
  const assigned=feed.drivers.some(d=>d.id===form.driverId)
  const selected=feed.buses.find(b=>b.id===form.busId)
  const changed=form.busId && (!selected || selected.revision!==form.busRevision)
  function changeTime(timestamp) {
    const [date,time]=pickupFields(timestamp).split('T')
    update({date,time})
  }
  function editTime() {
    dateInput.current.focus({preventScroll:true})
    dateInput.current.scrollIntoView({block:'center'})
  }
  function chooseBus(bus) {
    const next=vehicleFields(bus)
    if(!next.driverId && !selected?.driverId)next.driverId=form.driverId
    update(next)
  }
  async function save(e) {
    e.preventDefault()
    if(busy)return
    if(changed)return setError('Review the updated bus before saving.')
    const draft=!published && e.nativeEvent.submitter?.value!=='publish'
    const invalid=stops.findIndex(s=>stopCoordinates(s)===null)
    if(invalid!==-1)return setError('Check the location of stop '+(invalid+1)+'. Enter both coordinates within Pakistan or clear its location.')
    const route=stops.map(s=>({name:s.name.trim(),minutes:Number(s.minutes),...stopCoordinates(s)}))
    if(form.name.trim().length<2 || form.city.trim().length<2)return setError('Enter the route name and city.')
    if(form.frequency&&!dates.length)return setError('Choose 2–30 departures, including the first one.')
    if(departureIssue(when,serverTime(feed),{last,draft})) {
      tick(n=>n+1)
      review.current.focus()
      return
    }
    if(!draft) {
      if(!assigned || form.plate.trim().length<2)return setError('Assign a driver and enter the bus number plate before publishing.')
    }
    if(route.some(s=>s.name.length<2)||new Set(route.map(s=>s.name.toLowerCase())).size!==route.length)
      return setError('Use a different name for each stop, with at least two characters.')
    if(route.some((s,i)=>i>0&&s.minutes<=route[i-1].minutes))
      return setError('Each stop must be later than the previous stop. Enter minutes from the first stop.')
    if(segmentCents&&!complete)return setError('Enter at least Rs 1 for each pair of consecutive stops.')
    if(fareCents>10000000)return setError('The full route fare cannot exceed Rs 100,000 per seat.')
    try {
      await submit({action:'saveBusTrip',trip:{
        id:form.id,revision:form.revision,status:draft?'draft':'scheduled',name:form.name.trim(),city:form.city.trim(),
        ...(form.busId && {busId:form.busId,busRevision:form.busRevision}),
        ...(dates.length>0&&{repeat:{frequency:form.frequency,count:dates.length}}),
        plate:form.plate.trim(),driverId:assigned?form.driverId:'',capacity:Number(form.capacity),
        fareCents,segmentCents,departsAt:when,stops:route,
      }},draft?'Draft saved. Only admins can see this departure.':published?'Departure updated.':
        dates.length?dates.length+' departures published. Riders can now book seats.':'Departure published. Riders can now book seats.')
    } catch(e){setError(e.message)}
  }
  return <Dialog title={copy?'Duplicate departure':trip?'Edit departure':'New departure'} close={close} busy={busy}>
    <form className="bus-editor" onSubmit={save}>
      <fieldset disabled={busy}>
        <div className="bus-fields">
          <label>Route name<input {...field('name')} required minLength={2} maxLength={60} placeholder="e.g. University Express"/></label>
          <label>City<input {...field('city')} required minLength={2} maxLength={40} placeholder="e.g. Karachi"/></label>
          <label>Departure date<input ref={dateInput} type="date" {...field('date')} required/></label>
          <label>Departure time (PKT)<input type="time" {...field('time')} required/></label>
          <div className="bus-choice bus-clock">
            <Clock3 size={16}/>Now in Pakistan · {stamp(now)}
          </div>
          {!published&&<RepeatFields {...{form,field,dates}}/>}
          {published&&trip.series&&<p className="bus-choice bus-note">{seriesLabel(trip)}. Changes affect this departure only.</p>}
          <label className="bus-choice">Registered bus<select value={form.busId}
            onChange={e=>chooseBus(feed.buses.find(b=>b.id===e.target.value))}>
            <option value="">Enter plate and seats manually</option>
            {form.busId&&!selected&&<option value={form.busId} disabled>Bus unavailable</option>}
            {feed.buses.map(bus=><option key={bus.id} value={bus.id}>
              {bus.plate} · {bus.capacity} {bus.capacity===1?'seat':'seats'}{bus.standingCapacity?' · '+bus.standingCapacity+' standing':''}{bus.driverUnavailable?' · Driver unavailable':bus.driverName?' · '+bus.driverName:''}
            </option>)}
          </select></label>
          {changed&&<div className="bus-choice bus-note" role="alert">
            The registered bus changed. {selected?<button type="button" className="link" onClick={()=>chooseBus(selected)}>Use updated bus details</button>:'Select another bus.'}
          </div>}
          <label>Seats<input type="number" inputMode="numeric" readOnly={!!form.busId} {...field('capacity')} required min={1} max={80} placeholder="1–80"/></label>
          <label>Fare type<select {...field('pricing')}>
            <option value="flat">Flat fare</option>
            <option value="segments">Stop to stop</option>
          </select></label>
          {segmentCents?<p className="bus-choice bus-note">Set the price for each pair of consecutive stops below the route.</p>:
            <label className="bus-choice">Fare per seat (Rs)<input type="number" inputMode="decimal" {...field('fare')} required min={1} max={100000} step=".01" placeholder="e.g. 120"/></label>}
          <label>Assigned driver<select {...field('driverId')}>
            <option value="">Choose a driver</option>
            {!!form.driverId&&!assigned&&<option disabled value={form.driverId}>Driver unavailable</option>}
            <DriverOptions drivers={feed.drivers}/>
          </select></label>
          <label>Bus number plate<input readOnly={!!form.busId} {...field('plate')} minLength={2} maxLength={20} placeholder="e.g. ABC-123"/></label>
        </div>
        {selected&&!changed&&<p className="bus-note">
          {selected.driverUnavailable?'The default driver is unavailable. Choose an active driver.':
            selected.driverId?'Choosing a different driver here keeps the bus’s default assignment.':'Choose a driver for this departure.'}
        </p>}
        <button type="button" className="link" aria-haspopup="dialog" onClick={()=>register(account=>update({driverId:account.id}))}><UserRoundPlus size={16}/>Add bus driver</button>
        {form.driverId&&!assigned&&<p className="bus-note" role="alert">This driver is unavailable. Choose an active driver or check their account in Bus drivers.</p>}
        {!feed.drivers.length && <p className="bus-note">Register a driver before publishing or save this departure as a draft.</p>}
        <h3>Stops in travel order</h3>
        <p>Enter minutes from departure. Optional map pins help riders see pickup estimates when the driver shares GPS. Arrows move stops with their pins. Renaming a stop clears its pin.</p>
        {stops.map((stop,i)=><div key={stop.uid}>
          <div className="bus-stop-edit">
            <b>{i+1}</b>
            <input aria-label={'Stop '+(i+1)} value={stop.name} required minLength={2} maxLength={80}
              placeholder={i===0?'First stop':i===stops.length-1?'Last stop':'Stop name'} onChange={e=>editStop(i,{name:e.target.value,lat:undefined,lon:undefined})}/>
            <label><input type="number" inputMode="numeric" aria-label={'Minutes to stop '+(i+1)} readOnly={i===0}
              required min={i?1:0} max={720} value={stop.minutes} onChange={e=>editStop(i,{minutes:e.target.value})}/>min</label>
            <small>{Number.isFinite(when)&&stop.minutes!==''&&Number(stop.minutes)<=720&&Number(stop.minutes)>=0?time(when+Number(stop.minutes)*60000):'—'}</small>
            <div>
              <button type="button" className="icon" aria-label={'Move stop '+(i+1)+' up'} disabled={!i} onClick={()=>swap(i,i-1)}><ArrowUp size={16}/></button>
              <button type="button" className="icon" aria-label={'Move stop '+(i+1)+' down'} disabled={i===stops.length-1} onClick={()=>swap(i,i+1)}><ArrowDown size={16}/></button>
              <button type="button" className="icon" aria-label={'Remove stop '+(i+1)} disabled={stops.length<=2}
                onClick={()=>update({stops:stops.filter((_,k)=>k!==i).map((s,k)=>k?s:{...s,minutes:0})})}><Trash2 size={16}/></button>
            </div>
          </div>
          <BusStopLocation number={i+1} stop={stop} city={form.city} update={change=>editStop(i,change)}/>
        </div>)}
        {stops.length<20&&<button type="button" className="link" onClick={()=>update({stops:[...stops,
          {uid:crypto.randomUUID(),name:'',minutes:Math.min(720,Number(stops.at(-1).minutes)+10)}]})}><Plus size={16}/>Add stop</button>}
        {segmentCents&&<SegmentFields {...{form,update,fareCents,complete}}/>}
        {!published&&<p className="bus-note">{dates.length?
          'Save one private draft or publish all '+dates.length+' departures with the same driver, bus and fares. After publishing, edit or cancel each date separately.':
          'Drafts are private. Publishing opens bookings and assigns this departure to the selected driver.'}</p>}
        <div ref={review} tabIndex={-1} className={'bus-time-review'+(issue?' needs-time':'')}>
          <div><strong>{dates.length?'First departure':'Departure'}</strong>
            <button type="button" className="link" onClick={editTime}>Edit date &amp; time</button>
          </div>
          <b aria-live="polite">{Number.isFinite(when)?stamp(when):'Choose a date and time'}</b>
          {issue&&<>
            <p role="alert">{issue}</p>
            <small>Now · {stamp(now)}</small>
            {missed&&<div className="bus-time-options">
              {Number.isFinite(tomorrow)&&<button type="button" className="secondary"
                onClick={()=>changeTime(tomorrowAt(serverTime(feed),form.time))}>Tomorrow at {time(tomorrow)}</button>}
              <button type="button" className="secondary"
                onClick={()=>changeTime(Math.ceil(serverTime(feed)/60000)*60000+15*60000)}>In 15 minutes</button>
            </div>}
          </>}
        </div>
        {error&&<p role="alert" className="form-error">{error}</p>}
        <div className="bus-actions">
          {!published&&<button type="submit" className="secondary" value="draft">Save draft</button>}
          <button type="submit" className="primary" value="publish">{busy?'Saving…':published?'Save changes':dates.length?'Publish '+dates.length+' departures':'Publish departure'}</button>
        </div>
      </fieldset>
    </form>
  </Dialog>
}

function Payment({ticket}) {
  const wallet=ticket.walletPaidCents??0
  const cash=ticket.totalCents-wallet
  if(ticket.walletRefundedAt)return <p>Wallet refund · {money(wallet)} · {stamp(ticket.walletRefundedAt)}</p>
  if(ticket.status==='cancelled'||ticket.status==='missed')return null
  return <>
    {wallet>0&&<p>Wallet paid · {money(wallet)}</p>}
    {cash>0&&<p>{ticket.paidAt?'Cash collected':'Cash due at boarding'} · {money(cash)}</p>}
    {ticket.paidAt&&<p>Boarded · {stamp(ticket.paidAt)}</p>}
  </>
}

function Manifest({trip,now,edit,cancel,advance,reassign,remove,close}) {
  const {name,city,status,stops,departsAt,driverName,plate,capacity,fareCents,tickets,collectedCents,stopIndex}=trip
  const ready=status==='boarding' && now>=stopTime(trip,stops[stopIndex])
  const activeTickets=tickets.filter(t=>t.status!=='cancelled'&&t.status!=='missed')
  const walletCollected=trip.walletCollectedCents??0
  const walletBooked=sum(tickets,t=>t.status==='booked'?t.walletPaidCents??0:0)
  const walletRefunded=sum(tickets,t=>t.walletRefundedAt?t.walletPaidCents:0)
  return <Dialog title="Departure details" close={close}>
    <div className="bus-detail">
      <div className="bus-between"><h2>{name}</h2><Status value={status}/></div>
      <div className="bus-between">
        <p>{city} · {stamp(departsAt)}</p>
        <button className="bus-delete-link" type="button" onClick={remove}><Trash2 size={16}/>Delete route</button>
      </div>
      {trip.autoCancelledAt&&<div className="bus-alert">
        <strong>Closed automatically · {stamp(trip.autoCancelledAt)}</strong>
        <p>No passengers boarded. Roam cancelled the remaining tickets and released any wallet payments.</p>
      </div>}
      {needsReview(trip)&&<div className="bus-alert" role="status">
        {trip.missedWithBookings&&<><strong>Unstarted departure with reservations</strong>
          <p>The scheduled final stop has passed. Check with the driver before starting a later trip. If this service will not run, cancel it to refund wallet payments.</p></>}
        {trip.overdue&&<><strong>Boarding overdue · {stops[stopIndex].name}</strong>
          <p>Check the bus location and passenger list. This departure still holds the bus and driver.</p></>}
        {trip.driverUnavailable&&<><strong>Driver unavailable</strong>
          <p>Reassign this departure so a replacement driver can check tickets. New bookings are paused.</p></>}
      </div>}
      {active(trip)&&Array.isArray(trip.eligibleDriverIds)&&
        <button type="button" className={'bus-handoff '+(needsReview(trip)?'primary':'secondary')} onClick={reassign} aria-haspopup="dialog">
          <UserRoundCheck size={17}/>Reassign driver
        </button>}
      <dl className="facts">
        {seriesLabel(trip)&&<div><dt>Schedule</dt><dd>{seriesLabel(trip)}</dd></div>}
        <div><dt>Driver</dt><dd>{driverName||'Unassigned'}</dd></div>
        <div><dt>Bus plate</dt><dd>{plate||'Unassigned'}</dd></div>
        <div><dt>Bus capacity</dt><dd>{capacity} seats{trip.standingCapacity?' · '+trip.standingCapacity+' standing':''}</dd></div>
        <div><dt>{trip.segmentCents?'Full route per seat':'Fare per seat'}</dt><dd>{money(fareCents)}</dd></div>
        <div><dt>Cash collected</dt><dd>{money(collectedCents-walletCollected)}</dd></div>
        {walletCollected>0&&<div><dt>Wallet · boarded</dt><dd>{money(walletCollected)}</dd></div>}
        {walletBooked>0&&<div><dt>Wallet · awaiting boarding</dt><dd>{money(walletBooked)}</dd></div>}
        {walletRefunded>0&&<div><dt>Wallet refunds</dt><dd>{money(walletRefunded)}</dd></div>}
      </dl>
      {!!trip.driverChanges?.length&&<details className="bus-recovery">
        <summary>Driver changes · {trip.driverChanges.length}</summary>
        {trip.driverChanges.map((change,i)=><p key={i}>
          <bdi>{change.previousDriverName}</bdi> → <bdi>{change.driverName}</bdi>
          <br/>{stamp(change.at)} · {stops[change.stopIndex]?.name}
        </p>)}
      </details>}
      <h3>Route and times</h3>
      <ol className="bus-stops">
        {stops.map((s,i)=>{
          const current=i===stopIndex&&status==='boarding'
          const occupied=activeTickets.filter(t=>t.from<=i&&t.to>i).reduce((sum,t)=>sum+t.seats.length,0)
          return <li key={i} aria-current={current?'step':undefined}>
            <div><strong>{s.name}</strong>{current&&<span className="status s-confirmed">Boarding</span>}</div>
            {stopCoordinates(s)&&<a className="bus-map-link" href={'https://www.openstreetmap.org/?mlat='+s.lat+'&mlon='+s.lon+'#map=17/'+s.lat+'/'+s.lon} target="_blank" rel="noopener noreferrer">View on map</a>}
            <small>{stamp(stopTime(trip,s))}{i<stops.length-1&&' · '+occupied+' / '+capacity+' seats on next leg'}
              {i<stops.length-1 && (!!trip.standingCapacity || standingOnLeg(trip,i)>0) && ' · '+standingOnLeg(trip,i)+' standing'}</small>
            {trip.segmentCents&&i<stops.length-1&&<span className="bus-leg-price">
              {money(seatFare(trip,i,i+1))} to {stops[i+1].name}
            </span>}
          </li>
        })}
      </ol>
      <h3>Passenger list · {tickets.length} {tickets.length===1?'ticket':'tickets'}</h3>
      {!tickets.length&&<p>No bookings for this departure.</p>}
      {tickets.map(t=><section key={t.id} className="bus-ticket">
        <div className="bus-between"><strong>{t.name||'Rider'} · {ref(t.id)}</strong><Status value={t.status}/></div>
        <p>{stops[t.from].name} <ArrowRight size={14} aria-label="to"/> {stops[t.to].name}</p>
        <p>{t.standingCount?'Standing · '+t.standingCount:(t.seats.length===1?'Seat ':'Seats ')+t.seats.join(', ')} · {money(t.totalCents)}</p>
        {t.walkIn&&<p>Walk-in · Cash sale</p>}
        {t.cancelledByDriver&&<p>Cancelled by driver · <bdi>{t.cancelReason}</bdi></p>}
        <Payment ticket={t}/>
      </section>)}
      <div className="bus-actions">
        <button className="secondary" onClick={()=>edit(true)}><Copy size={16}/>Duplicate</button>
        {editable(trip)&&<button className="primary" onClick={()=>edit(false)}><Pencil size={16}/>Edit departure</button>}
      </div>
      {cancellable(trip)&&<button className="bus-danger" onClick={cancel}>Cancel departure</button>}
      {status==='boarding'&&<details className="bus-recovery" open={trip.overdue||undefined}>
        <summary>Manage stop manually</summary>
        <p>If passengers are still waiting, reassign the driver first. Advancing the route marks any unchecked tickets at this stop as missed.</p>
        <button className="secondary" disabled={!ready} onClick={advance}>Advance stop</button>
        {!ready&&<p>Available from {stamp(stopTime(trip,stops[stopIndex]))}.</p>}
      </details>}
    </div>
  </Dialog>
}

function ReassignDriver({initial,current,drivers,checking,unavailable,busy,close,submit}) {
  const [driverId,setDriverId]=useState('')
  const [error,setError]=useState('')
  const {id,name,revision,stopIndex,tickets,driverName,stops}=initial
  const expectedBoardedCount=boardedCount(initial)
  const changed=!current || current.revision!==revision || current.status!==initial.status ||
    current.stopIndex!==stopIndex || current.driverId!==initial.driverId ||
    current.tickets.length!==tickets.length || boardedCount(current)!==expectedBoardedCount
  const ids=new Set(current?.eligibleDriverIds)
  const candidates=drivers.filter(d=>ids.has(d.id)&&d.id!==initial.driverId)
  const selected=candidates.find(d=>d.id===driverId)
  const ready=selected&&!changed&&!checking&&!unavailable&&!busy
  async function confirm(event) {
    event.preventDefault()
    if(!ready)return
    try {
      await submit({action:'reassignBusDriver',id,driverId,revision,stopIndex,expectedBoardedCount,
        expectedStatus:initial.status,expectedTicketCount:tickets.length},name+' reassigned to '+selected.name+'. Existing tickets are unchanged.')
    } catch(e){setError(e.message)}
  }
  return <Dialog title="Reassign driver" busy={busy} close={close}>
    <form className="bus-confirm bus-reassign" onSubmit={confirm}>
      <h3>{name} · {initial.plate}</h3>
      <p>{stamp(initial.departsAt)}</p>
      <dl className="facts">
        <div><dt>Current driver</dt><dd>{driverName}</dd></div>
        {initial.status==='boarding'&&<div><dt>Current stop</dt><dd>{stops[stopIndex].name}</dd></div>}
        <div><dt>Boarded tickets</dt><dd>{expectedBoardedCount}</dd></div>
        <div><dt>Awaiting boarding</dt><dd>{tickets.filter(t=>t.status==='booked').length}</dd></div>
      </dl>
      {changed?<p className="form-error" role="alert">This departure changed. Go back and review the latest details.</p>:
        unavailable?<p className="form-error" role="alert">Couldn’t verify driver availability. Go back and try again.</p>:
        !candidates.length?<p className="bus-note" role="status">{checking?'Checking availability…':
          'No replacement driver is available. Check active accounts and other assignments, then try again.'}</p>:<>
          <label>Replacement driver
            <select required value={selected?driverId:''} disabled={busy} onChange={e=>{setDriverId(e.target.value);setError('')}}>
              <option value="">Choose a driver</option>
              <DriverOptions drivers={candidates}/>
            </select>
          </label>
          {driverId&&!selected&&<p role="alert" className="form-error">This driver is no longer available. Choose another.</p>}
          <p>This changes one departure. Tickets stay valid. Each driver keeps credit for the fares they collected.</p>
          {initial.status==='boarding'&&<p className="bus-note">Arrange the handoff at {stops[stopIndex].name}. Ask the new driver to restart location sharing.</p>}
          {error&&<p role="alert" className="form-error">{error}</p>}
        </>}
      <div className="bus-actions">
        <button type="button" className="secondary" onClick={close} disabled={busy}>Go back</button>
        <button type="submit" className="primary" disabled={!ready}>{busy?'Saving…':'Confirm reassignment'}</button>
      </div>
    </form>
  </Dialog>
}

function DeleteRoute({initial,series,trips,current,checking,unavailable,busy,close,submit}) {
  const [scope,setScope]=useState('one')
  const [error,setError]=useState('')
  const targets=scope==='series'?series:[initial]
  const expected=removalKeys(targets)
  const changed=!matchesRemoval(removalTargets(trips,current,scope),expected)
  const blocked=targets.some(t=>removalBlock(t))
  const disabled=changed||blocked||checking||busy||unavailable
  async function remove() {
    if(disabled)return
    setError('')
    try {
      await submit({action:'deleteBusTrip',id:initial.id,scope,expected},
        scope==='series'?targets.length+' scheduled departures deleted.':initial.name+' · '+stamp(initial.departsAt)+' deleted.')
    } catch(e){setError(e.message)}
  }
  return <Dialog title="Delete route?" close={close} busy={busy}>
    <div className="bus-confirm">
      <strong>{initial.name} · {initial.city}</strong>
      {series.length>1&&<fieldset className="bus-delete-scope" disabled={busy}>
        <legend>Which departures?</legend>
        {[['one','This departure only'],['series','All remaining scheduled departures ('+series.length+')']].map(([value,label])=>
          <label key={value}><input name="deleteScope" type="radio" value={value} checked={scope===value}
            onChange={()=>{setScope(value);setError('')}}/>{label}</label>)}
      </fieldset>}
      <ul className="bus-removal-list">{targets.map(t=><li key={t.id}>
        <strong>{stamp(t.departsAt)}</strong> · {statuses[t.status]}
        <br/>{t.name} · {t.stops[0].name} → {t.stops.at(-1).name}
        {removalBlock(t)&&<p className="form-error">{removalBlock(t)}</p>}
      </li>)}</ul>
      {checking?<p role="status">Checking the latest departures…</p>:
        changed||unavailable?<p role="alert" className="form-error">The schedule changed or could not be verified. Go back and review the latest departures.</p>:
        blocked?<p role="alert">Resolve the marked departures first. No dates will be deleted.</p>:
        <p>This removes {scope==='series'?'these dates':'this departure'} from Bus routes. Trip history, receipts and driver earnings stay on record. This action cannot be undone.</p>}
      {error&&<p role="alert" className="form-error">{error}</p>}
      <div className="bus-actions">
        <button type="button" className="secondary" onClick={close} disabled={busy}>Go back</button>
        <button type="button" className="bus-destructive" onClick={remove} disabled={!!disabled}>
          {busy?'Deleting…':scope==='series'?'Delete '+targets.length+' departures':'Delete route'}
        </button>
      </div>
    </div>
  </Dialog>
}

function Confirm({initial,current,advance,checking,unavailable,busy,close,submit}) {
  const [error,setError]=useState('')
  const {id,revision,stopIndex,stops}=initial
  const last=stopIndex===stops.length-2
  const changed=!current||revision!==current.revision||current.status!==initial.status||current.tickets.length!==initial.tickets.length||current.collectedCents!==initial.collectedCents||
    (advance ? current.stopIndex!==stopIndex : !cancellable(current))
  const waiting=current?.tickets.filter(t=>t.from===stopIndex&&t.status==='booked')??[]
  const refund=sum(advance?waiting:current?.tickets??[],t=>t.status==='booked'?t.walletPaidCents??0:0)
  async function confirm() {
    if(changed||busy||checking||unavailable)return
    const expectedTicketCount=initial.tickets.length
    try {
      if(advance)await submit({action:'advanceBusTrip',id,revision,stopIndex,expectedTicketCount,
        expectedBoardedCount:boardedCount(initial)},last?'Bus trip completed.':'Bus advanced to '+stops[stopIndex+1].name+'.')
      else await submit({action:'cancelBusTrip',id,revision,expectedTicketCount},'Departure cancelled.')
    } catch(e){setError(e.message)}
  }
  return <Dialog title={advance?(last?'Complete bus trip?':'Advance to next stop?'):'Cancel departure?'} close={close} busy={busy}>
    <div className="bus-confirm">
      <strong>{initial.name} · {stamp(initial.departsAt)}</strong>
      {advance?<p>Leave {stops[stopIndex].name} and {last?'finish the trip at ':'open boarding at '}{stops[stopIndex+1].name}.
        {' '}Any unboarded tickets at this stop will be marked missed. {waiting.length} currently waiting.</p>:
        <p>This cancels the departure and all remaining reservations. Riders will no longer be able to book it.
          {initial.series&&' Other dates in this series are unchanged.'}</p>}
      <p>This action cannot be undone.</p>
      {refund>0&&<p>Roam will return {money(refund)} to riders’ wallets{advance?' for missed tickets at this stop':''}.</p>}
      {checking?<p role="status">Checking the latest bookings…</p>:unavailable&&
        <p className="form-error" role="alert">Couldn’t check bookings. Go back and refresh the passenger list.</p>}
      {(error||changed)&&<p className="form-error" role="alert">{changed?'This departure changed. Close and review it again.':error}</p>}
      <div className="bus-actions">
        <button className="secondary" disabled={busy} onClick={close}>Go back</button>
        <button className="bus-destructive" disabled={busy||changed||checking||!!unavailable} onClick={confirm}>
          {busy?'Saving…':advance?(last?'Complete trip':'Advance stop'):'Cancel departure'}
        </button>
      </div>
    </div>
  </Dialog>
}

function BusRoster({feed,showDrivers,showBuses,schedule,register}) {
  const {busDrivers:drivers}=busDriverGroups(feed.drivers)
  return <section className="panel bus-roster" aria-label="Active bus drivers">
    <header className="panel-title">
      <h2>Bus drivers <span>{drivers.length} active</span></h2>
      <div>
        <button type="button" className="link" onClick={showBuses}><BusFront size={17}/>Manage buses</button>
        <button className="link" onClick={showDrivers}>View all drivers <ChevronRight size={16}/></button>
        <button type="button" className="secondary" onClick={()=>register()}><UserRoundPlus size={17}/>Add bus driver</button>
      </div>
    </header>
    {!drivers.length&&<p>New bus drivers appear here as soon as you register them.</p>}
    {drivers.length>3&&<p>Showing the three most recently registered active drivers.</p>}
    {drivers.slice(0,3).map(driver=><article key={driver.id}>
      <b dir="auto">{driver.name}</b>
      <span>{busDriverRef(driver.id)}</span>
      <button type="button" className="secondary" onClick={()=>schedule(driver.id)} aria-haspopup="dialog">
        <Plus size={15}/>Schedule
      </button>
    </article>)}
  </section>
}

export function BusRoutes({access,logout,initialDriverId,initialBusId,showDrivers,showBuses}) {
  const [feed,setFeed]=useState()
  const [busy,setBusy]=useState(false)
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [filter,setFilter]=useState('all')
  const [query,setQuery]=useState('')
  const [modal,setModal]=useState(()=>initialDriverId||initialBusId?{kind:'edit',driverId:initialDriverId,busId:initialBusId}:undefined)
  const [registering,setRegistering]=useState(false)
  const version=useRef(0)
  const writing=useRef(false)
  const reading=useRef(false)
  async function refresh(force) {
    if(writing.current||(force!==true&&(document.hidden||reading.current)))return
    const current=++version.current
    reading.current=true
    setLoading(true)
    try {
      const result=await busTrips(access)
      if(current!==version.current)return
      setFeed(result)
      setError('')
    } catch(e) {
      if(current!==version.current)return
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    } finally {
      if(current===version.current){reading.current=false;setLoading(false)}
    }
  }
  useEffect(()=>{
    void refresh()
    const timer=setInterval(refresh,20000)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('online',refresh)
    return ()=>{
      ++version.current
      reading.current=false
      clearInterval(timer)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('online',refresh)
    }
  },[access])
  useEffect(()=>{
    if(!notice)return
    const timer=setTimeout(()=>setNotice(''),6000)
    return ()=>clearTimeout(timer)
  },[notice])
  const reset=()=>{setFilter('all');setQuery('')}
  async function submit(change,message) {
    if(writing.current)return
    const current=++version.current
    writing.current=true
    reading.current=false
    setLoading(false)
    setBusy(true)
    setNotice('')
    let recheck=false
    try {
      // The admin and dispatch sites deploy separately. A previous API
      // would silently publish only the first date with a flat fare.
      if(change.action==='saveBusTrip') {
        if((change.trip.repeat||change.trip.segmentCents)&&feed.scheduleVersion!==2)
          throw new Error('The schedule service is updating. Refresh Bus routes before saving.')
        change.trip.scheduleVersion=2
      }
      const next=await busTrips(access,change)
      if(current!==version.current)return
      setFeed(next)
      setModal(undefined)
      setNotice(message)
      setError('')
      reset()
      window.scrollTo(0,0)
    } catch(e) {
      if(current!==version.current)return
      if(e instanceof AccessError)logout(e.message)
      else {recheck=true;throw e}
    } finally {
      writing.current=false
      if(current===version.current) {
        setBusy(false)
        if(recheck)void refresh()
      }
    }
  }
  const register=select=>{setNotice('');setRegistering({select})}
  const inlineRegistration=registering&&!registering.select
  const current=modal?.trip&&feed.trips.find(t=>t.id===modal.trip.id)
  const close=()=>setModal(undefined)
  const confirm=kind=>{
    setModal({kind,trip:current,...(kind==='delete'&&{series:removalTargets(feed.trips,current,'series')})})
    void refresh()
  }
  const inspect=trip=>setModal({kind:'inspect',trip})
  const edit=(trip,copy=false)=>setModal({kind:'edit',trip,copy})
  const reviewCount=feed?.trips.filter(needsReview).length
  const trips=(feed?.trips??[]).filter(t=>(filter==='review'?needsReview(t):filter==='all'||t.status===filter)&&
    matches(query,t.name,t.city,t.plate,t.driverName,...t.stops.map(s=>s.name)))
    .sort((a,b)=>Number(!!needsReview(b))-Number(!!needsReview(a))||
      Object.keys(statuses).indexOf(a.status)-Object.keys(statuses).indexOf(b.status)||
      (active(a)?a.departsAt-b.departsAt:b.departsAt-a.departsAt))
  return <div className="bus-admin">
    <header className="heading">
      <div><h1>Bus routes</h1><p>Schedule departures, assign drivers and review ticket sales. All times use PKT.</p></div>
      <div className="sync">
        {feed&&<span className={error?'stale':''}>{error?'Last update':'Updated'} {time(feed.now)} PKT</span>}
        <button className="icon" aria-label="Refresh bus routes" disabled={loading||busy} onClick={refresh}>
          <RefreshCw className={loading?'spin':''} size={17}/></button>
      </div>
    </header>
    {error&&<div className="flash warn" role="alert"><CircleAlert size={17}/>{error} <button onClick={refresh}>Retry</button></div>}
    {notice&&<div className="flash" role="status"><SquareCheck size={17}/>{notice}</div>}
    {!feed&&error&&<button className="secondary" onClick={showDrivers}>Open Bus drivers <ChevronRight size={16}/></button>}
    {!feed&&!error&&<div className="panel empty" role="status">Loading bus schedule…</div>}
    {feed&&!inlineRegistration&&<>
    <BusRoster feed={feed} showDrivers={showDrivers} showBuses={showBuses} register={register} schedule={driverId=>setModal({kind:'edit',driverId})}/>
    <section className="panel" aria-label="Departures">
      {feed.trips.length>0?<div className="filters">
        <label className="search"><Search size={17}/><input type="search" aria-label="Search bus routes"
          value={query} onChange={e=>setQuery(e.target.value)} placeholder="Route, city, stop, plate or driver"/></label>
        <select value={filter} aria-label="Departure status" onChange={e=>setFilter(e.target.value)}>
          <option value="all">All departures</option>
          {(reviewCount>0||filter==='review')&&<option value="review">Needs attention ({reviewCount})</option>}
          {Object.entries(statuses).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select>
        <button className="primary" onClick={()=>edit()}><Plus size={17}/>New departure</button>
      </div>:<div className="bus-setup">
        <i><BusFront size={30} aria-hidden/></i>
        <h2>Schedule your first bus</h2>
        <p>Set stops, seat prices and departure times. Save a draft before assigning a bus and driver or publish a daily or weekly schedule.</p>
        <div className="bus-actions">
          <button className="primary" onClick={()=>edit()}><Plus size={17}/>New departure</button>
        </div>
      </div>}
      {!!feed.trips.length&&!trips.length&&<div className="empty">
        No departures match your filters.<button className="link" onClick={reset}>Clear filters</button>
      </div>}
      {trips.map(t=><button key={t.id} className="bus-entry" onClick={()=>inspect(t)}>
        <span><b>{t.name}</b><small>{t.city} · {t.stops.length} stops</small>
          {seriesLabel(t)&&<small className="bus-series-tag">{seriesLabel(t)}</small>}</span>
        <span><b>{stamp(t.departsAt)}</b><small>{t.stops[0].name} → {t.stops.at(-1).name}</small></span>
        <span><b>{t.driverName||'Unassigned'}</b><small>{t.plate||'No bus assigned'}</small>
          {t.driverUnavailable&&<small className="bus-attention">Driver unavailable · Bookings paused</small>}
          {t.missedWithBookings&&<small className="bus-attention">Unstarted · Review reservations</small>}
          {t.overdue&&<small className="bus-attention">Boarding overdue</small>}
          {t.autoCancelledAt&&<small>Closed automatically</small>}</span>
        <span><b>{fareLabel(t)} per seat</b><small>{money(t.collectedCents)} collected</small></span>
        <Status value={t.status}/><ChevronRight size={17}/>
      </button>)}
    </section>
    </>}
    {feed&&modal?.kind==='edit'&&<Editor {...modal} register={register} feed={feed} busy={busy} close={close} submit={submit}/>}
    {modal?.kind==='inspect'&&current&&<Manifest trip={current} now={feed.now} close={close} edit={copy=>edit(current,copy)}
      remove={()=>confirm('delete')} cancel={()=>confirm('cancel')} advance={()=>confirm('advance')} reassign={()=>confirm('reassign')}/>}
    {modal?.kind==='delete'&&<DeleteRoute initial={modal.trip} series={modal.series} trips={feed.trips} current={current}
      checking={loading} unavailable={error} busy={busy} close={()=>current?inspect(current):close()} submit={submit}/>}
    {modal?.kind==='reassign'&&<ReassignDriver initial={modal.trip} current={current} drivers={feed.drivers}
      checking={loading} unavailable={error} busy={busy} close={()=>current?inspect(current):close()} submit={submit}/>}
    {(modal?.kind==='cancel'||modal?.kind==='advance')&&<Confirm initial={modal.trip} current={current}
      advance={modal.kind==='advance'} checking={loading} unavailable={error} busy={busy} close={()=>current?inspect(current):close()} submit={submit}/>}
    {registering&&<RegisterDriver access={access} logout={logout} dedicatedBus inline={inlineRegistration}
      close={retry=>{setRegistering(false);if(inlineRegistration)window.scrollTo(0,0);if(retry)void refresh(true)}}
      registered={(_,account)=>{
        setRegistering(false)
        const {id,name}=account
        setFeed(old=>({...old,drivers:[...old.drivers.filter(d=>d.id!==id),{id,name,busOnly:true}]}))
        registering.select?.(account)
        if(inlineRegistration)window.scrollTo(0,0)
        setNotice('Bus driver registered. '+account.name+' '+busDriverRef(account.id)+' can now be assigned to departures.')
        void refresh(true)
      }}/>}
  </div>
}
