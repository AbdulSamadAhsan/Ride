import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft, ArrowRight, CarFront, Check, ChevronRight, CircleAlert, Clock3,
  Inbox, LoaderCircle, LocateFixed, Radio, RefreshCw, Search, UserRound,
} from 'lucide-react'
import { driverOfferSeconds } from '../../shared/rules.mjs'
import { AccessError, assignDriver, liveRides, withdrawDriverOffer } from './client.js'
import { Dialog } from './Dialog.jsx'
import { labels, matches, money, ref, stamp, time } from './model.js'
import { ActiveRideMap } from './ActiveRideMap.jsx'
import './live-rides.css'

const clock=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Asia/Karachi'})
const age=(at,now)=>Math.max(0,Math.floor((now-at)/1000))+'s ago'
const inWindow=(at,now,ms)=>Number.isFinite(at)&&at<=now&&now-at<ms
const hasGPS=(ride,now)=>inWindow(ride.position?.at,now,60000)
const available=(ride,drivers,now)=>drivers.filter(d=>ride.eligible.includes(d.driverId) &&
  (d.online===true || inWindow(d.lastSeen,now,45000)))
function checkIn(driver,now) {
  const minutes=Math.max(0,Math.floor((now-driver.lastSeen)/60000))
  if(!minutes)return 'Checked in '+age(driver.lastSeen,now)
  if(minutes<60)return 'Last check-in '+minutes+' min ago'
  if(minutes<1440)return 'Last check-in '+Math.floor(minutes/60)+'h ago'
  return 'Last check-in '+Math.floor(minutes/1440)+'d ago'
}
const secondsLeft=(offer,now)=>Math.max(0,Math.ceil((offer.expiresAt-now)/1000))
const stages={searching:labels.searching,accepted:labels.accepted,arrived:labels.arrived,riding:labels.riding,scheduled:'Scheduled'}
const stage=(ride,now)=>ride.status==='searching'&&ride.dispatchAt>now?'scheduled':ride.status
const driverLabel=d=><><bdi>{d.name}</bdi> · <bdi>{d.plate}</bdi></>
const fareLabel=ride=>ride.pickupOnly?'Metered · final fare at drop-off':money(ride.totalCents)
function RouteTitle({ride}) {
  return <strong><bdi>{ride.pickup.name}</bdi>{ride.pickupOnly?' · Metered ride':<>
    {' '}<ArrowRight size={14} aria-label="to"/> <bdi>{ride.roundTrip?'Round trip via '+ride.stops.at(-1).name:ride.dropoff.name}</bdi>
  </>}</strong>
}
const snapshotAge=feed=>Math.max(0,Date.now()-feed.requestedAt)
const serverNow=feed=>feed.now+snapshotAge(feed)

