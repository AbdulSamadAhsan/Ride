import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {
  ArrowLeft, ArrowRight, Banknote, BusFront, CalendarDays, Check,
  ChevronRight, Clock3, RefreshCw, Search, Ticket, Wallet,
} from 'lucide-react'
import {fareRange,seatFare} from '../shared/bus-fares.mjs'
import {busStopTime as timeAt,pickupStatus} from '../shared/bus-departure.mjs'
import {dayOf,upcomingBuses} from './bus-departures.mjs'
import {dispatch,newToken} from './dispatch.js'
import {money} from './Earnings.jsx'
import {TicketQR} from './BusQR.jsx'
import {BusTracking} from './BusTracking.jsx'
import {clock, dateStamp, pakistanFormat} from './time.js'
import './wallet.css'
import './bus-booking.css'

const dayLabel=pakistanFormat({weekday:'short',day:'numeric',month:'short'})
const price=cents=>money(cents).replace(/\.00$/,'')
const seatText=seats=>(seats.length===1?'Seat ':'Seats ')+seats.join(', ')
const statusLabels={booked:'Booked',boarded:'On board',completed:'Completed',missed:'Missed',cancelled:'Cancelled'}
const active=t=>t.status==='booked'||t.status==='boarded'
const walletChanged=()=>window.dispatchEvent(new Event('roam-bus-wallet'))

// Declared times and booking cutoffs use the same server clock across devices.
// Ignore in-flight polls after a ticket mutation, navigation or account change.
function useBusFeed(action,token,interval,initialTicket) {
  const [data,setData]=useState(()=>initialTicket ? {tickets:[initialTicket]} : null)
  const [offset,setOffset]=useState(0)
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(false)
  const version=useRef(0)
  const pending=useRef(false)
  const refresh=useCallback(async()=>{
    if(pending.current||document.hidden)return
    const current=++version.current
    pending.current=true
    setLoading(true)
    try {
      const result=await dispatch({action,token})
      if(current!==version.current)return
      setOffset(result.now-Date.now())
      setData(result)
      setError('')
    } catch(err) {
      if(current===version.current) {
        if(err.status===401||err.status===403)setData(null)
        setError(err.message)
      }
    } finally {
      if(current===version.current) {
        setLoading(false)
        pending.current=false
      }
    }
  },[action,token])

  useEffect(()=>{
    void refresh()
    const timer=setInterval(refresh,interval)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('online',refresh)
    return ()=>{
      version.current++
      pending.current=false
      clearInterval(timer)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('online',refresh)
    }
  },[refresh,interval])

  function replace(ticket) {
    version.current++
    pending.current=false
    setLoading(false)
    setData(prev=>prev&&({...prev,tickets:prev.tickets.map(t=>t.id===ticket.id?ticket:t)}))
    void refresh()
  }
  return {data,offset,now:Date.now()+offset,refresh,replace,error,loading}
}

// Keep scrolling local to the modal when moving between long seat lists and tickets.
function useTop(step) {
  const ref=useRef(null)
  useLayoutEffect(()=>{
    const dialog=ref.current?.closest('dialog')
    if(dialog)dialog.scrollTop=0
    ref.current?.focus({preventScroll:true})
  },[step])
  return ref
}

function FeedBar({feed,back,label}) {
  return <>
    <div className="rb-bar">
      {back ? <button type="button" onClick={back}><ArrowLeft size={16} aria-hidden/>{label}</button>
        : <span>{label}</span>}
      <button type="button" aria-label="Refresh buses" disabled={feed.loading} onClick={feed.refresh}>
        <RefreshCw size={17} aria-hidden className={feed.loading?'spin':''}/>
      </button>
    </div>
    {feed.error && <div role="alert" className="rb-error">{feed.error} Refresh to try again.</div>}
    {!feed.data && !feed.error && <p role="status">Loading…</p>}
  </>
}

function Empty({icon:Icon,title,children}) {
  return <div className="rb-empty">
    <span><Icon size={28} aria-hidden/></span>
    <strong>{title}</strong>
    {children}
  </div>
}

