import { useEffect, useState } from 'react'
import { Clock3, Navigation, Radio } from 'lucide-react'
import { arrivalState, maxAccuracy, maxMinutes, sharingLead } from '../shared/arrival.mjs'
import { dispatch, DispatchError } from './dispatch.js'
import { timeLabel } from './rides.js'
import { clock } from './time.js'
import './arrival.css'

function useClock() {
  const [now,setNow] = useState(Date.now)
  useEffect(()=>{
    const tick = () => setNow(Date.now())
    const timer = window.setInterval(tick,5000)
    document.addEventListener('visibilitychange',tick)
    return ()=>{
      clearInterval(timer)
      document.removeEventListener('visibilitychange',tick)
    }
  },[])
  return now
}

export function Arrival({ride}) {
  const now = useClock()
  if (ride.status !== 'accepted') return null
  const {arrival,plan:{when}} = ride
  const state = arrivalState(arrival,now)
  const live = state === 'live'
  const scheduled = when !== null && when > now
  let title = scheduled ? timeLabel(when) : 'Waiting for an ETA'
  let note = 'Your driver can send an estimate or share live updates.'
  if (scheduled && when > now + sharingLead) note = 'ETA updates open 30 minutes before pickup.'
  else if (state === 'stale') {
    title = 'ETA updates paused'
    note = 'Waiting for a fresh estimate. You can message your driver.'
  } else if (state === 'elapsed' || (!arrival && when && when <= now)) {
    title = 'Waiting for arrival'
    note = 'The pickup time has passed. Check with your driver for an update.'
  } else if (arrival) {
    // The newest dispatch sample may be newer than the last clock tick.
    const minutes = Math.ceil((arrival.at-Math.max(now,arrival.updatedAt))/60_000)
    title = 'About ' + minutes + ' min · ' + clock.format(arrival.at) + ' PKT'
    note = live ? 'Based on driver distance. Traffic may change this estimate.' : 'Estimated by your driver at ' + clock.format(arrival.updatedAt) + ' PKT.'
  }
  return <section className={'pickup-eta' + (live ? ' eta-live' : '')} aria-label="Driver arrival estimate">
    <div>{live ? <Radio size={16} aria-hidden/> : <Clock3 size={16} aria-hidden/>}
      {live ? 'Live pickup ETA' : scheduled && !arrival ? 'Scheduled pickup' : 'Pickup estimate'}
    </div>
    <strong role="status">{title}</strong>
    <p>{note}</p>
  </section>
}

// Single fixes refresh stationary estimates while keeping GPS polling
// scoped to a visible, connected driver dashboard and this assignment.
function useLiveArrival(id, {key,token}) {
  const [enabled,setEnabled] = useState(false)
  const [message,setMessage] = useState('')
  const [sending,setSending] = useState(false)
  useEffect(()=>{
    if (!enabled) return
    if (!navigator.geolocation) {
      setMessage('Location is unavailable. Enter your ETA instead.')
      setEnabled(false)
      return
    }
    let cancelled = false
    let pending = false
    let next = 0
    const available = () => !cancelled && !document.hidden && navigator.onLine
    function refresh() {
      if (!available()) {
        if (!cancelled) setMessage('Updates paused. Keep this tab visible and online.')
        return
      }
      if (pending || Date.now() < next) return
      pending = true
      next = Date.now() + 20_000
      navigator.geolocation.getCurrentPosition(async position=>{
        pending = false
        if (!available()) return
        const {latitude:lat,longitude:lon,accuracy} = position.coords
        if (accuracy > maxAccuracy || Math.abs(Date.now()-position.timestamp) > 15_000) {
          setMessage('Waiting for a more accurate location. Retrying automatically.')
          return
        }
        pending = true
        setSending(true)
        try {
          await dispatch({action:'location',key,token,id,lat,lon,accuracy})
          if (available()) setMessage('Sharing a distance-based estimate. Keep this tab visible.')
        } catch (reason) {
          if (cancelled) return
          if (reason instanceof DispatchError && [400,401,403,404,409].includes(reason.status)) {
            setEnabled(false)
            setMessage(reason.message)
          } else setMessage('ETA update failed. Retrying automatically.')
        } finally {
          pending = false
          if (!cancelled) setSending(false)
        }
      },error=>{
        pending = false
        if (cancelled) return
        if (error.code === 1) {
          setEnabled(false)
          setMessage('Location blocked. Enter an ETA or allow location access.')
        } else setMessage('Waiting for location. Retrying automatically.')
      },{enableHighAccuracy:true,timeout:10_000,maximumAge:5_000})
    }
    refresh()
    const timer = window.setInterval(refresh,20_000)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('online',refresh)
    window.addEventListener('offline',refresh)
    return ()=>{
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('online',refresh)
      window.removeEventListener('offline',refresh)
    }
  },[enabled,key,token,id])
  return {enabled,setEnabled,message,setMessage,sending}
}

export function ShareArrival({ride,auth}) {
  const now = useClock()
  const {when} = ride.plan
  if (ride.status !== 'accepted' || (when && when > now + sharingLead)) return null
  return <SharingControls key={ride.id} ride={ride} auth={auth}/>
}

function SharingControls({ride,auth}) {
  const {id} = ride
  const [manual,setManual] = useState(false)
  const [saving,setSaving] = useState(false)
  const {enabled,setEnabled,message,setMessage,sending} = useLiveArrival(id,auth)
  const busy = saving || sending
  async function update(change) {
    if (busy) return
    setEnabled(false)
    setSaving(true)
    try {
      await dispatch({action:'location',...auth,id,...change})
      setManual(false)
      setMessage('minutes' in change ? 'ETA sent to the rider.' : 'ETA sharing stopped.')
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'Couldn’t update your ETA. Please retry.')
    } finally {setSaving(false)}
  }

  return <section className="eta-share" aria-label="Share arrival estimate">
    <div><Navigation size={17} aria-hidden/>Pickup estimate</div>
    <p>Share your location with Roam for this pickup or enter minutes. Your rider sees only the estimate.</p>
    {message && <p role="status">{message}</p>}
    {manual ? <form onSubmit={e=>{
      e.preventDefault()
      void update({minutes:Number(new FormData(e.currentTarget).get('minutes'))})
    }}>
      <label><input name="minutes" type="number" inputMode="numeric" min="1" max={maxMinutes} required autoFocus/>min</label>
      <button disabled={busy}>Send ETA</button>
      <button disabled={busy} type="button" onClick={()=>setManual(false)}>Back</button>
    </form> : <div className="eta-options">
      {enabled ? <button disabled={busy} onClick={()=>void update({stop:true})}>Stop sharing</button> :
        <button disabled={busy} onClick={()=>{setMessage('Getting location…');setEnabled(true)}}>Share live ETA</button>}
      {!enabled && <button disabled={busy} onClick={()=>setManual(true)}>Enter minutes</button>}
      {!enabled && ride.arrival && <button disabled={busy} onClick={()=>void update({stop:true})}>Clear ETA</button>}
    </div>}
  </section>
}
