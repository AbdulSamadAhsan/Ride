import {useState,useRef} from 'react'
import {ArrowRight,Store,Phone} from 'lucide-react'
import {pickupFields,pickupTimestamp} from '../shared/pakistan-time.mjs'
import {CalendarBrowse} from './CalendarListings.jsx'
import {calendarKinds,serviceNames,deliveryKind,businessNames,trades} from '../shared/market-kinds.mjs'
import {dispatch,newToken} from './dispatch.js'
import {Modal} from './Shared.jsx'
import {History,Shop} from './RoamServices.jsx'
import {FeedStatus,RefreshOrders,useOrders,amount,stamp} from './OrderCards.jsx'
import {BusinessDesk} from './BusinessDesk.jsx'

const freshId=()=>newToken().slice(0,32)
const priceLabel={hotel:'room per night',flight:'passenger',home:'visit'}
function Contact({address}) {
  return <>
    {address&&<label>{address}<textarea name="address" minLength={5} maxLength={180} required placeholder="House, street, area and city"/></label>}
    <label>Contact number<input type="tel" name="phone" required maxLength={25} placeholder="03XX XXXXXXX"/></label>
  </>
}
function Basket({store,guest,signIn,submit,busy}) {
  const [cart,setCart]=useState({})
  const [custom,setCustom]=useState(false)
  const pharmacy=store.kind==='medicine'
  const lines=store.products.filter(p=>cart[p.id])
  const invalid=Object.keys(cart).some(id=>cart[id]&&!store.products.some(p=>p.id===id && p.stock>=cart[id]))
  const total=lines.reduce((sum,p)=>sum+p.price*cart[p.id],store.fee)
  const rx=custom||lines.some(p=>p.prescription)
  return <>
    {pharmacy&&<div className="svc-tabs">
      <button aria-pressed={!custom} onClick={()=>setCustom(false)}>Shop</button>
      <button aria-pressed={custom} onClick={()=>setCustom(true)}>Prescription request</button>
    </div>}
    {!custom&&<Shop kind={store.kind} products={store.products} cart={cart} setCart={setCart} guest={guest}/>}
    {guest?<button className="svc-btn" onClick={signIn}>Sign in to order <ArrowRight size={16}/></button>:
      <form className="svc" onSubmit={e=>{
        e.preventDefault()
        const f=new FormData(e.currentTarget)
        submit({address:f.get('address'),phone:f.get('phone'),consent:f.has('consent'),
          ...(custom?{list:f.get('list')}:{items:lines.map(p=>({id:p.id,revision:p.revision,quantity:cart[p.id]})),total})})
      }}>
        {custom&&<label>Request a pharmacy quote<textarea name="list" minLength={3} maxLength={500} required placeholder="Request a call to review your prescription"/><small>Do not enter medical records, diagnoses or identity numbers.</small></label>}
        {!custom && invalid && <p className="svc-error">The menu or stock changed. <button type="button" onClick={()=>setCart({})}>Clear cart</button></p>}
        {!custom&&!!lines.length&&<section className="svc-info"><strong>Your order</strong>
          {lines.map(p=><div className="svc-row" key={p.id}><span>{cart[p.id]} × {p.name}</span><b>{amount(p.price*cart[p.id])}</b></div>)}
        </section>}
        {(custom||!!lines.length)&&<>
          {rx&&<label className="svc-check"><input name="consent" type="checkbox" required/>I agree to share this request and my number with the pharmacy. I’ll provide the prescription directly to the pharmacist for verification before dispatch.</label>}
          <Contact address="Delivery address"/>
          <div className="svc-row"><span>Cash on delivery · Delivery fee</span><b>{amount(store.fee)}</b></div>
          <button className="svc-btn" disabled={busy||(!custom&&invalid)}>{custom?'Request pharmacy quote':'Place order · '+amount(total)}</button>
        </>}
      </form>}
  </>
}

