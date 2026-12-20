import {tr} from './language.mjs'
import {useEffect,useRef,useState} from 'react'
import {dispatch} from './dispatch.js'
import './matching.css'

export function MatchChoice({choice,change,scheduled,favourites}) {
  return <details className="match-settings">
    <summary>{tr(scheduled?'Driver preferences & dispatch':'Driver preferences')}</summary>
    <label>{tr('Who should get the first offer?')}
      <select value={choice.priority} onChange={e=>change({...choice,priority:e.target.value})}>
        <option value="all">{tr('All eligible drivers')}</option>
        <option value="nearby">{tr('Nearest available driver sharing GPS')}</option>
        {!!favourites && <option value="favourite">{tr('My favourite drivers')}</option>}
      </select>
    </label>
    {choice.priority!=='all'&&<p>{tr('Other eligible drivers can accept after 30 seconds or sooner if the offer is declined. Without nearby GPS, all eligible drivers can accept immediately.')}</p>}
    <label><input type="checkbox" checked={choice.womenOnly} onChange={e=>change({...choice,womenOnly:e.target.checked})}/>{tr('Women drivers only')}</label>
    {choice.womenOnly&&<p>{tr('Drivers identify themselves for this option. Roam doesn’t verify gender. Your search may take longer and stays restricted until you cancel.')}</p>}
    {scheduled && <label><input type="checkbox" checked={choice.autoDispatch} onChange={e=>change({...choice,autoDispatch:e.target.checked})}/>{tr('Start matching 15 minutes before pickup')}</label>}
  </details>
}
export function DriverMatching({auth,driver}) {
  const [nearby,setNearby]=useState(false)
  const [riderMap,setRiderMap]=useState(false)
  const [women,setWomen]=useState(false)
  const [message,setMessage]=useState('')
  // Serialize consent changes. A late response to an old check-in must
  // never turn sharing back on after the driver switched it off.
  const queue=useRef(Promise.resolve())
  const {key,token}=auth
  useEffect(()=>{
    if(!nearby&&!women)return
    let cancelled=false,busy=false
    const send=fields=>{
      const next=queue.current.then(()=>dispatch({action:'presence',key,token,...fields}))
      queue.current=next.catch(()=>{})
      return next
    }
    const publish=async()=>{
      if(busy||cancelled||document.hidden)return
      busy=true
      try{
        let position
        if(nearby){
          if(!navigator.geolocation)throw Error('GPS unavailable')
          const p=await new Promise((ok,fail)=>navigator.geolocation.getCurrentPosition(ok,fail,{maximumAge:25000,timeout:10000}))
          position={lat:+p.coords.latitude.toFixed(3),lon:+p.coords.longitude.toFixed(3)}
        }
        if(cancelled)return
        await send({nearby,women,riderMap:nearby&&riderMap,...position})
        if(!cancelled)setMessage('Available for matching')
      }catch{
        if(!cancelled)setMessage('Availability update failed. Check your connection and location permissions.')
      }finally{busy=false}
    }
    setMessage('Updating availability…')
    publish()
    const interval=setInterval(publish,45000)
    document.addEventListener('visibilitychange',publish)
    return ()=>{
      cancelled=true
      clearInterval(interval)
      document.removeEventListener('visibilitychange',publish)
      send({nearby:false,women:false})
    }
  },[key,token,nearby,riderMap,women,driver.plate,driver.vehicle,driver.name])
  return <details className="match-settings">
    <summary>{tr('Matching preferences')}</summary>
    <label><input type="checkbox" checked={nearby} onChange={e=>{
      setNearby(e.target.checked)
      if(!e.target.checked)setRiderMap(false)
    }}/>{tr('Share approximate GPS with dispatch and the admin map for nearby offers')}</label>
    <label><input type="checkbox" checked={riderMap} aria-describedby="driver-map-consent" onChange={e=>{
      setRiderMap(e.target.checked)
      if(e.target.checked)setNearby(true)
    }}/>{tr('Show my area on the rider map')}</label>
    <p id="driver-map-consent">{tr('Turns on GPS sharing above. Nearby riders see only your approximate area and ride type while you’re available.')}</p>
    <label><input type="checkbox" checked={women} onChange={e=>setWomen(e.target.checked)}/>I’m a woman driver and want women-driver requests</label>
    <p>Optional while online and available. Updates expire after 90 seconds. Turn these on again after taking a ride.</p>
    {(nearby||women)&&<p role="status">{message}</p>}
  </details>
}
