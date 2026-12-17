import {tr} from './language.mjs'
import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Link2, LocateFixed, MapPinned, Radio, Share2, ShieldCheck, Siren } from 'lucide-react'
import { DispatchError } from './dispatch.js'
import { Modal } from './Shared.jsx'
import { liveClock, pickupStamp } from './time.js'
import './trip-safety.css'

export function canShareTrip(ride) {
  return !!ride?.driver && ['accepted','arrived','riding'].includes(ride.status)
}

export function ShareTripButton({show,active,locationStatus}) {
  return <button type="button" className={'trip-share'+(active?' is-on':'')} aria-haspopup="dialog" onClick={show}>
    {active ? <><Radio size={19} aria-hidden="true"/>{locationStatus || 'Sharing trip'}</> :
      <><Share2 size={18} aria-hidden="true"/>{tr('Share trip')}</>}
  </button>
}

// Permission here is specific to this device, this open ride screen and this
// audience. Restoring a link from dispatch never turns location back on.
function useLivePosition(code, change) {
  const [consent,setConsent] = useState('')
  const [notice,setNotice] = useState('')
  const [denied,setDenied] = useState('')
  const [last,setLast] = useState('')
  const enabled = !!code && consent===code
  const update = useRef(change)
  useEffect(()=>{update.current=change},[change])

  useEffect(()=>{
    if (!enabled) {
      setConsent('')
      setLast('')
      setNotice('')
      return
    }
    let disposed = false
    let pending = false
    let attempted = 0
    const locate = () => {
      if (document.hidden || disposed || pending || Date.now()-attempted<12000) return
      attempted = Date.now()
      pending = true
      function unavailable(error) {
        pending = false
        if (!disposed && (error?.code===1 || !navigator.geolocation)) {
          // A later one-time grant for SOS must not resume denied tracking.
          setDenied(code ?? '')
          setConsent('')
          return
        }
        if (!disposed) setNotice('Location unavailable. Check device permissions. Your route and ride status are still shared.')
      }
      try {
        navigator.geolocation.getCurrentPosition(async ({coords,timestamp})=>{
          if (disposed || document.hidden) { pending=false; return }
          if (Date.now() - timestamp > 15000) return unavailable()
          try {
            await update.current({op:'position',lat:coords.latitude,lon:coords.longitude,accuracy:coords.accuracy})
            if (disposed) return
            setLast(liveClock.format(Date.now())+' PKT')
            setNotice('')
          } catch (err) {
            if (!disposed) setNotice(err instanceof DispatchError && err.status===400
              ? err.message : 'Location update delayed. Check your connection and sharing status.')
          } finally {pending=false}
        },unavailable,{enableHighAccuracy:true,maximumAge:0,timeout:10000})
      } catch {unavailable()}
    }
    locate()
    const timer=window.setInterval(locate,15000)
    document.addEventListener('visibilitychange',locate)
    return ()=>{
      disposed = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange',locate)
    }
  },[enabled,code])
  return {
    enabled,notice,last,denied:!!code && denied===code,
    enable:()=>{if (code) {setDenied('');setConsent(code)}},
    disable:()=>setConsent(''),
  }
}

function LinkActions({url}) {
  const [feedback,setFeedback]=useState('')
  const field = useRef(null)
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setFeedback('Link copied')
    } catch {
      field.current?.focus()
      field.current?.select()
      setFeedback('Select and copy the link above.')
    }
  }
  async function send() {
    setFeedback('')
    try {
      await navigator.share({title:'My Roam trip',text:'Follow my trip on Roam.',url})
    } catch (err) {
      if (!(err instanceof Error && err.name==='AbortError')) setFeedback('Couldn’t open sharing. Copy the link instead.')
    }
  }
  return <>
    <label className="trip-url">
      <Link2 size={19} aria-hidden="true"/>
      <input ref={field} aria-label="Live trip link" value={url} readOnly onFocus={e=>e.currentTarget.select()}/>
    </label>
    <div className="trip-link-buttons">
      {typeof navigator.share==='function' && <button onClick={send}><Share2 size={17}/>{tr('Share link')}</button>}
      <button onClick={copy}>{feedback==='Link copied' ? <Check size={18}/> : <Copy size={17}/>}Copy link</button>
    </div>
    {feedback && <p role="status" className="trip-copy">{feedback}</p>}
  </>
}

