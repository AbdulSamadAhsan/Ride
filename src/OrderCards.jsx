import {finished} from './merchant-orders.mjs'
import {useEffect,useRef,useState} from 'react'
import {Clock3,Phone,RefreshCw,MapPin,Navigation} from 'lucide-react'
import {calendarKinds,rentalModes,serviceNames,reservationKind,bookingDate} from '../shared/market-kinds.mjs'
import './order-cards.css'

export const amount=cents=>'Rs '+(cents/100).toLocaleString('en-PK',{minimumFractionDigits:cents%100?2:0})
export const stamp=n=>new Intl.DateTimeFormat('en-PK',{timeZone:'Asia/Karachi',day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true}).format(n)+' PKT'
export {finished}
const status={returned:'Returned to store',requested:'Awaiting quote',quoted:'Review quote',ready:'Awaiting driver',assigned:'Driver assigned',
  collecting:'Collecting groceries',delivering:'Out for delivery',delivered:'Delivered',declined:'Declined',cancelled:'Cancelled',
  confirmed:'Transport confirmed',transporting:'In transit',completed:'Completed'}

// Keep the latest response when a poll overlaps an action. The parent keys
// the feed by account and service so no form or order crosses sessions.
export function useOrders(send,readAction,watch=true) {
  const [data,setData]=useState(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const lock=useRef(false),sequence=useRef(0),readFailed=useRef(false)
  const current=useRef(send)
  current.current=send
  async function run(body,success='') {
    if(lock.current)return false
    const writing=!!body
    const n=++sequence.current
    if(writing){lock.current=true;setBusy(true);setNotice('')}
    try {
      const result=await current.current(body??{action:readAction})
      if(n!==sequence.current)return false
      setData(result)
      if(writing||success){setError('');setNotice(success)}
      else if(readFailed.current)setError('')
      readFailed.current=false
      return true
    } catch(e) {
      if(n===sequence.current){
        const denied=readAction==='merchantServices'&&[401,403].includes(e.status)
        if(denied)setData(null)
        readFailed.current=!writing||denied
        setError(e.message)
      }
      return false
    } finally {
      if(writing){lock.current=false;setBusy(false)}
    }
  }
  useEffect(()=>{
    run()
    const timer=watch && setInterval(()=>{if(!document.hidden)run()},15000)
    return ()=>{clearInterval(timer);sequence.current++}
  },[readAction,watch])
  const refresh=()=>{setError('');setNotice('');return run()}
  return {data,busy,run,refresh,error,notice,clear:()=>{setError('');setNotice('')}}
}

export function FeedStatus({feed}) {
  return <>
    {!feed.data&&!feed.error && <p role="status">Loading…</p>}
    {feed.error && <p className="svc-error" role="alert">{feed.error} <button type="button" onClick={feed.refresh}>Refresh</button></p>}
    {feed.notice && !feed.error && <p className="svc-ok" role="status">{feed.notice}</p>}
  </>
}
export function RefreshOrders({feed}) {
  return <button className="svc-refresh" type="button" aria-label="Refresh requests" onClick={feed.refresh} disabled={feed.busy}><RefreshCw size={18}/></button>
}
function Pickup({o}) {
  const address=o.store?.trim()||o.businessAddress?.trim()
  const destination=address && (/\bPakistan\b/i.test(address)?address:address+', Pakistan')
  const label=o.kind==='food'?'Restaurant pickup':o.kind==='medicine'?'Pharmacy pickup':'Grocery pickup'
  return <section className="svc-info svc-pickup" aria-label={label}>
    <div className="svc-time"><MapPin size={18}/><strong>{label}</strong></div>
    {o.business&&<b dir="auto">{o.business}</b>}
    {address?<p dir="auto">{address}</p>:<p>Pickup address unavailable. Confirm the location with the dispatcher.</p>}
    {o.businessPhone&&<a href={'tel:'+o.businessPhone}><Phone size={16}/> {o.businessPhone}</a>}
    {destination&&<a className="svc-btn" target="_blank" rel="noreferrer"
      href={'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination='+encodeURIComponent(destination)}>
      <Navigation size={16}/> Directions to pickup
    </a>}
  </section>
}
export function OrderCard({o,children,courier=false}) {
  const pickup=courier && ['assigned','collecting'].includes(o.status)
  const medical=o.kind==='ambulance'
  const booking=reservationKind(o.kind)
  const label=(medical||booking) && o.status==='ready'?'Awaiting provider':
    booking && o.status==='confirmed'?'Booking confirmed':o.status==='cancellation'?'Cancellation requested':
    o.status==='pending'?(o.kind==='medicine'?'Pharmacy review':'Sent to restaurant'):
    o.status==='preparing'?'Preparing':o.status==='collecting' && o.business?'Collecting order':status[o.status]
  return <article className="svc-card">
    <div className="svc-row"><strong>#{o.id.slice(-8).toUpperCase()}</strong><span className="svc-status" data-status={o.status}>{label}</span></div>
    <small>{stamp(o.createdAt)}</small>
    {pickup&&<Pickup o={o}/>}
    {!pickup&&o.business&&<div><strong>{o.business}</strong><p>{serviceNames[o.kind]}</p></div>}
    {!pickup&&o.businessPhone && !o.provider && !finished(o) && <a href={'tel:'+o.businessPhone}><Phone size={15}/>{o.businessPhone}</a>}
    {o.option&&<strong>{o.option} · {o.description}</strong>}
    {o.at&&<p>{bookingDate[o.kind]} · {stamp(o.at)}</p>}
    {calendarKinds.includes(o.kind)&&<>
      <p>{o.category}{o.resource&&(o.kind==='doctor'?' · PM&DC ':' · ')+o.resource}</p>
      {o.kind==='property'?<p>{o.area} · {amount(o.monthlyRent)}/month<br/>Free viewing. Arrange the lease with the owner.</p>:<p>{o.businessAddress}</p>}
      {o.vehicleRef&&<p>Vehicle ID · {o.vehicleRef}</p>}
      {o.mode&&<p>{rentalModes[o.mode]} · {o.days} × {amount(o.dailyRate)}</p>}
      <p>{o.mode?'Return':'Ends'} · {stamp(o.end)}</p>
    </>}
    {o.kind==='hotel'&&o.end&&<p>Check-out · {stamp(o.end)}<br/>{o.rooms} room(s) · {o.guests} guest(s) · {o.businessAddress}</p>}
    {o.origin&&<p>{o.origin} → {o.destination} · {o.passengers} passenger(s)</p>}
    {o.trade&&<p>{o.trade}</p>}
    {o.notes&&<p className="svc-copy">{o.notes}</p>}
    {o.prescription&&<p className="svc-info">{o.reviewedAt?'Prescription checked by '+o.pharmacist:finished(o)?'Prescription request':'Prescription review required. Share the original directly with the pharmacy before dispatch.'}</p>}
    {o.reference&&<p className="svc-info">Provider reference <strong>{o.reference}</strong></p>}
    {o.pickupAt&&<div className="svc-time"><Clock3 size={17}/><strong>Pickup · {stamp(o.pickupAt)}</strong></div>}
    {!pickup&&o.store&&<p>{courier?'Picked up from':'Collect from'} <b>{o.store}</b></p>}
    {courier&&o.address&&<strong>Customer drop-off</strong>}
    {o.name&&<div className="svc-row"><strong>{o.name}</strong>{o.phone&&<a href={'tel:'+o.phone}><Phone size={15}/> {o.phone}</a>}</div>}
    {o.address&&<p><MapPin size={15}/> {o.address}{medical&&<> → {o.destination}</>}</p>}
    {!booking&&o.items?.map(item=><div className="svc-row" key={item.id}><span>{item.quantity} × {item.name} · {item.unit}</span><b>{amount(item.price*item.quantity)}</b></div>)}
    {o.list&&<p className="svc-copy">{o.list}</p>}
    {o.details&&<p className="svc-copy"><b>Quote</b> · {o.details}</p>}
    {o.subtotal!=null&&!medical&&!booking&&<div className="svc-row"><span>{o.business?'Items':'Groceries'}</span><b>{amount(o.subtotal)}</b></div>}
    {o.fee!=null&&<div className="svc-row"><span>Delivery fee</span><b>{amount(o.fee)}</b></div>}
    {o.kind!=='property'&&o.total!=null&&<div className="svc-row svc-total"><strong>{booking?'Pay provider directly':medical?'Provider quote':o.cash?'Cash collected':finished(o)?'Order total':'Cash on delivery'}</strong><strong>{amount(o.total)}</strong></div>}
    {o.courier&&<p>Driver · {o.courier} · {o.plate}</p>}
    {o.recovery?.map((entry,i)=><div className="svc-info" key={i}>
      <strong>{entry.step==='handoff'?'Courier handoff':'Delivery and cash verified'}</strong>
      <span>{entry.from} · {entry.plate}{entry.to&&<> → {entry.to} · {entry.toPlate}</>}</span>
      <small>{entry.reference} · {stamp(entry.at)}</small>
    </div>)}
    {medical&&o.vehicle&&<p>Expected duration · {o.durationMinutes??60} min</p>}
    {o.provider&&<p><b>{o.provider}</b> · {o.vehicle}{medical&&o.plate&&<> · {o.plate} </>} <a href={'tel:'+o.contact}><Phone size={15}/> {o.contact}</a></p>}
    {o.reason&&<p>{o.reason}</p>}
    {children}
  </article>
}
