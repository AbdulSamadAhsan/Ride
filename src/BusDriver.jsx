import { useEffect, useRef, useState } from 'react'
import { Banknote, BusFront, Check, ChevronRight, Clock3, RefreshCw, TicketCheck } from 'lucide-react'
import { asciiDigits } from '../shared/phone.mjs'
import { dispatch } from './dispatch.js'
import { money } from './Earnings.jsx'
import { Modal } from './Shared.jsx'
import { clock, dateStamp } from './time.js'
import { BusLocation, useBusLocation } from './BusLocation.jsx'
import { TicketScanner } from './BusQR.jsx'
import './bus-driver.css'

const tripLabels={scheduled:'Scheduled',boarding:'Boarding',completed:'Completed',cancelled:'Cancelled'}
const ticketLabels={booked:'Expected',boarded:'On board',completed:'Completed',cancelled:'Cancelled',missed:'Missed'}
const stopTime=(trip,index)=>trip.departsAt+trip.stops[index].minutes*60000
const seats=ticket=>(ticket.seats.length===1 ? 'Seat ' : 'Seats ')+ticket.seats.join(', ')
const reference=ticket=>'#'+ticket.id.slice(0,8).toUpperCase()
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
      {buses.map(({plate,capacity})=><li key={plate}>
        <bdi>{plate}</bdi>
        <span>{capacity} {capacity===1?'seat':'seats'}</span>
      </li>)}
    </ul>}
    <p>{buses.length ? 'These assignments apply to new trips.' : 'No default bus assigned.'} Use the bus listed on each departure.</p>
  </section>
}

function Schedule({trips,history,setHistory,select}) {
  const items=trips.filter(trip=>ended(trip)===history)
    .sort((a,b)=>Number(b.status==='boarding')-Number(a.status==='boarding') ||
      (history ? b.departsAt-a.departsAt : a.departsAt-b.departsAt))
  return <>
    <div className="bd-switch" role="group" aria-label="Bus departures">
      {[false,true].map(past=><button type="button" key={String(past)}
        aria-pressed={past===history} onClick={()=>setHistory(past)}>{past?'History':'Schedule'}</button>)}
    </div>
    {!items.length && <div className="bd-empty">
      <BusFront size={30} aria-hidden/>
      <h3>{history?'No past departures':'No departures assigned'}</h3>
      <p>{history?'Completed and cancelled bus trips will appear here.':'When an admin schedules a trip for you, you’ll find the route and passenger list here.'}</p>
    </div>}
    {items.map(trip=><button type="button" className="bd-departure" key={trip.id} onClick={()=>select(trip.id)}>
      <span className="bd-row">
        <b>{trip.name}</b>
        <span className="bd-badge" data-state={trip.status}>{tripLabels[trip.status]}</span>
      </span>
      <span><Clock3 size={15} aria-hidden/> {dateStamp(trip.departsAt)}</span>
      <span className="bd-row">
        <span>{trip.stops[0].name} → {trip.stops.at(-1).name}</span>
        <ChevronRight size={19} aria-hidden/>
      </span>
      <span className="bd-sub">{trip.city} · {trip.plate}
        {trip.status==='completed' && ' · '+money(trip.collectedCents)+' collected'}</span>
    </button>)}
  </>
}

function Passenger({ticket,trip,verify}) {
  return <div className="bd-passenger">
    <div className="bd-row">
      <strong>{ticket.name || 'Passenger'}</strong>
      <span className="bd-badge" data-state={ticket.status}>{ticketLabels[ticket.status]}</span>
    </div>
    <span>{seats(ticket)} · {reference(ticket)}</span>
    <span className="bd-sub">To {trip.stops[ticket.to].name}</span>
    {!!ticket.walletPaidCents && <span className="bd-sub">{ticket.walletRefundedAt?'Wallet refunded':'Paid by wallet'} · {money(ticket.walletPaidCents)}</span>}
    {ticket.paidAt && <span className="bd-paid"><Check size={16} aria-hidden/> {money(ticket.totalCents)} total received</span>}
    {verify && ticket.status==='booked' && <button type="button" className="secondary" onClick={()=>verify(ticket.id)}>
      <TicketCheck size={18} aria-hidden/> Check ticket
    </button>}
  </div>
}

