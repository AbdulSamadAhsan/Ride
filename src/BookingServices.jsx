import {RoundTripDetails} from './RoundTrip.jsx'
import {useEffect,useMemo,useState} from 'react'
import {Clock3,Mail,Minus,Package,Phone,Plus,ShoppingBag} from 'lucide-react'
import {estimateTrip,routePoints} from '../shared/fare.mjs'
import {maxRentalHours,minimumRentalHours,packages,serviceError} from '../shared/services.mjs'
import {money} from './Earnings.jsx'
import {ratesFor} from './rides.js'
import {pickupStamp} from './time.js'
import './booking-services.css'

const duration=hours=>hours+' hour'+(hours===1?'':'s')
const icons={envelope:Mail,bag:ShoppingBag,box:Package}

function RentalOptions({value,plan,onChange,disabled}) {
  const {hours}=value
  const minimum=minimumRentalHours(plan)
  const {minutes,km}=estimateTrip(routePoints(plan))
  const hourly=ratesFor(plan).perMinuteCents*60
  const update=next=>onChange({type:'rental',hours:next})
  const error=serviceError(value,plan)
  return <section className="booking-service" aria-label="Hourly rental">
    <div className="service-heading"><Clock3 size={18} aria-hidden/>Rental duration</div>
    <div className="rental-duration">
      <button type="button" aria-label="Remove an hour" disabled={disabled||hours<=minimum} onClick={()=>update(hours-1)}>
        <Minus size={18} aria-hidden/>
      </button>
      <select aria-label="Rental hours" value={hours} disabled={disabled} onChange={e=>update(Number(e.target.value))}>
        {Array.from({length:maxRentalHours},(_,i)=>
          <option key={i} value={i+1} disabled={i+1<minimum}>{duration(i+1)}</option>)}
      </select>
      <button type="button" aria-label="Add an hour" disabled={disabled||hours>=maxRentalHours} onClick={()=>update(hours+1)}>
        <Plus size={18} aria-hidden/>
      </button>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="rental-price" aria-live="polite">
      <span>{hours} × {money(hourly)} per hour</span>
      <strong>{money(hours*hourly)}</strong>
    </div>
    <p>Your route covers {km} km and takes about {minutes} minutes. The fare includes the full rental time, base fare, distance and applicable charges.</p>
    <p>Your rental starts when the trip begins. The price stays the same if you finish early. Book again if you need more time.</p>
  </section>
}

function ParcelOptions({value,onChange,plan,disabled}) {
  const {description='',recipient='',phone='',size='box',confirmed=false}=value
  const update=fields=>onChange({...value,confirmed:false,...fields})
  const error=serviceError(value,plan)
  if(plan.riders!==1)return <p className="rs-note" role="status">{error}</p>
  return <section className="booking-service" aria-label="Parcel delivery">
    <div className="service-heading"><Package size={19} aria-hidden/>What are you sending?</div>
    <div className="parcel-type" role="group" aria-label="Parcel size">
      {Object.entries(packages).map(([key,label])=>{
        const Icon=icons[key]
        return <button type="button" key={key} aria-pressed={size===key} disabled={disabled} onClick={()=>update({size:key})}>
          <Icon size={19} aria-hidden/>{label}
        </button>
      })}
    </div>
    <label>Parcel contents
      <input value={description} maxLength={100} required autoComplete="off" disabled={disabled}
        onChange={e=>update({description:e.target.value})} placeholder="e.g. Two books"/>
    </label>
    <label>Recipient’s first name
      <input value={recipient} maxLength={40} required autoComplete="off" disabled={disabled}
        onChange={e=>update({recipient:e.target.value})} placeholder="First name"/>
    </label>
    <label>Recipient’s phone
      <input value={phone} type="tel" maxLength={30} required autoComplete="off" disabled={disabled}
        onChange={e=>update({phone:e.target.value})} placeholder="03XX XXXXXXX"/>
    </label>
    <label className="parcel-confirm">
      <input type="checkbox" checked={confirmed} required disabled={disabled} onChange={e=>update({confirmed:e.target.checked})}/>
      <span>The recipient agrees to share their contact details with the assigned driver. My parcel fits the vehicle and contains no dangerous, illegal or prohibited items.</span>
    </label>
    {confirmed && error && <p className="error" role="alert">{error}</p>}
    <p>Send the parcel without a passenger at the normal route fare. Arrange any cash due with the recipient. Share the end OTP only after they confirm delivery.</p>
  </section>
}

export function BookingServices(props) {
  if(props.value?.type==='rental')return <RentalOptions {...props}/>
  if(props.value?.type==='parcel')return <ParcelOptions {...props}/>
  return null
}

// Keep the timer on dispatch time, including when the device clock is wrong.
// Finishing early or late never changes the price or bypasses the final OTP.
function RentalClock({service}) {
  const {hours,startedAt,serverNow}=service
  const until=startedAt+hours*3600000
  const deadline=useMemo(()=>performance.now()+(until-(serverNow??Date.now())),[until,serverNow])
  const [now,setNow]=useState(()=>performance.now())
  useEffect(()=>{
    const tick=()=>setNow(performance.now())
    tick()
    const timer=window.setInterval(tick,1000)
    document.addEventListener('visibilitychange',tick)
    return ()=>{
      clearInterval(timer)
      document.removeEventListener('visibilitychange',tick)
    }
  },[deadline])
  const left=Math.min(hours*60,Math.max(0,Math.ceil((deadline-now)/60000)))
  return <div>
    <p role="timer">{left?'Reserved until '+pickupStamp(until)+' · '+left+' min left':'Booked time ended. Finish at a safe stop using the end OTP.'}</p>
    <progress aria-label="Rental time used" value={Math.max(0,hours*60-left)} max={hours*60}/>
  </div>
}

export function ServiceDetails({ride,driver=false}) {
  const {service,status}=ride
  if(service?.type==='roundTrip')return <RoundTripDetails ride={ride} driver={driver}/>
  const active=['searching','accepted','arrived','riding'].includes(status)
  if(service?.type==='rental')return <section className="booked-service" aria-label="Hourly rental">
    <div className="service-heading"><Clock3 size={18} aria-hidden/>Hourly rental · {duration(service.hours)}</div>
    {status==='riding' && Number.isSafeInteger(service.startedAt) ? <RentalClock service={service}/> :
      active && <p>The clock starts when the trip begins. The fare covers the reserved time and the booked route.</p>}
  </section>
  if(service?.type!=='parcel')return null
  const assigned=active && status!=='searching'
  const visible=driver?assigned:active
  return <section className="booked-service" aria-label="Parcel delivery">
    <div className="service-heading"><Package size={18} aria-hidden/>Parcel delivery · {packages[service.size]??'Parcel'}</div>
    {visible && service.recipient && <>
      <p><bdi>{service.description}</bdi> for <strong><bdi>{service.recipient}</bdi></strong></p>
      {service.phone && (driver ?
        <a className="parcel-call" href={'tel:'+service.phone}><Phone size={16} aria-hidden/>Call recipient · <bdi>{service.phone}</bdi></a> :
        <p>Phone ending in {service.phone.slice(-4)} · {assigned?'Shared with driver':'Shared once assigned'}</p>)}
    </>}
    {active && <p>{driver ? assigned ? status==='riding'
      ? 'Give the parcel to the recipient before entering their delivery OTP.'
      : 'Check the contents and packaging with the sender before starting.'
      : 'No passenger. Contact details appear after acceptance.'
      : status==='riding' ? 'Share the end OTP privately with the recipient after delivery.' :
        'Check the vehicle and plate before handing over the parcel.'}</p>}
  </section>
}
