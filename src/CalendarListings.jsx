import {useState} from 'react'
import {appointmentSlots,dateInPakistan,dayMs,overlaps,rentalModes,weekdays} from '../shared/market-kinds.mjs'
import {pickupFields,pickupTimestamp} from '../shared/pakistan-time.mjs'
import {amount,stamp} from './OrderCards.jsx'

const names={doctor:'Doctor name',salon:'Treatment name',property:'Property title',rental:'Make, model and year'}
const categories={doctor:'Specialty',salon:'Treatment category',property:'Property type'}
const resources={doctor:'PM&DC registration number',salon:'Stylist name',property:'Viewing agent',rental:'Vehicle ID or plate (internal)'}
const rates={doctor:'Consultation fee',salon:'Service price',property:'Monthly rent'}
const summaries={
  doctor:'Choose a clinic appointment. For emergencies, contact local emergency services. Do not send medical records.',
  salon:'Pick a treatment and a time with the stylist. Pay the salon directly.',
  property:'Viewings are free. Confirm the meeting point and arrange any lease or deposit directly with the owner.',
  rental:'Each day covers 24 hours. Return the vehicle at the pickup time on your return date. Confirm licence, driver availability and deposit terms directly with the provider.',
}
const rate=value=>value?Math.round(Number(value)*100):null
export function calendarFields(f,kind) {
  if(kind==='rental')return {selfPrice:rate(f.get('selfPrice')),chauffeurPrice:rate(f.get('chauffeurPrice'))}
  return {price:rate(f.get('price')),days:f.getAll('days').map(Number),duration:Number(f.get('duration')),
    checked:f.has('checked'),...(kind==='property'&&{bedrooms:Number(f.get('bedrooms'))})}
}
export function CalendarFields({kind,record:p}) {
  const rental=kind==='rental'
  const price=(name,title,required)=><label key={name}>{title} (Rs)<input name={name} type="number" min="0.01" max="10000000" step="0.01" required={required} defaultValue={p[name]?p[name]/100:''}/></label>
  return <>
    <label>{names[kind]}<input name="name" required minLength={2} maxLength={80} defaultValue={p.name}/></label>
    <div className="svc-split">
      {rental?<label>Vehicle type<select name="category" defaultValue={p.category}><option>Car</option><option>Bike</option></select></label>:
        <label>{categories[kind]}<input name="category" required minLength={2} maxLength={48} defaultValue={p.category}/></label>}
      <label>{resources[kind]}<input name="resource" required minLength={2} maxLength={60} defaultValue={p.resource}/></label>
    </div>
    {kind==='doctor'&&<label className="svc-check"><input name="checked" type="checkbox" required/>I checked this doctor’s current PM&DC registration.</label>}
    {kind==='property'&&<div className="svc-split">
      <label>Area and city<input name="area" required minLength={2} maxLength={120} defaultValue={p.area}/></label>
      <label>Bedrooms (0 for a studio)<input type="number" min="0" max="100" name="bedrooms" required defaultValue={p.bedrooms}/></label>
    </div>}
    <label>Listing details<textarea required name="unit" minLength={2} maxLength={100} defaultValue={p.unit}/></label>
    {rental?<><small>One listing per vehicle. Leave either rate blank to offer only one mode.</small>
      <div className="svc-split">{Object.entries(rentalModes).map(([mode,label])=>price(mode+'Price',label+' per day',false))}</div>
    </>:<>
      <div className="svc-split">{price('price',rates[kind],true)}
        <label>Duration (minutes)<input type="number" min="5" max="480" name="duration" required defaultValue={p.duration??30}/></label></div>
      <strong>Weekly availability · PKT</strong>
      <small>Use the same {kind==='doctor'?'PM&DC registration number':resources[kind].toLowerCase()} on each listing to share availability at this business.</small>
      <div className="calendar-week">{[1,2,3,4,5,6,0].map(d=><label key={d}><input type="checkbox" name="days" value={d} defaultChecked={p.days?p.days.includes(d):d!==0}/>{weekdays[d]}</label>)}</div>
      <div className="svc-split">
        <label>Opens<input name="opens" type="time" required defaultValue={p.opens??'09:00'}/></label>
        <label>Closes<input name="closes" type="time" required defaultValue={p.closes??'17:00'}/></label>
      </div>
    </>}
  </>
}
export function ListingDetails({kind,p}) {
  if(kind==='rental')return <>
    {p.resource&&<span>Vehicle ID · {p.resource}</span>}
    {Object.entries(rentalModes).map(([mode,label])=>p[mode+'Price']?<b key={mode}>{label} · {amount(p[mode+'Price'])}/day</b>:null)}
  </>
  return <>
    {p.area&&<span>{p.area} · {p.bedrooms?p.bedrooms+' bedrooms':'Studio'}</span>}
    <span>{kind==='doctor'?'PM&DC ':''}{p.resource} · {p.duration} min</span>
    <span>{p.days.map(d=>weekdays[d]).join(', ')} · {p.opens}–{p.closes} PKT</span>
    <b>{rates[kind]} · {amount(p.price)}</b>
  </>
}