function Boarding({trip,verify,advance,ready,busy}) {
  const index=trip.stopIndex
  const waiting=trip.tickets.filter(t=>t.from===index && t.status==='booked')
  const next=trip.stops[index+1]
  const leaving=trip.tickets.filter(t=>t.to===index+1 && t.status==='boarded')
  return <>
    <section className="bd-current">
      <span className="bd-sub">Current stop · {index+1} of {trip.stops.length}</span>
      <h3>{trip.stops[index].name}</h3>
      <span>{clock.format(stopTime(trip,index))} PKT · {waiting.length} {waiting.length===1?'ticket':'tickets'} waiting</span>
      {waiting.length>0 && <TicketScanner key={index} trip={trip} busy={busy} onScan={verify}/>}
      {waiting.map(ticket=><Passenger key={ticket.id} ticket={ticket} trip={trip} verify={verify}/>)}
    </section>
    <section className="bd-next">
      <span className="bd-sub">{index+2===trip.stops.length?'Final':'Next'} stop · {clock.format(stopTime(trip,index+1))} PKT</span>
      <h3>{next.name}</h3>
      {!!leaving.length && <p>Getting off here · {leaving.map(t=>seats(t)).join(' · ')}</p>}
      <button className="primary" type="button" disabled={busy || !ready} onClick={advance}>
        {index+2===trip.stops.length?'Arrived at final stop':'Arrived at next stop'}
      </button>
      {!ready && <p>Available after the current stop’s scheduled time.</p>}
    </section>
  </>
}

function Manifest({trip}) {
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
          </span>
          <ChevronRight size={18} aria-hidden/>
        </summary>
        {!tickets.length && <p>{i===trip.stops.length-1?'Final stop':'No pickups booked.'}</p>}
        {tickets.map(t=><Passenger key={t.id} ticket={t} trip={trip}/>)}
      </details>
    })}
  </section>
}

