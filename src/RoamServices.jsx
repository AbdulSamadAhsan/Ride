import {useRef,useState} from 'react'
import {House,Scissors,Car,Stethoscope,Ambulance,ArrowRight,Utensils,Cross,Hotel,Plane,Wrench,Store,Minus,Phone,Plus,ShoppingBasket,Truck} from 'lucide-react'
import {pickupFields,pickupTimestamp} from '../shared/pakistan-time.mjs'
import {newToken,dispatch} from './dispatch.js'
import {Modal} from './Shared.jsx'
import {amount,OrderCard,FeedStatus,RefreshOrders,useOrders,finished} from './OrderCards.jsx'
import {deliveryKind,reservationKind} from '../shared/market-kinds.mjs'
import './roam-services.css'

const ref=()=>newToken().slice(0,32)
export function ServiceLinks({open}) {
  return <div className="service-links">
    <button type="button" onClick={()=>open('grocery')} aria-haspopup="dialog"><ShoppingBasket size={19}/>Groceries</button>
    <button type="button" onClick={()=>open('food')} aria-haspopup="dialog"><Utensils size={19}/>Food</button>
    <button type="button" onClick={()=>open('medicine')} aria-haspopup="dialog"><Cross size={19}/>Medicine</button>
    <button type="button" onClick={()=>open('ambulance')} aria-haspopup="dialog"><Ambulance size={20}/>Ambulance</button>
    <button type="button" onClick={()=>open('hotel')} aria-haspopup="dialog"><Hotel size={19}/>Hotels</button>
    <button type="button" onClick={()=>open('flight')} aria-haspopup="dialog"><Plane size={19}/>Flights</button>
    <button type="button" onClick={()=>open('home')} aria-haspopup="dialog"><Wrench size={19}/>Home repair</button>
    <a href="/merchant" target="_blank" rel="noopener" aria-label="Merchant dashboard (opens in a new tab)"><Store size={19}/>Merchants</a>
    <button type="button" onClick={()=>open('doctor')} aria-haspopup="dialog"><Stethoscope size={19}/>Doctors</button>
    <button type="button" onClick={()=>open('property')} aria-haspopup="dialog"><House size={19}/>Properties</button>
    <button type="button" onClick={()=>open('salon')} aria-haspopup="dialog"><Scissors size={19}/>Salons</button>
    <button type="button" onClick={()=>open('rental')} aria-haspopup="dialog"><Car size={19}/>Car & bike hire</button>
  </div>
}

export function History({feed,kind}) {
  const [cancel,setCancel]=useState('')
  const step=(o,step)=>feed.run({action:'riderServiceStep',step,id:o.id,revision:o.revision,total:o.total},
    step==='cancel'?(reservationKind(kind)&&o.status==='confirmed'?'Cancellation requested. Wait for provider confirmation.':'Request cancelled.'):'Quote accepted. Waiting for confirmation.')
  if(!feed.data?.orders?.length)return feed.data&&<p className="svc-info">No {deliveryKind(kind)?'orders':'bookings'} yet.</p>
  return feed.data.orders.map(o=>{
    const late=(o.pickupAt??o.at)<=feed.data.now && ['requested','quoted','ready'].includes(o.status)
    return <OrderCard key={o.id} o={o}>
      {late?<p className="svc-error">Scheduled time passed without confirmation. Cancel and request another time.</p>:
        o.status==='quoted'?<button className="svc-btn" disabled={feed.busy} onClick={()=>step(o,'approve')}>Accept quote · {amount(o.total)}</button>:
        kind==='ambulance'&&['requested','ready'].includes(o.status)?<p>This request is pending. No ambulance is confirmed.</p>:null}
      {reservationKind(kind)&&!finished(o)&&!o.reference&&<p>Awaiting provider confirmation. No reservation has been issued yet.</p>}
      {o.status==='cancellation'&&<p>Your booking remains in place until the provider confirms cancellation.</p>}
      {['requested','quoted','ready','assigned','confirmed','pending'].includes(o.status)&&
        !(kind==='food'&&['ready','assigned'].includes(o.status))&&
        (cancel===o.id?<div className="svc-actions">
          <button className="svc-danger" disabled={feed.busy} onClick={()=>step(o,'cancel')}>Confirm cancellation</button>
          <button className="svc-alt" onClick={()=>setCancel('')}>Keep request</button>
        </div>:<button className="svc-danger" onClick={()=>setCancel(o.id)}>{reservationKind(kind)&&o.status==='confirmed'?'Request cancellation':'Cancel request'}</button>)}
    </OrderCard>
  })
}

