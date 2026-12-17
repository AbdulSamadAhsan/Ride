import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown, ArrowRight, ArrowUp, BusFront, ChevronRight, CircleAlert, Copy, Pencil,
  Plus, RefreshCw, Search, SquareCheck, Trash2, UserRoundPlus,
} from 'lucide-react'
import { pickupFields, pickupTimestamp } from '../../shared/pakistan-time.mjs'
import { AccessError, busTrips } from './client.js'
import { Dialog } from './Dialog.jsx'
import { BusStopLocation, stopCoordinates } from './BusStopLocation.jsx'
import { RegisterDriver } from './RegisterDriver.jsx'
import { busDriverGroups, busDriverRef, day, matches, money, ref, stamp, time } from './model.js'
import './bus-routes.css'

const statuses={boarding:'Boarding',scheduled:'Scheduled',draft:'Draft',completed:'Completed',cancelled:'Cancelled'}
const ticketStatus={booked:'Booked',boarded:'Boarded',missed:'Missed',completed:'Completed',cancelled:'Cancelled'}
const colors={boarding:'confirmed',scheduled:'accepted',booked:'accepted',boarded:'confirmed',missed:'pending'}
const active=t=>t.status==='scheduled'||t.status==='boarding'
const editable=t=>t.status==='draft'||(t.status==='scheduled'&&!t.tickets.length)
const cancellable=t=>(active(t)||t.status==='draft')&&!t.collectedCents
const stopTime=(t,stop)=>t.departsAt+stop.minutes*60_000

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
  return {
    id:!copy&&trip ? trip.id : crypto.randomUUID().replaceAll('-','').slice(0,24),
    revision:!copy&&trip ? trip.revision : 0,
    name:trip?.name??'',city:trip?.city??'',...vehicle,fare:trip ? trip.fareCents/100 : '',
    date:dateTime.slice(0,10),time:dateTime.slice(11),
    stops:(trip?.stops??[{name:'',minutes:0},{name:'',minutes:15}]).map(s=>({...s,uid:crypto.randomUUID()})),
  }
}

