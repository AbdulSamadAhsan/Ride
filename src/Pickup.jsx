import {tr} from './language.mjs'
import { useRef, useState } from 'react'
import { ArrowRight, Check, ChevronRight, KeyRound, MapPin, ShieldCheck } from 'lucide-react'
import { asciiDigits } from '../shared/phone.mjs'
import { Modal } from './Shared.jsx'
import './pickup.css'

function OptionsForm({value, update, close, forGuest}) {
  const [note,setNote] = useState(value.pickupNote ?? '')
  const [pin,setPin] = useState(!!value.requirePin)
  return <Modal title="Pickup options" close={close}>
    <form className="pickup-form" onSubmit={e=>{
      e.preventDefault()
      update({pickupNote:note.trim(),requirePin:pin})
      close()
    }}>
      <label htmlFor="pickup-note">{tr('Pickup note')}</label>
      <textarea dir="auto" id="pickup-note" value={note} maxLength={200} rows={3} autoComplete="off"
        placeholder="Meet me at the blue doors by the main entrance."
        onChange={e=>setNote(e.target.value.replace(/[\u0000-\u001f\u007f-\u009f]/g,' '))}/>
      <div className="pickup-hint"><span>{tr('Only your assigned driver sees this note.')}</span><span>{note.length}/200</span></div>
      <label className="pin-choice">
        <ShieldCheck size={22} aria-hidden/>
        <span><strong>{tr('Require a start PIN')}</strong>
          <small>After a driver accepts, you’ll get a four-digit code. {forGuest
            ? 'Use Share start PIN to send it privately to your passenger.'
            : 'Give it to your driver in person to start the ride.'}</small>
        </span>
        <input type="checkbox" aria-label={tr('Require a start PIN')} checked={pin} onChange={e=>setPin(e.target.checked)}/>
      </label>
      <button type="submit" className="primary">{tr('Save pickup options')} <Check size={18}/></button>
    </form>
  </Modal>
}

export function PickupSettings({value,update,forGuest}) {
  const [editing,setEditing] = useState(false)
  return <>
    <button className="pickup-settings" type="button" aria-label={tr('Pickup options')} aria-haspopup="dialog" onClick={()=>setEditing(true)}>
      <MapPin size={19} aria-hidden/>
      <span><strong>{tr('Pickup options')}</strong>
        <small>{value.pickupNote || tr(value.requirePin ? 'No pickup note' : 'Add a note or a start PIN')}</small>
      </span>
      {value.requirePin && <b><ShieldCheck size={15}/>{tr('PIN on')}</b>}
      <ChevronRight size={18} aria-hidden/>
    </button>
    {editing && <OptionsForm value={value} update={update} forGuest={forGuest} close={()=>setEditing(false)}/>}
  </>
}

export function PickupInfo({ride,driver=false}) {
  if (!['searching','accepted','arrived'].includes(ride.status)) return null
  return <>
    {ride.pickupNote && <div className="pickup-instruction">
      <MapPin size={18} aria-hidden/><div><b>{tr('Pickup note')}</b><span dir="auto">{ride.pickupNote}</span></div>
    </div>}
    {!driver && ride.pinRequired && <div className="pickup-code">
      <div><b><ShieldCheck size={17} aria-hidden/>{tr('Start PIN')}</b>
        <span>{tr(ride.status==='searching' ? 'Your code will appear when a driver accepts.' :
          ride.guest ? 'Send this PIN only to your passenger. They should tell the driver in person after checking the plate.' :
          'Check the plate first. Share this code only in person.')}</span>
      </div>
      {ride.startPin && <strong aria-label={ride.startPin.split('').join(' ')}>{ride.startPin}</strong>}
    </div>}
    {driver && ride.pinRequired && ride.status==='accepted' && <div className="pickup-pin-notice">
      <ShieldCheck size={17}/>{tr('Ask the rider for their PIN at pickup.')}
    </div>}
  </>
}

export function StartPin({pending,start}) {
  const input = useRef(null)
  const [pin,setPin] = useState('')
  const [error,setError] = useState('')
  return <form className="start-pin" autoComplete="off" onSubmit={async e=>{
    e.preventDefault()
    if (pending || pin.length!==4) return
    setError('')
    const failure = await start(pin)
    if (failure) {
      setError(failure)
      setPin('')
      requestAnimationFrame(()=>input.current?.focus())
    }
  }}>
    <div><label htmlFor="start-pin"><KeyRound size={18}/>{tr('Start PIN')}</label>
      <input ref={input} id="start-pin" placeholder="0000" inputMode="numeric" maxLength={4} pattern="[0-9]{4}"
        required value={pin} onChange={e=>{setPin(asciiDigits(e.target.value).replace(/\D/g,'')); setError('')}}/>
    </div>
    <p>{tr('Ask the rider for their four-digit code in person.')}</p>
    {error && <p className="error" role="alert">{error}</p>}
    <button type="submit" className="primary" disabled={pending || pin.length!==4}>
      {pending ? 'Checking PIN…' : <>{tr('Start ride')} <ArrowRight size={19}/></>}
    </button>
  </form>
}
