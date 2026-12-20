import { useEffect, useRef, useState } from 'react'
import { MapPin } from 'lucide-react'
import { maxAccuracy, sharingLead } from '../shared/arrival.mjs'
import { isPakistanPoint } from '../shared/region.mjs'
import { dispatch } from './dispatch.js'
import { liveClock } from './time.js'

const inWindow=(trip,now)=>trip.status==='boarding' ||
  (trip.status==='scheduled' && now>=trip.departsAt-sharingLead && now<=trip.departsAt+120*60000)
const matches=(run,trip)=>run?.id===trip.id && run.revision===trip.revision
const finalError=e=>[400,401,403,404,409].includes(e.status)
const gpsRequest=(send,{key,token},{id,revision,version},fields)=>
  send({action:'busLocation',key,token,id,revision,version,...fields})

// Consent belongs to this driver dashboard and one specific departure.
// Closing the schedule leaves the dashboard running. Never persist consent
// or a GPS position in browser storage or in a ticket.
export function useBusLocation({key,token},send=dispatch) {
  const [run,setRun]=useState()
  const [notice,setNotice]=useState('')
  const current=useRef()
  function change(next,message='') {
    current.current=next
    setRun(next)
    setNotice(message)
  }

  useEffect(()=>{
    change(undefined)
    return ()=>{current.current=undefined}
  },[key,token])

  function observe(result) {
    const active=current.current
    if (!active || active.mode==='stopping') return
    const trip=result?.trips.find(t=>matches(active,t))
    if (!trip || !inWindow(trip,result.now) || (trip.locationVersion??0)>active.version) change(undefined)
  }

  useEffect(()=>{
    if (run?.mode!=='live' || current.current!==run) return
    let disposed=false, busy=false, next=0, generation=0
    const active=()=>!disposed && current.current===run
    const visible=()=>active() && !document.hidden && navigator.onLine
    function update() {
      if (!active()) return
      if (!visible()) {
        generation++
        setNotice('Updates paused. Keep the driver dashboard visible and online.')
        return
      }
      if (busy || Date.now()<next) return
      const attempt=++generation
      busy=true
      const valid=()=>visible() && attempt===generation
      function failed(e) {
        busy=false
        if (!valid()) return
        if (e?.code===1 || !navigator.geolocation) {
          change({...run,mode:'idle'},'Allow location access in your browser and try again.')
        } else setNotice('Waiting for an accurate GPS position in Pakistan. Retrying automatically.')
      }
      async function uploadPosition({coords,timestamp}) {
        if (!valid()) {busy=false;return}
        const {latitude:lat,longitude:lon,accuracy}=coords
        if (!isPakistanPoint({lat,lon}) || !(accuracy>0 && accuracy<=maxAccuracy) ||
            !Number.isFinite(timestamp) || Math.abs(Date.now()-timestamp)>15000) return failed()
        next=Date.now()+10000
        try {
          await gpsRequest(send,{key,token},run,{lat,lon,accuracy,shareWithFleet:true})
          if (valid()) setNotice('Location shared at '+liveClock.format(Date.now())+' PKT.')
        } catch (reason) {
          if (!active()) return
          if (finalError(reason)) change({...run,mode:'idle'},reason.message)
          else if (valid()) setNotice('Location delayed. Retrying automatically.')
        } finally {busy=false}
      }
      try {
        navigator.geolocation.getCurrentPosition(uploadPosition,failed,{enableHighAccuracy:true,timeout:10000,maximumAge:0})
      } catch {failed({code:1})}
    }
    update()
    const timer=setInterval(update,15000)
    document.addEventListener('visibilitychange',update)
    window.addEventListener('online',update)
    window.addEventListener('offline',update)
    return ()=>{
      disposed=true
      clearInterval(timer)
      document.removeEventListener('visibilitychange',update)
      window.removeEventListener('online',update)
      window.removeEventListener('offline',update)
    }
  },[run,key,token,send])

  function start(trip,version) {
    change({mode:'live',id:trip.id,revision:trip.revision,name:trip.name,version},'Getting your location…')
  }
  async function stop(target) {
    const stopping={...target,mode:'stopping'}
    // Invalidate even an outstanding permission prompt before the request.
    change(stopping,'Stopping location updates…')
    try {
      const {version}=await gpsRequest(send,{key,token},stopping,{stop:true})
      if (current.current===stopping) change({...stopping,version,mode:'idle'},'Bus location stopped.')
    } catch (reason) {
      if (current.current!==stopping) return
      if (finalError(reason)) change({...stopping,mode:'idle'},reason.message)
      else change({...stopping,mode:'retry'},'This device stopped sending. Reconnect and retry to clear the shared position.')
    }
  }
  return {run,notice,observe,start,stop}
}

export function BusLocation({location,trip,now}) {
  const {run,notice,start,stop}=location
  const active=run && run.mode!=='idle'
  if (!active && (!trip || !inWindow(trip,now))) return null
  const same=trip && matches(run,trip)
  const version=Math.max(trip?.locationVersion??0,same?run.version:0)
  const latest=version===(trip?.locationVersion??0)
  const recent=trip?.sharingLocation && latest
  const other=trip?.locationOnOtherDevice && latest
  return <section className="bd-location" data-live={run?.mode==='live'} aria-label="Live bus location">
    <strong><MapPin size={16} aria-hidden/>{active ? 'Bus location · '+run.name : 'Live bus location'}</strong>
    {!active && <p>Enable while parked. The fleet owner and passengers booked or on board this bus can see its location. Each position expires after one minute.</p>}
    {run?.mode==='live' && <p>Keep this driver dashboard visible. Sharing with the fleet owner and this bus’s passengers continues when you close Bus departures.</p>}
    {!active && other && <p>Another device started sharing. Stop bus location before switching to this device.</p>}
    {!active && !other && recent && <p>A recent position is visible. This tab is not sending updates.</p>}
    {(same || active) && notice && <p role="status">{notice}</p>}
    {!active && !other && <button type="button" onClick={()=>start(trip,version)}>Share bus location</button>}
    {(active || recent || other) && <button type="button" disabled={run?.mode==='stopping'} onClick={()=>
      stop(active ? run : {id:trip.id,revision:trip.revision,name:trip.name,version})}>
      {run?.mode==='retry'?'Retry stop':'Stop bus location'}
    </button>}
  </section>
}
