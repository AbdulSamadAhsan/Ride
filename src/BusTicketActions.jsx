import {useRef,useState} from 'react'
import {Banknote,TicketX} from 'lucide-react'
import {boardingSpace} from '../shared/bus-standing.mjs'
import {seatFare} from '../shared/bus-fares.mjs'
import {newToken} from './dispatch.js'
import {money} from './Earnings.jsx'
import {currentLanguage} from './language.mjs'
import './bus-booking.css'
import './bus-ticket-actions.css'

export function WalkInSale({trip,standing=false,busy,submit,back}) {
  const ur=currentLanguage()==='ur'
  const from=trip.stopIndex
  const [to,setTo]=useState(trip.stops.length-1)
  const [name,setName]=useState('')
  const [seats,setSeats]=useState([])
  const [places,setPlaces]=useState(1)
  const {seatsFull,freeStanding}=boardingSpace(trip)
  const count=standing?places:seats.length
  const [paid,setPaid]=useState(false)
  const request=useRef()
  // A passenger leaving at pickup, or joining at drop-off, can use the same seat.
  const taken=new Set(trip.tickets.filter(t=>
    (t.status==='booked'||t.status==='boarded') && t.from<to && from<t.to
  ).flatMap(t=>t.seats))
  const conflict=standing?(!seatsFull||places>freeStanding):seats.some(n=>taken.has(n))
  const unit=seatFare(trip,from,to)
  const cashCents=unit*count
  const valid=trip.status==='boarding' && name.trim().length>=2 && count>0 && !conflict
  function update(next) {
    setSeats(next)
    setPaid(false)
    request.current=undefined
  }
  function confirm(event) {
    event.preventDefault()
    if(busy||!valid||!paid)return
    // Repeat an interrupted submission with exactly the same sale identifier.
    request.current??=newToken()
    submit('sellBusSeats',{from,to,seats,...(standing&&{standingCount:places}),name:name.trim(),cashCents,requestId:request.current},
      ur?'نقد کرایہ درج ہو گیا۔ مسافر سوار ہو گئے ہیں۔':'Cash sale recorded. Passenger boarded.')
  }
  return <form className="bd-action-form" onSubmit={confirm} aria-busy={busy}>
    <div className="bd-action-route">
      <span>{ur?'سوار ہونے کا اسٹاپ':'Boarding at'}</span>
      <strong dir="auto">{trip.stops[from].name}</strong>
    </div>
    <label>{ur?'مسافر کا نام':'Passenger name'}
      <input type="text" required minLength={2} maxLength={60} disabled={busy} dir="auto"
        autoComplete="off" value={name} onChange={e=>{setName(e.target.value);update(seats)}}/>
    </label>
    <label>{ur?'اترنے کا اسٹاپ':'Drop-off stop'}
      <select disabled={busy} value={to} onChange={e=>{setTo(Number(e.target.value));update([])}}>
        {trip.stops.map((stop,index)=>index>from && <option key={index} value={index}>
          {stop.name} · {money(seatFare(trip,from,index))}
        </option>)}
      </select>
    </label>
    {standing?<div className="bd-standing-form">
      {seatsFull&&<strong>{ur?'تمام نشستیں بھر گئی ہیں۔':'All seats are taken at this stop.'}</strong>}
      <p>{freeStanding} {ur?'کھڑے مسافروں کی جگہ باقی ہے۔':'standing places left. No seat number will be assigned.'}</p>
      <label>{ur?'کھڑے مسافروں کی تعداد':'Standing passengers'}
        <select value={places} disabled={busy||!seatsFull||!freeStanding} onChange={e=>{setPlaces(Number(e.target.value));update([])}}>
          {places>freeStanding&&<option disabled value={places}>{places}</option>}
          {Array.from({length:Math.min(6,freeStanding)},(_,i)=><option key={i} value={i+1}>{i+1}</option>)}
        </select>
      </label>
    </div>:<div>
      <div className="bd-row">
        <b>{ur?'چھ نشستوں تک منتخب کریں':'Choose up to 6 seats'}</b>
        <span className="bd-sub">{trip.capacity-taken.size} {ur?'خالی':'free'}</span>
      </div>
      {taken.size===trip.capacity && <p role="status">{ur?'ان اسٹاپوں کے درمیان کوئی نشست خالی نہیں۔':'No seats available between these stops.'}</p>}
      <div className="rb-key">
        <span>{ur?'خالی':'Available'}</span><span>{ur?'منتخب':'Selected'}</span><span>{ur?'بک شدہ':'Taken'}</span>
      </div>
      <div className="rb-coach" dir="ltr" role="group" aria-label={ur?'بس کی نشستیں':'Bus seats'}>
        <div>{ur?'بس کا اگلا حصہ':'Front of bus'}</div>
        {Array.from({length:trip.capacity},(_,i)=>{
          const n=i+1
          const reserved=taken.has(n)
          const active=seats.includes(n)
          return <button key={n} type="button" aria-label={(ur?'نشست ':'Seat ')+n}
            aria-pressed={!reserved && active} className={reserved?'rb-taken':undefined}
            disabled={busy || reserved || (!active && seats.length>=6)}
            onClick={()=>update(active ? seats.filter(s=>s!==n) : [...seats,n].sort((a,b)=>a-b))}>{n}</button>
        })}
      </div>
    </div>}
    {conflict && standing ? <div role="alert" className="bd-warning">
      {ur?'گنجائش بدل گئی۔ تعداد چیک کریں یا واپس جائیں۔':'Capacity changed. Check the number of passengers or go back to review available seats.'}
    </div> : conflict ? <div role="alert" className="bd-warning">
      {ur?'کچھ نشستیں اب دستیاب نہیں۔ فہرست چیک کریں اور دوبارہ منتخب کریں۔':'Some seats just became unavailable. Check the booking list before selling again.'}
      <button className="secondary" type="button" disabled={busy} onClick={()=>update([])}>{ur?'نشستیں دوبارہ منتخب کریں':'Choose seats again'}</button>
    </div> : <>
      <div className="bd-total" aria-live="polite">
        {!!seats.length && <b>{ur?'نشستیں':seats.length===1?'Seat':'Seats'} {seats.join(', ')}</b>}
        {standing&&<b>{ur?'کھڑے مسافروں کا کرایہ':'Standing fare'}</b>}
        <span dir="ltr">{count} × {money(unit)}</span>
        <strong dir="ltr">{money(cashCents)}</strong>
        <span>{ur?'تصدیق کرنے پر مسافر فوراً سوار شمار ہوں گے۔':'Confirming boards the passenger immediately.'}</span>
      </div>
      <label className="bd-confirm">
        <input type="checkbox" required checked={paid} disabled={busy||!count} onChange={e=>setPaid(e.target.checked)}/>
        {ur?'میں نے '+money(cashCents)+' نقد وصول کر لیے ہیں۔':'I collected '+money(cashCents)+' in cash'}
      </label>
      <button type="submit" className="primary" disabled={busy||!valid||!paid}>
        <Banknote size={19} aria-hidden/>{ur?'نقد فروخت کی تصدیق کریں':'Confirm cash sale'}
      </button>
    </>}
    <button className="secondary" type="button" disabled={busy} onClick={back}>{ur?'واپس جائیں':'Go back'}</button>
  </form>
}