function BookingForm({p,kind,now,busy,submit}) {
  const rental=kind==='rental', viewing=kind==='property'
  const [date,setDate]=useState('')
  const [slot,pick]=useState(null)
  const [mode,changeMode]=useState(p.selfPrice?'self':'chauffeur')
  const [hour,changeHour]=useState('10:00')
  const [until,changeUntil]=useState('')
  const at=rental?pickupTimestamp(date,hour):slot
  const end=pickupTimestamp(until,hour)
  const days=(end-at)/dayMs
  const slots=date&&!rental?appointmentSlots(p,date,now):[]
  const total=rental?p[mode+'Price']*days:viewing?0:p.price
  const within=at>now&&at<=now+365*dayMs&&days>=1&&days<=90
  const valid=rental?within && !overlaps(p.unavailable,at,end):slots.includes(at)
  function send(e) {
    e.preventDefault()
    if(!valid)return
    submit({productId:p.id,listing:p.revision,phone:new FormData(e.currentTarget).get('phone'),at,total,
      ...(rental&&{mode,days})})
  }
  return <form className="svc-form" onSubmit={send}>
    <strong>{p.name}</strong>
    {rental&&<label>Rental mode<select value={mode} onChange={e=>changeMode(e.target.value)} name="mode">
      {Object.entries(rentalModes).map(([m,label])=>p[m+'Price']?<option key={m} value={m}>{label}</option>:null)}
    </select></label>}
    <label>{rental?'Pickup':viewing?'Viewing':'Appointment'} date · PKT
      <input type="date" name="date" min={dateInPakistan(now)} max={dateInPakistan(now+365*dayMs)} required value={date} onChange={e=>{setDate(e.target.value);pick(null)}}/>
    </label>
    {rental?<>
      <div className="svc-split">
        <label>Pickup time · PKT<input name="hour" type="time" required value={hour} onChange={e=>changeHour(e.target.value)}/></label>
        <label>Return date<input name="until" type="date" required value={until} onChange={e=>changeUntil(e.target.value)}
          min={Number.isFinite(at)?dateInPakistan(at+dayMs):dateInPakistan(now)} max={Number.isFinite(at)?dateInPakistan(at+90*dayMs):undefined}/></label>
      </div>
      {p.unavailable.length>0&&<details><summary>Unavailable dates · PKT</summary>
        {p.unavailable.map(([from,to])=><p key={from}>{stamp(from)} – {stamp(to)}</p>)}
      </details>}
      {date&&until&&!valid&&<p className="svc-error">{within?'Already reserved for part of this period. Choose other dates.':'Choose a future pickup and a return 1–90 days later.'}</p>}
    </>:date&&<div className="svc-actions">{slots.length?slots.map(t=>
      <button key={t} type="button" className={slot===t?'svc-btn':'svc-alt'} aria-pressed={slot===t} onClick={()=>pick(t)}>{pickupFields(t).slice(11)}</button>):
      <span>No available times on this date. Choose another day.</span>}</div>}
    {valid&&<div className="svc-info">
      <strong>{stamp(at)}</strong>
      {rental&&<><span>Return · {stamp(end)}</span><span>{days} × {amount(p[mode+'Price'])} · {rentalModes[mode]}</span></>}
      <b>{viewing?'Free viewing · Monthly rent '+amount(p.price):'Pay provider directly · '+amount(total)}</b>
    </div>}
    <label>Contact number<input name="phone" type="tel" required maxLength={25} placeholder="03XX XXXXXXX"/></label>
    <small>Wait for provider confirmation in My bookings before travelling.</small>
    <button className="svc-btn" disabled={!valid||busy}>{rental?'Request rental':viewing?'Request viewing':'Request appointment'}</button>
  </form>
}

export function CalendarBrowse({store,guest,signIn,...props}) {
  const [choice,select]=useState('')
  const [type,filter]=useState('')
  const {kind,products}=store
  const selected=products.find(p=>p.id===choice)
  const list=products.filter(p=>!type||p.category===type)
  return <>
    <p className="svc-info">{summaries[kind]}</p>
    {!products.length?<p>No active listings at this business.</p>:selected?<button className="svc-alt" onClick={()=>select('')}>Change selection</button>:
      <label>Filter by {kind==='rental'?'vehicle':categories[kind].toLowerCase()}<select value={type} onChange={e=>filter(e.target.value)}>
        <option value="">All</option>{[...new Set(products.map(p=>p.category))].map(c=><option key={c}>{c}</option>)}
      </select></label>}
    <div className="market-options">
      {(selected?[selected]:list).map(p=><button type="button" key={p.id} aria-pressed={p===selected} onClick={()=>select(p.id)}>
        <small>{p.category}</small><strong>{p.name}</strong><span>{p.unit}</span>
        <ListingDetails kind={kind} p={p}/>
      </button>)}
    </div>
    {guest?<button className="svc-btn" onClick={signIn}>Sign in to book</button>:
      selected&&<BookingForm key={selected.id+':'+selected.revision} kind={kind} p={selected} {...props}/>}
  </>
}
