import {useEffect,useRef,useState} from 'react'
import {CarFront,ChevronRight,Map as MapIcon,MapPinned,Navigation,RefreshCw} from 'lucide-react'
import {canServeAirport,isAirportTrip} from '../shared/airport.mjs'
import {dispatch,historyToken} from './dispatch.js'
import {riderSession} from './rider-scope.mjs'
import {nearbyQuery,freshMarkers} from './nearby.mjs'
import {currentLanguage,tr} from './language.mjs'
import {supportsRoute} from '../shared/fare.mjs'
import {vehicles,vehicleFor} from './rides.js'
import {LocationInput,fieldFor} from './LocationInput.jsx'
import {RideMap} from './RideMap.jsx'
import {Modal} from './Shared.jsx'
import './nearby.css'

function useNearby(plan,womenOnly,searchingId) {
  const query=JSON.stringify(nearbyQuery(plan,womenOnly,searchingId))
  const scope=riderSession()?.id
  const [result,setResult]=useState()
  const [retry,setRetry]=useState(0)
  useEffect(()=>{
    if(!query)return
    let stopped=false,busy=false,expiry
    async function refresh() {
      if(stopped||busy||document.hidden)return
      busy=true
      const started=performance.now()
      try {
        const response=await dispatch({action:'nearbyDrivers',token:historyToken(),...JSON.parse(query)})
        if(stopped||document.hidden)return
        clearTimeout(expiry)
        function showFresh() {
          const elapsed=performance.now()-started
          const drivers=freshMarkers(response,elapsed)
          setResult({query,scope,drivers})
          const next=drivers.reduce((t,d)=>Math.min(t,d.expiresAt),Infinity)
          if(Number.isFinite(next))expiry=setTimeout(showFresh,Math.ceil(next-response.now-elapsed))
        }
        showFresh()
      } catch {
        if(!stopped) {
          clearTimeout(expiry)
          setResult({query,scope,error:true,drivers:[]})
        }
      } finally {busy=false}
    }
    function visibility() {
      if(document.hidden) {
        clearTimeout(expiry)
        setResult(undefined)
      } else refresh()
    }
    refresh()
    const interval=setInterval(refresh,15000)
    document.addEventListener('visibilitychange',visibility)
    return ()=>{
      stopped=true
      clearInterval(interval)
      clearTimeout(expiry)
      document.removeEventListener('visibilitychange',visibility)
    }
  },[query,scope,retry])
  const data=query && result?.query===query && result.scope===scope ? result : undefined
  return {drivers:data?.drivers??[],loading:!data,error:data?.error,
    reload:()=>{setResult(undefined);setRetry(n=>n+1)}}
}

export function NearbyButton({open}) {
  return <button type="button" className="nearby-launch" aria-haspopup="dialog" onClick={open}>
    <MapIcon size={18} aria-hidden/>{tr('Nearby drivers')}
    <span>{tr('View map')} <ChevronRight size={16} aria-hidden/></span>
  </button>
}

function Availability({plan,feed,changePickup}) {
  const [selected,setSelected]=useState('')
  const {drivers,loading,error,reload}=feed
  const fixed=Number.isInteger(plan.vehicle)
  const airport=isAirportTrip(plan)
  const categories=vehicles.filter(c=>supportsRoute(plan,c) && c.seats>=plan.riders && (!airport||canServeAirport(c.id,c)))
  const shown=drivers.filter(d=>(selected==='' || d.vehicle===Number(selected)) &&
    (!plan.intercity || fixed || categories.some(c=>c.id===d.vehicle)))
  const counts=new Map()
  for(const driver of shown)counts.set(driver.vehicle,(counts.get(driver.vehicle)??0)+1)
  return <div className="nearby-content" lang={currentLanguage()} dir={currentLanguage()==='ur'?'rtl':'ltr'}>
    <div className="nearby-pickup">
      <span className="nearby-dot" aria-hidden/>
      <div><small>{tr('Pickup')}</small><bdi>{plan.pickup.name}</bdi></div>
      {changePickup&&<button type="button" className="text-link" onClick={changePickup}>{tr('Edit')}</button>}
    </div>
    <div className="nearby-controls">
      {fixed ? <strong><CarFront size={17} aria-hidden/>{vehicleFor(plan.vehicle).title}</strong> :
        <select aria-label={tr('Ride type')} value={selected} onChange={e=>setSelected(e.target.value)}>
          <option value="">{tr('All ride types')}</option>
          {categories.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}
        </select>}
      <button type="button" disabled={loading} onClick={reload} aria-label={tr('Refresh map')} title={tr('Refresh map')}>
        <RefreshCw size={17} aria-hidden className={loading?'spin':''}/>
      </button>
    </div>
    <div className="nearby-map" dir="ltr">
      <RideMap key={selected} plan={{pickup:plan.pickup}} nearbyOnly nearby={shown}/>
    </div>
    <div className="nearby-info">
      <strong role="status">
        {loading ? tr('Checking availability…') : error ? tr('Couldn’t load nearby drivers.') :
          !shown.length ? tr('No drivers visible within 5 km') :
          <><span className="nearby-live" aria-hidden/>{shown.length} {tr(shown.length===1?'driver within 5 km':'drivers within 5 km')}</>}
      </strong>
      {!fixed&&counts.size>0&&<p className="nearby-types">
        {[...counts].sort(([a],[b])=>a-b).map(([id,n])=>
          <bdi key={id}>{vehicleFor(id).title} × {n}</bdi>)}
      </p>}
      <p>{error ? tr('Refresh the map to try again. You can still request a ride.') :
        tr('Only drivers sharing their area appear. Locations are approximate and refresh every 15 seconds.')}</p>
      {plan.when&&<p>{tr('This map shows current availability. Drivers may change before your pickup.')}</p>}
    </div>
  </div>
}

export function NearbyPicker({pickup,changePickup,locating,getLocation,addresses,error,plan,edit,close}) {
  const input=useRef(null)
  const feed=useNearby(plan)
  return <Modal title="Nearby drivers" close={close}>
    {pickup.place ? <Availability plan={plan} feed={feed} changePickup={edit}/> :
      <div className="nearby-start">
        <p>{tr('Choose a pickup to see drivers within 5 km.')}</p>
        <LocationInput idPrefix="nearby-" pickup field={pickup} input={input} addresses={addresses}
          onChange={changePickup} onSelect={place=>changePickup(fieldFor(place))} locating={locating} onGeo={getLocation}/>
        {error&&<p className="error" role="alert">{tr(error)}</p>}
        <button type="button" className="secondary" disabled={locating} onClick={getLocation}>
          <Navigation size={17} aria-hidden/>{tr('Use my current location')}
        </button>
      </div>}
  </Modal>
}

// During review and search the route remains the primary view. The detail
// view fits all markers around the pickup, even for a long intercity trip.
export function NearbyRoute({plan,womenOnly,searchingId,...props}) {
  const feed=useNearby(plan,womenOnly,searchingId)
  const [show,setShow]=useState(false)
  return <>
    <RideMap {...props} plan={plan} nearby={feed.drivers}/>
    <button type="button" className="nearby-expand" aria-haspopup="dialog" onClick={()=>setShow(true)}>
      <MapPinned size={17} aria-hidden/>{tr('Nearby drivers')}
      {!feed.loading&&!feed.error&&<span>{feed.drivers.length}</span>}<ChevronRight size={15} aria-hidden/>
    </button>
    {show&&<Modal title="Nearby drivers" close={()=>setShow(false)}><Availability plan={plan} feed={feed}/></Modal>}
  </>
}