function Reservation({store,guest,signIn,submit,busy,now}) {
  const {kind,products}=store
  const [choice,setChoice]=useState('')
  const [units,setUnits]=useState(1)
  const [checkIn,start]=useState('')
  const [checkOut,end]=useState('')
  const hotel=kind==='hotel',flight=kind==='flight',home=kind==='home'
  const item=products.find(p=>p.id===choice)
  const nights=(pickupTimestamp(checkOut,'14:00')-pickupTimestamp(checkIn,'14:00'))/86400000
  const total=item?.price*units*(hotel?nights:1)
  const min=pickupFields(now+60000),max=pickupFields(now+365*86400000)
  const valid=!choice || !!item&&units>0&&units<=item.stock&&total>0&&(!hotel||nights<=90)
  const select=id=>{setChoice(id);setUnits(1)}
  function send(e) {
    e.preventDefault()
    if(!valid)return
    const f=new FormData(e.currentTarget)
    const at=f.get('at')
    submit({notes:f.get('notes'),phone:f.get('phone'),...(item&&{productId:item.id,listing:item.revision,total}),
      ...(hotel&&{checkIn,checkOut,rooms:units,guests:Number(f.get('guests'))}),
      ...(flight&&{passengers:units,origin:f.get('origin'),destination:f.get('destination')}),
      ...(home&&{trade:item?.category??f.get('trade'),address:f.get('address')}),
      ...(at&&{at:pickupTimestamp(...at.split('T'))})})
  }
  return <>
    <p className="svc-info">Choose a fixed price or ask for a quote. Wait for a provider reference before travelling or expecting a visit. Pay the provider directly.</p>
    <div className="market-options">
      {products.map(p=><button key={p.id} disabled={!p.stock} type="button" aria-pressed={choice===p.id} onClick={()=>select(p.id)}>
        <small>{p.category}</small>
        <strong>{p.name}</strong><span>{p.unit}</span>
        {flight&&<span>{p.origin} → {p.destination} · {stamp(p.at)}</span>}
        <b>{p.stock?amount(p.price)+' / '+priceLabel[kind]:'Unavailable'}</b>
      </button>)}
      <button aria-pressed={!choice} type="button" onClick={()=>select('')}><strong>Custom quote</strong><span>Describe what you need and review the price before accepting.</span></button>
    </div>
    {guest?<button className="svc-btn" onClick={signIn}>Sign in to request a booking</button>:
    <form className="svc" onSubmit={send}>
      {hotel&&<>
        <div className="svc-split">
          <label>Check-in<input type="date" value={checkIn} onChange={e=>start(e.target.value)} min={min.slice(0,10)} max={max.slice(0,10)} required/></label>
          <label>Check-out<input type="date" value={checkOut} onChange={e=>end(e.target.value)} min={checkIn||min.slice(0,10)} required/></label>
        </div>
        <small>Check-in and check-out at 2 pm PKT · 1–90 nights</small>
        <div className="svc-split">
          <label>Rooms<input type="number" min="1" max="20" required value={units} onChange={e=>setUnits(Number(e.target.value))}/></label>
          <label>Guests<input type="number" name="guests" min={units||1} max="100" defaultValue="1" required/></label>
        </div>
      </>}
      {flight&&<>
        {!item&&<div className="svc-split"><label>From<input name="origin" maxLength={80} required/></label><label>To<input name="destination" maxLength={80} required/></label></div>}
        <label>Passengers<input type="number" min="1" max="9" required value={units} onChange={e=>setUnits(Number(e.target.value))}/></label>
      </>}
      {home&&!item&&<label>Service<select name="trade" required defaultValue=""><option disabled value="">Choose service</option>{trades.map(t=><option key={t}>{t}</option>)}</select></label>}
      {(home||flight&&!item)&&<label>{home?'Visit':'Preferred departure'} · PKT<input type="datetime-local" min={min} max={max} name="at" required/></label>}
      <label>{item?'Notes (optional)':'Request details'}<textarea required={!item} maxLength={350} name="notes" placeholder={hotel?'Room type or preferences':home?'What needs attention?':'Preferred airline, cabin or baggage'}/></label>
      <Contact address={home?'Service address':''}/>
      {choice&&!valid&&<small>Check availability, dates and quantities before continuing.</small>}
      <button className="svc-btn" disabled={busy||!valid}>{choice?'Request booking'+(valid?' · '+amount(total):''):'Request quote'}</button>
    </form>}
  </>
}