function Editor({trip,copy,driverId,busId,feed,submit,busy,close,register}) {
  const [form,setForm]=useState(()=>initialTrip(feed,trip,copy,driverId,busId))
  const [error,setError]=useState('')
  const published=trip?.status==='scheduled'&&!copy
  const {stops}=form
  const when=pickupTimestamp(form.date,form.time)
  const update=change=>{setError('');setForm({...form,...change})}
  const field=key=>({value:form[key],onChange:e=>update({[key]:e.target.value})})
  const editStop=(i,change)=>update({stops:stops.map((s,k)=>k===i ? {...s,...change} : s)})
  const swap=(a,b)=>update({stops:stops.map((s,i)=>i===a||i===b ? {...stops[i===a?b:a],minutes:s.minutes} : s)})
  const assigned=feed.drivers.some(d=>d.id===form.driverId)
  const {busDrivers,rideDrivers}=busDriverGroups(feed.drivers)
  const selected=feed.buses.find(b=>b.id===form.busId)
  const changed=form.busId && (!selected || selected.revision!==form.busRevision)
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
    if(!Number.isSafeInteger(when))return setError('Choose a departure date and time in Pakistan.')
    if(!draft) {
      if(when<=feed.now || when>feed.now+180*day)return setError('Choose a future departure within 180 days.')
      if(!assigned || form.plate.trim().length<2)return setError('Assign a driver and enter the bus number plate before publishing.')
    }
    if(route.some(s=>s.name.length<2)||new Set(route.map(s=>s.name.toLowerCase())).size!==route.length)
      return setError('Use a different name for each stop, with at least two characters.')
    if(route.some((s,i)=>i>0&&s.minutes<=route[i-1].minutes))
      return setError('Each stop must be later than the previous stop. Enter minutes from the first stop.')
    try {
      await submit({action:'saveBusTrip',trip:{
        id:form.id,revision:form.revision,status:draft?'draft':'scheduled',name:form.name.trim(),city:form.city.trim(),
        ...(form.busId && {busId:form.busId,busRevision:form.busRevision}),
        plate:form.plate.trim(),driverId:assigned?form.driverId:'',capacity:Number(form.capacity),
        fareCents:Math.round(Number(form.fare)*100),departsAt:when,stops:route,
      }},draft?'Draft saved. Only admins can see this departure.':published?'Departure updated.':'Departure published. Riders can now book seats.')
    } catch(e){setError(e.message)}
  }
  return <Dialog title={copy?'Duplicate departure':trip?'Edit departure':'New departure'} close={close} busy={busy}>
    <form className="bus-editor" onSubmit={save}>
      <fieldset disabled={busy}>
        <div className="bus-fields">
          <label>Route name<input {...field('name')} required minLength={2} maxLength={60} placeholder="e.g. University Express"/></label>
          <label>City<input {...field('city')} required minLength={2} maxLength={40} placeholder="e.g. Karachi"/></label>
          <label>Departure date<input type="date" {...field('date')} required/></label>
          <label>Departure time (PKT)<input type="time" {...field('time')} required/></label>
          <label className="bus-choice">Registered bus<select value={form.busId}
            onChange={e=>chooseBus(feed.buses.find(b=>b.id===e.target.value))}>
            <option value="">Enter plate and seats manually</option>
            {form.busId&&!selected&&<option value={form.busId} disabled>Bus unavailable</option>}
            {feed.buses.map(bus=><option key={bus.id} value={bus.id}>
              {bus.plate} · {bus.capacity} {bus.capacity===1?'seat':'seats'}{bus.driverUnavailable?' · Driver unavailable':bus.driverName?' · '+bus.driverName:''}
            </option>)}
          </select></label>
          {changed&&<div className="bus-choice bus-note" role="alert">
            The registered bus changed. {selected?<button type="button" className="link" onClick={()=>chooseBus(selected)}>Use updated bus details</button>:'Select another bus.'}
          </div>}
          <label>Seats<input type="number" inputMode="numeric" readOnly={!!form.busId} {...field('capacity')} required min={1} max={80} placeholder="1–80"/></label>
          <label>Fare per seat (Rs)<input type="number" inputMode="decimal" {...field('fare')} required min={1} max={100000} step=".01" placeholder="Cash at boarding"/></label>
          <label>Assigned driver<select {...field('driverId')}>
            <option value="">Choose a driver</option>
            {!!form.driverId&&!assigned&&<option disabled value={form.driverId}>Driver unavailable</option>}
            {busDrivers.length>0&&<optgroup label="Bus drivers">
              {busDrivers.map(d=><option key={d.id} value={d.id}>{d.name} · Bus driver {busDriverRef(d.id)}</option>)}
            </optgroup>}
            {rideDrivers.length>0&&<optgroup label="Ride drivers">
              {rideDrivers.map(d=><option key={d.id} value={d.id}>{d.name} · {d.plate}</option>)}
            </optgroup>}
          </select></label>
          <label>Bus number plate<input readOnly={!!form.busId} {...field('plate')} minLength={2} maxLength={20} placeholder="e.g. ABC-123"/></label>
        </div>
        {selected&&!changed&&<p className="bus-note">
          {selected.driverUnavailable?'The default driver is unavailable. Choose an active driver.':
            selected.driverId?'Changing the driver here applies to this departure only.':'Choose a driver for this departure.'}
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
        {!published&&<p className="bus-note">Drafts are private. Publishing opens bookings and assigns this departure to the selected driver.</p>}
        {error&&<p role="alert" className="form-error">{error}</p>}
        <div className="bus-actions">
          {!published&&<button type="submit" className="secondary" value="draft">Save draft</button>}
          <button type="submit" className="primary" value="publish">{busy?'Saving…':published?'Save changes':'Publish departure'}</button>
        </div>
      </fieldset>
    </form>
  </Dialog>
}

