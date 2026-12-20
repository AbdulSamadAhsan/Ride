import {tr} from './language.mjs'
import {LanguageSwitch} from './Language.jsx'
import { help } from '../shared/help.mjs'
import { pickupFields, pickupTimestamp } from '../shared/pakistan-time.mjs'
import { Support } from './Support.jsx'
import { useLayoutEffect, useId, useRef, useState } from 'react'
import { ArrowLeft, CalendarClock, Check, ChevronDown, Clock3, Headset, Minimize2, X } from 'lucide-react'
import { vehicles } from './rides.js'
import { money } from './Earnings.jsx'
import { WaitingRate } from './Waiting.jsx'
import { canServeAirport } from '../shared/airport.mjs'

export function Logo() {
  return <a href="#ride" className="logo" aria-label="Roam home"><img width="39" height="35" src="/roam.svg" alt=""/>Roam</a>
}

export function HelpButton({onClick}) {
  return <button type="button" className="help" aria-haspopup="dialog" onClick={onClick}>
    <Headset size={19} aria-hidden="true"/>{tr('Help')}
  </button>
}

export function Car({ index, template = vehicles[index]?.template }) {
  return <span aria-hidden="true" className={'car vehicle-' + (template ?? 0)} />
}

const rateLabel = (paisa) => money(paisa).replace(/\.00$/, '')

export function RideRates({category,driver=false}) {
  const fixed=Object.values(category.intercityFares??{})
  if(category.fixedIntercity && fixed.length===1)return <span className="ride-rates">
    <span><span>Fixed city fare</span> <strong>{rateLabel(fixed[0])}</strong></span>
    <WaitingRate category={category} driver={driver}/>
  </span>
  return <span className="ride-rates">
    <span><span>{tr('Base fare')}</span> <strong>{rateLabel(category.baseCents)}</strong></span>
    <span><span>{tr('Per km')}</span> <strong>{rateLabel(category.perKmCents)}</strong></span>
    <span><span>{tr('Per minute')}</span> <strong>{rateLabel(category.perMinuteCents)}</strong></span>
    {!!category.zoneName && <span>{category.zoneName} · {category.areaPercent>0?'+':''}{category.areaPercent}%</span>}
    {!!category.surgePercent && <span>Peak pricing +{category.surgePercent}% included</span>}
    <WaitingRate category={category} driver={driver}/>
  </span>
}

