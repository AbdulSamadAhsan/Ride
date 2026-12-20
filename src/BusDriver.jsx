import { useEffect, useRef, useState } from 'react'
import { Banknote, BusFront, ChevronRight, Clock3, RefreshCw, TicketCheck } from 'lucide-react'
import {canAdvanceBusEarly} from '../shared/bus-departure.mjs'
import { asciiDigits } from '../shared/phone.mjs'
import { dispatch } from './dispatch.js'
import { money } from './Earnings.jsx'
import { Modal } from './Shared.jsx'
import { clock, dateStamp } from './time.js'
import { BusLocation, useBusLocation } from './BusLocation.jsx'
import { TicketScanner } from './BusQR.jsx'
import {currentLanguage} from './language.mjs'
import {WalkInButton,BookingDirectory,BookingCounts,PassengerCard,BoardingActions,BoardingNotice,boardingWindow,nextDeparture} from './BusBookings.jsx'
import {BusSalary} from './BusSalary.jsx'
import {BusSeatMap} from './BusSeatMap.jsx'
import {WalkInSale,CancelBooking} from './BusTicketActions.jsx'
import './bus-driver.css'

const text=(en,ur)=>currentLanguage()==='ur'?ur:en

const tripLabels={scheduled:'Scheduled',boarding:'Boarding',completed:'Completed',cancelled:'Cancelled'}
const stopTime=(trip,index)=>trip.departsAt+trip.stops[index].minutes*60000
const seats=ticket=>ticket.standingCount?ticket.name+' · '+ticket.standingCount+text(' standing',' کھڑے مسافر'):(ticket.seats.length===1 ? 'Seat ' : 'Seats ')+ticket.seats.join(', ')
const ended=trip=>trip.status==='completed'||trip.status==='cancelled'

function BusPay({pay}) {
  const month=new Intl.DateTimeFormat('en-PK',{month:'long',year:'numeric',timeZone:'Asia/Karachi'})
    .format(new Date(pay.period+'-01T00:00:00+05:00'))
  return <details className="bd-pay">
    <summary>Bus pay · {month}<strong>{money(pay.dueCents+pay.priorDueCents)} due</strong></summary>
    <dl>
      <div><dt>Monthly salary</dt><dd>{money(pay.salaryCents)}</dd></div>
      <div><dt>Bus fares collected</dt><dd>{money(pay.collectedCents)}</dd></div>
      <div><dt>Commission earned</dt><dd>{money(pay.commissionCents)}</dd></div>
      <div><dt>Paid for period</dt><dd>{money(pay.paidCents)}</dd></div>
      <div><dt>Due this month</dt><dd>{money(pay.dueCents)}</dd></div>
      {pay.priorDueCents>0 && <div><dt>Earlier months due</dt><dd>{money(pay.priorDueCents)}</dd></div>}
    </dl>
    <p>Commission on new ticket collections is {pay.commissionBps/100}%.
      {pay.nextSalaryCents!==pay.salaryCents && <> Next month’s salary is {money(pay.nextSalaryCents)}.</>}
      {' '}Roam pays you separately.</p>
  </details>
}

function AssignedBuses({buses=[]}) {
  return <section className="bd-buses" aria-label="Assigned buses">
    <h3>Assigned buses</h3>
    {buses.length>0 && <ul>
      {buses.map(({plate,capacity,standingCapacity})=><li key={plate}>
        <bdi>{plate}</bdi>
        <span>{capacity} {capacity===1?'seat':'seats'}{standingCapacity?' · '+standingCapacity+' standing':''}</span>
      </li>)}
    </ul>}
    <p>{buses.length ? 'These assignments apply to new trips.' : 'No default bus assigned.'} Use the bus listed on each departure.</p>
  </section>
}

