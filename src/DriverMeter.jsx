import { useEffect, useState } from 'react'
import { ArrowRight, Gauge, Square } from 'lucide-react'
import { canServeAirport } from '../shared/airport.mjs'
import { dispatch } from './dispatch.js'
import { StartPin } from './Pickup.jsx'
import { tr } from './language.mjs'
import { money } from './Earnings.jsx'
import { asciiDigits } from '../shared/phone.mjs'
import './driver-meter.css'

// The meter requires a fresh fix for billing. This never opts the driver in
// to sharing their live position on the rider or dispatcher map.
export function meterPosition(timeout=10_000) {
  let timer
  return new Promise((resolve,reject)=>{
    const fail=error=>reject(new Error(error?.code===1 || !navigator.geolocation
      ? 'Allow location access on this device to start a metered ride.'
      : 'Waiting for a more accurate GPS reading. Check your signal and try again.'))
    if(!navigator.geolocation)return fail()
    // Browser GPS timeouts may exclude permission prompts. Never leave a
    // driver waiting indefinitely to stop the clock at drop-off.
    timer=setTimeout(fail,timeout+500)
    navigator.geolocation.getCurrentPosition(({coords,timestamp})=>{
      const {latitude:lat,longitude:lon,accuracy}=coords
      if(!Number.isFinite(lat) || !Number.isFinite(lon) || !(accuracy>0 && accuracy<=50) ||
        !(Math.abs(Date.now()-timestamp)<=15_000))return fail()
      resolve({lat,lon,accuracy})
    },fail,{enableHighAccuracy:true,maximumAge:0,timeout})
  }).finally(()=>clearTimeout(timer))
}

export function MeterTerms({ride}) {
  const restricted=!canServeAirport(ride.plan.vehicle,ride.category)
  const active=ride.status==='riding'
  if(active&&!restricted)return null
  return <div className="dr-meter-terms">
    {!active && <p>{tr('Confirm the destination with the passenger. The fare uses distance and time, subject to the minimum. If GPS is unavailable, the rider must approve the odometer readings.')}</p>}
    {restricted && <strong>{tr('No airport drop-offs in this category.')}</strong>}
  </div>
}

function readingTenths(text) {
  const value=asciiDigits(text.trim()).replace(/[٫,]/,'.')
  if(!/^\d{1,7}(?:\.\d)?$/.test(value))return
  const [whole,fraction='0']=value.split('.')
  return Number(whole)*10+Number(fraction)
}

const formatReading=value=>(value/10).toFixed(1)+' km'

function ReadingInput({start=false,value,setValue,disabled}) {
  return <label className="dr-odo-field">
    {tr(start?'Starting odometer (km)':'Ending odometer (km)')}
    <input type="text" inputMode="decimal" autoComplete="off" dir="ltr"
      placeholder={start?'14530.2':'14534.8'} value={value} disabled={disabled}
      onChange={e=>setValue(e.target.value)}/>
  </label>
}

function LocationHelp() {
  return <details className="dr-gps-help">
    <summary>{tr('Turn on precise location')}</summary>
    <p><b>Android</b> · {tr('Turn on Location. In Settings → Apps → Chrome → Permissions, allow precise location. On this site, tap the icon beside the address → Permissions → Location → Allow.')}</p>
    <p><b>iPhone</b> · {tr('In Settings → Privacy & Security → Location Services, allow precise location for Safari Websites. In Safari, open Website Settings and allow Location.')}</p>
    <p>{tr('Return here and tap Start ride again, or use the odometer.')}</p>
  </details>
}

