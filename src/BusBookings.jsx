import {ArrowRight, Banknote, BusFront, Check, Plus, ChevronRight, Search, Ticket, TicketCheck, Users, X} from 'lucide-react'
import {boardingSpace} from '../shared/bus-standing.mjs'
import {asciiDigits} from '../shared/phone.mjs'
import {money} from './Earnings.jsx'
import {dateStamp} from './time.js'
import {currentLanguage} from './language.mjs'
import './bus-bookings.css'

const text=(english,urdu)=>currentLanguage()==='ur'?urdu:english
const labels={
  booked:['Expected','منتظر'],boarded:['On board','سوار'],completed:['Completed','مکمل'],
  cancelled:['Cancelled','منسوخ'],missed:['Missed','رہ گئے']
}
const cash=t=>t.totalCents-(t.walletPaidCents??0)
const boardingHere=(trip,ticket)=>trip.status==='boarding' && ticket.status==='booked' && ticket.from===trip.stopIndex
const canCancel=(trip,t)=>['scheduled','boarding'].includes(trip.status)&&t.status==='booked'&&!t.paidAt
const shortId=ticket=>'#'+ticket.id.slice(0,8).toUpperCase()

// Passengers are counted per leg of travel, not against the vehicle's
// lifetime capacity. Only the unpaid portion of expected tickets is due.
export function bookingCounts(trips) {
  let waiting=0,onboard=0,due=0,active=0
  for(const trip of trips) {
    if(!['scheduled','boarding'].includes(trip.status))continue
    active++
    for(const t of trip.tickets) {
      if(t.status==='booked') {
        waiting+=t.seats.length
        due+=cash(t)
      } else if(t.status==='boarded')onboard+=t.standingCount??t.seats.length
    }
  }
  return {waiting,onboard,due,active}
}

export function BookingCounts({trips}) {
  const {waiting,onboard,due,active}=bookingCounts(trips)
  if(!active)return null
  return <dl className="bd-counts">
    <div><dt><Ticket size={16} aria-hidden/>{text('Expected','منتظر')}</dt><dd>{waiting}</dd></div>
    <div><dt><Users size={16} aria-hidden/>{text('On board','سوار')}</dt><dd>{onboard}</dd></div>
    <div><dt><Banknote size={16} aria-hidden/>{text('Cash due','واجب الادا نقد')}</dt><dd dir="ltr">{money(due)}</dd></div>
  </dl>
}

