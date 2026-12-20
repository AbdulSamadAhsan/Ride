import {useEffect,useRef,useState} from 'react'
import {Clock3,Phone,RefreshCw,MapPin} from 'lucide-react'
import './order-cards.css'

export const amount=cents=>'Rs '+(cents/100).toLocaleString('en-PK',{minimumFractionDigits:cents%100?2:0})
const stamp=n=>new Intl.DateTimeFormat('en-PK',{timeZone:'Asia/Karachi',day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true}).format(n)+' PKT'
export const finished=o=>['delivered','completed','cancelled','declined','returned'].includes(o.status)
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
  const lock=useRef(false),sequence=useRef(0)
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
      return true
    } catch(e) {
      if(n===sequence.current)setError(e.message)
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
export function OrderCard({o,children}) {
  const medical=o.kind==='ambulance'
  const label=medical && o.status==='ready'?'Awaiting provider':status[o.status]
  return <article className="svc-card">
    <div className="svc-row"><strong>#{o.id.slice(-8).toUpperCase()}</strong><span className="svc-status" data-status={o.status}>{label}</span></div>
    <small>{stamp(o.createdAt)}</small>
    {o.pickupAt&&<div className="svc-time"><Clock3 size={17}/><strong>Pickup · {stamp(o.pickupAt)}</strong></div>}
    {o.name&&<div className="svc-row"><strong>{o.name}</strong>{o.phone&&<a href={'tel:'+o.phone}><Phone size={15}/> {o.phone}</a>}</div>}
    {o.store&&<p>Collect from <b>{o.store}</b></p>}
    {o.address&&<p><MapPin size={15}/> {o.address}{medical&&<> → {o.destination}</>}</p>}
    {o.items?.map(item=><div className="svc-row" key={item.id}><span>{item.quantity} × {item.name} · {item.unit}</span><b>{amount(item.price*item.quantity)}</b></div>)}
    {o.list&&<p className="svc-copy">{o.list}</p>}
    {o.details&&<p className="svc-copy"><b>Quote</b> · {o.details}</p>}
    {o.subtotal!=null&&!medical&&<div className="svc-row"><span>Groceries</span><b>{amount(o.subtotal)}</b></div>}
    {o.fee!=null&&<div className="svc-row"><span>Delivery fee</span><b>{amount(o.fee)}</b></div>}
    {o.total!=null&&<div className="svc-row svc-total"><strong>{medical?'Provider quote':o.cash?'Cash collected':finished(o)?'Order total':'Cash on delivery'}</strong><strong>{amount(o.total)}</strong></div>}
    {o.courier&&<p>Driver · {o.courier} · {o.plate}</p>}
    {o.provider&&<p><b>{o.provider}</b> · {o.vehicle} <a href={'tel:'+o.contact}><Phone size={15}/> {o.contact}</a></p>}
    {o.reason&&<p>{o.reason}</p>}
    {children}
  </article>
}