// Only the compact active queue is polled. Gate writes on fresh data and
// discard all in-flight reads when an assignment starts or the page closes.
function useLive(access,logout) {
  const [feed,setFeed]=useState()
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [saving,setSaving]=useState(false)
  const [notice,setNotice]=useState('')
  const state=useRef({version:0})
  const refresh=useCallback(async()=>{
    const task=state.current
    if(task.reading||task.writing||document.hidden)return
    const requestedAt=Date.now()
    const version=++task.version
    task.reading=true
    setLoading(true)
    try {
      const data=await liveRides(access)
      if(version!==task.version)return
      setFeed({...data,requestedAt})
      setError('')
    } catch(e) {
      if(version!==task.version)return
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    } finally {
      if(version===task.version){task.reading=false;setLoading(false)}
    }
  },[access,logout])
  useEffect(()=>{
    void refresh()
    const timer=setInterval(refresh,8000)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('online',refresh)
    return ()=>{
      ++state.current.version
      state.current.reading=false
      clearInterval(timer)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('online',refresh)
    }
  },[refresh])
  useEffect(()=>{
    if(!notice)return
    const timeout=setTimeout(()=>setNotice(''),8000)
    return ()=>clearTimeout(timeout)
  },[notice])
  async function submit(ride,mode,driver) {
    const task=state.current
    if(task.writing)return
    if(error||feed.invalid||snapshotAge(feed)>=20000)throw new Error('Refresh live rides before continuing.')
    const now=serverNow(feed)
    const withdraw=mode==='withdraw'
    if(withdraw ? !ride.manualOffer || !secondsLeft(ride.manualOffer,now)
      : !ride.assignmentAllowed || !available(ride,feed.drivers,now).some(d=>d.driverId===driver.driverId&&d.plate===driver.plate)) {
      throw new Error('Availability changed. Refresh the ride and try again.')
    }
    const version=++task.version
    task.reading=false
    task.writing=true
    setLoading(false)
    setSaving(true)
    setNotice('')
    const check={id:ride.id,expectedVersion:ride.version}
    try {
      if(withdraw)await withdrawDriverOffer(access,check)
      else await assignDriver(access,{...check,mode,driverId:driver.driverId,expectedPlate:driver.plate})
      if(version!==task.version)return
      setNotice(withdraw?'Offer withdrawn for '+ref(ride.id)+'.':
        mode==='offer'?'Offer sent to '+driver.name+' for '+ref(ride.id)+'.':
        driver.name+' assigned to '+ref(ride.id)+'.')
    } catch(e) {
      if(version!==task.version)return
      if(e instanceof AccessError)logout(e.message)
      else throw e
    } finally {
      task.writing=false
      if(version===task.version) {
        // A dropped response may hide a successful write. Read back before
        // allowing another action, even when the first request failed.
        setFeed(old=>({...old,invalid:true}))
        setSaving(false)
        void refresh()
      }
    }
  }
  return {feed,loading,error,saving,notice,refresh,submit}
}

