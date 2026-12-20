import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import { Link2, Link2Off, LoaderCircle, LockKeyhole, MapPinOff, WifiOff } from 'lucide-react'
import { dispatch, DispatchError } from './dispatch.js'
import { Logo } from './Shared.jsx'
import { RideMap } from './RideMap.jsx'
import { Itinerary } from './Itinerary.jsx'
import { countLabel, timeLabel } from './rides.js'
import { liveClock } from './time.js'
import './follow-trip.css'

const titles = {
  searching:'Searching for a driver',
  accepted:'Ride confirmed',
  arrived:'Driver at pickup',
  riding:'Ride in progress',
}

// Only the most recent visible session may display a response. Clear the view
// before backgrounding so the back/forward cache cannot restore an old trip.
function useTripFeed(token) {
  const [feed,setFeed] = useState({state:'loading'})
  useEffect(()=>{
    if (!/^[a-f0-9]{64}$/.test(token)) {
      setFeed({state:'closed'})
      return
    }
    let session = 0
    let pending = false
    let closed = false
    let expireTrip
    let expirePosition

    function clearTimers() {
      clearTimeout(expireTrip)
      clearTimeout(expirePosition)
    }
    function clearView(state) {
      session++
      pending = false
      clearTimers()
      setFeed({state})
    }
    async function refresh() {
      if (closed || pending || document.hidden) return
      if (!navigator.onLine) return clearView('offline')
      const current = session
      pending = true
      const start = Date.now()
      try {
        const {trip} = await dispatch({action:'followTrip',token})
        if (current !== session) return
        clearTimers()
        // Server timestamps avoid device clock differences. Count request
        // transit time against freshness rather than extending the deadlines.
        const age = Math.max(0,Date.now()-start)
        const remaining = Math.min(20_000,trip.expiresAt-trip.now)-age
        if (remaining <= 0) return clearView('retrying')
        expireTrip = window.setTimeout(()=>setFeed({state:'retrying'}),remaining)
        const gpsRemaining = trip.position ? 60_000-(trip.now-trip.position.at)-age : 0
        setFeed({state:'live',trip:gpsRemaining > 0 ? trip : {...trip,position:undefined}})
        if (gpsRemaining > 0 && gpsRemaining < remaining) {
          expirePosition = window.setTimeout(()=>setFeed(data=>data.trip === trip ?
            {...data,trip:{...trip,position:undefined}} : data),gpsRemaining)
        }
      } catch (error) {
        if (current !== session) return
        if (error instanceof DispatchError && [400,401,403,404,410].includes(error.status)) {
          closed = true
          clearView('closed')
        } else setFeed(data=>({...data,state:'retrying'}))
      } finally {
        if (current === session) pending = false
      }
    }
    function suspend() {
      if (!closed) flushSync(()=>clearView(navigator.onLine ? 'loading' : 'offline'))
    }
    function resume() {
      if (document.hidden) suspend()
      else void refresh()
    }
    void refresh()
    const timer = window.setInterval(refresh,5000)
    document.addEventListener('visibilitychange',resume)
    window.addEventListener('pagehide',suspend)
    window.addEventListener('pageshow',resume)
    window.addEventListener('offline',suspend)
    window.addEventListener('online',resume)
    return ()=>{
      session++
      clearTimers()
      clearInterval(timer)
      document.removeEventListener('visibilitychange',resume)
      window.removeEventListener('pagehide',suspend)
      window.removeEventListener('pageshow',resume)
      window.removeEventListener('offline',suspend)
      window.removeEventListener('online',resume)
    }
  },[token])
  return feed
}

function TripDetails({token}) {
  const {state,trip} = useTripFeed(token)
  if (!trip) {
    const ended = state === 'closed'
    const loading = state === 'loading'
    const Icon = ended ? Link2Off : loading ? LoaderCircle : WifiOff
    return <section className="ft-unavailable" role="status">
      <span><Icon size={26} className={loading ? 'spin' : undefined} aria-hidden/></span>
      <h1>{ended ? 'Trip unavailable' : loading ? 'Opening shared trip…' :
        state === 'offline' ? 'You’re offline' : 'Reconnecting…'}</h1>
      {ended ? <p>This link is invalid, sharing stopped or the ride ended. Check with the rider for an update.</p>
        : !loading && <p>Trip details are hidden until we can check the link again. We’ll retry automatically.</p>}
    </section>
  }

  const {status,plan,driver,reachedStops=0,position} = trip
  const live = state === 'live'
  const next = plan.stops?.[reachedStops]
  const scheduled = plan.when && plan.when > trip.now
  return <>
    <section className="ft-card" aria-label="Shared trip details">
      <div className="ft-headline">
        <div className="ft-fresh">
          <strong className={live ? 'ft-live' : ''} role="status">{live ? 'Live' : 'Reconnecting…'}</strong>
          <span>Updated {liveClock.format(trip.now)} PKT</span>
        </div>
        <div aria-live="polite">
          <h1>{titles[status]}</h1>
          {status === 'riding' && plan.dropoff && <p>{next ? 'Next stop · '+next.name : 'Heading to '+plan.dropoff.name}</p>}
          {status !== 'riding' && status !== 'arrived' && scheduled &&
            <p>Scheduled pickup · {timeLabel(plan.when)}</p>}
        </div>
      </div>
      <div className="ft-map">
        <RideMap plan={plan} searching={status==='searching'} position={position}/>
        <div className="ft-position">
          {position ? <>
            <i aria-hidden/>
            <div><strong>Rider location</strong>
              <p>As of {liveClock.format(position.at)} PKT · Accuracy ±{Math.ceil(position.accuracy)} m</p>
            </div>
          </> : <>
            <MapPinOff size={19} aria-hidden/>
            <p>No recent rider location. The map shows the {plan.dropoff ? 'planned route' : 'pickup'}.</p>
          </>}
        </div>
      </div>
      <div className="ft-details">
        {driver && <section className="ft-driver" aria-label="Driver and vehicle">
          <div><small>Driver</small><strong>{driver.name}</strong><p>{driver.car}</p></div>
          <b aria-label={'Number plate '+driver.plate}>{driver.plate}</b>
        </section>}
        <h2>Trip route · {countLabel(plan.riders)}</h2>
        <Itinerary plan={plan} reached={reachedStops}/>
      </div>
    </section>
    <p className="ft-note"><LockKeyhole size={15} aria-hidden/>
      Keep this link private. Anyone with it can view the trip while sharing is on.
    </p>
  </>
}

export function FollowTrip({token}) {
  useEffect(()=>{
    const previous = document.title
    document.title = 'Shared trip · Roam'
    window.scrollTo({top:0,behavior:'instant'})
    return ()=>{document.title = previous}
  },[token])

  return <div className="follow-trip">
    <header><div className="wrap">
      <Logo/><span><Link2 size={19} aria-hidden/>Shared trip</span>
    </div></header>
    <main className="wrap"><TripDetails key={token} token={token}/></main>
  </div>
}