function Route({trip,from,to}) {
  return <div className="rb-route">
    {[from,to].map(i=>{
      const at=timeAt(trip,i)
      return <div key={i}>
        <time dateTime={new Date(at).toISOString()}>{clock.format(at)}
          {dayOf(at)!==dayOf(timeAt(trip,from)) && <small>{dayLabel.format(at)}</small>}
        </time>
        <span>{trip.stops[i].name}</span>
      </div>
    })}
  </div>
}

function Timetable({trip,from}) {
  const {minCents,maxCents}=fareRange(trip)
  return <details className="rb-times">
    <summary>All {trip.stops.length} stops · PKT
      {minCents!==maxCents&&<small>Fares by stop · {price(minCents)} – {price(maxCents)}</small>}
    </summary>
    {trip.segmentCents&&<p>Fares per seat from <b>{trip.stops[from].name}</b></p>}
    <ol>
      {trip.stops.map((stop,i)=><li key={i} aria-current={trip.status==='boarding' && i===trip.stopIndex?'step':undefined}>
        <span>{stop.name}{trip.segmentCents&&i>from&&<small>{price(seatFare(trip,from,i))}</small>}</span>
        <time>{dayOf(timeAt(trip,i))!==dayOf(trip.departsAt)&&<small>{dayLabel.format(timeAt(trip,i))}</small>}
          {clock.format(timeAt(trip,i))}
        </time>
      </li>)}
    </ol>
  </details>
}

function TicketPayment({ticket}) {
  const {totalCents,paidAt,status,walletPaidCents=0,walletRefundedAt}=ticket
  const cash=totalCents-walletPaidCents
  if(walletRefundedAt)return <div className="rb-date rb-refund">
    <Wallet size={17} aria-hidden/>Refunded {price(walletPaidCents)} to your wallet · {dateStamp(walletRefundedAt)}
  </div>
  if(!walletPaidCents)return <div className="rb-date"><Banknote size={17} aria-hidden/>
    {paidAt?'Paid in cash · '+dateStamp(paidAt):status==='booked'?'Pay cash when boarding':'No payment collected'}
  </div>
  return <div className="rb-paid">
    <div className="wallet-line"><span><Wallet size={16} aria-hidden/>Paid by wallet</span><b>{price(walletPaidCents)}</b></div>
    <div className="wallet-line">
      {cash>0?<><span>{paidAt?'Paid in cash':'Cash due at boarding'}</span><b>{price(cash)}</b></>
        :<span><Check size={16} aria-hidden/>No cash due</span>}
    </div>
  </div>
}

function Journey({ticket}) {
  const {trip,from,to,seats,totalCents}=ticket
  return <div className="rb-journey">
    <div className="rb-line"><strong>{trip.name}</strong><span>{trip.city}</span></div>
    <div className="rb-date"><CalendarDays size={15} aria-hidden/>{dateStamp(timeAt(trip,from))}</div>
    <Route trip={trip} from={from} to={to}/>
    {trip.plate&&<div className="rb-line rb-bus"><span>Bus · {trip.plate}</span>{trip.driverName&&<span>Driver · {trip.driverName}</span>}</div>}
    <div className="rb-line rb-cost"><b>{seatText(seats)}</b><strong>{price(totalCents)}</strong></div>
    <div className="rb-date">{seats.length} × {price(totalCents/seats.length)} per seat</div>
    {ticket.cancelledByDriver&&<div className="rb-date">Booking cancelled by the bus driver.</div>}
    {ticket.status&&<TicketPayment ticket={ticket}/>}
  </div>
}

