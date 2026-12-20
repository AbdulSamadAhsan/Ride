import {tr} from './language.mjs'
import { useState } from 'react'
import { Check, Copy, LocateFixed, Phone } from 'lucide-react'
import { Modal } from './Shared.jsx'
import { dateStamp } from './time.js'
import './emergency.css'

function tripDetails(ride) {
  const {driver,plan} = ride
  const place = (p) => [p.name,p.address].filter(Boolean).join(', ')
  return [
    ...(driver ? [['Plate',driver.plate],['Vehicle',driver.car],['Driver',driver.name]] : []),
    ['Pickup',place(plan.pickup)],
    ...(plan.stops ?? []).map((p,i)=>['Stop '+(i+1),place(p)]),
    ['Drop-off',plan.dropoff ? place(plan.dropoff) : tr('No destination set')],
    ['Roam ride',ride.id.slice(0,8).toUpperCase()],
  ]
}

export function Emergency({ride,close}) {
  const [locating,setLocating] = useState(false)
  const [error,setError] = useState('')
  const [fix,setFix] = useState()
  const [copy,setCopy] = useState()

  function locate() {
    function unavailable() {
      setLocating(false)
      setError('Location unavailable. Tell the dispatcher a nearby street, intersection or landmark.')
    }
    setLocating(true)
    setError('')
    setFix(undefined)
    setCopy(undefined)
    try {
      navigator.geolocation.getCurrentPosition(({coords,timestamp})=>{
        const {latitude,longitude,accuracy} = coords
        if (![latitude,longitude,accuracy].every(Number.isFinite)) return unavailable()
        setFix({
          point:latitude.toFixed(5)+', '+longitude.toFixed(5),
          measured:'Accuracy ±'+Math.ceil(accuracy)+' m · '+dateStamp(timestamp || Date.now()),
        })
        setLocating(false)
      },unavailable,{enableHighAccuracy:true,maximumAge:0,timeout:10000})
    } catch {unavailable()}
  }

  const rows = ride ? tripDetails(ride) : []
  const text = [
    ...(fix ? ['Device location · '+fix.point,fix.measured] : []),
    ...rows.map(row=>row.join(' · ')),
  ].join('\n')
  async function copyDetails() {
    try {
      await navigator.clipboard.writeText(text)
      setCopy({text,ok:true})
    } catch {setCopy({text,ok:false})}
  }

  return <Modal title="Emergency SOS" close={close}>
    <div className="roam-sos">
      <h3>Emergency services in Pakistan</h3>
      <a className="sos-dial" href="tel:15"><Phone size={21} aria-hidden/>{tr('Call Police · 15')}</a>
      <a className="sos-dial" href="tel:1122"><Phone size={21} aria-hidden/>{tr('Call Rescue · 1122')}</a>
      <p>Rescue 1122 provides ambulance, fire and rescue services where available. Outside Pakistan, call your local emergency number.</p>
      <p>{tr('These buttons open your dialler. If it doesn’t open, dial the number directly. Roam doesn’t send an alert.')}</p>

      <section>
        <h3>{tr('Your location')}</h3>
        <div role="status">
          {fix && <div className="sos-fix">
            <strong>{fix.point}</strong>
            <p>{fix.measured}</p>
          </div>}
          {error && <p className="error">{error}</p>}
        </div>
        <button type="button" className="secondary" disabled={locating} onClick={locate}>
          <LocateFixed size={18} aria-hidden="true"/>{locating ? 'Locating…' : tr(fix ? 'Refresh location' : 'Show my location')}
        </button>
        <p>Get a one-time location to read to the dispatcher. You can call without it.</p>
      </section>

      {text && <section>
        <div className="sos-heading">
          {ride && <h3>{tr('Ride details')}</h3>}
          <button type="button" onClick={copyDetails}>
            {copy?.text===text && copy.ok ? <Check size={17} aria-hidden="true"/> : <Copy size={17} aria-hidden="true"/>}
            Copy details
          </button>
        </div>
        {copy?.text===text && (copy.ok ? <p role="status">Copied to your clipboard.</p> : <>
          <p role="status">Select and copy these details manually.</p>
          <textarea aria-label="Details to copy" rows={4} readOnly value={text} onFocus={e=>e.currentTarget.select()}/>
        </>)}
        {ride && <dl>{rows.map(([key,value])=><div key={key}>
          <dt>{key}</dt><dd>{value}</dd>
        </div>)}</dl>}
      </section>}
    </div>
  </Modal>
}