export function Shop({products,cart,setCart,guest,kind='grocery'}) {
  const [query,search]=useState('')
  const [category,filter]=useState('')
  const shown=products.filter(p=>(!category||category===p.category) && (p.name+' '+p.unit).toLowerCase().includes(query.trim().toLowerCase()))
  const searchLabel=kind==='food'?'Search menu':kind==='medicine'?'Search medicines':'Search groceries'
  if(kind!=='grocery'&&!products.length)return <p className="svc-info">No items available right now.</p>
  if(!products.length)return <p className="svc-info">No products listed yet. Send a custom shopping list to request a quote.</p>
  return <>
    <input type="search" aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={e=>search(e.target.value)}/>
    <select aria-label="Product category" value={category} onChange={e=>filter(e.target.value)}>
      <option value="">All categories</option>
      {[...new Set(products.map(p=>p.category))].map(c=><option key={c}>{c}</option>)}
    </select>
    {!shown.length&&<p>No items match your search.</p>}
    {shown.map(p=>{
      const count=cart[p.id]??0
      return <div key={p.id} className="svc-product">
        <div><small>{p.category}{kind==='medicine'&&(p.prescription?' · Prescription required':' · Over the counter')}</small><h3>{p.name}</h3><span>{amount(p.price)} · {p.unit}</span></div>
        {!p.stock?<small>Sold out</small>:!guest&&<div className="svc-qty">
          {!!count&&<><button type="button" aria-label={'Remove one '+p.name} onClick={()=>setCart({...cart,[p.id]:count-1})}><Minus size={16}/></button><b>{count}</b></>}
          <button type="button" aria-label={'Add '+p.name} disabled={count>=Math.min(99,p.stock)} onClick={()=>setCart({...cart,[p.id]:count+1})}><Plus size={16}/></button>
        </div>}
      </div>
    })}
  </>
}
function RequestForm({feed,mode,guest,signIn,onSent,cart,setCart}) {
  const medical=mode==='transport',custom=mode==='list'
  const [orderId]=useState(ref)
  const {products=[],shop,now}=feed.data??{}
  const lines=products.filter(p=>cart[p.id]).map(({id,revision})=>({id,revision,quantity:cart[id]}))
  const invalid=Object.keys(cart).some(id=>cart[id] && !products.some(p=>p.id===id && p.stock>=cart[id]))
  const selected=products.filter(p=>cart[p.id])
  const total=selected.reduce((sum,p)=>sum+p.price*cart[p.id],0)+(shop?.fee??0)
  const basket=!medical&&!custom
  async function submit(e) {
    e.preventDefault()
    if(guest||feed.busy)return
    const fields=new FormData(e.currentTarget)
    const body={id:orderId,action:'orderService',address:fields.get('address'),phone:fields.get('phone')}
    if(medical) {
      const [date,time]=fields.get('pickup').split('T')
      Object.assign(body,{destination:fields.get('destination'),pickupAt:pickupTimestamp(date,time),nonEmergency:fields.has('consent')})
    } else {
      body.shopRevision=shop.revision
      if(custom)body.list=fields.get('list')
      else Object.assign(body,{items:lines,total})
    }
    if(await feed.run(body,medical?'Request sent. Wait for a quote and provider confirmation.':custom?'Shopping list sent for a quote.':'Order placed. Pay in cash on delivery.'))onSent()
  }
  if(!medical && !shop)return null
  if(!medical && !shop.enabled)return <p className="svc-info">Grocery orders are closed. You can still check existing orders under My orders.</p>
  return <form className="svc" onSubmit={submit}>
    {basket&&<Shop products={products} cart={cart} setCart={setCart} guest={guest}/>}
    {guest?<button className="svc-btn" type="button" onClick={signIn}>Sign in to {medical?'request transport':'order groceries'} <ArrowRight size={16}/></button>:<>
      {medical&&<p className="svc-info">Schedule a non-emergency transfer within 180 days. Review the quote, then wait for the provider and vehicle to be confirmed. Pay the provider directly.</p>}
      {custom&&<label>Shopping list<textarea required name="list" minLength={3} maxLength={1000} placeholder={'2 kg basmati rice\n1 litre milk'}/><small>Include quantities. Review the quote before a driver is assigned.</small></label>}
      {invalid&&<p className="svc-error">Stock changed. <button type="button" onClick={()=>setCart({})}>Clear cart</button></p>}
      {basket&&!!lines.length&&<div className="svc-info">
        <strong><ShoppingBasket size={18}/> Your cart</strong>
        {selected.map(l=><div key={l.id} className="svc-row"><span>{cart[l.id]} × {l.name} · {l.unit}</span><b>{amount(l.price*cart[l.id])}</b>
          <button type="button" aria-label={'Remove '+l.name} onClick={()=>setCart({...cart,[l.id]:0})}>Remove</button></div>)}
      </div>}
      {(!basket||!!lines.length)&&<>
        <label>{medical?'Pickup address':'Delivery address'}<textarea name="address" minLength={5} maxLength={180} required placeholder="House, street, area and city"/></label>
        {medical&&<>
          <label>Destination<input required name="destination" maxLength={180} minLength={3} placeholder="Hospital or full address, city"/></label>
          <label>Pickup date and time · PKT<input required type="datetime-local" name="pickup" min={pickupFields((now??Date.now())+60000)} max={pickupFields((now??Date.now())+180*86400000)}/></label>
        </>}
        <label>Contact number<input type="tel" name="phone" required maxLength={25} placeholder="03XX XXXXXXX"/></label>
        {medical?<label className="svc-check"><input type="checkbox" required name="consent"/>This is a scheduled, non-emergency request. I understand transport is not yet confirmed.</label>:
          <div className="svc-row"><span>Delivery fee · Cash on delivery</span><b>{amount(shop.fee)}</b></div>}
        <button className="svc-btn" disabled={invalid||feed.busy} type="submit">{medical?'Request transport quote':custom?'Request shopping quote':'Place order · '+amount(total)}</button>
      </>}
    </>}
    <FeedStatus feed={feed}/>
  </form>
}