function Assignment({initial,ride,drivers,now,stale,loading,saving,refresh,submit,close}) {
  const [query,setQuery]=useState('')
  const [mode,setMode]=useState('direct')
  const [chosen,setChosen]=useState()
  const [error,setError]=useState('')
  const withdraw=!!initial.manualOffer
  const reassign=!!initial.driver
  const changed=!ride||ride.version!==initial.version||(withdraw
    ? !ride.manualOffer||!secondsLeft(ride.manualOffer,now)
    : !ride.assignmentAllowed)
  const candidates=changed||withdraw?[]:available(ride,drivers,now)
  const valid=withdraw||candidates.some(d=>d.driverId===chosen?.driverId&&d.plate===chosen.plate&&d.car===chosen.car)
  const filtered=candidates.filter(d=>matches(query,d.name,d.plate,d.car))
  const title=withdraw?'Withdraw offer':reassign?'Reassign driver':'Assign driver'
  const duration=driverOfferSeconds(initial)
  const confirm=withdraw?title:mode==='offer'?'Send '+duration+'-second offer':title
  async function save() {
    if(saving||stale||changed||!valid)return
    setError('')
    try {
      await submit(ride,withdraw?'withdraw':mode,chosen)
      close()
    } catch(e) {setError(e.message)}
  }
  return <Dialog key={chosen?.driverId??"select"} title={title+' · '+ref(initial.id)} close={close} busy={saving}>
    <div className="dispatch-choice">
      <div className="dispatch-summary">
        <RouteTitle ride={initial}/>
        <span><bdi>{initial.riderName}</bdi> · {initial.categoryTitle} · {fareLabel(initial)}</span>
        {reassign&&<span>Current driver · {driverLabel(initial.driver)}</span>}
      </div>
      {changed?<p role="alert">This ride or offer has changed. Close this window to review the latest status.</p>:
        withdraw?<p>Withdraw the offer to {driverLabel(initial.manualOffer)}? {reassign?'The current driver will keep the ride.':'Normal matching will resume.'}</p>:
        !chosen?<>
          <div className="dispatch-options" role="group" aria-label="Assignment method">
            <button type="button" aria-pressed={mode==='direct'} onClick={()=>setMode('direct')}>Assign now</button>
            <button type="button" aria-pressed={mode==='offer'} onClick={()=>setMode('offer')}>{duration}-second offer</button>
          </div>
          <p>{mode==='offer'?'Only the selected driver can accept this offer for '+duration+' seconds.':'The selected driver receives this ride immediately and can cancel as usual.'}</p>
          <div className="dispatch-count"><strong>Eligible drivers · {candidates.length}</strong>
            <button type="button" className="icon" disabled={loading} aria-label="Refresh eligible drivers" onClick={refresh}><RefreshCw size={16} className={loading?'spin':''}/></button>
          </div>
          <label className="search"><Search size={17}/><input type="search" value={query} aria-label="Search eligible drivers"
            placeholder="Name, plate or vehicle" onChange={e=>setQuery(e.target.value)}/></label>
          <div className="dispatch-drivers">
            {filtered.map(d=><button type="button" key={d.driverId} onClick={()=>{setChosen(d);setError('')}}>
              <CarFront size={19} aria-hidden/><span><b>{driverLabel(d)}</b><small><bdi>{d.car}</bdi> · {checkIn(d,now)}</small></span><ChevronRight size={18}/>
            </button>)}
            {!filtered.length&&<p>{candidates.length?'No matching driver. Try another name or plate.':'No eligible online drivers right now. This list updates automatically.'}</p>}
          </div>
          <p className="footnote">Drivers stay online in the background. The last check-in shows when Roam last heard from their device. Only available drivers who match this category and the rider’s preferences appear here.</p>
        </>:<>
          <div className="vehicle"><CarFront size={22}/><div><b>{driverLabel(chosen)}</b><small dir="auto">{chosen.car}</small></div></div>
          {!valid?<p className="form-error" role="alert">This driver is no longer available. Choose another driver.</p>:<>
            <p>{mode==='offer'?
              'Send an exclusive offer for '+duration+' seconds? '+(reassign?'The current driver stays assigned until the new driver accepts.':'Normal matching resumes if the offer expires or is declined.'):
              'Assign this ride immediately? The rider and driver will see the update in Roam.'}</p>
            {reassign&&<p className="dispatch-caution">When the driver changes, the previous chat and trip link are cleared. The cancellation grace period restarts and any start PIN changes.</p>}
          </>}
        </>}
      {stale&&!changed&&<p className="form-error" role="alert">Live data needs refreshing. <button type="button" className="link" disabled={loading} onClick={refresh}>Refresh</button></p>}
      {error&&<p role="alert" className="form-error">{error}</p>}
      <div className="dispatch-actions">
        <button type="button" disabled={saving} className="secondary" onClick={()=>{
          if(changed||!chosen)close()
          else {setChosen(undefined);setError('')}
        }}>{changed?'Close':chosen?'Back':'Cancel'}</button>
        {!changed&&(chosen||withdraw)&&<button type="button" className="primary" disabled={saving||stale||!valid} onClick={save}>
          {saving?<LoaderCircle size={17} className="spin"/>:<Check size={17} aria-hidden/>}{saving?'Saving…':confirm}
        </button>}
      </div>
    </div>
  </Dialog>
}

function RideStatus({ride,now}) {
  return <span className={'status s-'+ride.status}>{stages[stage(ride,now)]}</span>
}