export function MeterStart({ride,pending,act}) {
  const [error,setError]=useState('')
  const [manual,setManual]=useState(false)
  const [value,setValue]=useState('')
  const [help,setHelp]=useState(false)
  const reading=readingTenths(value)
  const invalid=manual && reading===undefined
  async function start(pin) {
    if(pending || invalid)return
    setError('')
    const failure=await act('start',ride.id,pin,manual ? {odometerStart:reading} : undefined)
    if(!manual && failure && [tr('Allow location access on this device to start a metered ride.'),
      tr('Waiting for a more accurate GPS reading. Check your signal and try again.'),
      tr('Use an accurate GPS location in Pakistan (within 50 metres).')].includes(failure))setHelp(true)
    if(ride.pinRequired)return failure
    if(failure)setError(failure)
  }
  return <div className="dr-meter-start">
    {manual ? <>
      <p>{tr('Show the passenger the vehicle’s total kilometres before starting. At drop-off, the rider must approve the readings and fare before the end OTP.')}</p>
      <ReadingInput start value={value} disabled={pending} setValue={next=>{setValue(next);setError('')}}/>
      {value && invalid && <p role="alert" className="error">{tr('Enter kilometres with up to one decimal place, without thousands separators.')}</p>}
    </> : <p>{tr('Starting uses GPS for billing until you stop the meter. Keep the driver screen open and online. Live location sharing is separate.')}</p>}
    {error && <p role="alert" className="error">{error}</p>}
    {!manual && help && <LocationHelp/>}
    {ride.pinRequired ? !invalid && <StartPin key={String(manual)} start={start} pending={pending}/> :
      <button type="button" className="primary" disabled={pending||invalid} onClick={()=>start()}>
        {pending ? tr(manual?'Starting…':'Checking GPS…') : <>{tr(manual?'Start with odometer':'Start ride')} <ArrowRight size={18}/></>}
      </button>}
    <button type="button" className="secondary" disabled={pending} onClick={()=>{setError('');setManual(!manual)}}>
      <Gauge size={18} aria-hidden/>{tr(manual?'Use GPS instead':'Use odometer instead')}
    </button>
  </div>
}

function OdometerStop({ride,act,pending}) {
  const {meter}=ride
  const {proposal,confirmed,declined,odometerStart}=meter
  const [value,setValue]=useState('')
  const [airport,setAirport]=useState(false)
  const [error,setError]=useState('')
  const end=readingTenths(value)
  const invalid=end===undefined || end<odometerStart || end-odometerStart>4830
  const sent=proposal || confirmed
  const distance=proposal?.km??meter.km
  async function stop() {
    if(invalid||pending)return
    setError('')
    const failure=await act('stopMeter',ride.id,undefined,{
      odometerEnd:end,airportDropoff:airport,previousProposalId:meter.declinedId,
    })
    if(failure)setError(failure)
  }
  return <section className="dr-meter" aria-label={tr('Trip meter')}>
    <strong><Gauge size={19} aria-hidden/>{tr(meter.stoppedAt?'Meter stopped':'Meter running')} · {tr('Odometer')}</strong>
    <dl>
      <div><dt>{tr('Start reading')}</dt><dd dir="ltr">{formatReading(odometerStart)}</dd></div>
      <div><dt>{tr('Trip time billed')}</dt><dd dir="ltr">{meter.minutes} min</dd></div>
      {sent && <>
        <div><dt>{tr('End reading')}</dt><dd dir="ltr">{formatReading(proposal?.odometerEnd??meter.odometerEnd)}</dd></div>
        <div><dt>{tr('Odometer distance')}</dt><dd dir="ltr">{distance.toFixed(1)} km</dd></div>
      </>}
    </dl>
    {confirmed ? <p role="status">{tr('Reading approved. Ask for the end OTP.')}</p> : proposal ? <>
      <p role="status">{tr('Waiting for the rider to confirm the distance and fare. The clock has stopped.')}</p>
      {proposal.airportDropoff && <p>{tr('Airport drop-off')}</p>}
      <p>{tr('Proposed fare')} · <bdi>{money(proposal.totalCents)}</bdi></p>
      {proposal.netCents!=null && <p>{tr('Your estimated net')} · <bdi>{money(proposal.netCents)}</bdi></p>}
    </> : <>
      {declined ? <p className="dr-meter-warning" role="status">{tr('The rider requested a correction. Check the reading and send it again. The clock stays stopped.')}</p> :
        <p>{tr('At drop-off, park and enter the vehicle’s total kilometres. Sending this reading stops the clock.')}</p>}
      <ReadingInput value={value} setValue={next=>{setValue(next);setError('')}} disabled={pending}/>
      {value && invalid && <p className="error" role="alert">{tr('Check the end reading. Trip distance must be 0–483 km, with up to one decimal place.')}</p>}
      {!invalid && <p>{tr('Odometer distance')} · <bdi>{formatReading(end-odometerStart)}</bdi></p>}
      {canServeAirport(ride.plan.vehicle,ride.category) &&
        <label className="dr-odo-check"><input type="checkbox" checked={airport} disabled={pending}
          onChange={e=>setAirport(e.target.checked)}/>{tr('Airport drop-off')}</label>}
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary" type="button" disabled={invalid||pending} onClick={stop}>
        {tr(pending?'Sending…':declined?'Send corrected reading':'Stop meter and send reading')}
      </button>
    </>}
  </section>
}

