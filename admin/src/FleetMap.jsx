import { useEffect, useState } from 'react'
import { CarFront, LocateFixed } from 'lucide-react'
import './fleet-map.css'

// Web Mercator in tile units. Requests carry only standard integer tile indices.
// Marker coordinates, identities and timestamps stay in the admin browser.
function point({lat,lon},zoom) {
  const scale=2**zoom
  return {
    x:(lon+180)/360*scale,
    y:(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*scale,
  }
}
function Basemap({drivers,selected,choose}) {
  const [failed,setFailed]=useState(false)
  const zoom=selected?11:5
  const center=point(selected??{lat:30.5,lon:69},zoom)
  const left=center.x-1,top=center.y-0.875
  const position=({x,y})=>({left:(x-left)*50+'%',top:(y-top)/1.75*100+'%'})
  const tiles=[]
  for(let x=Math.floor(left);x<left+2;x++) {
    for(let y=Math.floor(top);y<top+1.75;y++) {
      const path=zoom+'/'+x+'/'+y+'.png'
      tiles.push(<img key={path} alt="" src={'https://tile.openstreetmap.org/'+path} referrerPolicy="origin"
        style={position({x,y})} onError={()=>setFailed(true)}/>)
    }
  }
  return <div className="fleet-map" role="group" aria-label="Map of available drivers">
    {tiles}
    {failed&&<span className="tile-error" role="status">Some map tiles are unavailable</span>}
    {drivers.map((d,i)=>{
      const p=point(d,zoom)
      if(p.x<left||p.x>left+2||p.y<top||p.y>top+1.75) return null
      return <button type="button" key={d.driverId} style={position(p)}
        aria-label={'Locate '+d.name+' · '+d.plate} aria-pressed={d===selected}
        onClick={()=>choose(d.driverId)}>{i+1}</button>
    })}
    <a target="_blank" rel="noopener noreferrer" href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>
  </div>
}

export function FleetMap({data,receivedAt}) {
  const [id,setId]=useState('')
  const [,tick]=useState(0)
  const now=data.now+Math.max(0,Date.now()-receivedAt)
  const drivers=(data.availableDrivers??[]).filter(d=>Number.isFinite(d.lat)&&Number.isFinite(d.lon)&&
    d.lat>=23&&d.lat<=38&&d.lon>=60&&d.lon<=78&&d.at<=now&&now-d.at<90000)
  const selected=drivers.find(d=>d.driverId===id)
  useEffect(()=>{
    if (!drivers.length) return
    const update=()=>tick(n=>n+1)
    const timeout=setTimeout(update,Math.min(10000,...drivers.map(d=>90000-(now-d.at))))
    document.addEventListener('visibilitychange',update)
    return ()=>{
      clearTimeout(timeout)
      document.removeEventListener('visibilitychange',update)
    }
  },[now,drivers.length])
  return <section className="panel insight-panel insight-private">
    <div className="fleet-map-heading">
      <h2>Live fleet map</h2>
      {selected&&<button type="button" className="secondary" onClick={()=>setId('')}>Show all drivers</button>}
    </div>
    <p>Only available drivers sharing an approximate location appear here. Updates every 30 seconds while active. Locations expire after 90 seconds.</p>
    {drivers.length?<div className="fleet-map-body">
      <Basemap key={selected?.driverId} drivers={drivers} selected={selected} choose={setId}/>
      <div className="fleet-locations">
        <b><CarFront size={17}/> Sharing location · {drivers.length}</b>
        {drivers.map((d,i)=><button type="button" key={d.driverId} aria-pressed={d===selected} onClick={()=>setId(d.driverId)}>
          <b>{i+1}</b>
          <span><bdi>{d.name}</bdi><small>{d.plate} · {Math.floor((now-d.at)/1000)}s ago</small></span>
          <LocateFixed size={17}/>
        </button>)}
      </div>
    </div>:<p className="fleet-none">No available drivers are sharing a location right now.</p>}
  </section>
}