function ActiveRideDetails({ride,now,stale,open}) {
  const {driver,manualOffer:offer}=ride
  const gps=hasGPS(ride,now)
  const left=offer&&secondsLeft(offer,now)
  return <div className="live-detail">
    <div className="live-split">
      <div><h2><bdi>{ride.riderName}</bdi></h2><p>{ride.categoryTitle} · {fareLabel(ride)}</p></div>
      <RideStatus ride={ride} now={now}/>
    </div>
    <div className="live-match">
      <div>
        <strong>{driver?driverLabel(driver):'No driver assigned'}</strong>
        {driver&&<p dir="auto">{driver.car}</p>}
        {driver&&<p className={gps?'live-position':''}><LocateFixed size={15} aria-hidden/>
          {gps?'Driver GPS · '+age(ride.position.at,now)+(ride.position.accuracy?' · ±'+Math.ceil(ride.position.accuracy)+' m':''):'No recent GPS location'}</p>}
      </div>
      {ride.assignmentAllowed&&!offer&&<button className="primary" disabled={stale} aria-haspopup="dialog" onClick={()=>open(ride)}>
        <UserRound size={17}/>{driver?'Reassign driver':'Assign driver'}
      </button>}
    </div>
    {offer?<div className="live-offer">
      <div><strong>{left?'Offer pending · '+left+'s':'Offer expired · updating…'}</strong>
        <p>{driverLabel(offer)}</p>{!!left&&driver&&<p>Current driver stays assigned until acceptance.</p>}</div>
      {!!left&&<button className="secondary" disabled={stale} aria-haspopup="dialog" onClick={()=>open(ride)}>Withdraw offer</button>}
    </div>:!ride.assignmentAllowed&&ride.lockReason&&<p className="footnote">{ride.lockReason}</p>}
    <ol className="stops" aria-label="Ride route">
      <li><small>Pickup</small><bdi>{ride.pickup.name}</bdi></li>
      {ride.stops.map((s,i)=><li key={i}><small>Stop {i+1}{i<ride.reachedStops?' · Reached':i===ride.reachedStops&&ride.status==='riding'?' · Next':''}</small><bdi>{s.name}</bdi></li>)}
      {!ride.pickupOnly&&<li><small>Destination</small><bdi>{ride.dropoff.name}</bdi></li>}
    </ol>
    <dl className="facts">
      <div><dt>Requested</dt><dd>{stamp(ride.createdAt)}</dd></div>
      {ride.roundTrip&&<div><dt>Scheduled return</dt><dd>{stamp(ride.roundTrip.returnAt)}</dd></div>}
      {!!ride.roundTrip?.returnStartedAt?<div><dt>Return started</dt><dd>{stamp(ride.roundTrip.returnStartedAt)}</dd></div>:
        !!ride.roundTrip?.waitingSince&&<div><dt>Waiting since</dt><dd>{stamp(ride.roundTrip.waitingSince)}</dd></div>}
      {!!ride.when&&<div><dt>Pickup time</dt><dd>{stamp(ride.when)}</dd></div>}
      {ride.arrivalAt>now&&<div><dt>Pickup ETA</dt><dd>{time(ride.arrivalAt)} PKT</dd></div>}
    </dl>
  </div>
}