function BusPass({ticket,feed,token}) {
  const {id,trip,seats,from,code,status}=ticket
  const [confirm,setConfirm]=useState(false)
  const [sending,setSending]=useState(false)
  const [error,setError]=useState('')
  const canCancel=status==='booked'&&from>=trip.stopIndex&&timeAt(trip,from)>feed.now
  async function cancel() {
    setSending(true)
    setError('')
    try {
      const result=await dispatch({action:'cancelBusTicket',id,token})
      if(result.ticket.walletRefundedAt)walletChanged()
      feed.replace(result.ticket)
    } catch(err) {
      setError(err.message)
      void feed.refresh()
    } finally {
      setConfirm(false)
      setSending(false)
    }
  }
  return <>
    <div className="rb-bar rb-ticket-heading">
      <b>Ticket #{id.slice(0,8).toUpperCase()}</b>
      <span className={'rb-status '+status} role="status">{statusLabels[status]}</span>
    </div>
    {active(ticket)&&trip.status==='boarding'&&<div className="rb-current" role="status">
      <BusFront size={19} aria-hidden/><span>{status==='booked'&&trip.stopIndex===from?'Board now at ':'Last reported stop · '}<b>{trip.stops[trip.stopIndex].name}</b></span>
    </div>}
    <div className="rb-pass">
      <Journey ticket={ticket}/>
      {status==='booked'&&code&&<div className="rb-code">
        <b>Boarding code</b>
        <TicketQR ticket={ticket}/>
        <strong dir="ltr">{code}</strong>
        <span>Show this QR or code only to your driver at boarding.</span>
      </div>}
    </div>
    {active(ticket)&&feed.data?.now!=null&&<BusTracking ticket={ticket} offset={feed.offset}/>}
    <Timetable trip={trip} from={from}/>
    {error&&<div className="rb-error" role="alert">{error}</div>}
    {canCancel&&(confirm?<div className="rb-confirm">
      <b>Cancel this ticket?</b>
      <p>{seats.length===1?'Your seat':('All '+seats.length+' seats')} will be released. There’s no cancellation fee.</p>
      {!!ticket.walletPaidCents&&<p>We’ll return {price(ticket.walletPaidCents)} to your wallet.</p>}
      <button type="button" className="secondary" disabled={sending} onClick={()=>setConfirm(false)}>Keep ticket</button>
      <button type="button" className="rb-cancel" disabled={sending} onClick={cancel}>{sending?'Cancelling…':'Confirm cancellation'}</button>
    </div>:<button type="button" className="rb-cancel" onClick={()=>setConfirm(true)}>Cancel ticket</button>)}
  </>
}

function MyTickets({account,initial,findBus}) {
  const [chosen,setChosen]=useState(initial?.id)
  const top=useTop(chosen)
  const feed=useBusFeed('busTickets',account.id,chosen?8000:30000,initial)
  const tickets=feed.data?.tickets??[]
  const ticket=tickets.find(t=>t.id===chosen)
  const ordered=[...tickets].sort((a,b)=>Number(active(b))-Number(active(a))||
    (active(a)?timeAt(a.trip,a.from)-timeAt(b.trip,b.from):b.bookedAt-a.bookedAt))
  return <div ref={top} tabIndex={-1}>
    <FeedBar feed={feed} back={ticket?()=>setChosen(undefined):undefined}
      label={ticket?'All tickets':'Your tickets · PKT'}/>
    {ticket ? <BusPass key={ticket.id} ticket={ticket} feed={feed} token={account.id}/> : <>
      {feed.data&&!tickets.length&&<Empty icon={Ticket} title="No bus tickets yet">
        <p>Your upcoming and past journeys will appear here.</p>
        <button className="secondary" type="button" onClick={findBus}>Browse departures</button>
      </Empty>}
      <div className="rb-list">
        {ordered.map(t=><button type="button" className="rb-card" key={t.id} onClick={()=>setChosen(t.id)}>
          <span className="rb-line"><b>{t.trip.name}</b><span className={'rb-status '+t.status}>{statusLabels[t.status]}</span></span>
          <span className="rb-date">{dayLabel.format(timeAt(t.trip,t.from))} · {t.trip.city}</span>
          <Route trip={t.trip} from={t.from} to={t.to}/>
          {t.cancelledByDriver&&<span className="rb-date">Cancelled by driver</span>}
          {!!t.walletPaidCents&&<span className="rb-wallet-note">
            {t.walletRefundedAt?'Refunded to wallet':'Paid by wallet'} · {price(t.walletPaidCents)}
            {t.status==='booked'&&t.walletPaidCents<t.totalCents&&<span>Cash due at boarding · {price(t.totalCents-t.walletPaidCents)}</span>}
          </span>}
          <span className="rb-line rb-foot"><b>{seatText(t.seats)}</b><span>View ticket <ChevronRight size={16} aria-hidden/></span></span>
        </button>)}
      </div>
    </>}
  </div>
}