function Browse({kind,feed,guest,signIn,sent}) {
  const [selected,choose]=useState('')
  const [query,search]=useState('')
  const [id,renew]=useState(freshId)
  const {stores,now}=feed.data
  const store=stores.find(s=>s.id===selected)
  async function submit(fields){
    if(await feed.run({action:'orderService',id,businessId:store.id,shopRevision:store.revision,...fields},
      kind==='property'?'Viewing requested. Wait for confirmation.':deliveryKind(kind)?'Request sent. Pay in cash on delivery.':'Request sent. Wait for provider confirmation.'))sent()
  }
  if(!stores.length)return <div className="svc-info"><Store size={22}/><strong>No providers available yet</strong><p>Businesses will appear here when the fleet opens bookings.</p></div>
  if(!store) {
    const shown=stores.filter(s=>[s.name,s.address,...s.products.map(p=>[p.name,p.category,p.origin,p.destination,p.area,p.resource,p.unit].join(' '))].join(' ').toLowerCase().includes(query.toLowerCase().trim()))
    return <>
      <input type="search" placeholder="Search by name, service or city" aria-label="Search businesses" value={query} onChange={e=>search(e.target.value)}/>
      <div className="market-options">
        {shown.map(s=><button key={s.id} onClick={()=>{choose(s.id);renew(freshId());feed.clear()}}>
          <small>{businessNames[s.kind]}</small><strong>{s.name}</strong><span>{s.address}</span>
          <div className="svc-row"><b>{deliveryKind(kind)?amount(s.fee)+' delivery':calendarKinds.includes(kind)?s.products.length+' listings':s.products.length+' fixed options · Quotes available'}</b><ArrowRight size={18}/></div>
        </button>)}
        {!shown.length&&<p>No matching businesses.</p>}
      </div>
    </>
  }
  const Form=deliveryKind(kind)?Basket:calendarKinds.includes(kind)?CalendarBrowse:Reservation
  return <>
    <div className="svc-row"><h3>{store.name}</h3><button className="svc-alt" onClick={()=>choose('')}>Change</button></div>
    <small>{store.address} · <a href={'tel:'+store.phone}><Phone size={14}/>{store.phone}</a></small>
    <Form key={store.id} store={store} now={now} guest={guest} signIn={signIn} submit={submit} busy={feed.busy}/>
    {feed.error&&<FeedStatus feed={feed}/>}
  </>
}

export function Marketplace({kind,account,close,signIn,register,history}) {
  const merchant=kind==='merchant'
  const [past,show]=useState(!!history&&!merchant)
  const top=useRef(null)
  const feed=useOrders(body=>merchant&&!account?Promise.resolve({}):dispatch({kind,...body}),
    merchant?'merchantServices':account?'riderServices':'serviceCatalog',!!account&&(past||merchant))
  const historyName=deliveryKind(kind)?'My orders':'My bookings'
  return <Modal title={serviceNames[kind]} close={close}>
    <section className="svc marketplace" ref={top}>
      {merchant&&<a href="/merchant" target="_blank" rel="noopener">Open full merchant dashboard ↗</a>}
      {merchant?!account?<>
        <div className="svc-info">
          <strong>New to Roam?</strong>
          <p>Open the full merchant dashboard to register your own business. If an admin invited you, register with the email on your invitation.</p>
          <button className="svc-btn" onClick={register}>Register as merchant</button>
        </div>
        <p>Already have a Roam rider account? Use the same email and password.</p>
        <button className="svc-alt" onClick={signIn}>Merchant sign in</button>
      </>:
        <BusinessDesk feed={feed} merchant/>:<>
        <div className="svc-row">
          <div className="svc-tabs">{['Browse',historyName].map((label,i)=><button key={label} disabled={feed.busy} aria-pressed={past===!!i} onClick={()=>{feed.clear();show(!!i)}}>{label}</button>)}</div>
          <RefreshOrders feed={feed}/>
        </div>
        <FeedStatus feed={feed}/>
        {past?!account?<button className="svc-btn" onClick={signIn}>Sign in to see your requests</button>:<History kind={kind} feed={feed}/>:
          feed.data&&<Browse kind={kind} feed={feed} guest={!account} signIn={signIn} sent={()=>{show(true);top.current?.closest('dialog')?.scrollTo(0,0)}}/>}
      </>}
    </section>
  </Modal>
}