function useMeterFixes({id,meter},{key,token},pending) {
  const [notice,setNotice]=useState('')
  const running=!!meter&&meter.mode!=='odometer'&&!meter.stoppedAt&&!pending
  useEffect(()=>{
    if(!running)return
    let disposed=false
    let sending=false
    let next=0
    async function sample() {
      if(disposed||sending||Date.now()<next)return
      if(!navigator.onLine) {
        setNotice('Offline. Reconnect to resume GPS updates.')
        return
      }
      sending=true
      // Leave room for interval jitter while suppressing duplicate fixes
      // from an online or visibility event just before the next tick.
      next=Date.now()+8_000
      try {
        const fix=await meterPosition()
        if(disposed)return
        await dispatch({action:'meterFix',id,key,token,fix})
        if(!disposed)setNotice('')
      } catch(error) {
        if(disposed)return
        // A new tab or recent start may already have an accepted fix.
        if(error.status===429)return
        setNotice('GPS update missed. Check your connection and allow precise location. Retrying automatically.')
      } finally {sending=false}
    }
    if(Date.now()-meter.startedAt>=10_000)sample()
    const timer=setInterval(sample,10_000)
    document.addEventListener('visibilitychange',sample)
    window.addEventListener('online',sample)
    return ()=>{
      disposed=true
      clearInterval(timer)
      document.removeEventListener('visibilitychange',sample)
      window.removeEventListener('online',sample)
    }
  },[id,key,token,meter?.startedAt,running])
  return running && notice
}

export function DriverMeter({ride,auth,act,pending}) {
  const {meter}=ride
  const [confirm,setConfirm]=useState(false)
  const [error,setError]=useState('')
  const notice=useMeterFixes(ride,auth,pending)
  if(!meter)return <p className="dr-hint" role="status">{tr('Checking the meter…')}</p>
  if(meter.mode==='odometer')return <OdometerStop key={meter.declinedId??'first'} ride={ride} act={act} pending={pending}/>
  const stopped=!!meter.stoppedAt
  async function stop() {
    if(pending)return
    setError('')
    const failure=await act('stopMeter',ride.id)
    if(failure)setError(failure)
  }
  return <section className="dr-meter" aria-label={tr('Trip meter')}>
    <strong><Gauge size={19} aria-hidden/>{tr(stopped?'Meter stopped':'Meter running')}</strong>
    <dl>
      <div><dt>{tr('GPS distance')}</dt><dd dir="ltr">{meter.km.toFixed(1)} km</dd></div>
      <div><dt>{tr('Trip time billed')}</dt><dd dir="ltr">{meter.minutes} min</dd></div>
    </dl>
    {meter.gap && <p className="dr-meter-warning">{tr('GPS gap flagged for review. Only recorded distance and elapsed time count.')}</p>}
    {notice && <p className="dr-meter-warning" role="status">{tr(notice)}</p>}
    {!stopped && <>
      {error && <p role="alert" className="error">{error}</p>}
      {confirm ? <>
        <p>{tr('At the final stop? This ends distance and time charges. You’ll still need the end OTP to complete the ride.')}</p>
        <button className="primary" type="button" disabled={pending} onClick={stop}>{tr(pending?'Stopping…':'Confirm stop')}</button>
        <button className="secondary" type="button" disabled={pending} onClick={()=>{setError('');setConfirm(false)}}>{tr('Keep running')}</button>
      </> : <>
        <p>{tr('Keep the driver screen open and online for GPS billing. Stop the meter when parked at drop-off.')}</p>
        <button className="primary" type="button" disabled={pending} onClick={()=>setConfirm(true)}>
          <Square size={16} aria-hidden/> {tr('Stop meter')}
        </button>
      </>}
    </>}
  </section>
}
