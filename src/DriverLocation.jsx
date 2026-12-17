import { useEffect, useMemo, useState } from 'react'
import { CarFront, MapPin, TriangleAlert } from 'lucide-react'
import { awayFromRoad, maxAccuracy, positionLifetime, sharingLead } from '../shared/arrival.mjs'
import { dispatch } from './dispatch.js'
import { liveClock } from './time.js'
import './driver-location.css'

// Sharing permission is scoped to this visible dashboard, driver and assignment.
// A page reload or a different role never silently opts back in to GPS.
export function ShareDriverLocation({ride,auth}) {
  const {key,token}=auth
  const {id,locationVersion=0}=ride
  const [consent,setConsent]=useState()
  const [revoked,setRevoked]=useState(0)
  const [notice,setNotice]=useState('')
  const [stopping,setStopping]=useState(false)
  const version=Math.max(locationVersion,revoked)
  const enabled=consent===version
  const active=enabled || (ride.sharingLocation && locationVersion>=revoked)
  const [now,setNow]=useState(Date.now)
  const early=ride.status==='accepted' && ride.plan.when>now+sharingLead
  useEffect(()=>{
    if (!early) return
    const timer=setInterval(()=>setNow(Date.now()),15_000)
    return ()=>clearInterval(timer)
  },[early])

  useEffect(()=>{
    if (!enabled || early) return
    let disposed=false
    let busy=false
    let next=0
    const available=()=>!disposed && !document.hidden && navigator.onLine
    function fail(e) {
      busy=false
      if (disposed) return
      if (e?.code===1 || !navigator.geolocation) {
        setConsent(undefined)
        setNotice('Allow location access in your browser to share your position.')
      } else setNotice('Waiting for a reliable GPS reading. Retrying automatically.')
    }
    function update() {
      if (!available()) {
        if (!disposed) setNotice('Updates paused. Keep this dashboard visible and online.')
        return
      }
      if (busy || Date.now()<next) return
      busy=true
      next=Date.now()+12_000
      try {
        navigator.geolocation.getCurrentPosition(async ({coords,timestamp})=>{
          if (!available()) {busy=false;return}
          const {latitude:lat,longitude:lon,accuracy}=coords
          if (!(accuracy>0 && accuracy<=maxAccuracy) || Math.abs(Date.now()-timestamp)>15_000) return fail()
          try {
            await dispatch({action:'location',live:true,shareWithAdmin:true,version,id,key,token,lat,lon,accuracy})
            if (available()) setNotice('Location shared at '+liveClock.format(Date.now())+' PKT.')
          } catch (e) {
            if (disposed) return
            if ([401,403,404,409].includes(e.status)) {
              setConsent(undefined)
              setNotice(e.message)
            } else setNotice('Location update delayed. Retrying automatically.')
          } finally {busy=false}
        },fail,{enableHighAccuracy:true,timeout:10_000,maximumAge:0})
      } catch {fail()}
    }
    update()
    const timer=setInterval(update,15_000)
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
  },[enabled,early,version,id,key,token])

  async function stop() {
    setConsent(undefined)
    setStopping(true)
    try {
      await dispatch({action:'location',live:true,stop:true,version,id,key,token})
      setRevoked(version+1)
      setNotice('Live location stopped.')
    } catch {
      setNotice('Couldn’t confirm the stop. This device paused updates. Reconnect and check again.')
    } finally {setStopping(false)}
  }
  if (early) return null
  return <section className="eta-share driver-gps" aria-label="Live driver location">
    <div><MapPin size={17} aria-hidden/>Live location</div>
    <p>The booking rider and Roam admins can see your location as you approach pickup and during this ride. It appears on the admin map and stays off trip links. Keep this dashboard visible. Updates expire after one minute.</p>
    {active && !enabled && !stopping && <p>A recent location is visible. This tab is not sending updates.</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="eta-options">
      {!enabled && <button disabled={stopping} onClick={()=>{setNotice('Getting your location…');setConsent(version)}}>
        Share live location
      </button>}
      {(active || stopping) && <button disabled={stopping} onClick={stop}>{stopping ? 'Stopping…' : 'Stop live location'}</button>}
    </div>
  </section>
}

export function useDriverMap(ride) {
  const [road,setRoad]=useState()
  const [,tick]=useState(0)
  const until=ride?.positionClock+positionLifetime
  useEffect(()=>{
    if (!Number.isFinite(until)) return
    const expire=()=>tick(n=>n+1)
    const timeout=setTimeout(expire,Math.max(0,Math.ceil(until-performance.now())))
    document.addEventListener('visibilitychange',expire)
    return ()=>{clearTimeout(timeout);document.removeEventListener('visibilitychange',expire)}
  },[until])
  const point=until>performance.now() ? ride?.driverPosition : undefined
  const riding=ride?.status==='riding'
  const away=useMemo(()=>riding && awayFromRoad(point,road),[riding,point?.lat,point?.lon,point?.accuracy,road])
  const [first,setFirst]=useState()
  const trip=ride && ride.id+':'+(ride.matchRound??0)+':'+(ride.routeVersion??0)
  const at=point?.at
  // Multiple dashboard polls may carry the exact same fix. Require two
  // distinct, recent outliers and discard the first when sharing lapses.
  useEffect(()=>{
    setFirst(previous=>!away ? undefined : previous?.trip===trip && at>=previous.at && at-previous.last<positionLifetime
      ? {...previous,last:at} : {trip,at,last:at})
  },[trip,at,away])
  const warn=away && first?.trip===trip && at-first.at>=10_000 && at-first.last<positionLifetime
  return {point,road,setRoad,warn}
}

export function DriverMapStatus({tracking,riding}) {
  const {point,road,warn}=tracking
  return <section className={'driver-map-status'+(point?' is-live':'')} aria-label="Driver location">
    <strong><CarFront size={17} aria-hidden/>{point ? 'Live driver location' : 'Driver location unavailable'}</strong>
    {point ? <p>Green car on the map · {liveClock.format(point.at)} PKT · Accurate to about {point.accuracy} m</p>
      : <p>Your driver can share a live position. Updates disappear after one minute.</p>}
    {riding && point && !road && <p>Route alerts need a road map and are currently unavailable.</p>}
    {riding && point && road && !warn && <p>Route checks are approximate. GPS errors and detours can affect them.</p>}
    {warn && <div role="alert" className="driver-route-warning">
      <strong><TriangleAlert size={18} aria-hidden/>Possible route deviation</strong>
      <p>Recent locations are over 500 m from the suggested route. GPS errors or a detour may explain this. Check with your driver if safe. Use Emergency SOS if you need help. Roam hasn’t contacted anyone.</p>
    </div>}
  </section>
}
