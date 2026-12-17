import {useEffect,useRef,useState} from 'react'
import {ArrowLeft,BusFront,CircleAlert,LoaderCircle,LocateFixed,Radio,RefreshCw,Search} from 'lucide-react'
import {freshFix} from '../../shared/arrival.mjs'
import {AccessError,liveBuses} from './client.js'
import {matches,stamp,time} from './model.js'
import {MapSurface,OverviewPins,RouteLine,VehiclePin} from './ActiveRideMap.jsx'
import './live-rides.css'
import './live-buses.css'

const clock=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Asia/Karachi'})
const pinned=point=>Number.isFinite(point?.lat)&&Number.isFinite(point.lon)
const age=(point,now)=>Math.floor((now-point.at)/1000)+'s ago'

function useBusFeed(access,logout) {
  const [feed,setFeed]=useState()
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(true)
  const [retry,reload]=useState(0)
  const [,tick]=useState(0)
  useEffect(()=>{
    let closed=false,reading=false
    async function refresh() {
      if(document.hidden||reading)return
      reading=true
      const requestedAt=Date.now()
      setLoading(true)
      try {
        const data=await liveBuses(access)
        if(closed)return
        setFeed({...data,requestedAt})
        setError('')
      } catch(e) {
        if(closed)return
        if(e instanceof AccessError)logout(e.message)
        else setError(e.message)
      } finally {
        reading=false
        if(!closed)setLoading(false)
      }
    }
    void refresh()
    const poll=setInterval(refresh,8000)
    const timer=setInterval(()=>{if(!document.hidden)tick(n=>n+1)},1000)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('online',refresh)
    return ()=>{
      closed=true
      clearInterval(poll)
      clearInterval(timer)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('online',refresh)
    }
  },[access,logout,retry])
  const elapsed=feed?Math.max(0,Date.now()-feed.requestedAt):0
  return {feed,error,loading,refresh:()=>reload(n=>n+1),now:feed?.now+elapsed,stale:!!error||elapsed>=20000}
}

function BusPins({trip,gps,pixel}) {
  const pins=trip.stops.map(stop=>pinned(stop)?pixel(stop):null)
  return <>
    {pins.every(Boolean)&&<RouteLine pins={pins}/>}
    <VehiclePin gps={gps} pixel={pixel} pins={pins.filter(Boolean)} title="Bus GPS"><BusFront size={19}/></VehiclePin>
    {pins.map((style,i)=>style&&<span key={i} style={style} title={trip.stops[i].name}
      className={'arm-point arm-stop'+(trip.status==='boarding'&&i<trip.stopIndex?' arm-reached':'')}>{i+1}</span>)}
  </>
}

function BusMap({items,selected,onSelect}) {
  const {ride:trip,gps}=selected??{}
  const pins=trip?.stops.filter(pinned)??[]
  const points=trip?[...pins,...(gps?[gps]:[])]:items.map(item=>item.point)
  return <div className="arm">
    <MapSurface scope={trip?trip.id+'|'+trip.revision:'fleet'} points={points} gps={gps} locate="Locate bus"
      label={trip?'Bus route · '+trip.plate:'Live bus locations'}
      empty={trip?'No pinned stops or recent GPS':'Waiting for live bus locations'}>
      {view=>trip?<BusPins trip={trip} gps={gps} pixel={view.pixel}/>:
        <OverviewPins bus items={items} onSelect={onSelect} {...view}/>}
    </MapSurface>
    {!!points.length&&<div className="arm-key">
      {(!trip||gps)&&<span><i className="arm-gps"/>Bus GPS</span>}
      {!trip&&<span><i className="arm-group"/>Grouped buses</span>}
      {!!pins.length&&<span><i className="arm-stop"/>Pinned stops</span>}
      {pins.length===trip?.stops.length&&<span><i className="arm-planned"/>Planned route (straight lines)</span>}
    </div>}
  </div>
}

function BusDetails({selected:{ride:trip,gps},now}) {
  const current=trip.status==='boarding'?trip.stopIndex:-1
  return <div className="live-detail">
    <div className="live-split">
      <div><h2><bdi>{trip.name}</bdi></h2><p>{trip.city} · {stamp(trip.departsAt)}</p></div>
      <span className="status">{trip.capacity} seats</span>
    </div>
    <div className="live-match">
      <div><strong><bdi>{trip.driverName}</bdi> · <bdi>{trip.plate}</bdi></strong>
        <p className={gps?'live-position':''}><LocateFixed size={14}/>
          {gps?'GPS · '+age(gps,now)+' · ±'+gps.accuracy+' m':'No recent bus GPS'}</p>
      </div>
    </div>
    <ol className="stops" aria-label="Bus stops">
      {trip.stops.map((stop,i)=><li key={i} aria-current={i===current?'step':undefined}>
        <small>Stop {i+1} · {time(trip.departsAt+stop.minutes*60000)} PKT
          {i<current?' · Passed':i===current?' · Last reported stop':i===current+1?' · Next':''}
          {!pinned(stop)&&' · No map pin'}</small>
        <bdi>{stop.name}</bdi>
      </li>)}
    </ol>
    <p className="footnote">Times follow the timetable. The driver marks each stop on arrival.</p>
  </div>
}