function SeatMap({trip,taken,seats,choose}) {
  return <div className="rb-seat-area">
    <div className="rb-line"><b>Choose up to 6 seats</b><span>{trip.capacity-taken.size} free</span></div>
    {trip.capacity===taken.size&&<p className="rb-copy" role="status">No seats are available between these stops. Try a different stop or departure.</p>}
    <div className="rb-key">
      <span>Available</span><span>Selected</span><span>Taken</span>
    </div>
    <div className="rb-coach" role="group" aria-label="Bus seats">
      <div>Front of bus</div>
      {Array.from({length:trip.capacity},(_,i)=>{
        const n=i+1
        const reserved=taken.has(n)
        const selected=seats.includes(n)
        return <button key={n} type="button" aria-label={'Seat '+n+(reserved?' taken':'')}
          disabled={reserved||(!selected&&seats.length>=6)} aria-pressed={selected}
          className={reserved?'rb-taken':undefined} onClick={()=>choose(n)}>{n}</button>
      })}
    </div>
  </div>
}

function BusPayment({token,total,walletCents,select,disabled,retry}) {
  const [balance,setBalance]=useState()
  useEffect(()=>{
    let stopped=false
    dispatch({action:'wallet',token}).then(({walletBalanceCents})=>{
      if(!stopped)setBalance(walletBalanceCents??0)
    }).catch(()=>{if(!stopped)setBalance(null)})
    return ()=>{stopped=true}
  },[token])
  return <section className="wallet-plan rb-payment" aria-label="Bus payment">
    <div className="wallet-balance">
      <span><Wallet size={18} aria-hidden/>Available balance</span>
      {balance!=null?<strong>{price(balance)}</strong>
        :balance===null?<button type="button" className="text-link" onClick={retry} disabled={disabled}>Retry wallet</button>
        :<span role="status">Checking…</span>}
    </div>
    <div className="wallet-options" role="group" aria-label="Payment method">
      <button type="button" disabled={disabled} onClick={()=>select(0)} aria-pressed={walletCents===0}>
        {walletCents===0&&<Check size={16} aria-hidden/>}Cash
      </button>
      <button type="button" disabled={disabled||!(balance>0)} onClick={()=>select(Math.min(balance,total))} aria-pressed={walletCents>0}>
        {walletCents>0&&<Check size={16} aria-hidden/>}Use wallet
      </button>
    </div>
    <div aria-live="polite">
      {walletCents==null?<p>Choose your payment method again.</p>:<>
        {walletCents>0&&<div className="wallet-line">From wallet now <strong>{price(walletCents)}</strong></div>}
        <div className="wallet-line cash-due">Cash due at boarding <strong>{price(total-walletCents)}</strong></div>
      </>}
      {balance===null&&<p>Couldn’t check your wallet. You can still pay in cash.</p>}
    </div>
  </section>
}