const normalize=value=>asciiDigits(value).trim().toLowerCase()
export function listedTickets(trips,{query='',filter='active',route=''}={}) {
  const q=normalize(query).replace(/^#/,'')
  const results=[]
  for(const trip of trips) {
    if(route && route!==trip.id)continue
    for(const t of trip.tickets) {
      const here=boardingHere(trip,t)
      if(filter==='active' ? !['boarded','booked'].includes(t.status) :
        filter==='here' ? !here : filter==='walkIn' ? !t.walkIn :
        filter!=='all' && filter!==t.status)continue
      if(q && ![t.name,trip.plate,trip.name,trip.city,trip.stops[t.from].name,trip.stops[t.to].name]
        .some(s=>s&&normalize(s).includes(q)) && !t.id.startsWith(q)
        && !t.seats.some(n=>String(n)===q.replace(/^seat\s*/,'').trim()))continue
      results.push({trip,ticket:t,rank:here?0:t.status==='boarded'?1:t.status==='booked'?2:3})
    }
  }
  return results.sort((a,b)=>a.rank-b.rank ||
    (a.rank===3 ? b.trip.departsAt-a.trip.departsAt : a.trip.departsAt-b.trip.departsAt) ||
    a.ticket.from-b.ticket.from || (a.ticket.seats[0]??Infinity)-(b.ticket.seats[0]??Infinity))
}

export function PassengerCard({trip,ticket:t,open,check,cancel}) {
  const willBoard=canCancel(trip,t)
  const wallet=t.walletPaidCents??0
  return <div className="bd-passenger bd-record">
    <div className="bd-row">
      <strong><bdi>{t.name||text('Passenger','مسافر')}</bdi></strong>
      <span className="bd-badge" data-state={t.status}>{text(...labels[t.status])}</span>
    </div>
    <span className="bd-sub">{t.walkIn&&text('Walk-in · ','موقع پر بکنگ · ')}<bdi>{shortId(t)}</bdi> · {t.standingCount?text('Standing','کھڑے مسافر'):t.seats.length===1?text('Seat','نشست'):text('Seats','نشستیں')} <bdi>{t.standingCount??t.seats.join(', ')}</bdi></span>
    <div className="bd-points"><bdi>{trip.stops[t.from].name}</bdi><ArrowRight size={14} aria-label="to"/><bdi>{trip.stops[t.to].name}</bdi></div>
    {open && <button type="button" className="bd-open-trip" onClick={open}>
      <span><bdi>{trip.name}</bdi> · {trip.plate}<br/>{dateStamp(trip.departsAt)}</span><ChevronRight size={17} aria-hidden/>
    </button>}
    {t.cancelledByDriver&&<span>{text('Cancelled by driver','ڈرائیور نے منسوخ کیا')} · <bdi>{t.cancelReason}</bdi></span>}
    {wallet>0&&<div className="bd-row bd-sub">
      <span>{t.walletRefundedAt?text('Refunded to wallet','واپسی والیٹ میں'):text('Wallet paid','والیٹ سے ادا شدہ')}</span><bdi>{money(wallet)}</bdi>
    </div>}
    {(willBoard || !!t.paidAt)&&<div className="bd-row">
      <span>{willBoard?text('Cash due','واجب الادا نقد'):text('Cash collected','وصول نقد')}</span><bdi>{money(cash(t))}</bdi>
    </div>}
    {!!t.paidAt && <span className="bd-paid"><Check size={15} aria-hidden/> {money(t.totalCents)} {text('total received','کل وصولی')}</span>}
    {willBoard&&(check||cancel)&&<div className="bd-record-actions">
      {check&&boardingHere(trip,t)&&<button type="button" className="secondary" onClick={check}>
        <TicketCheck size={17} aria-hidden/> {text('Check ticket','ٹکٹ چیک کریں')}
      </button>}
      {cancel&&<button type="button" className="bd-cancel-link" onClick={cancel}>{text('Cancel booking','بکنگ منسوخ کریں')}</button>}
    </div>}
  </div>
}

export function boardingWindow(trip,now) {
  const late=now>trip.departsAt+120*60000
  return {late,ready:trip.status==='scheduled' && !late && !trip.earlierDeparturePending}
}

// Surface the next usable run instead of the empty run it would close.
// The full schedule still offers both until the driver chooses to start.
export function nextDeparture(active,now) {
  return active.find(t=>t.status==='boarding') ??
    active.find(t=>t.missedEmptyRuns && boardingWindow(t,now).ready &&
      t.departsAt+t.stops.at(-1).minutes*60000>now) ??
    active.filter(t=>t.missedEmptyRuns && boardingWindow(t,now).ready).at(-1) ?? active[0]
}

export function BoardingNotice({trip,now,manage,busy}) {
  if(boardingWindow(trip,now).late)return <span>{text('Boarding has closed. Contact your fleet admin.','سوار ہونے کا وقت ختم ہو گیا ہے۔ انتظامیہ سے رابطہ کریں۔')}</span>
  if(trip.earlierDeparturePending) {
    if(trip.heldByBus)return <span>{text('Another driver has an earlier trip on this bus. Ask the fleet admin to review it.', 'یہ بس پہلے کسی اور ڈرائیور کے پاس ہے۔ انتظامیہ سے رابطہ کریں۔')}</span>
    return <>
      <span>{trip.earlierTripRunning?text('Your earlier trip is still boarding. Finish it first.','پچھلا سفر ابھی جاری ہے۔ پہلے اسے مکمل کریں۔'):
        trip.earlierTripReview?text('An earlier trip still has reservations. Ask the fleet admin to review them.', 'پچھلے سفر کی بکنگ موجود ہے۔ انتظامیہ سے رابطہ کریں۔'):
        text('This driver or bus has an earlier departure.', 'اس بس یا ڈرائیور کا ایک سفر پہلے مقرر ہے۔')}
        {trip.earlierTripAt && ' '+dateStamp(trip.earlierTripAt)}</span>
      {trip.earlierTripId&&<button className="secondary" type="button" disabled={busy}
        onClick={()=>manage({id:trip.earlierTripId})}>{text('Open earlier trip','پچھلا سفر دیکھیں')}</button>}
    </>
  }
  return <>
    {trip.missedEmptyRuns?<span>{text('Starting this trip will close the earlier missed departures with no passengers.', 'یہ سفر شروع کرنے سے پچھلے خالی سفر بند ہو جائیں گے۔')}</span>:
      <span>{text('Walk-ins welcome. No advance booking required.','پیشگی بکنگ کے بغیر بھی مسافر سوار کر سکتے ہیں۔')}</span>}
    {now<trip.departsAt-30*60000&&<span>{text('Starting early reserves the bus and pauses ride requests until this trip ends.', 'جلد آغاز سے بس مختص ہو جائے گی اور سفر مکمل ہونے تک سواری کی درخواستیں رک جائیں گی۔')}</span>}
  </>
}

// Boarding belongs to an assigned departure, even when there are no tickets.
export function WalkInButton({trip,busy,sell}) {
  const {seatsFull,freeStanding,standing}=boardingSpace(trip)
  const full=seatsFull&&!freeStanding
  return <>
    {!!trip.standingCapacity&&<span className="bd-standing-count" role="status">
      {text('Standing','کھڑے مسافر')} · {standing}/{trip.standingCapacity} · {freeStanding} {text('available','دستیاب')}
    </span>}
    <button className="bd-sell" type="button" disabled={busy||full} onClick={()=>sell(seatsFull)}>
      {!full&&<Plus size={18} aria-hidden/>}
      {full?text('Bus full','بس بھر گئی ہے'):seatsFull?text('Board standing passengers','کھڑے مسافر سوار کریں'):text('Sell walk-in seats','موقع پر نشستیں فروخت کریں')}
    </button>
  </>
}

export function BoardingActions({trip,now,manage,start,busy,showRoute=false}) {
  const {ready}=boardingWindow(trip,now)
  const boarding=trip.status==='boarding'
  if(!boarding && trip.status!=='scheduled')return null
  const stop=trip.stops[boarding?trip.stopIndex:0]
  return <div className="bd-boarding-actions">
    {showRoute&&<button type="button" className="bd-open-trip" onClick={()=>manage(trip)} disabled={busy}>
      <span><bdi>{trip.name}</bdi> · {trip.plate}<br/>{dateStamp(trip.departsAt)}</span><ChevronRight size={17} aria-hidden/>
    </button>}
    {boarding?<span>{text('Boarding at ','سوار ہونے کا اسٹاپ ')}{stop.name}</span>:
      <BoardingNotice {...{trip,now,manage,busy}}/>}
    {boarding?<WalkInButton trip={trip} busy={busy} sell={standing=>manage(trip,{kind:'sale',standing})}/>:ready&&<button type="button" className="primary" disabled={busy} onClick={()=>start(trip)}>
      <BusFront size={18} aria-hidden/>{text('Start boarding','مسافروں کو سوار کریں')}
    </button>}
  </div>
}

export function BookingDirectory({trips,search,setSearch,manage,start,now,busy}) {
  const {query='',filter='active',route='',limit=16}=search
  const results=listedTickets(trips,search)
  const active=trips.filter(t=>(!route||route===t.id) && ['scheduled','boarding'].includes(t.status))
  const departure=nextDeparture(active,now)
  const showBoarding=departure && !query && ['active','here','walkIn','all'].includes(filter)
  const choose=patch=>setSearch({...search,...patch,limit:16})
  const filters=[['active','Active bookings','فعال بکنگ'],['here','At current stop','موجودہ اسٹاپ'],['all','All bookings','تمام بکنگ'],
    ...Object.entries(labels),['walkIn','Walk-ins','موقع پر بکنگ']]
  return <section className="bd-directory" aria-label={text('Passenger bookings','مسافروں کی بکنگ')}>
    {showBoarding&&<BoardingActions trip={departure} {...{now,manage,start,busy}} showRoute/>}
    <div className="bd-find"><Search size={18} aria-hidden/>
      <input type="search" aria-label={text('Search bookings','بکنگ تلاش کریں')} value={query} onChange={e=>choose({query:e.target.value})}
        placeholder={text('Name, ticket, seat or stop','نام، ٹکٹ، نشست یا اسٹاپ')}/>
      {!!query && <button type="button" aria-label={text('Clear search','تلاش صاف کریں')} onClick={()=>choose({query:''})}><X size={17}/></button>}
    </div>
    <div className="bd-filters">
      <select aria-label={text('Filter by departure','روانگی منتخب کریں')} value={route} onChange={e=>choose({route:e.target.value})}>
        <option value="">{text('All departures','تمام روانگیاں')}</option>
        {trips.map(t=><option key={t.id} value={t.id}>{t.name} · {dateStamp(t.departsAt)} · {t.plate}</option>)}
        {route&&!trips.some(t=>t.id===route)&&<option value={route} disabled>{text('No longer assigned','تفویض ختم')}</option>}
      </select>
      <select aria-label={text('Booking status','بکنگ کی حیثیت')} value={filter} onChange={e=>choose({filter:e.target.value})}>
        {filters.map(([id,en,ur])=><option key={id} value={id}>{text(en,ur)}</option>)}
      </select>
    </div>
    <div className="bd-row bd-results"><span role="status">{results.length} {text(results.length===1?'booking':'bookings','بکنگ')}</span>
      {(route||query||filter!=='active')&&<button type="button" onClick={()=>setSearch({})}>{text('Reset filters','فلٹر ہٹائیں')}</button>}
    </div>
    {!results.length && !showBoarding && <div className="bd-empty">
      <Ticket size={28} aria-hidden/><h3>{text('No matching bookings','کوئی متعلقہ بکنگ نہیں')}</h3>
      <p>{text('Try another status or departure. New bookings appear here automatically.','دوسری حیثیت یا روانگی منتخب کریں۔ نئی بکنگ خود دکھائی دے گی۔')}</p>
    </div>}
    {results.slice(0,limit).map(({trip,ticket})=><PassengerCard key={trip.id+ticket.id} trip={trip} ticket={ticket}
      open={()=>manage(trip)} check={()=>manage(trip,{kind:'verify',ticketId:ticket.id})}
      cancel={()=>manage(trip,{kind:'cancel',ticketId:ticket.id})}/>)}
    {results.length>limit&&<button type="button" className="secondary" onClick={()=>setSearch({...search,limit:limit+16})}>
      {text('Show more bookings','مزید بکنگ دکھائیں')}</button>}
  </section>
}