function Trip({trip,now,busy,submit,verify,advance}) {
  const opening=trip.departsAt-30*60000
  const late=now>trip.departsAt+120*60000
  return <>
    <div className="bd-summary" data-boarding={trip.status==='boarding'}>
      <div className="bd-row">
        <span>{trip.city} · {trip.plate}</span>
        <span className="bd-badge" data-state={trip.status}>{tripLabels[trip.status]}</span>
      </div>
      <h3>{trip.name}</h3>
      <span>{dateStamp(trip.departsAt)}</span>
      {trip.status!=='boarding' && <span className="bd-sub">{trip.capacity} seats · {money(trip.fareCents)} per seat{trip.segmentCents?' for the full route':''}</span>}
      <div className="bd-row"><span><Banknote size={17} aria-hidden/> {trip.reassigned?'Cash collected · all drivers':'Cash collected'}</span><b>{money(trip.collectedCents-(trip.walletCollectedCents??0))}</b></div>
      {!!trip.walletCollectedCents && <div className="bd-row"><span>Wallet payments</span><b>{money(trip.walletCollectedCents)}</b></div>}
    </div>
    {trip.status==='scheduled' && <>
      <div className="bd-instructions">
        <strong>First stop · {trip.stops[0].name}</strong>
        <p>{late?'The boarding window has closed. Contact your fleet admin.':
          now<opening?'Boarding opens on '+dateStamp(opening)+'.':
          trip.earlierDeparturePending?'An earlier departure needs this bus or driver. Complete it first or contact your fleet admin.':
          'Start boarding at the first stop. Regular ride requests pause during this bus trip.'}</p>
      </div>
      <button className="primary" type="button" disabled={busy || now<opening || late || trip.earlierDeparturePending}
        onClick={()=>submit('startBusTrip',{revision:trip.revision},'Boarding started. Check tickets while parked.')}>
        <BusFront size={18} aria-hidden/> Start boarding
      </button>
    </>}
    {trip.status==='boarding' && <Boarding trip={trip} verify={verify} busy={busy} advance={advance}
      ready={now>=stopTime(trip,trip.stopIndex)}/>}
    <Manifest trip={trip}/>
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
    <Passenger trip={trip} ticket={ticket}/>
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

function Advance({trip,busy,submit,back}) {
  const index=trip.stopIndex
  const missing=trip.tickets.filter(t=>t.from===index && t.status==='booked')
  const final=index+2===trip.stops.length
  return <>
    <div className="bd-instructions">
      <strong>Arrived at {trip.stops[index+1].name}?</strong>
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

function DriverSchedule({auth,close,onChange,location,dedicated,initialHistory=false}) {
  const [data,setData]=useState()
  const [selected,setSelected]=useState()
  const [history,setHistory]=useState(initialHistory)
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
      const result=await dispatch({...auth,action:'driverBusTrips',walletTickets:true})
      if (version!==request.current) return
      location.observe(result)
      setData(result)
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
  },[auth.token,auth.key])

  async function submit(action,fields,success) {
    if (writing.current || !trip) return
    writing.current=true
    const version=++request.current
    setSaving(true)
    setError('')
    setMessage('')
    try {
      const result=await dispatch({...auth,action,id:trip.id,revision:trip.revision,walletTickets:true,...fields})
      if (request.current!==version) return
      location.observe(result)
      setData(result)
      setTask(undefined)
      setLoadError('')
      setMessage(success)
      if (action==='startBusTrip' || (action==='nextBusStop' && trip.stopIndex+2===trip.stops.length)) onChange()
    } catch (reason) {
      if (request.current!==version) return
      if (reason.status===401 || reason.status===403) {location.observe();setData(undefined)}
      setError(reason.message)
    } finally {
      writing.current=false
      if (version===request.current) setSaving(false)
    }
  }

  function changeTask(next) {
    if (writing.current) return
    setTask(next && {...next,index:trip.stopIndex,revision:trip.revision})
    setError('')
    setMessage('')
  }
  function back() {
    if (writing.current) return
    if (!task || !trip) {
      if (trip) setHistory(ended(trip))
      setSelected(undefined)
    }
    changeTask()
  }
  const title=task?.ticketId?'Check ticket':task?'Confirm stop':selected?'Bus trip':'Bus departures'
  const ticket=task?.ticketId && trip?.tickets.find(t=>t.id===task.ticketId)
  const changed=task && (trip?.status!=='boarding' || trip.stopIndex!==task.index || trip.revision!==task.revision ||
    (task.ticketId && (ticket?.status!=='booked' || ticket.from!==task.index)))
  useEffect(()=>{
    panel.current.closest('dialog')?.scrollTo(0,0)
  },[selected,task,error,message])

  const content=<div className="bd-panel" ref={panel}>
      <div className="bd-toolbar">
        <span>{task ? trip?.name ?? 'Bus trip' : 'Pakistan time · PKT'}</span>
        <button type="button" className="circle" aria-label="Refresh bus departures" disabled={saving} onClick={load}>
          <RefreshCw size={17} aria-hidden/>
        </button>
      </div>
      <BusLocation location={location} trip={!task && trip} now={data?.now}/>
      {loadError && <p role="alert" className="bd-warning">{loadError} Refresh to check the latest schedule.</p>}
      {error && <p role="alert" className="bd-warning">{error}</p>}
      {message && <p role="status" className="bd-success">{message}</p>}
      {data?.payroll && !selected && <BusPay pay={data.payroll}/>}
      {dedicated && data && !selected && <AssignedBuses buses={data.buses}/>}
      {!data ? !loadError && !error && <p role="status">Loading departures…</p>
        : !selected ? <Schedule trips={data.trips} select={setSelected} history={history} setHistory={setHistory}/>
        : !trip || changed ? <>
          <p role="status">This departure or ticket changed. Check the passenger list before collecting cash.</p>
          <button type="button" className="secondary" onClick={back}>Go back</button>
        </>
        : task?.ticketId ? <Verify key={ticket.id} scannedCode={task.scannedCode} trip={trip} ticket={ticket} busy={saving} submit={submit}/>
        : task ? <Advance trip={trip} busy={saving} submit={submit} back={back}/>
        : <Trip trip={trip} now={data.now} busy={saving} submit={submit}
          verify={(ticketId,scannedCode)=>changeTask({ticketId,scannedCode})} advance={()=>changeTask({})}/>}
    </div>
  if (dedicated && !selected) return <section className="bd-desk">
    <h2><BusFront size={22} aria-hidden/>Bus departures</h2>
    {content}
  </section>
  return <Modal title={title} close={()=>{
    if (writing.current) return
    if (!dedicated) return close()
    changeTask()
    if (trip) setHistory(ended(trip))
    setSelected(undefined)
  }} back={selected?back:undefined}>{content}</Modal>
}

export function BusDriver({auth,onChange,active,dedicated,initialHistory}) {
  const [open,setOpen]=useState(false)
  const location=useBusLocation(auth)
  if (dedicated) return <DriverSchedule auth={auth} location={location} onChange={onChange}
    dedicated initialHistory={initialHistory}/>
  return <>
    <button className="bd-launch" type="button" aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      <BusFront size={19} aria-hidden/>Bus departures
      {active && <span>On route</span>}
      <ChevronRight size={18} aria-hidden/>
    </button>
    {!open && <BusLocation location={location}/>}
    {open && <DriverSchedule key={auth.token} auth={auth} location={location} onChange={onChange} close={()=>setOpen(false)}/>}
  </>
}
