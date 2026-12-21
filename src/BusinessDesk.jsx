import {businessOrders} from './merchant-orders.mjs'
import {useEffect,useState} from 'react'
import {Plus,Store} from 'lucide-react'
import {CalendarFields,calendarFields,ListingDetails} from './CalendarListings.jsx'
import {calendarKinds,completeAfter,businessNames,trades,deliveryKind,reservationKind,serviceNames} from '../shared/market-kinds.mjs'
import {pickupFields,pickupTimestamp} from '../shared/pakistan-time.mjs'
import {OrderCard,FeedStatus,RefreshOrders,amount,finished,stamp} from './OrderCards.jsx'

const fresh=()=>({id:crypto.randomUUID().replaceAll('-',''),revision:0,enabled:true})
const cents=value=>Math.round(Number(value)*100)
const listingName={food:'menu item',medicine:'medicine',hotel:'room type',flight:'flight',home:'service',doctor:'doctor',property:'property',salon:'treatment',rental:'vehicle'}
const stockName={food:'Portions available',medicine:'Packs in stock',hotel:'Rooms per night',flight:'Seats available',home:'Visits available'}
const rateName={food:'Price',medicine:'Pack price',hotel:'Room per night',flight:'Fare per passenger',home:'Per visit'}
function EditorActions({feed,close,label}) {
  return <>
    <div className="svc-actions">
      <button className="svc-btn" disabled={feed.busy}>{label}</button>
      <button className="svc-alt" type="button" disabled={feed.busy} onClick={close}>Cancel</button>
    </div>
    {feed.error&&<FeedStatus feed={feed}/>}
  </>
}

const merchantUrl='https://roam-city-rides.vercel.app/merchant'
function PendingManager({store,feed}) {
  const [copied,setCopied]=useState(false)
  const {status,id,name}=store.pendingManager
  const approve=e=>{
    e.preventDefault()
    feed.run({action:'approveMerchant',id:store.id,revision:store.revision,
      candidateId:id,verified:new FormData(e.currentTarget).has('verified')},'Merchant access approved.')
  }
  return <section className="svc-form">
    <strong>{status==='registered'?'Ready for approval':status==='waiting'?'Waiting for registration':'Account unavailable'}</strong>
    <span dir="auto">{store.email}</span>
    {status==='registered'?<form className="svc" onSubmit={approve}>
      <p>Registered name · <b dir="auto">{name||'Not provided'}</b></p>
      <small>Roam does not verify email ownership. Confirm this person directly before sharing listings, orders and customer information.</small>
      <label className="svc-check"><input type="checkbox" name="verified" required/>I verified this merchant and their account.</label>
      <button className="svc-btn" disabled={feed.busy}>Approve merchant access</button>
    </form>:status==='waiting'?<>
      <p>Share this link with the merchant. Ask them to choose Register using the email above. No email is sent automatically.</p>
      <a href={merchantUrl} target="_blank" rel="noopener noreferrer">{merchantUrl}</a>
      <div className="svc-actions">
        <button type="button" className="svc-alt" onClick={async()=>{
          try{await navigator.clipboard.writeText(merchantUrl);setCopied(true)}
          catch{setCopied('manual')}
        }}>{copied===true?'Link copied':'Copy link'}</button>
        <button type="button" className="svc-btn" disabled={feed.busy} onClick={feed.refresh}>Check registration</button>
      </div>
      {copied==='manual'&&<small>Select the link above to copy it.</small>}
    </>:status==='rider'?<p>This is a rider email. Update the invitation under Business with a separate merchant email.</p>:
      <p>Check the account under Accounts or change the merchant email under Business.</p>}
    <small>Only the admin can manage this business until approval. Choose Admin only under Business to cancel this request.</small>
  </section>
}