function Schedule({trips,history,manage,now,start,busy}) {
  const items=trips.filter(trip=>ended(trip)===history)
    .sort((a,b)=>Number(b.status==='boarding')-Number(a.status==='boarding') ||
      (history ? b.departsAt-a.departsAt : a.departsAt-b.departsAt))
  const featured=!history && nextDeparture(items,now)
  if(featured && featured!==items[0])items.unshift(...items.splice(items.indexOf(featured),1))
  return <>
    {!items.length && <div className="bd-empty">
      <BusFront size={30} aria-hidden/>
      <h3>{history?'No past departures':'No departures assigned'}</h3>
      <p>{history?'Completed and cancelled bus trips will appear here.':'When an admin schedules a trip for you, you’ll find the route and passenger list here.'}</p>
    </div>}
    {items.map((trip,index)=><div className="bd-run" key={trip.id}>
      <button type="button" className="bd-departure" disabled={busy} onClick={()=>manage(trip)}>
        <span className="bd-row">
          <b>{trip.name}</b>
          <span className="bd-badge" data-state={trip.status}>{tripLabels[trip.status]}</span>
        </span>
        <span><Clock3 size={15} aria-hidden/> {dateStamp(trip.departsAt)}</span>
        <span className="bd-row">
          <span>{trip.stops[0].name} → {trip.stops.at(-1).name}</span>
          <ChevronRight size={19} aria-hidden/>
        </span>
        <span className="bd-sub">{trip.city} · {trip.plate} · {trip.tickets.length} {text(trip.tickets.length===1?'booking':'bookings','بکنگ')}
          {trip.status==='completed' && ' · '+money(trip.collectedCents)+' collected'}</span>
      </button>
      {!history && index===0 && <BoardingActions {...{trip,now,manage,start,busy}}/>}
    </div>)}
  </>
}

function Boarding({trip,verify,advance,now,busy,cancel,sell}) {
  const index=trip.stopIndex
  const final=index===trip.stops.length-2
  const ready=now>=stopTime(trip,index) || canAdvanceBusEarly(trip)
  const waiting=trip.tickets.filter(t=>t.from===index && t.status==='booked')
  const next=trip.stops[index+1]
  const leaving=trip.tickets.filter(t=>t.to===index+1 && t.status==='boarded')
  return <>
    <section className="bd-current">
      <span className="bd-sub">Current stop · {index+1} of {trip.stops.length}</span>
      <h3>{trip.stops[index].name}</h3>
      <span>{clock.format(stopTime(trip,index))} PKT · {waiting.length} {waiting.length===1?'ticket':'tickets'} waiting</span>
      <WalkInButton trip={trip} busy={busy} sell={sell}/>
      {waiting.length>0 && <TicketScanner key={index} trip={trip} busy={busy} onScan={verify}/>}
      {waiting.map(ticket=><PassengerCard key={ticket.id} ticket={ticket} trip={trip} check={()=>verify(ticket.id)} cancel={()=>cancel(ticket.id)}/>)}
    </section>
    <section className="bd-next">
      <span className="bd-sub">{final?'Final':'Next'} stop · {clock.format(stopTime(trip,index+1))} PKT</span>
      <h3>{next.name}</h3>
      {!!leaving.length && <p>Getting off here · {leaving.map(t=>seats(t)).join(' · ')}</p>}
      <button className="primary" type="button" disabled={busy || !ready} onClick={advance}>
        {final?'Arrived at final stop':'Arrived at next stop'}
      </button>
      {!ready && <p>{text('Check in all waiting passengers or wait until the scheduled pickup time.',
        'تمام منتظر مسافروں کو سوار کریں یا مقررہ وقت تک انتظار کریں۔')}</p>}
    </section>
  </>
}

