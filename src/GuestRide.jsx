import {guestBalance} from '../shared/totals.mjs'
import {beforeReturn} from '../shared/round-trip.mjs'
import { useCallback, useRef, useState } from 'react'
import { Banknote, Check, ChevronRight, Phone, Share2, ShieldCheck, UserRound, UserRoundPlus } from 'lucide-react'
import { Modal } from './Shared.jsx'
import { ShareRideCode, useHideRideCode } from './ShareRideCode.jsx'
import { activeRide } from './dispatch.js'
import { money } from './Earnings.jsx'
import { phoneInput } from '../shared/phone.mjs'
import {tr} from './language.mjs'
import './guest-ride.css'

function GuestForm({guest,update,close}) {
  const [name,setName]=useState(guest?.name ?? '')
  const [phone,setPhone]=useState(guest?.phone ?? '')
  const [permission,setPermission]=useState(!!guest?.phone)
  const [error,setError]=useState('')
  const nameRef=useRef(null)
  const phoneRef=useRef(null)

  function submit(event) {
    event.preventDefault()
    const firstName=name.trim()
    const number=phoneInput(phone)
    if (!firstName || firstName.length>40 || /[\u0000-\u001f\u007f-\u009f]/.test(firstName)) {
      setError('Enter the passenger’s first name.')
      nameRef.current?.focus()
      return
    }
    if (phone.trim() && !number) {
      setError('Use 03XX XXXXXXX for a Pakistani mobile, enter an international number or leave it blank.')
      phoneRef.current?.focus()
      return
    }
    if (number && !permission) return setError('Confirm you have permission or remove the phone number.')
    update({name:firstName,...(number && {phone:number})})
  }

  return <Modal title="Book for someone else" close={close}>
    <form className="guest-form" autoComplete="off" onSubmit={submit}>
      <p>The assigned driver will see the passenger’s name. Before confirming, choose whether to use your wallet or have the passenger pay the driver.</p>
      <label>Passenger’s first name
        <input ref={nameRef} required maxLength={40} autoComplete="off" placeholder="First name"
          value={name} onChange={e=>{setName(e.target.value);setPermission(false);setError('')}}/>
      </label>
      <label>Passenger’s phone <span>(optional)</span>
        <input ref={phoneRef} type="tel" maxLength={30} autoComplete="off" placeholder="+92 3XX XXXXXXX"
          value={phone} onChange={e=>{setPhone(e.target.value);setPermission(false);setError('')}}/>
      </label>
      {phone.trim() && <label className="guest-permission">
        <input type="checkbox" checked={permission} required onChange={e=>{setPermission(e.target.checked);setError('')}}/>
        <span>I have the passenger’s permission to share their number with the assigned driver for this ride.</span>
      </label>}
      <div className="guest-reminder">
        <ShieldCheck size={19} aria-hidden/>
        <span>Use Share trip for the route and driver details. If you require a start PIN, you can share it privately once a driver accepts. Use Share end OTP at the final stop.</span>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      <div>
        <button type="submit" className="primary"><Check size={18} aria-hidden/>{guest ? 'Save changes' : 'Use passenger details'}</button>
        {guest && <button type="button" className="secondary" onClick={()=>update()}><UserRound size={17} aria-hidden/>Book for myself</button>}
      </div>
    </form>
  </Modal>
}

export function GuestChoice({guest,update,disabled}) {
  const [editing,setEditing]=useState(false)
  return <>
    <button type="button" disabled={disabled} className={'guest-choice'+(guest?' guest-chosen':'')}
      aria-haspopup="dialog" onClick={()=>setEditing(true)}>
      <UserRoundPlus size={19} aria-hidden/>
      {guest ? <span>
        Booking for <bdi>{guest.name}</bdi>
        <small>{guest.phone ? 'Driver can call ••• '+guest.phone.slice(-4) : 'No phone shared'} · Edit</small>
      </span> : <span>Book for someone else</span>}
      <ChevronRight size={18} aria-hidden/>
    </button>
    {editing && <GuestForm guest={guest} close={()=>setEditing(false)}
      update={value=>{setEditing(false);update(value)}}/>}
  </>
}

function GuestStartPin({name,pin}) {
  const [sharing,setSharing]=useState(false)
  const close=useCallback(()=>setSharing(false),[])
  useHideRideCode(close)
  return <>
    <button className="share-code-trigger" type="button" aria-haspopup="dialog" onClick={()=>setSharing(true)}>
      <Share2 size={17} aria-hidden/>Share start PIN
    </button>
    {sharing && <ShareRideCode name={name} code={{kind:'start',digits:pin}} close={close}/>}
  </>
}

export function GuestTrip({ride}) {
  const {guest,status}=ride
  if (!guest) return null
  const due = guestBalance(ride)
  const awaitingReading=ride.meter?.mode==='odometer' && !ride.meter.confirmed
  const metering=ride.plan?.pickupOnly && !ride.meter?.stoppedAt
  return <section className="guest-trip">
    <strong><UserRound size={18} aria-hidden/><span>Booked for <bdi>{guest.name}</bdi></span></strong>
    {activeRide(ride) && <>
      {ride.splitFare && <small><Banknote size={15} aria-hidden/>
        <span>Each passenger pays their own share at drop-off by wallet or cash. You cover any unpaid shares.</span>
      </small>}
      {due !== undefined && <small><Banknote size={15} aria-hidden/>
        <span>{awaitingReading ? <>{tr(ride.meter.proposal?'Proposed passenger balance':'Passenger balance before distance')} · {money(due)}</>
          : metering ? <>{status==='riding'?'Passenger balance so far':'Minimum passenger balance'} · {money(due)}. Your passenger pays the final balance at drop-off.</>
          : beforeReturn(ride.service) ? <>Passenger balance so far · {money(due)}. Pay any additional waiting charge in cash at drop-off.</>
          : ride.service?.reservedWaitMinutes!=null ? <>Estimated passenger balance · {money(due)}. Check the final fare after the ride ends.</>
          : due ? <>Passenger pays {money(due)} {ride.walletReservedCents ? 'in cash' : 'in cash or by transfer'} at drop-off.</>
          : 'Your wallet covers the fare. No payment due at drop-off.'}</span>
      </small>}
      {guest.phone && <small><Phone size={14} aria-hidden/>Phone ending in {guest.phone.slice(-4)} · {ride.driver ? 'Shared with driver' : 'Shared once matched'}</small>}
      <p>{status==='searching' ? 'Once a driver accepts, use Share trip to send your passenger the route and vehicle details.' :
        awaitingReading ? tr('Check both odometer readings with your passenger. Approve the distance and fare before sharing the end OTP.') :
        status==='riding' && metering ? 'You can share the end OTP after the driver stops the meter.' :
        status==='riding' && beforeReturn(ride.service) ? 'You can share the end OTP after the return leg starts.' :
        status==='riding' ? 'The trip link never includes the OTP. Use Share end OTP to send it privately to your passenger at the final stop.' :
        'Use Share trip to send your passenger the route and vehicle details. If enabled, GPS shows this device’s location.'}</p>
      {ride.pinRequired && status==='searching' && <p>You can share the start PIN once a driver accepts.</p>}
      {ride.pinRequired && (status==='accepted' || status==='arrived') && ride.startPin &&
        <GuestStartPin key={ride.id} name={guest.name} pin={ride.startPin}/>}
    </>}
  </section>
}