function BusinessEditor({kind,record,feed,close}) {
  const [mode,setMode]=useState(record.pendingManager?'invite':record.email?'link':'admin')
  async function submit(e) {
    e.preventDefault()
    const f=new FormData(e.currentTarget)
    const body={...Object.fromEntries(f),action:'saveBusiness',kind,id:record.id,revision:record.revision,
      email:mode==='admin'?'':f.get('email'),invite:mode==='invite',
      enabled:f.has('enabled'),verified:f.has('verified'),fee:cents(f.get('fee'))}
    if(await feed.run(body,mode==='invite'?'Business saved. Merchant access is pending.':'Business saved.'))close()
  }
  return <form className="svc-form" onSubmit={submit}>
    <h3>{record.revision?'Edit':'New'} {businessNames[kind].toLowerCase()}</h3>
    <div className="svc-split">
      <label>Business name<input name="name" defaultValue={record.name} required maxLength={80}/></label>
      <label>Business phone<input name="phone" type="tel" required defaultValue={record.phone} maxLength={25}/></label>
      <label>{deliveryKind(kind)?'Pickup address':'Business address'}<input name="address" minLength={5} maxLength={180} defaultValue={record.address} required/></label>
      {deliveryKind(kind)&&<label>Delivery fee (Rs)<input name="fee" min="0" max="100000" type="number" step=".01" defaultValue={(record.fee??0)/100} required/></label>}
    </div>
    <label>Who manages this business?
      <select name="management" value={mode} onChange={e=>{setMode(e.target.value);feed.clear()}}>
        <option value="admin">Admin only</option>
        <option value="invite">New merchant</option>
        <option value="link">Existing merchant account</option>
      </select>
    </label>
    {mode==='admin'?<small>You can assign a merchant later under Business.</small>:<>
      <label>{mode==='invite'?'New merchant email':'Merchant account email'}
        <input name="email" type="email" autoComplete="off" autoCapitalize="none" maxLength={254} defaultValue={record.email} required/>
      </label>
      <small>{mode==='invite'?'Save now, then share the registration link. Approve the merchant here after they register.':'Verify account ownership first. Saving gives this merchant access to listings, orders and history.'}</small>
    </>}
    {mode!=='link' && record.email&&!record.pendingManager&&<p className="svc-error">Saving will revoke the current manager’s access.</p>}
    {kind==='medicine'&&<>
      <label>Pharmacy licence reference<input name="licence" maxLength={80} defaultValue={record.licence} required/></label>
      <label className="svc-check"><input name="verified" type="checkbox" required/>I verified the licence and the pharmacy’s authority to dispense medicines.</label>
    </>}
    <label className="svc-check"><input name="enabled" type="checkbox" defaultChecked={record.enabled}/>Open for new requests</label>
    <EditorActions feed={feed} close={close} label="Save business"/>
  </form>
}

function ListingEditor({store,record,feed,merchant,close}) {
  const {kind}=store
  const calendar=calendarKinds.includes(kind)
  async function submit(e) {
    e.preventDefault()
    const f=new FormData(e.currentTarget)
    const body={...Object.fromEntries(f),action:merchant?'merchantItem':'saveMarketItem',kind,
      businessId:store.id,id:record.id,revision:record.revision,enabled:f.has('enabled'),
      ...(calendar?calendarFields(f,kind):{price:cents(f.get('price')),stock:Number(f.get('stock')),prescription:f.get('dispense')==='rx'}),
      ...(kind==='flight'&&{at:pickupTimestamp(...f.get('departure').split('T'))})}
    if(await feed.run(body,'Listing saved.'))close()
  }
  return <form className="svc-form" onSubmit={submit}>
    <h3>{record.revision?'Edit':'Add'} {listingName[kind]}</h3>
    {calendar?<CalendarFields kind={kind} record={record}/>:<>
    <div className="svc-split">
      <label>{kind==='flight'?'Airline and flight number':'Listing name'}<input name="name" defaultValue={record.name} maxLength={80} required/></label>
      {kind==='home'?<label>Service<select name="category" defaultValue={record.category??''} required><option value="" disabled>Choose service</option>{trades.map(t=><option key={t}>{t}</option>)}</select></label>:
        <label>Category<input name="category" defaultValue={record.category} maxLength={48} required/></label>}
    </div>
    <label>{kind==='medicine'?'Strength and pack size':kind==='food'?'Portion and details':'Description and inclusions'}<input name="unit" maxLength={100} required defaultValue={record.unit}/></label>
    {kind==='flight'&&<>
      <div className="svc-split">
        <label>From<input name="origin" defaultValue={record.origin} required maxLength={80}/></label>
        <label>To<input name="destination" defaultValue={record.destination} required maxLength={80}/></label>
      </div>
      <label>Departure · PKT<input name="departure" required type="datetime-local" defaultValue={record.at?pickupFields(record.at):''}/></label>
    </>}
    {kind==='medicine'&&<label>Dispensing rule<select required name="dispense" defaultValue={record.prescription===false?'otc':'rx'}>
      <option value="rx">Prescription required</option><option value="otc">Over the counter</option>
    </select></label>}
    <div className="svc-split">
      <label>{rateName[kind]} (Rs)<input name="price" min=".01" max="1000000" type="number" step=".01" required defaultValue={record.price?record.price/100:''}/></label>
      <label>{stockName[kind]}<input name="stock" type="number" min="0" max="1000000" required defaultValue={record.stock}/></label>
    </div></>}
    <label className="svc-check"><input name="enabled" type="checkbox" defaultChecked={record.enabled}/>Show to customers</label>
    <EditorActions feed={feed} close={close} label="Save listing"/>
  </form>
}