export function RiderServices({kind,account,signIn,close,history}) {
  const medical=kind==='ambulance'
  const [cart,setCart]=useState({})
  const [tab,setTab]=useState(history?'history':medical?'transport':'shop')
  const guest=!account
  const feed=useOrders(body=>guest&&medical?Promise.resolve({}):dispatch({...body,kind}),guest?'serviceCatalog':'riderServices',tab==='history'&&!guest)
  const top=useRef(null)
  function select(t){feed.clear();setTab(t)}
  return <Modal title={medical?'Ambulance':'Groceries'} close={close}>
    <div className="svc" ref={top}>
      {medical&&<div className="svc-emergency"><strong>Medical emergency?</strong>
        <p>Call local emergency services now. Roam cannot dispatch emergency help.</p>
        <a href="tel:1122"><Phone size={17}/>Call Rescue 1122 where available</a>
      </div>}
      <div className="svc-row">
        <div className="svc-tabs">
          {medical?<button aria-pressed={tab==='transport'} onClick={()=>select('transport')}>Schedule</button>:<>
            <button aria-pressed={tab==='shop'} onClick={()=>select('shop')}>Shop</button>
            <button aria-pressed={tab==='list'} onClick={()=>select('list')}>Custom list</button>
          </>}
          <button aria-pressed={tab==='history'} onClick={()=>select('history')}>{medical?'My bookings':'My orders'}</button>
        </div>
        {!guest&&<RefreshOrders feed={feed}/>}
      </div>
      {tab==='history'?<>
        <FeedStatus feed={feed}/>
        {guest?<button className="svc-btn" onClick={signIn}>Sign in to see your requests</button>:<History feed={feed} kind={kind}/>}
      </>:<>
        {guest&&medical&&<p>Scheduled, non-emergency transport only. Sign in to request a quote from the fleet.</p>}
        {!medical&&!feed.data?.shop?<FeedStatus feed={feed}/>:<RequestForm key={tab} cart={cart} setCart={setCart} feed={feed} mode={tab} guest={guest} signIn={signIn}
          onSent={()=>{if(tab==='shop')setCart({});setTab('history');top.current?.closest('dialog')?.scrollTo(0,0)}}/>}
      </>}
    </div>
  </Modal>
}