export function TripSafety({ride,change,emergency,dialog}) {
  const [pending,setPending]=useState(false)
  const [error,setError]=useState('')
  const enabled=canShareTrip(ride)
  const share=enabled ? ride.tripShare : undefined
  const gps=useLivePosition(share?.code,change)
  const [ended,setEnded]=useState(false)
  useEffect(()=>{if (dialog.open) setEnded(false)},[dialog.open])
  async function manage(op) {
    if (pending) return
    setPending(true)
    setEnded(false)
    setError('')
    if (op==='stop') gps.disable()
    try {
      await change({op})
      setEnded(op==='stop')
    } catch {
      setError(op==='stop' ? 'Couldn’t confirm that sharing stopped. The link may still work. Check your connection and try again.'
        : 'Couldn’t confirm the link. Reconnect and check sharing before trying again.')
    } finally {setPending(false)}
  }
  return <>
    <div className="trip-safety-bar">
      <button className="trip-sos" onClick={emergency} aria-haspopup="dialog"><Siren size={19} aria-hidden="true"/>{tr('Emergency SOS')}</button>
      {enabled && <ShareTripButton active={!!share} show={dialog.show}
        locationStatus={gps.enabled && gps.notice ? 'GPS delayed' : gps.enabled && gps.last ? 'Sharing GPS' : undefined}/>}
    </div>
    {enabled && dialog.open && <Modal title="Share live trip" close={dialog.close}>
      <div className="trip-share-sheet">
        {share ? <>
          <div className="trip-share-active" role="status"><Radio size={20}/>Link active</div>
          <p>Anyone with this link can follow your trip until it ends or {pickupStamp(share.expiresAt)}, whichever comes first.</p>
          <LinkActions key={share.code} url={location.origin+'/#trip='+share.code}/>
          <div className="trip-gps">
            <strong><LocateFixed size={19}/>Live location</strong>
            {gps.enabled ? <>
              <p role="status">{gps.notice || (gps.last ? 'Location sent at '+gps.last+'.' : 'Getting your location…')}</p>
              <p>Keep this ride screen open and visible for updates. Leaving it pauses GPS. Your link stays active.</p>
              <button disabled={pending} onClick={gps.disable}>Pause GPS on this device</button>
            </> : <>
              {gps.denied && <p role="status" className="error">Location unavailable. Allow location access in your browser to try again. Your trip link still works.</p>}
              <p>{share.positionAt ? 'The last location stays visible for up to one minute. Other devices may still send updates.' :
                'Add your device’s location for everyone with this link. Keep this ride screen open and visible for updates.'}</p>
              <button disabled={pending} onClick={gps.enable}>Share my live location</button>
            </>}
          </div>
          <button className="secondary trip-revoke" disabled={pending} onClick={()=>manage('stop')}>
            {pending ? 'Stopping…' : 'Stop sharing'}
          </button>
        </> : <>
          {ended && <div className="trip-share-active" role="status"><Check size={19}/>Sharing stopped. The old link no longer works.</div>}
          <p>Send a private link to someone you trust. They can follow your ride without a Roam account.</p>
          <div className="trip-permissions">
            <div><MapPinned size={21}/><div><strong>Route and trip updates</strong><p>Anyone with the link sees your pickup, stops, destination, ride status and group size.</p></div></div>
            <div><ShieldCheck size={21}/><div><strong>Driver and vehicle</strong><p>They see the driver’s name, vehicle and plate. Your PIN, OTP, chat and payments stay private.</p></div></div>
          </div>
          <p>GPS is optional. The link expires when the ride ends or after 12 hours. You can stop sharing sooner.</p>
          <button className="primary" disabled={pending} onClick={()=>manage('start')}><Link2 size={20}/>{pending ? 'Creating…' : tr('Create trip link')}</button>
        </>}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </Modal>}
  </>
}