export function DeliveryRecovery({o,move,busy}) {
  if(!o.replacements)return null
  function resolve(step) {
    return e=>{
      e.preventDefault()
      const f=new FormData(e.currentTarget)
      move(step,{reference:f.get('reference'),verified:f.has('verified'),
        ...(step==='handoff'?{driverId:f.get('driverId')}:{cash:cents(f.get('cash'))})})
    }
  }
  return <section className="svc-info">
    <strong>Courier unavailable after pickup</strong>
    <p>Contact the courier and customer first. Record only what has already happened.</p>
    {o.replacements.length?<details>
      <summary>Record courier handoff</summary>
      <form className="svc" onSubmit={resolve('handoff')}>
        <label>Replacement courier<select name="driverId" required defaultValue="">
          <option value="">Choose driver</option>
          {o.replacements.map(d=><option key={d.id} value={d.id}>{d.name} · {d.plate}</option>)}
        </select></label>
        <label>Handoff reference<input name="reference" required minLength={3} maxLength={80}/></label>
        <label className="svc-check"><input type="checkbox" name="verified" required/>I verified the replacement received the goods and no cash was collected.</label>
        <button className="svc-btn" disabled={busy}>Confirm physical handoff</button>
      </form>
    </details>:<small>No eligible replacement. Refresh to check again.</small>}
    <details>
      <summary>Verify completed delivery</summary>
      <form className="svc" onSubmit={resolve('verifyDelivery')}>
        <label>Cash received (Rs)<input name="cash" type="number" required step=".01" min=".01"/></label>
        <label>Delivery reference<input name="reference" required minLength={3} maxLength={80}/></label>
        <label className="svc-check"><input type="checkbox" name="verified" required/>I verified customer receipt and full cash collection of {amount(o.total)}.</label>
        <button className="svc-btn" disabled={busy}>Record delivery and cash</button>
      </form>
    </details>
  </section>
}