export default function LiveBuses({access,logout}) {
  const {feed,error,loading,refresh,now,stale}=useBusFeed(access,logout)
  const [id,setId]=useState('')
  const [query,setQuery]=useState('')
  const map=useRef(),roster=useRef()
  // A stop pin is never a substitute for a bus location. Remove old GPS
  // points on the client even if the next request hangs or the tab sleeps.
  const list=(feed?.trips??[]).filter(t=>matches(query,t.city,t.name,t.plate,t.driverName,...t.stops.map(s=>s.name)))
    .map((ride,index)=>{
      const gps=!stale&&pinned(ride.busPosition)&&freshFix(ride.busPosition,now)?ride.busPosition:undefined
      return {ride,number:index+1,gps,point:gps}
    })
  const items=list.filter(item=>item.gps)
  const selected=list.find(item=>item.ride.id===id)
  function showBus(next) {
    setId(next)
    requestAnimationFrame(()=>{
      const target=next?map.current:roster.current
      target?.focus({preventScroll:true})
      target?.scrollIntoView({block:'nearest'})
    })
  }
  return <>
    <header className="heading">
      <div><h1>Live buses</h1><p>Follow buses from 30 minutes before departure through the final stop.</p></div>
      <button className="icon" aria-label="Refresh live buses" title="Refresh live buses" disabled={loading} onClick={refresh}>
        <RefreshCw size={17} className={loading?'spin':''}/>
      </button>
    </header>
    {stale&&<div className="flash warn" role="alert"><CircleAlert size={17}/>
      {error||'Waiting for a current update. Bus locations are hidden.'}
      <button disabled={loading} onClick={refresh}>Retry</button>
    </div>}
    {!feed?loading&&<div className="panel empty" role="status"><LoaderCircle className="spin"/>Loading live buses…</div>:<>
      <div className="live-sync">
        <span className={stale?'':'live-position'}><Radio size={17}/>{stale?'Updates paused':'Updates every 8s'}</span>
        <span>Last update · {clock.format(feed.now)} PKT</span>
      </div>
      {!feed.trips.length?<div className="panel empty"><BusFront size={28}/><h2>No active buses</h2>
        Scheduled departures appear here automatically 30 minutes before they start.</div>:
      <div className="live-board live-buses">
        <section className="panel live-roster" aria-label="Active bus list">
          <div className="live-filters" ref={roster} tabIndex={-1}>
            <div className="live-split"><h2>Active buses · {feed.trips.length}</h2></div>
            <label className="search"><Search size={17}/><input type="search" aria-label="Search active buses" value={query}
              placeholder="Route, stop, driver or plate" onChange={e=>{setQuery(e.target.value);setId('')}}/></label>
          </div>
          <div className="live-list">
            {list.map(({ride:trip,gps,number})=><button key={trip.id} aria-pressed={id===trip.id} onClick={()=>showBus(trip.id)}>
              <span className={'live-number'+(gps?' gps':'')}>{number}</span>
              <span className="live-item">
                <span className="live-split"><b><bdi>{trip.plate}</bdi></b>
                  {trip.status==='boarding'?<span className="status s-riding">Stop {trip.stopIndex+1} of {trip.stops.length}</span>:
                    <span className="status">Scheduled</span>}
                </span>
                <strong><bdi>{trip.name}</bdi></strong>
                <span><bdi>{trip.driverName}</bdi> · {time(trip.departsAt)} PKT</span>
                <small className={gps?'live-position':''}>{gps?<><LocateFixed size={14}/>GPS · {age(gps,now)}</>:'No recent GPS'}</small>
              </span>
            </button>)}
            {!list.length&&<div className="empty">No matching buses.
              <button className="link" onClick={()=>setQuery('')}>Clear search</button></div>}
          </div>
        </section>
        <section className="panel live-map" aria-label="Bus locations">
          <div className="live-split" ref={map} tabIndex={-1}>
            <h2>{selected?selected.ride.plate:'Fleet map'}</h2>
            {selected?<button className="link" onClick={()=>showBus('')}><ArrowLeft size={16}/>All buses</button>:
              <span className="live-total"><LocateFixed size={15}/>{items.length} of {list.length} with GPS</span>}
          </div>
          <BusMap items={items} selected={selected} onSelect={showBus}/>
          {selected?<BusDetails selected={selected} now={now}/>:
            <p className="footnote">Select a bus to view its stops. Only locations shared by drivers in the last minute appear on this map.</p>}
        </section>
      </div>}
    </>}
  </>
}