function SeatPicker({trip,selection,feed,account,signIn,booked,back}) {
  const [from,setFrom]=useState(selection.from)
  const [to,setTo]=useState(selection.to)
  const [seats,setSeats]=useState(selection.seats??[])
  const [review,setReview]=useState(!!selection.seats)
  const [sending,setSending]=useState(false)
  const [error,setError]=useState('')
  const [walletCents,setWalletCents]=useState(0)
  const [walletVersion,setWalletVersion]=useState(0)
  const requestId=useRef()
  const top=useTop(review)
  const unit=seatFare(trip,from,to)
  const total=unit*seats.length
  const taken=new Set(trip.taken.slice(from,to).flat())
  const status=pickupStatus(trip,from,feed.now)
  const closed=!status
  const available=seats.filter(seat=>!taken.has(seat))
  const conflict=available.length!==seats.length
  const ready=seats.length>0&&!closed&&!conflict&&!sending&&walletCents!=null

  function selectPayment(amount) {
    if(amount===walletCents)return
    setWalletCents(amount)
    requestId.current=undefined
    setError('')
  }
  function edit() {
    selectPayment(0)
    setReview(false)
  }

  function updateSeats(value) {
    setSeats(value)
    requestId.current=undefined
    setError('')
  }
  function choose(n) {
    updateSeats(available.includes(n)?available.filter(s=>s!==n):[...available,n].sort((a,b)=>a-b))
  }
  function login() {
    signIn({id:trip.id,revision:trip.revision,from,to,seats})
  }
  async function book() {
    if(!ready||!account)return
    setError('')
    setSending(true)
    try {
      // Retain the same nonce for a retry after an uncertain response.
      requestId.current??=newToken()
      const result=await dispatch({action:'bookBus',token:account.id,id:trip.id,
        revision:trip.revision,from,to,seats,expectedTotalCents:total,requestId:requestId.current,
        ...(walletCents>0&&{useWallet:true,expectedWalletCents:walletCents})})
      if(result.ticket.walletPaidCents)walletChanged()
      booked(result.ticket)
    } catch(err) {
      // A changed balance must never silently increase the amount paid in cash.
      if(err.status===409&&walletCents>0) {
        selectPayment(null)
        setWalletVersion(v=>v+1)
      }
      setError(err.message)
      void feed.refresh()
    } finally {setSending(false)}
  }
  return <div ref={top} tabIndex={-1}>
    <FeedBar feed={feed} back={()=>{if(!sending)review?edit():back()}} label={review?'Edit booking':'All departures'}/>
    {status==='delayed'&&<div role="status" className="rb-late">
      <b>Delayed · {trip.stops[from].name}</b>
      <span>Last reported at {trip.stops[trip.stopIndex].name}. Book before the driver reports arrival at your stop.</span>
    </div>}
    {review?<div>
      <h3>Review booking</h3>
      <Journey ticket={{trip,from,to,seats,totalCents:total}}/>
      {account?.id?<BusPayment key={walletVersion} token={account.id} total={total} walletCents={walletCents} disabled={sending}
        select={selectPayment} retry={()=>setWalletVersion(v=>v+1)}/>
        :<p className="rb-copy">Sign in to use your wallet or pay cash when boarding.</p>}
      <p className="rb-copy">{status==='delayed'
        ?'The scheduled pickup time has passed. You can’t cancel this ticket after booking. Missed boarding still refunds any wallet payment.'
        :walletCents>0
        ?'We’ll refund your wallet payment if you cancel before your scheduled pickup or miss boarding.'
        :'Cancel free before your scheduled pickup.'}</p>
    </div>:<>
      <div className="rb-line"><strong>{trip.name}</strong><b aria-live="polite">{price(unit)} / seat</b></div>
      <div className="rb-date">{trip.city} · {dayLabel.format(timeAt(trip,from))} · PKT</div>
      <div className="rb-selects">
        <label>Boarding stop
          <select aria-label="Boarding stop" value={from} onChange={e=>{
            const i=Number(e.target.value)
            setFrom(i)
            if(i>=to)setTo(trip.stops.length-1)
            updateSeats([])
          }}>
            {trip.stops.slice(0,-1).map((stop,i)=><option key={i} value={i} disabled={!pickupStatus(trip,i,feed.now)}>
              {clock.format(timeAt(trip,i))} · {stop.name}{pickupStatus(trip,i,feed.now)==='delayed'?' · Delayed':''}
            </option>)}
          </select>
        </label>
        <label>Drop-off stop
          <select aria-label="Drop-off stop" value={to} onChange={e=>{setTo(Number(e.target.value));updateSeats([])}}>
            {trip.stops.map((stop,i)=>i>from&&<option key={i} value={i}>
              {clock.format(timeAt(trip,i))} · {stop.name}
            </option>)}
          </select>
        </label>
      </div>
      <Timetable trip={trip} from={from}/>
      {!closed&&<SeatMap trip={trip} taken={taken} seats={available} choose={choose}/>}
    </>}
    <div className="rb-checkout" data-review={review}>
      {error&&<div className="rb-error" role="alert">{error}</div>}
      {closed&&<div className="rb-error" role="status">Booking has closed at this stop. Choose a later pickup.</div>}
      {!sending&&conflict&&<div className="rb-error" role="alert">
        {seatText(seats.filter(n=>taken.has(n)))} no longer available. Check My tickets or choose again.
        <button type="button" className="secondary" onClick={()=>{updateSeats(available);edit()}}>Update selection</button>
      </div>}
      {!review&&<div className="rb-line" aria-live="polite">
        <span>{available.length?seatText(available):'No seats selected'}</span><b>{price(available.length*unit)}</b>
      </div>}
      {review?<button type="button" className="primary" onClick={account?book:login} disabled={!ready}>
        {sending?'Booking…':account?'Confirm booking':'Sign in to book'}<ArrowRight size={18} aria-hidden/>
      </button>:<button type="button" className="primary" disabled={!ready} onClick={()=>setReview(true)}>
        Review booking <ArrowRight size={18} aria-hidden/>
      </button>}
    </div>
  </div>
}