export function Work({o,feed,merchant}) {
  const move=(step,fields={})=>feed.run({action:merchant?'merchantStep':'manageService',kind:o.kind,
    id:o.id,revision:o.revision,step,...fields},'Request updated.')
  const submit=step=>e=>{
    e.preventDefault()
    const f=new FormData(e.currentTarget)
    move(step,{...Object.fromEntries(f),verified:f.has('verified'),...(step==='quote'&&{amount:cents(f.get('amount'))})})
  }
  const booking=reservationKind(o.kind)
  const expired=booking && o.at<=feed.data.now && ['requested','quoted','ready'].includes(o.status)
  const button=(step,title,style='svc-btn')=><button className={style} disabled={feed.busy} onClick={()=>move(step)}>{title}</button>
  const send=title=><button className="svc-btn" disabled={feed.busy}>{title}</button>
  const assigned=['assigned','collecting'].includes(o.status)
  return <OrderCard o={o}>
    {finished(o)?null:<>
      {expired?<p className="svc-error">The requested time passed. Close this request.</p>:
        o.status==='requested'?<form className="svc" onSubmit={submit('quote')}>
          <label>{booking?'Full quote (Rs)':'Items before delivery (Rs)'}<input name="amount" type="number" step=".01" min=".01" max="1000000" required/></label>
          <label>Quote details<textarea required name="details" maxLength={500} placeholder="Include terms, availability and cancellation rules"/></label>
          {send('Send quote')}
        </form>:o.status==='quoted'?<p>Waiting for customer approval.</p>:
        o.status==='pending'&&o.kind==='food'?button('prepare','Start preparing'):
        o.status==='preparing'?button('pack','Ready for pickup'):
        o.status==='pending'&&o.kind==='medicine'?<form className="svc" onSubmit={submit('pack')}>
          {o.prescription&&<>
            <label>Reviewing pharmacist<input name="pharmacist" required minLength={3} maxLength={100}/></label>
            <label className="svc-check"><input type="checkbox" name="verified" required/>The pharmacist has verified the original prescription directly and approved dispensing this order.</label>
          </>}
          {send(o.prescription?'Record approval and release':'Ready for pickup')}
        </form>:booking&&o.status==='ready'?<form className="svc" onSubmit={submit('confirm')}>
          <label>Provider<input required maxLength={100} name="provider" defaultValue={o.business}/></label>
          <label>Provider phone<input required name="contact" type="tel" maxLength={25} defaultValue={o.businessPhone}/></label>
          <label>Provider confirmation reference<input name="reference" minLength={3} maxLength={80} required/></label>
          <label className="svc-check"><input type="checkbox" name="verified" required/>I verified the price, availability and reference with the provider.</label>
          {send('Confirm booking')}
        </form>:booking&&o.status==='confirmed'?completeAfter(o)<=feed.data.now?button('complete','Mark completed'):<p>Completion opens at {stamp(completeAfter(o))}.</p>:
        o.drivers?.length?<form className="svc" onSubmit={submit('assign')}>
          <label>Delivery driver<select required name="driverId" defaultValue=""><option value="">Choose driver</option>
            {o.drivers.map(d=><option value={d.id} key={d.id}>{d.name} · {d.plate}{d.onRide?' · On a ride':''}</option>)}
          </select></label>{send(assigned?'Reassign driver':'Assign driver')}
        </form>:o.drivers?<p>No eligible drivers yet. Refresh to check again.</p>:null}
      {!merchant&&<DeliveryRecovery o={o} move={move} busy={feed.busy}/>}
      {!merchant && assigned && button('release','Release driver','svc-alt')}
      {o.status==='cancellation'&&<form className="svc" onSubmit={submit('keep')}>
        <label>Reason if provider cannot cancel<input name="reason" maxLength={180} required/></label>
        {send('Keep booking and notify customer')}
      </form>}
      {(!merchant||!assigned)&&(!merchant||o.status!=='delivering')&&<details>
        <summary>{o.status==='delivering'?'Record return':o.status==='cancellation'?'Confirm cancellation':'Decline or cancel'}</summary>
        <form className="svc" onSubmit={submit(o.status==='delivering'?'returned':'decline')}>
          <label>Reason for customer<input required name="reason" maxLength={180}/></label>
          {['confirmed','cancellation'].includes(o.status)&&<label className="svc-check"><input type="checkbox" name="verified" required/>The provider confirmed cancellation.</label>}
          {o.status==='delivering'&&<label className="svc-check"><input type="checkbox" required/>Order returned, no cash collected. Returned items will stay out of stock.</label>}
          <button className="svc-danger" disabled={feed.busy}>Confirm {o.status==='delivering'?'return':'cancellation'}</button>
        </form>
      </details>}
    </>}
  </OrderCard>
}

export function ListingShelf({store,editing,edit,feed,merchant}) {
  return <>
    {!editing&&<button className="svc-btn" onClick={()=>edit(fresh())}><Plus size={16}/>Add {listingName[store.kind]}</button>}
    {editing&&<ListingEditor key={store.id+editing.id} store={store} record={editing} merchant={merchant} feed={feed} close={()=>edit(null)}/>}
    <div className="svc-grid">{store.products.map(p=><article key={p.id} className="svc-card">
      <small>{p.category} · {p.enabled?'Listed':'Hidden'}{p.prescription?' · Prescription required':''}</small>
      <h3>{p.name}</h3><span>{p.unit}</span>
      {p.at&&<p>{p.origin} → {p.destination} · {stamp(p.at)}</p>}
      {calendarKinds.includes(store.kind)?<ListingDetails kind={store.kind} p={p}/>:<div className="svc-row"><b>{amount(p.price)}</b>{stockName[store.kind]} · {p.stock}</div>}
      <button className="svc-alt" onClick={()=>{feed.clear();edit(p)}}>Edit listing</button>
    </article>)}</div>
  </>
}