export function LiveRides({access,initialId='',logout}) {
  const {feed,loading,error,notice,refresh,saving,submit}=useLive(access,logout)
  const [id,setId]=useState(initialId)
  const [query,setQuery]=useState('')
  const [status,setStatus]=useState('')
  const [initial,setInitial]=useState()
  const roster=useRef()
  const map=useRef()
  const [,tick]=useState(0)
  useEffect(()=>{
    const update=()=>{if(!document.hidden)tick(n=>n+1)}
    const timer=setInterval(update,1000)
    document.addEventListener('visibilitychange',update)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',update)}
  },[])
  const now=feed?serverNow(feed):Date.now()
  const stale=!!error||!feed||feed.invalid||snapshotAge(feed)>=20000
  const rides=feed?.rides??[]
  const list=rides.filter(r=>(!status||stage(r,now)===status)&&matches(query,r.id,ref(r.id),r.riderName,r.driver?.name,r.driver?.plate,
    r.pickup.name,r.pickupOnly?'Metered ride':r.dropoff.name,r.categoryTitle,r.manualOffer?.name,r.manualOffer?.plate,...r.stops.map(s=>s.name)))
  const ride=list.find(r=>r.id===id)
  const hiddenByFilter=id&&!ride&&rides.some(r=>r.id===id)
  const gpsCount=list.filter(r=>hasGPS(r,now)).length
  function showRide(next) {
    setId(next)
    requestAnimationFrame(()=>{
      const target=next?map.current:roster.current
      target?.focus({preventScroll:true})
      target?.scrollIntoView({block:'nearest'})
    })
  }
  return <>
    <header className="heading">
      <div><h1>Live rides</h1><p>Track active trips and manage drivers before pickup.</p></div>
      <button className="icon" aria-label="Refresh live rides" title="Refresh live rides" disabled={loading||saving} onClick={refresh}>
        <RefreshCw size={17} className={loading?'spin':''}/>
      </button>
    </header>
    {notice&&<div className="flash" role="status"><Check size={17}/>{notice}</div>}
    {(error||feed&&stale&&!feed.invalid)&&<div className="flash warn" role="alert"><CircleAlert size={17}/>
      {error||'Refresh to get current positions and driver availability.'}
      <button disabled={loading||saving} onClick={refresh}>Retry</button>
    </div>}
    {!feed?loading&&<div className="panel empty" role="status"><LoaderCircle className="spin"/>Loading live rides…</div>:<>
      <div className="live-sync">
        <span className={stale?'':'live-position'}><Radio size={17}/>{stale?(feed.invalid&&!error?'Refreshing…':'Updates paused'):'Updates every 8s'}</span>
        <span>Last update · {clock.format(feed.now)} PKT</span>
      </div>
      {id&&!ride&&<div className="flash warn" role="status"><CircleAlert size={17}/>
        {ref(id)} {hiddenByFilter?'no longer matches this filter.':'is no longer active.'}
        {hiddenByFilter?<button onClick={()=>{setQuery('');setStatus('');showRide(id)}}>View ride</button>:
          <button onClick={()=>setId('')}>Dismiss</button>}
      </div>}
      {!rides.length?<div className="panel empty"><Inbox size={28}/><h2>No active rides</h2>New requests will appear here automatically.</div>:
        <div className="live-board">
          <section className="panel live-roster" aria-label="Active ride list">
            <div className="live-filters" ref={roster} tabIndex={-1}>
              <div className="live-split"><h2>Active rides · {rides.length}</h2>
                <select value={status} aria-label="Filter by ride status" onChange={e=>{setStatus(e.target.value);setId('')}}>
                  <option value="">All stages</option>
                  {Object.entries(stages).map(([s,text])=><option key={s} value={s}>{text}</option>)}
                </select></div>
              <label className="search"><Search size={17}/><input type="search" aria-label="Search active rides" value={query}
                placeholder="Ride, name, place or plate" onChange={e=>{setQuery(e.target.value);setId('')}}/></label>
            </div>
            <div className="live-list">
              {list.map((r,index)=>{
                const gps=hasGPS(r,now)
                return <button key={r.id} aria-pressed={r.id===id} onClick={()=>showRide(r.id)}>
                  <span className={'live-number'+(gps?' gps':'')}>{index+1}</span>
                  <span className="live-item">
                    <span className="live-split"><b>{ref(r.id)}</b><RideStatus ride={r} now={now}/></span>
                    <RouteTitle ride={r}/>
                    <span><bdi>{r.riderName}</bdi> · <bdi>{r.driver?.name||'Unassigned'}</bdi></span>
                    <small className={gps?'live-position':''}>
                      {gps?<><LocateFixed size={14}/>GPS · {age(r.position.at,now)}</>:'Pickup only'}
                      {r.manualOffer&&<> · Offer {secondsLeft(r.manualOffer,now)}s</>}
                    </small>
                  </span>
                </button>
              })}
              {!list.length&&<div className="empty">No matching rides.
                <button className="link" onClick={()=>{setQuery('');setStatus('');setId('')}}>Clear filters</button></div>}
            </div>
          </section>
          <section className="panel live-map" aria-label="Ride locations">
            <div className="live-split" ref={map} tabIndex={-1}>
              <h2>{ride?'Ride '+ref(id):'Fleet map'}</h2>
              {ride?<button className="link" onClick={()=>showRide('')}><ArrowLeft size={16}/>All rides</button>:
                <span className="live-total"><LocateFixed size={15}/>{gpsCount} of {list.length} with GPS</span>}
            </div>
            <ActiveRideMap rides={list} selectedId={ride?.id??''} onSelect={showRide} now={now}/>
            {ride?<ActiveRideDetails ride={ride} now={now} stale={stale} open={setInitial}/>:
              <p className="footnote">Select a ride to see its stops and manage the driver. Rides without recent driver GPS appear at the pickup point.</p>}
          </section>
        </div>}
      {initial&&<Assignment initial={initial} ride={rides.find(r=>r.id===initial.id)} drivers={feed.drivers}
        now={now} stale={stale} loading={loading} saving={saving} refresh={refresh} submit={submit} close={()=>setInitial(undefined)}/>}
    </>}
  </>
}
