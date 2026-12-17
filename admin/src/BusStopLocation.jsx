import { useEffect, useRef, useState } from 'react'
import { ChevronDown, MapPin, Minus, Plus } from 'lucide-react'
import { searchLocal } from '../../src/places.js'
import { isPakistanPoint } from '../../shared/region.mjs'
import { MapTiles, world } from './ActiveRideMap.jsx'

// Both blank fields mean no pin. A half-entered or invalid location should
// never silently become a saved pin, even if the editor has been collapsed.
export function stopCoordinates(stop) {
  const lat=String(stop.lat??'').trim(),lon=String(stop.lon??'').trim()
  if(!lat&&!lon)return
  if(![lat,lon].every(s=>/^\d+(?:\.\d+)?$/.test(s)))return null
  const point={lat:Number(lat),lon:Number(lon)}
  return isPakistanPoint(point)?point:null
}

function PinMap({point,onPick}) {
  const map=useRef(null)
  const [zoom,setZoom]=useState(16)
  const [{width,height},size]=useState({width:0,height:0})
  const [error,setError]=useState('')
  useEffect(()=>{
    const observer=new ResizeObserver(([{contentRect}])=>size(contentRect))
    observer.observe(map.current)
    return ()=>observer.disconnect()
  },[])
  const scale=256*2**zoom
  const {x,y}=world(point)
  const left=x*scale-width/2,top=y*scale-height/2
  function move(event) {
    const box=map.current.getBoundingClientRect()
    const lon=(left+event.clientX-box.left)/scale*360-180
    const lat=Math.atan(Math.sinh(Math.PI*(1-2*(top+event.clientY-box.top)/scale)))*180/Math.PI
    const pin={lat:+lat.toFixed(6),lon:+lon.toFixed(6)}
    if(!isPakistanPoint(pin))return setError('Choose a point inside the Pakistan service area.')
    setError('')
    onPick(pin)
  }
  return <>
    <div ref={map} className="arm-map bus-pin-map">
      <div className="arm-layer" role="img" aria-label="Bus stop map" onClick={move}>
        {!!width&&!!height&&<MapTiles {...{left,top,width,height,zoom,scale}}/>}
        <MapPin className="bus-pin-marker" size={30} fill="var(--yellow)" aria-hidden/>
      </div>
      <div className="arm-controls">
        <button type="button" aria-label="Zoom in" disabled={zoom===19} onClick={()=>setZoom(zoom+1)}><Plus size={18}/></button>
        <button type="button" aria-label="Zoom out" disabled={zoom===11} onClick={()=>setZoom(zoom-1)}><Minus size={18}/></button>
      </div>
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>
    </div>
    <p role="status">{error||'Tap the map to move the pin to the exact pickup point.'}</p>
  </>
}

export function BusStopLocation({stop,number,city,update}) {
  const [open,setOpen]=useState(false)
  const [query,setQuery]=useState('')
  const point=stopCoordinates(stop)
  const entered=point!==undefined
  const term=query.trim()||stop.name.trim()||city.trim()
  const matches=open&&(!entered||query.trim())?searchLocal(term).filter(isPakistanPoint).slice(0,4):[]
  function choose({name,lat,lon}) {
    setQuery('')
    update({name:stop.name.trim()?stop.name:name,lat,lon})
  }
  return <details className="bus-location" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary aria-label={(point?'Edit':'Set')+' location for stop '+number}>
      <MapPin aria-hidden size={15}/>
      {point?'Pinned · '+point.lat.toFixed(5)+', '+point.lon.toFixed(5):entered?'Check location':'Set location'}
      <ChevronDown size={15} aria-hidden/>
    </summary>
    {open&&<div className="bus-pin-editor">
      <label>Find a landmark
        <input type="search" value={query} placeholder={stop.name||city||'Search places in Pakistan'}
          maxLength={80} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}}/>
      </label>
      {!!matches.length&&<div className="bus-places">
        {matches.map(p=><button type="button" key={p.name+p.address} onClick={()=>choose(p)}>
          <strong>{p.name}</strong><small>{p.address}</small>
        </button>)}
      </div>}
      {!!query.trim()&&!matches.length&&<p role="status">No matching landmarks. Enter the coordinates below.</p>}
      <div className="bus-fields">
        <label>Latitude<input inputMode="decimal" placeholder="24.8745" value={stop.lat??''}
          onChange={e=>update({lat:e.target.value})}/></label>
        <label>Longitude<input inputMode="decimal" placeholder="67.0404" value={stop.lon??''}
          onChange={e=>update({lon:e.target.value})}/></label>
      </div>
      {entered&&!point&&<p className="form-error">Enter both coordinates within Pakistan or clear the location.</p>}
      {point&&<PinMap point={point} onPick={update}/>}
      {entered&&<button className="link" type="button" onClick={()=>{setQuery('');update({lat:undefined,lon:undefined})}}>Clear location</button>}
    </div>}
  </details>
}
