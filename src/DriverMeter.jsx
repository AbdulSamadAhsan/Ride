import { useEffect, useState } from 'react'
import { ArrowRight, Gauge, Square } from 'lucide-react'
import { canServeAirport } from '../shared/airport.mjs'
import { dispatch } from './dispatch.js'
import { StartPin } from './Pickup.jsx'
import { tr } from './language.mjs'
import './driver-meter.css'

// The meter requires a fresh fix for billing. This never opts the driver in
// to sharing their live position on the rider or dispatcher map.
export function meterPosition(timeout=10_000) {
  let timer
  return new Promise((resolve,reject)=>{
    const fail=error=>reject(new Error(error?.code===1 || !navigator.geolocation
      ? 'Allow location access on this device to start a metered ride.'
      : 'Waiting for a more accurate GPS reading. Check your signal and try again.'))
    if(!navigator.geolocation)return fail()
    // Browser GPS timeouts may exclude permission prompts. Never leave a
    // driver waiting indefinitely to stop the clock at drop-off.
    timer=setTimeout(fail,timeout+500)
    navigator.geolocation.getCurrentPosition(({coords,timestamp})=>{
      const {latitude:lat,longitude:lon,accuracy}=coords
      if(!Number.isFinite(lat) || !Number.isFinite(lon) || !(accuracy>0 && accuracy<=50) ||
        !(Math.abs(Date.now()-timestamp)<=15_000))return fail()
      resolve({lat,lon,accuracy})
    },fail,{enableHighAccuracy:true,maximumAge:0,timeout})
  }).finally(()=>clearTimeout(timer))
}

export function MeterTerms({ride}) {
  const restricted=!canServeAirport(ride.plan.vehicle,ride.category)
  const active=ride.status==='riding'
  if(active&&!restricted)return null
  return <div className="dr-meter-terms">
    {!active && <p>{tr('Confirm the destination with the passenger. The amounts below start at the minimum and update with GPS distance and trip time.')}</p>}
    {restricted && <strong>{tr('No airport drop-offs in this category.')}</strong>}
  </div>
}

export function MeterStart({ride,pending,act}) {
  const [error,setError]=useState('')
  async function start(pin) {
    setError('')
    const failure=await act('start',ride.id,pin)
    if(ride.pinRequired)return failure
    if(failure)setError(failure)
  }
  return <div className="dr-meter-start">
    <p>{tr('Starting uses GPS for billing until you stop the meter. Keep the driver screen open and online. Live location sharing is separate.')}</p>
    {error && <p role="alert" className="error">{error}</p>}
    {ride.pinRequired ? <StartPin start={start} pending={pending}/> :
      <button type="button" className="primary" disabled={pending} onClick={()=>start()}>
        {pending ? tr('Checking GPS…') : <>{tr('Start ride')} <ArrowRight size={18}/></>}
      </button>}
  </div>
}

function useMeterFixes({id,meter},{key,token},pending) {
  const [notice,setNotice]=useState('')
  const running=!!meter&&!meter.stoppedAt&&!pending
  useEffect(()=>{
    if(!running)return
    let disposed=false
    let sending=false
    let next=0
    async function sample() {
      if(disposed||sending||Date.now()<next)return
      if(!navigator.onLine) {
        setNotice('Offline. Reconnect to resume GPS updates.')
        return
      }
      sending=true
      // Leave room for interval jitter while suppressing duplicate fixes
      // from an online or visibility event just before the next tick.
      next=Date.now()+8_000
      try {
        const fix=await meterPosition()
        if(disposed)return
        await dispatch({action:'meterFix',id,key,token,fix})
        if(!disposed)setNotice('')
      } catch(error) {
        if(disposed)return
        // A new tab or recent start may already have an accepted fix.
        if(error.status===429)return
        setNotice('GPS update missed. Check your connection and allow precise location. Retrying automatically.')
      } finally {sending=false}
    }
    if(Date.now()-meter.startedAt>=10_000)sample()
    const timer=setInterval(sample,10_000)
    document.addEventListener('visibilitychange',sample)
    window.addEventListener('online',sample)
    return ()=>{
      disposed=true
      clearInterval(timer)
      document.removeEventListener('visibilitychange',sample)
      window.removeEventListener('online',sample)
    }
  },[id,key,token,meter?.startedAt,running])
  return running && notice
}

export function DriverMeter({ride,auth,act,pending}) {
  const {meter}=ride
  const [confirm,setConfirm]=useState(false)
  const [error,setError]=useState('')
  const notice=useMeterFixes(ride,auth,pending)
  if(!meter)return <p className="dr-hint" role="status">{tr('Checking the meter…')}</p>
  const stopped=!!meter.stoppedAt
  async function stop() {
    if(pending)return
    setError('')
    const failure=await act('stopMeter',ride.id)
    if(failure)setError(failure)
  }
  return <section className="dr-meter" aria-label={tr('Trip meter')}>
    <strong><Gauge size={19} aria-hidden/>{tr(stopped?'Meter stopped':'Meter running')}</strong>
    <dl>
      <div><dt>{tr('GPS distance')}</dt><dd dir="ltr">{meter.km.toFixed(1)} km</dd></div>
      <div><dt>{tr('Trip time billed')}</dt><dd dir="ltr">{meter.minutes} min</dd></div>
    </dl>
    {meter.gap && <p className="dr-meter-warning">{tr('GPS gap flagged for review. Only recorded distance and elapsed time count.')}</p>}
    {notice && <p className="dr-meter-warning" role="status">{tr(notice)}</p>}
    {!stopped && <>
      {error && <p role="alert" className="error">{error}</p>}
      {confirm ? <>
        <p>{tr('At the final stop? This ends distance and time charges. You’ll still need the end OTP to complete the ride.')}</p>
        <button className="primary" type="button" disabled={pending} onClick={stop}>{tr(pending?'Stopping…':'Confirm stop')}</button>
        <button className="secondary" type="button" disabled={pending} onClick={()=>{setError('');setConfirm(false)}}>{tr('Keep running')}</button>
      </> : <>
        <p>{tr('Keep the driver screen open and online for GPS billing. Stop the meter when parked at drop-off.')}</p>
        <button className="primary" type="button" disabled={pending} onClick={()=>setConfirm(true)}>
          <Square size={16} aria-hidden/> {tr('Stop meter')}
        </button>
      </>}
    </>}
  </section>
}
