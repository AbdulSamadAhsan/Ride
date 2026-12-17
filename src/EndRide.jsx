import {tr} from './language.mjs'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Eye, EyeOff, KeyRound, Share2, ShieldCheck } from 'lucide-react'
import { asciiDigits } from '../shared/phone.mjs'
import { dispatch, readToken } from './dispatch.js'
import { Modal } from './Shared.jsx'
import { OtpValue, ShareRideCode, useHideRideCode } from './ShareRideCode.jsx'
import './end-ride.css'

// OTPs belong only to the mounted rider screen. Never attach them to the
// shared ride object, browser storage, status polling or a driver session.
export function RiderEndOtp({id,guest,recipient}) {
  const [code,setCode]=useState()
  const [sharing,setSharing]=useState(false)
  const [seconds,setSeconds]=useState(0)
  const [pending,setPending]=useState(false)
  const [message,setMessage]=useState('')
  const version=useRef(0)

  const conceal=useCallback(()=>{
    ++version.current
    setCode(undefined)
    setSharing(false)
    setPending(false)
  },[])

  useHideRideCode(conceal)
  useEffect(()=>()=>{++version.current},[])

  useEffect(()=>{
    if (!code) return
    function tick() {
      if (!code) return
      const left=Math.ceil((code.until-Date.now())/1000)
      if (left<=0) {
        conceal()
        setMessage('OTP expired. Tap Show OTP for a new code.')
      } else setSeconds(left)
    }
    tick()
    const timer=window.setInterval(tick,500)
    return ()=>clearInterval(timer)
  },[code,conceal])

  async function reveal(forGuest=false) {
    if (pending || document.hidden) return
    if (code && code.until>Date.now()) {
      setSharing(forGuest)
      return
    }
    const request=++version.current
    const token=readToken()
    setPending(true)
    setMessage('')
    const start=Date.now()
    try {
      const {otp,expiresAt,now}=await dispatch({action:'endOtp',id,token})
      if (version.current!==request || token!==readToken() || document.hidden) return
      // Bound the display by server time, including time in transit.
      const until=start+(expiresAt-now)
      if (until<=Date.now()) return setMessage('OTP expired. Tap Show OTP for a new code.')
      setSeconds(Math.ceil((until-Date.now())/1000))
      setCode({digits:otp,until,expiresAt})
      setSharing(forGuest)
    } catch (err) {
      if (version.current===request) setMessage(err instanceof Error ? err.message : 'Couldn’t load the OTP. Try again.')
    } finally {
      if (version.current===request) setPending(false)
    }
  }

  return <section className="end-otp" aria-label={tr('End ride OTP')}>
    <div className="end-otp-heading">
      <strong><ShieldCheck size={20} aria-hidden/>{tr('End ride OTP')}</strong>
      <button disabled={pending} aria-expanded={!!code} onClick={()=>code ? conceal() : reveal()}>
        {code ? <><EyeOff size={17} aria-hidden/>{tr('Hide OTP')}</> :
          pending ? 'Loading…' : <><Eye size={17} aria-hidden/>{tr('Show OTP')}</>}
      </button>
    </div>
    {code && !sharing && <OtpValue code={code} seconds={seconds}/>}
    {guest || recipient ? <>
      {recipient ? <p>Wait until <bdi>{recipient}</bdi> confirms they have the parcel. Share this OTP privately with them to confirm delivery and authorize any wallet payment.</p>
        : <p>Wait until <bdi>{guest.name}</bdi> confirms arrival at the final stop. This OTP authorizes ride completion and any wallet payment.</p>}
      <button className="share-code-trigger" type="button" disabled={pending} aria-haspopup="dialog" onClick={()=>reveal(true)}>
        <Share2 size={17} aria-hidden/>{tr('Share end OTP')}
      </button>
      {code && sharing && <ShareRideCode name={recipient||guest.name} parcel={!!recipient} code={{kind:'end',...code,seconds}} close={conceal}/>}
    </> : <p>{tr('Give this code to your driver only at your final stop. It authorizes ride completion and any wallet payment.')}</p>}
    {message && <p role="alert" className="error">{tr(message)}</p>}
  </section>
}

function VerifyOtp({pending,finish,close,parcel}) {
  const [digits,setDigits]=useState('')
  const [error,setError]=useState('')
  const input=useRef(null)
  const working=useRef(false)
  return <Modal title="End ride OTP" close={()=>{if (!working.current) close()}}>
    <form className="verify-otp" autoComplete="off" onSubmit={async event=>{
      event.preventDefault()
      if (working.current || pending || digits.length!==6) return
      working.current=true
      setError('')
      try {
        const failure=await finish(digits)
        if (failure) {
          setDigits('')
          setError(failure)
          requestAnimationFrame(()=>input.current?.focus())
        }
      } finally {working.current=false}
    }}>
      <p id="otp-instructions">{parcel
        ? 'Hand the parcel to the recipient and ask them for the OTP shared by the sender.'
        : <>Once parked at the final destination, ask the rider to tap <b>{tr('Show OTP')}</b> on their ride screen.</>} The code is valid for five minutes.</p>
      <label htmlFor="end-otp"><KeyRound size={18} aria-hidden/>{tr('Six-digit OTP')}</label>
      <input id="end-otp" ref={input} type="text" inputMode="numeric" autoComplete="off" required
        pattern="[0-9]{6}" placeholder="000000" value={digits} disabled={pending}
        aria-invalid={!!error} aria-describedby={error ? 'otp-error' : 'otp-instructions'}
        onChange={e=>{setError('');setDigits(asciiDigits(e.target.value).replace(/\D/g,'').slice(0,6))}}/>
      {error && <p role="alert" className="error" id="otp-error">{error}</p>}
      <button type="submit" className="primary" disabled={pending || digits.length!==6}>
        {pending ? 'Verifying…' : <>{tr('Verify & complete ride')} <Check size={19} aria-hidden/></>}
      </button>
      <button type="button" className="secondary" disabled={pending} onClick={close}>{tr('Back to ride')}</button>
    </form>
  </Modal>
}

export function FinishRide({pending,finish,parcel}) {
  const [open,setOpen]=useState(false)
  return <>
    <button className="primary" disabled={pending} aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      {parcel?'Confirm delivery':tr('Complete ride')} <ShieldCheck size={19} aria-hidden/>
    </button>
    <p className="end-otp-hint">{parcel?'Ask the recipient for the six-digit OTP after handover.':tr('The rider’s six-digit OTP is required at drop-off.')}</p>
    {open && <VerifyOtp pending={pending} finish={finish} parcel={parcel} close={()=>setOpen(false)}/>}
  </>
}