// Book again closes the receipt and My rides together. Release the body scroll
// lock only after the last dialog closes, regardless of effect cleanup order.
let openDialogs = 0
let previousOverflow = ''
export function Modal({ title, close, back, minimize, children }) {
  const modal = useRef(null)
  const labelId = useId()
  useLayoutEffect(() => {
    const dialog = modal.current
    dialog.showModal()
    if (openDialogs === 0) previousOverflow = document.body.style.overflow
    openDialogs++
    document.body.style.overflow = 'hidden'
    return () => {
      dialog.close()
      openDialogs--
      if (!openDialogs) document.body.style.overflow = previousOverflow
    }
  }, [])
  return (
    <dialog aria-labelledby={labelId} ref={modal} onCancel={e => {e.preventDefault(); e.stopPropagation(); close()}}
      onClick={e => {if (e.target === e.currentTarget) close()}}>
      <div className="modal-wrap">
        <div className="modal-header">
          {back && <button className="circle" aria-label={tr('Go back')} onClick={back}><ArrowLeft size={20}/></button>}
          <h2 id={labelId}>{tr(title)}</h2>
          <button className="circle" aria-label={tr(minimize ? 'Minimize call' : 'Close')} onClick={close}>
            {minimize ? <Minimize2 size={18}/> : <X size={20}/>}
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

export function TimePicker({ when, select }) {
  const [now, setNow] = useState(!when)
  const start = pickupFields(when ?? Math.ceil((Date.now() + 1800000) / 900000) * 900000)
  const windowMs = 30 * 86_400_000
  const [date, setDate] = useState(start.slice(0, 10))
  const [time, setTime] = useState(start.slice(11))
  const [error, setError] = useState('')
  return <form className="time-form" onSubmit={e => {
    e.preventDefault()
    if (now) return select(null)
    const choice = pickupTimestamp(date,time)
    if (!Number.isFinite(choice) || choice <= Date.now())
      return setError('Choose a valid time in the future.')
    if (choice > Date.now() + windowMs) return setError('Choose a pickup within the next 30 days.')
    select(choice)
  }}>
    <button type="button" className="time-row" aria-pressed={now} onClick={() => setNow(true)}>
      <Clock3 size={20}/>{tr('Pickup now')}{now && <Check size={20}/>}
    </button>
    <button type="button" className="time-row" aria-pressed={!now} onClick={() => setNow(false)}>
      <CalendarClock size={20}/>{tr('Schedule for later')}{!now && <Check size={20}/>}
    </button>
    {!now && <>
      <div className="date-row">
        <label>Date<input type="date" required min={pickupFields(Date.now()).slice(0, 10)}
          max={pickupFields(Date.now()+windowMs).slice(0,10)}
          value={date} onChange={e => { setDate(e.target.value); setError('') }}/></label>
        <label>Time (PKT)<input type="time" required value={time} onChange={e => { setTime(e.target.value); setError('') }}/></label>
      </div>
      {error && <div role="alert" className="error">{error}</div>}
      <p className="note">Pickups use Pakistan Standard Time (UTC+5). You can book up to 30 days ahead.</p>
    </>}
    <button className="primary">Set pickup time</button>
  </form>
}

export function CarDetail({ index, riders, airport, onChoose, changeRiders, editRoute }) {
  const vehicle = vehicles[index]
  const fits = (v,i) => v.seats >= riders && (!airport || canServeAirport(i,v))
  const choice = fits(vehicle,index) ? index : vehicles.findIndex(fits)
  return <>
    <div className="car-scene" style={{backgroundColor: vehicle.color}}><Car index={index}/></div>
    <h3>{vehicle.description} · Up to {vehicle.seats}</h3>
    <p>{vehicle.story}</p>
    {!canServeAirport(index,vehicle) && <p className="note">This category is unavailable for airport trips.</p>}
    <div className="category-rates">
      <RideRates category={vehicle}/>
      <p>{vehicle.minimumCents > 0 && <>Minimum fare {rateLabel(vehicle.minimumCents)}. </>}Rates exclude {vehicle.riderCommissionPercent ? vehicle.riderCommissionPercent+'% commission, ' : ''}{vehicle.riderGstPercent}% GST and {vehicle.riderInsurancePercent}% insurance.
        {canServeAirport(index,vehicle) && <> Airport fee · {vehicle.riderAirportPercent}% of the fare before tax.</>}
      </p>
    </div>
    {choice < 0 ? <NoMatchingRides riders={riders} airport={airport} changeRiders={changeRiders} editRoute={editRoute}/> : <>
      {choice !== index && <p className="note">{vehicles[choice].title} can take all {riders} riders on this trip.</p>}
      <button className="primary choose-category" onClick={() => onChoose(choice)}>
        Choose {vehicles[choice].title}
      </button>
    </>}
  </>
}

export function NoMatchingRides({riders,airport,changeRiders,editRoute}) {
  if (airport && !vehicles.some(v=>canServeAirport(v.id,v))) return <>
    <p className="note" role="status">Airport trips are currently unavailable. Please check back later or choose a route without an airport.</p>
    <button className="primary" onClick={editRoute}>Edit route</button>
  </>
  return <>
    <p className="note" role="status">No {airport ? 'airport ' : ''}ride type fits {riders} riders. Check the rider count or split your group across separate bookings.</p>
    <button className="primary" onClick={changeRiders}>Change rider count</button>
  </>
}

export function Help({role='rider'}) {
  return <>
    <LanguageSwitch/>
    <Support role={role}/>
    <h3>{tr('Frequently asked questions')}</h3>
    <div className="questions">
      {help.map(([label, answer]) => <details key={label}>
        <summary>{label}<ChevronDown size={20}/></summary>
        <p>{answer}</p>
      </details>)}
    </div>
  </>
}