function Manifest({trip,cancel,verify}) {
  return <section className="bd-manifest">
    <h3>Stops and passengers</h3>
    {trip.stops.map(({name},i)=>{
      const tickets=trip.tickets.filter(t=>t.from===i)
      const current=trip.status==='boarding' && trip.stopIndex===i
      return <details key={i} data-current={current}>
        <summary>
          <span><b>{i+1}. {name}</b>
            <span className="bd-sub">{clock.format(stopTime(trip,i))} PKT
              {current && ' · Current stop'}
              {tickets.length>0 && ' · '+tickets.length+(tickets.length===1?' ticket':' tickets')}
            </span>
            {trip.stopArrivals?.[i] && <span className="bd-sub">{text('Arrived','آمد')} · {dateStamp(trip.stopArrivals[i])}</span>}
          </span>
          <ChevronRight size={18} aria-hidden/>
        </summary>
        {!tickets.length && <p>{i===trip.stops.length-1?'Final stop':'No pickups booked.'}</p>}
        {tickets.map(t=><PassengerCard key={t.id} ticket={t} trip={trip} check={()=>verify(t.id)} cancel={()=>cancel(t.id)}/>)}
      </details>
    })}
  </section>
}

function Trip({trip,now,busy,manage,start,verify,advance,cancel,sell}) {
  const {ready}=boardingWindow(trip,now)
  return <>
    <div className="bd-summary" data-boarding={trip.status==='boarding'}>
      <div className="bd-row">
        <span>{trip.city} · {trip.plate}</span>
        <span className="bd-badge" data-state={trip.status}>{tripLabels[trip.status]}</span>
      </div>
      <h3>{trip.name}</h3>
      <span>{dateStamp(trip.departsAt)}</span>
      {trip.arrivedAt && <span>{text('Arrived at final stop','آخری اسٹاپ پر آمد')} · {dateStamp(trip.arrivedAt)}</span>}
      {trip.status!=='boarding' && <span className="bd-sub">{trip.capacity} seats · {money(trip.fareCents)} per seat{trip.segmentCents?' for the full route':''}</span>}
      <div className="bd-row"><span><Banknote size={17} aria-hidden/> {trip.reassigned?'Cash collected · all drivers':'Cash collected'}</span><b>{money(trip.collectedCents-(trip.walletCollectedCents??0))}</b></div>
      {!!trip.walletCollectedCents && <div className="bd-row"><span>Wallet payments</span><b>{money(trip.walletCollectedCents)}</b></div>}
    </div>
    {trip.status==='scheduled' && <>
      <div className="bd-instructions">
        <strong>First stop · {trip.stops[0].name}</strong>
        <BoardingNotice {...{trip,now,manage,busy}}/>
      </div>
      <button className="primary" type="button" disabled={busy || !ready} onClick={()=>start(trip)}>
        <BusFront size={18} aria-hidden/> Start boarding
      </button>
    </>}
    {trip.status==='boarding' && <Boarding trip={trip} verify={verify} busy={busy} advance={advance} cancel={cancel} sell={sell}
      now={now}/>}
    <BusSeatMap trip={trip}/>
    <Manifest trip={trip} cancel={cancel} verify={verify}/>
  </>
}

function Verify({trip,ticket,busy,submit,scannedCode}) {
  const [code,setCode]=useState(scannedCode??'')
  const [scanned,setScanned]=useState(!!scannedCode)
  const [paid,setPaid]=useState(false)
  const cashCents=ticket.totalCents-(ticket.walletPaidCents??0)
  const valid=code.length===6 && paid
  return <form className="bd-check" autoComplete="off" onSubmit={event=>{
    event.preventDefault()
    if (busy || !valid) return
    submit('boardBus',{ticketId:ticket.id,code,cashCents},
      seats(ticket)+' boarded. '+(cashCents?money(cashCents)+' received in cash.':'Paid in full by wallet.'))
  }}>
    <PassengerCard trip={trip} ticket={ticket}/>
    <div className="bd-total">
      <span>{cashCents?'Collect in cash':'No cash due'}</span>
      <strong>{money(cashCents)}</strong>
      <span>{ticket.seats.length} × {money(ticket.totalCents/ticket.seats.length)} · {money(ticket.totalCents)} total</span>
    </div>
    <TicketScanner trip={trip} ticketId={ticket.id} busy={busy} onScan={(_,value)=>{
      setCode(value)
      setScanned(true)
    }}/>
    {scanned && <span className="bd-success" role="status">QR read. Review the seats and fare before boarding.</span>}
    <label>Passenger’s 6-digit ticket code
      <input type="text" dir="ltr" inputMode="numeric" autoComplete="off" required placeholder="000000"
        value={code} disabled={busy} onChange={event=>{
          setScanned(false)
          setCode(asciiDigits(event.target.value).replace(/\D/g,'').slice(0,6))
        }}/>
    </label>
    <label className="bd-confirm">
      <input type="checkbox" required checked={paid} disabled={busy} onChange={event=>setPaid(event.target.checked)}/>
      {cashCents?'I collected '+money(cashCents)+' in cash':'I checked the passenger’s ticket'}
    </label>
    <button className="primary" type="submit" disabled={busy || !valid}>
      <TicketCheck size={19} aria-hidden/>{busy?'Checking…':'Verify and board'}
    </button>
  </form>
}