function DeliveryList({auth,refresh,close,riding}) {
  const feed=useOrders(body=>dispatch({kind:'grocery',...body,...auth}),'driverDeliveries')
  const [confirm,setConfirm]=useState('')
  async function step(o,step) {
    if(await feed.run({action:'deliveryStep',kind:o.kind,id:o.id,revision:o.revision,step,...(step==='deliver'&&{cash:o.total})},
      step==='deliver'?'Delivery and cash collection recorded.':'Delivery updated.')) {
      setConfirm('')
      refresh()
    }
  }
  return <Modal title="Deliveries" close={close}>
    <div className="svc">
      <div className="svc-row"><strong>Assigned to you</strong><RefreshOrders feed={feed}/></div>
      {riding&&<p className="svc-info">Your ride stays active. Close this panel to return to the ride. Collect each payment separately.</p>}
      <FeedStatus feed={feed}/>
      {feed.data?.orders.length===0&&<p className="svc-info">No deliveries assigned. New assignments will appear here.</p>}
      {feed.data?.orders.slice().sort((a,b)=>Number(finished(a))-Number(finished(b))).map(o=><OrderCard key={o.id} o={o} courier>
        {!finished(o)&&<small>Collect the full total on delivery. Settle the cash with the fleet separately.</small>}
        {o.status==='assigned'&&<button className="svc-btn" disabled={feed.busy} onClick={()=>step(o,'accept')}>Accept delivery</button>}
        {o.status==='collecting'&&<button className="svc-btn" disabled={feed.busy} onClick={()=>step(o,'pickup')}>{o.kind==='grocery'?'Groceries picked up':'Order picked up'}</button>}
        {['assigned','collecting'].includes(o.status)&&<button className="svc-alt" disabled={feed.busy} onClick={()=>step(o,'pass')}>Return to dispatcher</button>}
        {o.status==='delivering'&&<>
          <label className="svc-check"><input type="checkbox" checked={confirm===o.id} onChange={e=>setConfirm(e.target.checked?o.id:'')}/>I handed over the order and collected {amount(o.total)} in cash.</label>
          <button className="svc-btn" disabled={feed.busy||confirm!==o.id} onClick={()=>step(o,'deliver')}>Complete delivery</button>
        </>}
      </OrderCard>)}
    </div>
  </Modal>
}
export function Deliveries({auth,refresh,status,riding}) {
  const [open,setOpen]=useState(false)
  return <>
    <button className="svc-delivery" onClick={()=>setOpen(true)} aria-haspopup="dialog"><Truck size={19}/> Deliveries · Grocery, food & pharmacy {status&&<b>{status}</b>}<ArrowRight size={16}/></button>
    {open&&<DeliveryList auth={auth} riding={riding} refresh={refresh} close={()=>setOpen(false)}/>}
  </>
}
