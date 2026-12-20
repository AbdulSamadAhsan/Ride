import {BusinessDesk,DeliveryRecovery} from '../../src/BusinessDesk.jsx'
import {marketKinds} from '../../shared/market-kinds.mjs'
import {useState} from 'react'
import {Ambulance,ShoppingBasket,Plus} from 'lucide-react'
import {OrderCard,amount,finished,useOrders,FeedStatus,RefreshOrders} from '../../src/OrderCards.jsx'
import {serviceRequest,AccessError} from './client.js'

const cents=value=>Math.round(Number(value)*100)
const freshId=()=>crypto.randomUUID().replaceAll('-','')
function Store({feed}) {
  const [editing,setEditing]=useState(null)
  const {shop,products}=feed.data
  const saveShop=e=>{
    e.preventDefault()
    const f=new FormData(e.currentTarget)
    feed.run({action:'saveGroceryShop',address:f.get('address'),fee:cents(f.get('fee')),enabled:f.has('enabled'),
      revision:shop.revision},'Store settings saved.')
  }
  const saveProduct=async e=>{
    e.preventDefault()
    const f=new FormData(e.currentTarget)
    if(await feed.run({action:'saveGroceryProduct',id:editing.id,revision:editing.revision,name:f.get('name'),
      unit:f.get('unit'),category:f.get('category'),price:cents(f.get('price')),stock:Number(f.get('stock')),
      enabled:f.has('enabled')},'Product saved.'))setEditing(null)
  }
  return <>
    <form className="svc-form" onSubmit={saveShop} key={shop.revision}>
      <div className="svc-row"><h3>Store settings</h3><b>{shop.enabled?'Open':'Closed'}</b></div>
      <div className="svc-split">
        <label>Store pickup address<input name="address" required maxLength={180} defaultValue={shop.address}/></label>
        <label>Delivery fee (Rs)<input type="number" name="fee" required min="0" max="100000" step="0.01" defaultValue={shop.fee/100}/></label>
      </div>
      <label className="svc-check"><input type="checkbox" name="enabled" defaultChecked={shop.enabled}/>Accept catalog orders and custom lists</label>
      <button className="svc-btn" disabled={feed.busy}>Save store settings</button>
    </form>
    <div className="svc-row"><h3>Products · {products.length}</h3>
      <button className="svc-btn" onClick={()=>setEditing({id:freshId(),revision:0,enabled:true})}><Plus size={17}/>Add product</button>
    </div>
    {editing&&<form className="svc-form" key={editing.id} onSubmit={saveProduct}>
      <h3>{editing.revision?'Edit product':'New product'}</h3>
      <div className="svc-split">
        <label>Product name<input name="name" required maxLength={60} defaultValue={editing.name}/></label>
        <label>Category<input name="category" required maxLength={32} placeholder="Produce" defaultValue={editing.category}/></label>
        <label>Unit or pack size<input name="unit" required maxLength={30} defaultValue={editing.unit} placeholder="1 kg"/></label>
        <label>Price per unit (Rs)<input name="price" required type="number" min=".01" max="1000000" step=".01" defaultValue={editing.price?editing.price/100:''}/></label>
        <label>Units in stock<input name="stock" type="number" min="0" max="1000000" required defaultValue={editing.stock}/></label>
      </div>
      <label className="svc-check"><input type="checkbox" name="enabled" defaultChecked={editing.enabled}/>List in store</label>
      <div className="svc-actions"><button className="svc-btn" disabled={feed.busy}>Save product</button>
        <button className="svc-alt" type="button" onClick={()=>setEditing(null)}>Cancel</button></div>
    </form>}
    <div className="svc-grid">{products.map(p=><div className="svc-card" key={p.id}>
      <small>{p.category} · {p.enabled?'Listed':'Hidden'}</small>
      <h3>{p.name} · {p.unit}</h3><div className="svc-row"><strong>{amount(p.price)}</strong>{p.stock} in stock</div>
      <button className="svc-alt" onClick={()=>setEditing(p)}>Edit product</button>
    </div>)}</div>
  </>
}
function Operations({o,feed}) {
  const medical=o.kind==='ambulance'
  const expired=medical && o.pickupAt<=feed.data.now && ['requested','quoted','ready'].includes(o.status)
  const move=(step,fields={})=>feed.run({action:'manageService',step,revision:o.revision,id:o.id,...fields},'Request updated.')
  const submit=step=>event=>{
    event.preventDefault()
    const fields=Object.fromEntries(new FormData(event.currentTarget))
    if(step==='quote')fields.amount=cents(fields.amount)
    if(step==='confirm')fields.durationMinutes=Number(fields.durationMinutes)
    move(step,fields)
  }
  return <OrderCard o={o}>
    {expired?<p className="svc-error">The requested time has passed. Contact the customer and close the request.</p>:
      o.status==='requested'?<form className="svc" onSubmit={submit('quote')}>
        <label>{medical?'Transport quote (Rs)':'Grocery subtotal (Rs)'}<input type="number" name="amount" required min=".01" step=".01" max="1000000"/></label>
        <label>Quote details<textarea name="details" required maxLength={500} placeholder={medical?'Provider and transport included':'Items, quantities and prices. Delivery fee is added automatically.'}/></label>
        <button className="svc-btn" disabled={feed.busy}>Send quote for approval</button>
      </form>:o.status==='quoted'?<p>Waiting for customer approval.</p>:
      medical && o.status==='ready'?<form className="svc" onSubmit={submit('confirm')}>
        <label>Ambulance provider<input name="provider" required maxLength={100}/></label>
        <label>Provider phone<input type="tel" name="contact" required maxLength={25}/></label>
        <label>Vehicle description<input name="vehicle" required maxLength={60} placeholder="White ambulance"/></label>
        <div className="svc-split">
          <label>Number plate<input name="plate" required minLength={2} maxLength={20} placeholder="ABC-123"/></label>
          <label>Expected minutes<input type="number" name="durationMinutes" required min="1" max="1440" step="1" defaultValue="60"/></label>
        </div>
        <small>Reserve this vehicle for the full transfer. After pickup it stays unavailable until you mark the transfer complete.</small>
        <label className="svc-check"><input type="checkbox" required/>I verified the provider and confirmed vehicle availability for this pickup.</label>
        <button className="svc-btn" disabled={feed.busy}>Confirm transport</button>
      </form>:o.status==='confirmed'?<button className="svc-btn" disabled={feed.busy} onClick={()=>move('start')}>Mark passenger picked up</button>:
      o.status==='transporting'?<button className="svc-btn" disabled={feed.busy} onClick={()=>move('complete')}>Complete transport</button>:
      o.drivers?.length?<form className="svc" onSubmit={submit('assign')}>
        <label>Delivery driver<select name="driverId" required defaultValue=""><option value="">Choose driver</option>
          {o.drivers.map(d=><option key={d.id} value={d.id}>{d.name} · {d.plate}{d.onRide?' · On a ride':''}</option>)}
        </select></label>
        <button className="svc-btn" disabled={feed.busy}>{o.status==='assigned'?'Reassign driver':'Assign driver'}</button>
      </form>:o.drivers?<p>No eligible ride drivers. Refresh after a driver is available.</p>:null}
    <DeliveryRecovery o={o} move={move} busy={feed.busy}/>
    {o.status==='delivering'&&<details>
      <summary>Record return to store</summary>
      <form className="svc" onSubmit={submit('returned')}>
        <label>Reason for return<input required name="reason" maxLength={180}/></label>
        <label className="svc-check"><input type="checkbox" required/>The store received all goods back and no cash was collected. Restore catalog stock.</label>
        <button className="svc-danger" disabled={feed.busy}>Confirm return</button>
      </form>
    </details>}
    {['assigned','collecting'].includes(o.status)&&<button className="svc-alt" disabled={feed.busy} onClick={()=>move('release')}>Release driver before pickup</button>}
    {['requested','ready','assigned','collecting','confirmed','quoted'].includes(o.status)&&<details>
      <summary>Decline or cancel</summary>
      <form className="svc" onSubmit={submit('decline')}>
        <label>Reason for customer<input required name="reason" maxLength={180}/></label>
        <button className="svc-danger" disabled={feed.busy}>Confirm cancellation</button>
      </form>
    </details>}
  </OrderCard>
}
export function ServiceDesk({access,logout,kind}) {
  const [tab,setTab]=useState('Active')
  const feed=useOrders(async body=>{
    try{return await serviceRequest({...body,key:access,kind})}
    catch(e){if(e instanceof AccessError)logout();throw e}
  },'adminServices',tab==='Active')
  if(marketKinds.includes(kind))return <BusinessDesk feed={feed} kind={kind}/>
  const grocery=kind==='grocery',Icon=grocery?ShoppingBasket:Ambulance
  const list=feed.data?.orders?.filter(o=>finished(o)===(tab==='History'))??[]
  return <section className="svc">
    <div className="svc-row"><h1><Icon size={27}/> {grocery?'Groceries':'Ambulance'}</h1><RefreshOrders feed={feed}/></div>
    <p className="svc-muted">{grocery?'Manage orders, quote custom lists and assign drivers. Cash is collected at delivery and settled separately.':
      'Scheduled non-emergency transfers only. Verify the provider and vehicle directly before confirming each booking. Payment is made to the provider.'}</p>
    <div className="svc-tabs">{['Active','History',...(grocery?['Store']:[])].map(t=>
      <button key={t} aria-pressed={tab===t} onClick={()=>{feed.clear();setTab(t)}}>{t}</button>)}</div>
    <FeedStatus feed={feed}/>
    {feed.data&&(tab==='Store'?<Store feed={feed}/>:<>
      {grocery&&!feed.data.shop.enabled&&tab==='Active'&&<p className="svc-info">New orders are closed. Open Store to set a pickup address, fee and products.</p>}
      {!list.length?<p className="svc-card">{tab==='Active'?'No active requests.':'No past requests.'}</p>:
        <div className="svc-grid">{list.map(o=><Operations key={o.id+o.revision} o={o} feed={feed}/>)}</div>}
    </>)}
  </section>
}