function Advance({trip,now,busy,submit,back}) {
  const index=trip.stopIndex
  const missing=trip.tickets.filter(t=>t.from===index && t.status==='booked')
  const final=index+2===trip.stops.length
  return <>
    <div className="bd-instructions">
      <strong>Arrived at {trip.stops[index+1].name}?</strong>
      {now<stopTime(trip,index+1) && <p>{final?text(
        'You’re ahead of schedule. Confirm only when the bus has reached the final stop.',
        'آپ مقررہ وقت سے پہلے پہنچ رہے ہیں۔ آخری اسٹاپ پر پہنچ کر ہی تصدیق کریں۔'):text(
        'You’re ahead of schedule. Confirm only when the bus has reached this stop.',
        'آپ مقررہ وقت سے پہلے پہنچ رہے ہیں۔ اس اسٹاپ پر پہنچ کر ہی تصدیق کریں۔')}</p>}
      <p>{final?'Confirming ends this bus trip.':'Confirming opens boarding here.'} You can’t return to the previous stop.</p>
    </div>
    {!!missing.length && <div className="bd-warning" role="alert">
      <strong>{missing.length} {missing.length===1?'ticket':'tickets'} will be marked missed at {trip.stops[index].name}.</strong>
      {missing.some(t=>t.walletPaidCents) && <span>Wallet payments for missed tickets will be refunded.</span>}
      {missing.map(t=><span key={t.id}>{seats(t)} · {t.name || 'Passenger'}</span>)}
    </div>}
    <button type="button" disabled={busy} className="primary" onClick={()=>
      submit('nextBusStop',{stopIndex:index,expectedTicketCount:trip.tickets.length},final?'Bus trip completed.':'Boarding at '+trip.stops[index+1].name+'.')}>
      {final?'Complete bus trip':'Confirm arrival'}
    </button>
    <button type="button" disabled={busy} className="secondary" onClick={back}>Go back</button>
  </>
}