function Manifest({trip,now,edit,cancel,advance,close}) {
  const {name,city,status,stops,departsAt,driverName,plate,capacity,fareCents,tickets,collectedCents,stopIndex}=trip
  const ready=status==='boarding' && now>=stopTime(trip,stops[stopIndex])
  const activeTickets=tickets.filter(t=>t.status!=='cancelled'&&t.status!=='missed')
  return <Dialog title="Departure details" close={close}>
    <div className="bus-detail">
      <div className="bus-between"><h2>{name}</h2><Status value={status}/></div>
      <p>{city} · {stamp(departsAt)}</p>
      <dl className="facts">
        <div><dt>Driver</dt><dd>{driverName||'Unassigned'}</dd></div>
        <div><dt>Bus plate</dt><dd>{plate||'Unassigned'}</dd></div>
        <div><dt>Bus capacity</dt><dd>{capacity} seats</dd></div>
        <div><dt>Fare per seat</dt><dd>{money(fareCents)}</dd></div>
        <div><dt>Cash collected</dt><dd>{money(collectedCents)}</dd></div>
      </dl>
      <h3>Route and times</h3>
      <ol className="bus-stops">
        {stops.map((s,i)=>{
          const current=i===stopIndex&&status==='boarding'
          const occupied=activeTickets.filter(t=>t.from<=i&&t.to>i).reduce((sum,t)=>sum+t.seats.length,0)
          return <li key={i} aria-current={current?'step':undefined}>
            <div><strong>{s.name}</strong>{current&&<span className="status s-confirmed">Boarding</span>}</div>
            {stopCoordinates(s)&&<a className="bus-map-link" href={'https://www.openstreetmap.org/?mlat='+s.lat+'&mlon='+s.lon+'#map=17/'+s.lat+'/'+s.lon} target="_blank" rel="noopener noreferrer">View on map</a>}
            <small>{stamp(stopTime(trip,s))}{i<stops.length-1&&' · '+occupied+' / '+capacity+' seats on next leg'}</small>
          </li>
        })}
      </ol>
      <h3>Passenger list · {tickets.length} {tickets.length===1?'ticket':'tickets'}</h3>
      {!tickets.length&&<p>No bookings for this departure.</p>}
      {tickets.map(t=><section key={t.id} className="bus-ticket">
        <div className="bus-between"><strong>{t.name||'Rider'} · {ref(t.id)}</strong><Status value={t.status}/></div>
        <p>{stops[t.from].name} <ArrowRight size={14} aria-label="to"/> {stops[t.to].name}</p>
        <p>{t.seats.length===1?'Seat':'Seats'} {t.seats.join(', ')} · {money(t.totalCents)} {t.paidAt?'collected':''}</p>
      </section>)}
      <div className="bus-actions">
        <button className="secondary" onClick={()=>edit(true)}><Copy size={16}/>Duplicate</button>
        {editable(trip)&&<button className="primary" onClick={()=>edit(false)}><Pencil size={16}/>Edit departure</button>}
      </div>
      {cancellable(trip)&&<button className="bus-danger" onClick={cancel}>Cancel departure</button>}
      {status==='boarding'&&<details className="bus-recovery">
        <summary>Driver unavailable?</summary>
        <p>Only advance the route here if the driver cannot update it. Check that all passengers at the current stop have boarded.</p>
        <button className="secondary" disabled={!ready} onClick={advance}>Advance stop</button>
        {!ready&&<p>Available from {stamp(stopTime(trip,stops[stopIndex]))}.</p>}
      </details>}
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
  async function confirm() {
    if(changed||busy||checking||unavailable)return
    const expectedTicketCount=initial.tickets.length
    try {
      if(advance)await submit({action:'advanceBusTrip',id,stopIndex,expectedTicketCount},last?'Bus trip completed.':'Bus advanced to '+stops[stopIndex+1].name+'.')
      else await submit({action:'cancelBusTrip',id,revision,expectedTicketCount},'Departure cancelled.')
    } catch(e){setError(e.message)}
  }
  return <Dialog title={advance?(last?'Complete bus trip?':'Advance to next stop?'):'Cancel departure?'} close={close} busy={busy}>
    <div className="bus-confirm">
      <strong>{initial.name} · {stamp(initial.departsAt)}</strong>
      {advance?<p>Leave {stops[stopIndex].name} and {last?'finish the trip at ':'open boarding at '}{stops[stopIndex+1].name}.
        {' '}Any unboarded tickets at this stop will be marked missed. {waiting.length} currently waiting.</p>:
        <p>This cancels the departure and all remaining reservations. Riders will no longer be able to book it.</p>}
      <p>This action cannot be undone.</p>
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
    setModal({kind,trip:current})
    void refresh()
  }
  const inspect=trip=>setModal({kind:'inspect',trip})
  const edit=(trip,copy=false)=>setModal({kind:'edit',trip,copy})
  const trips=(feed?.trips??[]).filter(t=>(filter==='all'||t.status===filter)&&
    matches(query,t.name,t.city,t.plate,t.driverName,...t.stops.map(s=>s.name)))
    .sort((a,b)=>Object.keys(statuses).indexOf(a.status)-Object.keys(statuses).indexOf(b.status)||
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
          {Object.entries(statuses).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select>
        <button className="primary" onClick={()=>edit()}><Plus size={17}/>New departure</button>
      </div>:<div className="bus-setup">
        <i><BusFront size={30} aria-hidden/></i>
        <h2>Schedule your first bus</h2>
        <p>Set the stops, departure time and cash fare per seat. You can save a draft before assigning a bus and driver.</p>
        <div className="bus-actions">
          <button className="primary" onClick={()=>edit()}><Plus size={17}/>New departure</button>
        </div>
      </div>}
      {!!feed.trips.length&&!trips.length&&<div className="empty">
        No departures match your filters.<button className="link" onClick={reset}>Clear filters</button>
      </div>}
      {trips.map(t=><button key={t.id} className="bus-entry" onClick={()=>inspect(t)}>
        <span><b>{t.name}</b><small>{t.city} · {t.stops.length} stops</small></span>
        <span><b>{stamp(t.departsAt)}</b><small>{t.stops[0].name} → {t.stops.at(-1).name}</small></span>
        <span><b>{t.driverName||'Unassigned'}</b><small>{t.plate||'No bus assigned'}</small></span>
        <span><b>{money(t.fareCents)} per seat</b><small>{money(t.collectedCents)} collected</small></span>
        <Status value={t.status}/><ChevronRight size={17}/>
      </button>)}
    </section>
    </>}
    {feed&&modal?.kind==='edit'&&<Editor {...modal} register={register} feed={feed} busy={busy} close={close} submit={submit}/>}
    {modal?.kind==='inspect'&&current&&<Manifest trip={current} now={feed.now} close={close} edit={copy=>edit(current,copy)}
      cancel={()=>confirm('cancel')} advance={()=>confirm('advance')}/>}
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