export function BusinessDesk({kind,feed,merchant=false}) {
  const [selected,select]=useState('')
  const [tab,setTab]=useState('Active')
  const [editing,edit]=useState(null)
  const {stores=[],orders=[]}=feed.data??{}
  const store=selected?stores.find(s=>s.id===selected):stores[0]
  // An approval can prepend a new business during a background refresh.
  // Keep the operator on the business they are currently reviewing.
  useEffect(()=>{if(!selected&&store)select(store.id)},[selected,store?.id])
  const {active:current,history,total}=businessOrders(orders,store?.id)
  const menu=store?.kind==='food'?'Menu':'Listings'
  const change=t=>{feed.clear();edit(null);setTab(t)}
  const create=()=>{change('Business');edit(fresh())}
  const newBusiness=editing&&tab==='Business'&&!editing.revision
  const name=merchant?(store?.kind==='food'?'Restaurant dashboard':'Business overview'):serviceNames[kind]
  return <section className="svc">
    <div className="svc-row"><h2 className="business-title"><Store size={22}/> {name}</h2><RefreshOrders feed={feed}/></div>
    {!merchant&&<div className="svc-row"><span>Businesses · {stores.length}</span><button className="svc-btn" disabled={!feed.data||feed.busy} onClick={create}><Plus size={16}/>Add business</button></div>}
    <FeedStatus feed={feed}/>
    {selected&&!store&&stores.length>0&&<button className="svc-alt" onClick={()=>{select('');change('Active')}}>View available businesses</button>}
    {merchant&&feed.data?.pendingApproval&&<p className="svc-info" role="status"><strong>Waiting for admin approval</strong>Your Roam account is registered. Contact the fleet admin to confirm your identity. The business will appear here after approval.</p>}
    {feed.data&&!store&&!newBusiness&&!feed.data.pendingApproval&&<p className="svc-info">{merchant?'Your Roam account is ready. Ask the fleet admin to link your account email to your business.':'Add a business to start. You can manage it yourself or give access to a registered merchant account.'}</p>}
    {newBusiness?<BusinessEditor kind={kind} record={editing} feed={feed} close={()=>{select('');edit(null);setTab('Active')}}/>:store&&<>
      <label>Business<select value={store.id} disabled={feed.busy} onChange={e=>{change('Active');select(e.target.value)}}>
        {stores.map(s=><option key={s.id} value={s.id}>{s.name} · {businessNames[s.kind]} · {s.enabled?'Open':'Closed'}</option>)}
      </select></label>
      <div className="svc-info">
        <strong>{store.name} · {store.enabled?'Open':'Closed'}</strong>
        <span>{store.address} · {store.phone}</span>
        {!merchant&&<small>{store.pendingManager?'Merchant access pending':store.email?'Manager · '+store.email:'Managed by admin'}</small>}
        <div className="svc-row"><span>{current.length} active · {history.length} past</span>{store.kind!=='property'&&<b>{amount(total)} fulfilled</b>}</div>
      </div>
      {!merchant&&store.pendingManager&&tab==='Active'&&<PendingManager key={store.id+':'+store.revision+':'+store.pendingManager.id} store={store} feed={feed}/>}
      <div className="svc-tabs">{['Active','History',menu,...(!merchant?['Business']:[])].map(t=>
        <button key={t} disabled={feed.busy} aria-pressed={tab===t} onClick={()=>change(t)}>{t}</button>)}</div>
      {tab==='Business'?<BusinessEditor key={store.id+store.revision} kind={kind} record={store} feed={feed} close={()=>{edit(null);setTab('Active')}}/>:
        ['Menu','Listings'].includes(tab)?<ListingShelf store={store} editing={editing} edit={edit} feed={feed} merchant={merchant}/>:<>
          {!(tab==='Active'?current:history).length&&<p className="svc-card">No {tab==='Active'?'active':'past'} requests for this business.</p>}
          <div className="svc-grid">{(tab==='Active'?current:history).map(o=><Work key={o.id+':'+o.revision} o={o} feed={feed} merchant={merchant}/>)}</div>
        </>}
    </>}
  </section>
}