function DriverSchedule({send=dispatch,auth,close,onChange,location,dedicated,initialHistory=false}) {
  const [data,setData]=useState()
  const [selected,setSelected]=useState()
  const [tab,setTab]=useState(initialHistory?'history':'schedule')
  const [search,setSearch]=useState({})
  const history=tab==='history'
  const salary=tab==='salary'
  const showSalary=dedicated||!!data?.payroll
  const [task,setTask]=useState()
  const [saving,setSaving]=useState(false)
  const [error,setError]=useState('')
  const [loadError,setLoadError]=useState('')
  const [message,setMessage]=useState('')
  const request=useRef(0)
  const writing=useRef(false)
  const panel=useRef(null)
  const trip=data?.trips.find(t=>t.id===selected)

  // Prevent a refresh from overwriting a newer cash collection or stop change.
  async function load() {
    if (writing.current || document.hidden) return
    const version=++request.current
    try {
      const result=await send({...auth,action:'driverBusTrips',walletTickets:true,...(salary&&{includePayHistory:true})})
      if (version!==request.current) return
      location.observe(result)
      setData(salary?{...result,requestedSalary:true}:result)
      setLoadError('')
    } catch (reason) {
      if (version!==request.current) return
      if (reason.status===401 || reason.status===403) {location.observe();setData(undefined)}
      setLoadError(reason.message)
    }
  }
  useEffect(()=>{
    load()
    const timer=setInterval(load,15000)
    document.addEventListener('visibilitychange',load)
    window.addEventListener('online',load)
    return ()=>{
      request.current++
      clearInterval(timer)
      document.removeEventListener('visibilitychange',load)
      window.removeEventListener('online',load)
    }
  },[auth.token,auth.key,salary])

  function start(departure) {
    if(writing.current || !boardingWindow(departure,data.now).ready)return
    manage(departure)
    submit('startBusTrip',{},text('Boarding started. Sell walk-in seats or check tickets while parked.',
      'مسافر سوار کرنا شروع ہو گیا ہے۔ گاڑی کھڑی کر کے نشستیں فروخت کریں یا ٹکٹ چیک کریں۔'),departure)
  }

  async function submit(action,fields,success,departure=trip) {
    if (writing.current || !departure) return
    writing.current=true
    const version=++request.current
    setSaving(true)
    setError('')
    setMessage('')
    try {
      const result=await send({...auth,action,id:departure.id,revision:departure.revision,walletTickets:true,...fields})
      if (request.current!==version) return
      location.observe(result)
      setData(result)
      setTask(undefined)
      setLoadError('')
      setMessage(success)
      if (action==='startBusTrip' || (action==='nextBusStop' && departure.stopIndex+2===departure.stops.length)) onChange()
    } catch (reason) {
      if (request.current!==version) return
      if (reason.status===401 || reason.status===403) {location.observe();setData(undefined)}
      setError(reason.message)
    } finally {
      writing.current=false
      if (version===request.current) setSaving(false)
    }
  }

  function manage(departure,next) {
    if(writing.current)return
    setSelected(departure.id)
    changeTask(next,departure)
  }
  function changeTask(next,departure=trip) {
    if (writing.current) return
    setTask(next && {...next,index:departure.stopIndex,revision:departure.revision})
    setError('')
    setMessage('')
  }
  function back() {
    if (writing.current) return
    if (!task || !trip) {
      if (trip && tab!=='bookings') setTab(ended(trip)?'history':'schedule')
      setSelected(undefined)
    }
    changeTask()
  }
  const selling=task?.kind==='sale'
  const cancelling=task?.kind==='cancel'
  const title=selling&&task.standing?text('Standing passengers','کھڑے مسافر'):selling?text('Sell walk-in seats','موقع پر نشستیں فروخت کریں'):cancelling?text('Cancel booking','بکنگ منسوخ کریں'):
    task?.ticketId?'Check ticket':task?'Confirm stop':selected?'Bus trip':'Bus departures'
  const ticket=task?.ticketId && trip?.tickets.find(t=>t.id===task.ticketId)
  // A refresh can revoke the assignment or move the bus while a ticket
  // action is open. Never apply an old passenger choice at a later stop.
  const changed=task && (!trip || trip.stopIndex!==task.index || trip.revision!==task.revision ||
    (task.kind==='advance' && task.ticketCount!==trip.tickets.length) ||
    (cancelling ? ended(trip) : trip.status!=='boarding') ||
    (task.ticketId && (ticket?.status!=='booked' || (!cancelling && ticket.from!==task.index))))
  useEffect(()=>{
    panel.current.closest('dialog')?.scrollTo(0,0)
  },[selected,task,error,message])

  const listProps={trips:data?.trips,now:data?.now,manage,start,busy:saving}
  const content=<div className="bd-panel" ref={panel}>
      <div className="bd-toolbar">
        <span>{task ? trip?.name ?? 'Bus trip' : 'Pakistan time · PKT'}</span>
        <button type="button" className="circle" aria-label={salary?text('Refresh salary','تنخواہ تازہ کریں'):'Refresh bus departures'} disabled={saving} onClick={load}>
          <RefreshCw size={17} aria-hidden/>
        </button>
      </div>
      <BusLocation location={location} trip={!task && trip} now={data?.now}/>
      {loadError && <p role="alert" className="bd-warning">{loadError} {salary?'Refresh to check your salary.':'Refresh to check the latest schedule.'}</p>}
      {error && <p role="alert" className="bd-warning">{error}</p>}
      {message && <p role="status" className="bd-success">{message}</p>}
      {data && !selected && <>
        {!salary&&<BookingCounts trips={data.trips}/>}
        <div className="bd-switch" role="group" aria-label="Bus departures">
          {[['schedule','Schedule','شیڈول'],['bookings','Bookings','بکنگ'],['history','History','سابقہ'],
            ...(showSalary?[['salary','Salary','تنخواہ']]:[])].map(([page,en,ur])=>
            <button key={page} type="button" aria-pressed={tab===page} onClick={()=>setTab(page)}>{text(en,ur)}</button>)}
        </div>
      </>}
      {!data ? !loadError && !error && <p role="status">Loading departures…</p>
        : !selected && salary ? <BusSalary pay={data.payroll} requested={data.requestedSalary} error={loadError}/>
        : !selected ? tab==='bookings'
          ? <BookingDirectory {...listProps} search={search} setSearch={setSearch}/>
          : <Schedule {...listProps} history={history}/>
        : !trip || changed ? <>
          <p role="status">This departure or ticket changed. Check the passenger list before collecting cash.</p>
          <button type="button" className="secondary" onClick={back}>Go back</button>
        </>
        : selling ? <WalkInSale standing={task.standing} key={trip.id+':'+trip.stopIndex} trip={trip} busy={saving} submit={submit} back={back}/>
        : cancelling ? <CancelBooking key={ticket.id} trip={trip} ticket={ticket} busy={saving} submit={submit} back={back}/>
        : task?.ticketId ? <Verify key={ticket.id} scannedCode={task.scannedCode} trip={trip} ticket={ticket} busy={saving} submit={submit}/>
        : task ? <Advance trip={trip} now={data.now} busy={saving} submit={submit} back={back}/>
        : <Trip trip={trip} now={data.now} busy={saving} manage={manage} start={start}
          cancel={ticketId=>changeTask({kind:'cancel',ticketId})} sell={standing=>changeTask({kind:'sale',standing})}
          verify={(ticketId,scannedCode)=>changeTask({kind:'verify',ticketId,scannedCode})} advance={()=>changeTask({kind:'advance',ticketCount:trip.tickets.length})}/>}
      {dedicated && data && !selected && !salary && tab!=='bookings' && <AssignedBuses buses={data.buses}/>}
      {data?.payroll && !selected && !salary && tab!=='bookings' && <BusPay pay={data.payroll}/>}
    </div>
  if (dedicated && !selected) return <section className="bd-desk">
    <h2><BusFront size={22} aria-hidden/>{text('Bus bookings','بس کی بکنگ')}</h2>
    {content}
  </section>
  return <Modal title={title} close={()=>{
    if (writing.current) return
    if (!dedicated) return close()
    changeTask()
    if (trip && tab!=='bookings') setTab(ended(trip)?'history':'schedule')
    setSelected(undefined)
  }} back={selected?back:undefined}>{content}</Modal>
}

export function BusDriver({auth,send=dispatch,onChange,active,dedicated,initialHistory}) {
  const [open,setOpen]=useState(false)
  const location=useBusLocation(auth,send)
  if (dedicated) return <DriverSchedule send={send} auth={auth} location={location} onChange={onChange}
    dedicated initialHistory={initialHistory}/>
  return <>
    <button className="bd-launch" type="button" aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      <BusFront size={19} aria-hidden/>Bus departures
      {active && <span>On route</span>}
      <ChevronRight size={18} aria-hidden/>
    </button>
    <a href="#bus-driver" className="bd-panel-link">{text('Manage bus bookings','بس کی بکنگ سنبھالیں')}<ChevronRight size={16} aria-hidden/></a>
    {!open && <BusLocation location={location}/>}
    {open && <DriverSchedule send={send} key={auth.token} auth={auth} location={location} onChange={onChange} close={()=>setOpen(false)}/>}
  </>
}
