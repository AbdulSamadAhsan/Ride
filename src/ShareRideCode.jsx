import { useEffect, useRef, useState } from 'react'
import { Clock3, Copy, Share2, ShieldCheck } from 'lucide-react'
import { activeKey } from './dispatch.js'
import { Modal } from './Shared.jsx'
import { liveClock } from './time.js'
import './end-ride.css'

export function useHideRideCode(conceal) {
  useEffect(()=>{
    const hidden=()=>{if(document.hidden) conceal()}
    const switched=(event)=>{if(event.key===activeKey || event.key===null) conceal()}
    document.addEventListener('visibilitychange',hidden)
    window.addEventListener('pagehide',conceal)
    window.addEventListener('storage',switched)
    return ()=>{
      document.removeEventListener('visibilitychange',hidden)
      window.removeEventListener('pagehide',conceal)
      window.removeEventListener('storage',switched)
    }
  },[conceal])
}

export function OtpValue({code,seconds}) {
  return <div className="end-otp-value">
    <strong aria-label={code.digits.split('').join(' ')}>{code.digits}</strong>
    <span role="timer"><Clock3 size={15} aria-hidden/>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')} left</span>
  </div>
}

export function ShareRideCode({name,code,parcel,close}) {
  const [feedback,setFeedback]=useState('')
  const [busy,setBusy]=useState(false)
  const panel=useRef(null)
  const native=typeof navigator.share==='function'
  const start=code.kind==='start'
  const label=start ? 'PIN' : 'OTP'

  // Only send the code and instructions, never the passenger or trip details.
  async function send(copy) {
    if (busy || document.hidden || (!start && Date.now()>=code.until)) return
    setBusy(true)
    setFeedback('')
    try {
      if (copy) {
        await navigator.clipboard.writeText(code.digits)
        setFeedback(label+' copied. Send it in a private message.')
      } else {
        await navigator.share({
          text:start
            ? 'Roam start PIN '+code.digits+'. At pickup, check the vehicle and number plate before giving this PIN to your driver in person.'
            : parcel ? 'Roam delivery OTP '+code.digits+'. Give it to the driver only after receiving your parcel. It expires at '+liveClock.format(code.expiresAt)+' PKT.'
            : 'Roam end ride OTP '+code.digits+'. Give it to your driver only at your final stop. It expires at '+liveClock.format(code.expiresAt)+' PKT.',
        })
      }
    } catch (err) {
      if (copy) {
        const digits=panel.current?.querySelector('.end-otp-value strong, .start-pin-value strong')
        if (digits) window.getSelection()?.selectAllChildren(digits)
        setFeedback('Select the '+(start?'four':'six')+' digits above and copy them manually.')
      } else {
        setFeedback(err instanceof Error && err.name==='AbortError'
          ? 'Sharing cancelled.' : 'Sharing is unavailable. Copy the '+label+' instead.')
      }
    } finally {setBusy(false)}
  }

  return <Modal title={start?'Share start PIN':'Share end OTP'} close={close}>
    <div className={'share-ride-code '+(start?'share-start-pin':'share-end-otp')} ref={panel}>
      <p>Share only with <strong><bdi>{name}</bdi></strong>{start
        ? ' in a private message.' : parcel ? ' after they confirm receipt of the parcel.' : ' after they confirm they’ve reached their final stop.'}</p>
      {start ? <div className="start-pin-value">
        <strong aria-label={code.digits.split('').join(' ')}>{code.digits}</strong>
      </div> : <OtpValue code={code} seconds={code.seconds}/>}
      <p className="share-otp-warning"><ShieldCheck size={19} aria-hidden/>
        {start ? 'This PIN lets the driver start the ride. Ask your passenger to check the vehicle and number plate first.'
          : 'This code lets the driver complete the ride and collect any wallet payment.'}</p>
      {native && <button type="button" className="primary" disabled={busy} onClick={()=>send(false)}>
        <Share2 size={18} aria-hidden/>Share via app
      </button>}
      <button type="button" className={native?'secondary':'primary'} disabled={busy} onClick={()=>send(true)}>
        <Copy size={18} aria-hidden/>Copy {label}
      </button>
      {feedback && <p role="status">{feedback}</p>}
    </div>
  </Modal>
}