export function CancelBooking({trip,ticket,busy,submit,back}) {
  const ur=currentLanguage()==='ur'
  const [reason,setReason]=useState('')
  const wallet=ticket.walletPaidCents??0
  const valid=reason.trim().length>=2 && ticket.status==='booked' && !ticket.paidAt
  function confirm(event) {
    event.preventDefault()
    if(busy||!valid)return
    submit('cancelBusBooking',{ticketId:ticket.id,expectedWalletCents:wallet,reason:reason.trim()},
      ur?'بکنگ منسوخ ہو گئی۔':'Booking cancelled. Seats released.')
  }
  return <form className="bd-action-form" onSubmit={confirm} aria-busy={busy}>
    <div className="bd-action-route">
      <strong><bdi>{ticket.name || (ur?'مسافر':'Passenger')}</bdi> · <bdi>#{ticket.id.slice(0,8).toUpperCase()}</bdi></strong>
      <span><bdi>{trip.stops[ticket.from].name}</bdi> → <bdi>{trip.stops[ticket.to].name}</bdi></span>
      <span>{ur?'نشستیں':ticket.seats.length===1?'Seat':'Seats'} {ticket.seats.join(', ')} · <bdi>{money(ticket.totalCents)}</bdi></span>
    </div>
    <div className="bd-warning">
      <strong>{ur?'تمام منتخب نشستیں خالی ہو جائیں گی۔ یہ عمل واپس نہیں ہو سکتا۔':'This releases every seat on the ticket and can’t be undone.'}</strong>
      {wallet>0 ? <span>{ur?'مسافر کے والیٹ میں '+money(wallet)+' واپس ہوں گے۔ نقد رقم واپس نہ کریں۔':
        money(wallet)+' will be refunded to the rider’s wallet. Do not refund cash.'}</span>
        : <span>{ur?'اس ٹکٹ کی ادائیگی نہیں ہوئی۔ کوئی رقم واپس نہیں ہوگی۔':'No payment was taken. No refund is due.'}</span>}
    </div>
    <label>{ur?'منسوخی کی وجہ':'Cancellation reason'}
      <input type="text" required minLength={2} maxLength={160} autoComplete="off" value={reason}
        dir="auto" disabled={busy} onChange={e=>setReason(e.target.value)}/>
    </label>
    <p className="bd-sub">{ur?'فون نمبر یا ای میل نہ لکھیں۔':'Leave out phone numbers and email addresses.'}</p>
    <button type="submit" className="primary bd-cancel-submit" disabled={busy||!valid}>
      <TicketX size={19} aria-hidden/>{ur?'منسوخی کی تصدیق کریں':'Confirm cancellation'}
    </button>
    <button type="button" className="secondary" disabled={busy} onClick={back}>{ur?'بکنگ برقرار رکھیں':'Keep booking'}</button>
  </form>
}