const draftKey='roam.bus.selection.1'
function previousSelection() {
  try {
    const draft=JSON.parse(sessionStorage.getItem(draftKey))
    if(!draft||!(draft.until>Date.now()))return
    if(draft.tickets===true)return {tickets:true}
    if(typeof draft.id==='string'&&Number.isInteger(draft.revision)&&
      Number.isInteger(draft.from)&&Number.isInteger(draft.to)&&draft.from>=0&&draft.from<draft.to&&
      Array.isArray(draft.seats)&&draft.seats.length>=1&&draft.seats.length<=6&&
      draft.seats.every(n=>Number.isInteger(n)&&n>=1))return draft
  } catch { /* Continue without saved selections. */ }
}

function Departures({account,signIn,booked,draft,myTickets}) {
  const [selected,setSelected]=useState(draft)
  const [filter,setFilter]=useState('')
  const [date,setDate]=useState('')
  const [pickup,setPickup]=useState('')
  const feed=useBusFeed('busSchedule',account?.id,selected?8000:15000)
  const top=useTop(selected?.id)
  const trips=feed.data?.trips??[]
  if(selected&&feed.data) {
    const trip=trips.find(t=>t.id===selected.id&&t.revision===selected.revision)
    const back=()=>setSelected(undefined)
    if(!trip||selected.from>=trip.stops.length-1||selected.to>=trip.stops.length||selected.seats?.some(n=>n>trip.capacity))
      return <div tabIndex={-1} ref={top}>
        <FeedBar feed={feed} back={back} label="All departures"/>
        <p role="alert">This departure changed or closed. Check My tickets or choose another bus.</p>
      </div>
    if(trip.hasTicket)return <div tabIndex={-1} ref={top}>
      <FeedBar feed={feed} back={back} label="All departures"/>
      <p role="status">You already have a ticket for this departure.</p>
      <button type="button" className="primary" onClick={myTickets}>My tickets</button>
    </div>
    return <SeatPicker key={account?.id} trip={trip} selection={selected} feed={feed} account={account}
      back={back} booked={booked} signIn={signIn}/>
  }
  const {dates,pickups,results}=upcomingBuses(trips,feed.now,{filter,date,pickup})
  return <div tabIndex={-1} ref={top}>
    <FeedBar feed={feed} label="Upcoming buses · Pakistan time"/>
    {!!feed.data&&(!pickups.size?<Empty icon={BusFront} title="No upcoming buses">
      <p>Check back for new routes. Pay from your wallet when you book or in cash when you board.</p>
    </Empty>:<>
      <div className="rb-filter">
        <select className="rb-pickup-filter" aria-label="Pickup stop" value={pickup} onChange={e=>setPickup(e.target.value)}>
          <option value="">All pickup stops</option>
          {pickup&&!pickups.has(pickup)&&<option value={pickup}>{JSON.parse(pickup).reverse().join(' · ')} · Closed</option>}
          {[...pickups].sort((a,b)=>a[1].localeCompare(b[1])).map(([key,name])=><option key={key} value={key}>{name}</option>)}
        </select>
        <label><Search size={17} aria-hidden/><input type="search" aria-label="City, route or stop" placeholder="City, route or stop"
          value={filter} onChange={e=>setFilter(e.target.value)}/></label>
        <select value={date} aria-label="Pickup date" onChange={e=>setDate(e.target.value)}>
          <option value="">All dates</option>
          {date&&!dates.has(date)&&<option value={date}>{date}</option>}
          {[...dates].sort(([a],[b])=>a.localeCompare(b)).map(([day,time])=><option key={day} value={day}>{dayLabel.format(time)}</option>)}
        </select>
      </div>
      {!results.length&&<Empty icon={Search} title="No matching departures">
        <button type="button" className="secondary" onClick={()=>{setDate('');setFilter('');setPickup('')}}>Clear filters</button>
      </Empty>}
      <div className="rb-list">
        {results.map(({trip,from,to,at,status})=><button type="button" key={trip.id} className="rb-card"
          onClick={trip.hasTicket?myTickets:()=>setSelected({id:trip.id,revision:trip.revision,from,to})}>
          <span className="rb-line"><strong>{trip.name}</strong><b>{price(seatFare(trip,from,to))} / seat</b></span>
          <span className="rb-date"><CalendarDays size={15} aria-hidden/>{dayLabel.format(at)} · {trip.city}</span>
          <span className={'rb-arrival '+status}>
            <Clock3 size={15} aria-hidden/>
            {status==='delayed'?'Delayed · Last reported at '+trip.stops[trip.stopIndex].name
              :status==='boarding'?'Boarding now'
              :at-feed.now<=60*60000?'Scheduled in '+Math.ceil((at-feed.now)/60000)+' min':'Upcoming'}
          </span>
          <Route trip={trip} from={from} to={to}/>
          <span className="rb-line rb-foot"><span>{to-from} {to-from===1?'stop':'stops'}</span>
            <b>{trip.hasTicket?'My tickets':'Choose seats'} <ChevronRight size={16} aria-hidden/></b></span>
        </button>)}
      </div>
      {!!results.length&&<p className="rb-copy">Times are scheduled in PKT. Delayed pickups stay open until the driver reports arrival.</p>}
    </>)}
  </div>
}

export function BusBooking({account,signIn,initialTickets=false,resumeSignin=false}) {
  // Sign-in remounts the app. Carry only a short-lived, public seat choice
  // or the tickets tab through that navigation, never a boarding code.
  const [draft,setDraft]=useState(()=>account&&resumeSignin?previousSelection():undefined)
  const [tickets,setTickets]=useState(initialTickets||!!draft?.tickets)
  const [fresh,setFresh]=useState()
  useEffect(()=>{
    try {sessionStorage.removeItem(draftKey)} catch { /* Storage is optional. */ }
  },[])
  function login(value) {
    try {
      sessionStorage.setItem(draftKey,JSON.stringify({...value,until:Date.now()+600000}))
    } catch { /* Riders can select their seats again after signing in. */ }
    signIn()
  }
  function navigate(value) {
    setDraft(undefined)
    setFresh(undefined)
    setTickets(value)
  }
  return <div className="rb-booking">
    <div className="rb-tabs" role="group" aria-label="Bus options">
      <button type="button" aria-pressed={!tickets} onClick={()=>navigate(false)}><BusFront size={17} aria-hidden/> Find a bus</button>
      <button type="button" aria-pressed={tickets} onClick={()=>navigate(true)}><Ticket size={17} aria-hidden/> My tickets</button>
    </div>
    {!tickets?<Departures key={account?.id} account={account} draft={draft} signIn={login} myTickets={()=>navigate(true)} booked={ticket=>{
      setFresh({ticket,owner:account.id})
      setTickets(true)
    }}/>:account?<MyTickets key={account.id} account={account} initial={fresh?.owner===account.id?fresh.ticket:undefined}
      findBus={()=>navigate(false)}/>:<Empty icon={Ticket} title="Your bus tickets">
      <p>Sign in to see your boarding codes and past journeys.</p>
      <button type="button" className="primary" onClick={()=>login({tickets:true})}>Sign in</button>
    </Empty>}
  </div>
}
