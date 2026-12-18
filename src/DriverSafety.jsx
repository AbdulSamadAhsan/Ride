import {currentLanguage,tr} from './language.mjs'
import { useEffect, useId, useRef, useState } from 'react'
import { Ban, Check, ChevronRight, Flag, RefreshCw, ShieldCheck, Star } from 'lucide-react'
import { Modal } from './Shared.jsx'
import { dispatch, historyToken } from './dispatch.js'
import { dateStamp } from './time.js'
import './driver-safety.css'

const reasons = {
  safety:'Safety or dangerous driving', conduct:'Driver conduct', vehicle:'Vehicle or plate issue',
  payment:'Payment issue', other:'Other',
}
const passengerReasons = {
  safety:'Safety concern', conduct:'Passenger conduct', payment:'Payment issue', damage:'Vehicle damage', other:'Other',
}
const states = {pending:'Pending review',resolved:'Resolved',dismissed:'Dismissed'}
const managerName = 'Favourite drivers, blocks & reports'
const errorText = reason => reason instanceof Error ? reason.message : 'Unable to connect. Please try again.'

function ReportDetails({report,passenger=false}) {
  return <article className="ds-card">
    <div className="ds-row"><strong>{passenger?tr(passengerReasons[report.topic]):report.driver+' · '+report.plate}</strong>
      <span className={'ds-status ds-'+report.status}>{tr(states[report.status])}</span>
    </div>
    <small>Ride {report.rideId.slice(0,8).toUpperCase()} · {dateStamp(report.createdAt)}</small>
    {!passenger && <b>{tr(reasons[report.topic])}</b>}
    <p dir="auto">{report.description}</p>
    {report.resolution && <div className="ds-review">
      <b>{tr('Admin response')}</b>
      <p dir="auto">{report.resolution}</p>
      {report.reviewedAt && <small>{dateStamp(report.reviewedAt)}</small>}
    </div>}
  </article>
}

function EmergencyGuidance() {
  if (currentLanguage()==='ur') return <p className="ds-warning" lang="ur" dir="rtl">فوری خطرے میں پاکستان میں <a href="tel:15">پولیس 15</a> یا جہاں دستیاب ہو <a href="tel:1122">ریسکیو 1122</a> کو کال کریں۔ روم ہنگامی مدد نہیں بھیج سکتا۔</p>
  return <p className="ds-warning">In immediate danger? Call <a href="tel:15">Police 15</a> or <a href="tel:1122">Rescue 1122</a> where available in Pakistan. Roam cannot dispatch emergency help.</p>
}

function ReportForm({busy,onSend,passenger=false}) {
  const [topic,setTopic] = useState('')
  const [description,setDescription] = useState('')
  const hint = useId()
  const valid = topic && description.trim().length>=5 && description.length<=500
  return <form className="ds-form" onSubmit={event=>{
    event.preventDefault()
    if (valid && !busy) onSend({action:passenger?'reportPassenger':'reportDriver',topic,description:description.trim()})
  }}>
    <label>{tr('Reason for report')}
      <select required value={topic} disabled={busy} onChange={e=>setTopic(e.target.value)}>
        <option value="" disabled>{tr('Choose a reason')}</option>
        {Object.entries(passenger?passengerReasons:reasons).map(([key,label])=><option key={key} value={key}>{tr(label)}</option>)}
      </select>
    </label>
    <label>{tr('What happened?')}
      <textarea rows="4" required minLength={5} maxLength={500} aria-describedby={hint}
        autoComplete="off" dir="auto" value={description} disabled={busy}
        onChange={e=>setDescription(e.target.value)} placeholder={tr('Describe the incident in your own words.')}/>
    </label>
    <small id={hint}>{tr('Use 5 to 500 characters. Leave out numbers, links, codes, contact and payment details.')} {description.length}/500</small>
    <p>{tr(passenger?'Only Roam admins receive this report. It won’t change the trip, payment or rating.':'Only Roam admins receive your report. Reporting does not block the driver or change your booking.')}</p>
    <button className="primary" disabled={busy || !valid}>{tr(busy?'Submitting…':'Submit report')}</button>
  </form>
}

function SafetyDialog({mode,ride,access,close,onUpdate}) {
  const [data,setData] = useState()
  const [retry,setRetry] = useState(0)
  const [selected,setSelected] = useState()
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [success,setSuccess] = useState('')
  const id = ride?.id
  const token = () => access ?? historyToken()
  const managing = mode==='manage'
  const driver = selected ?? data?.driver
  const favouriteMode = mode==='favourite' || selected?.favourite
  const favourite = driver?.favourite
  const blocked = driver?.blocked
  const existing = mode==='report' && data?.reports.find(r=>r.rideId===id && r.driverId===driver?.driverId)
  const title = success ? 'Driver preferences' : managing && !selected ? managerName
    : mode==='report' ? 'Report driver' : favouriteMode ? (favourite ? 'Remove favourite' : 'Add favourite driver')
    : blocked ? 'Unblock driver' : 'Block driver'
  useEffect(()=>{
    let current = true
    async function load() {
      try {
        const result = await dispatch({action:'driverSafety',id,token:token()})
        if (!current) return
        if (id && !result.driver) throw new Error('No driver is available for this ride.')
        setData(result)
        if (result.driver) onUpdate(result.driver)
      } catch (reason) {if (current) setError(errorText(reason))}
    }
    load()
    return ()=>{current=false}
  },[id,access,retry])
  function refresh() {
    setError('')
    setSuccess('')
    setData(undefined)
    setRetry(n=>n+1)
  }
  async function save(payload) {
    if (busy || !driver) return
    setBusy(true)
    setError('')
    try {
      const result = await dispatch({...payload,id,token:token(),driverId:driver.driverId})
      setData(result)
      if (result.driver) onUpdate(result.driver)
      if (mode==='report') setSuccess('Report submitted. Check its status in My rides → History → '+managerName+'.')
      else if (favouriteMode) setSuccess(payload.favourite
        ? 'Favourite driver saved. You can choose this driver when you book again.' : 'Driver removed from your favourites.')
      else {
        setSuccess(payload.blocked ? 'Driver blocked. You won’t be matched with this driver on future bookings.'
          : 'Driver unblocked. You can be matched with this driver again.')
      }
      setSelected(undefined)
    } catch (reason) {setError(errorText(reason))}
    finally {setBusy(false)}
  }
  const back = selected && !busy ? ()=>{setSelected(undefined);setError('')} : undefined
  const reports = data?.reports ?? []
  return <Modal title={title} close={()=>{if (!busy) close()}} back={back}>
    <div className="ds-panel">
      {mode==='report' && !success && <EmergencyGuidance/>}
      {!data && !error && <p role="status">{tr('Loading driver details…')}</p>}
      {success ? <>
        <p className="ds-success" role="status"><Check size={19} aria-hidden/>{tr(success)}</p>
        {existing && <ReportDetails report={existing}/>}
        <button className="primary" onClick={managing?refresh:close}>{tr('Done')}</button>
      </> : data && managing && !selected ? <>
        <button type="button" className="ds-refresh" onClick={refresh}><RefreshCw size={16} aria-hidden/>{tr('Refresh')}</button>
        <section>
          <h3>{tr('Favourite drivers')}</h3>
          {data.favouriteDrivers?.length ? data.favouriteDrivers.map(d=><div key={d.driverId} className="ds-card">
            <div className="ds-row">
              <div><strong>{d.name} · {d.plate}</strong><small>Saved {dateStamp(d.favouriteAt)}</small></div>
              <button className="ds-unblock" onClick={()=>setSelected({...d,favourite:true})}>Remove</button>
            </div>
          </div>) : <p>{tr('Open a ride to save its driver as a favourite.')}</p>}
        </section>
        <section>
          <h3>{tr('Blocked drivers')}</h3>
          {data.blockedDrivers.length ? data.blockedDrivers.map(d=><div key={d.driverId} className="ds-card">
            <div className="ds-row">
              <div><strong>{d.name} · {d.plate}</strong><small>Blocked {dateStamp(d.blockedAt)}</small></div>
              <button className="ds-unblock" onClick={()=>setSelected({...d,blocked:true})}>{tr('Unblock')}</button>
            </div>
          </div>) : <p>{tr('You haven’t blocked any drivers.')}</p>}
        </section>
        <section>
          <h3>{tr('Driver reports')}</h3>
          {reports.length ? reports.map(r=><ReportDetails key={r.id} report={r}/>) : <p>{tr('No reports yet. Select a ride in History to report its driver.')}</p>}
        </section>
      </> : driver && <>
        {mode==='report' && existing ? <>
          <ReportDetails report={existing}/>
          <button className="secondary" onClick={refresh}>{tr('Refresh report')}</button>
        </> : <>
          <div className="ds-card">
            <strong>{driver.name} · {driver.plate}</strong>
            {id && <small>Ride {id.slice(0,8).toUpperCase()}</small>}
          </div>
          {mode==='report' ? <ReportForm busy={busy} onSend={save}/> : favouriteMode ? <>
            <p>{tr(blocked ? 'Unblock this driver before adding them to your favourites.'
              : favourite ? 'Remove this driver from your favourites? You can still be matched with them.'
              : 'Save this driver so you can request them on a future booking. Availability depends on the driver.')}</p>
            {!blocked && <button className="primary" disabled={busy} onClick={()=>save({action:'setDriverFavourite',favourite:!favourite})}>
              {tr(busy ? 'Saving…' : favourite ? 'Confirm removal' : 'Confirm favourite')}
            </button>}
            <button className="ds-cancel" disabled={busy} onClick={back || close}>{tr('Cancel')}</button>
          </> : <>
            <p>{tr(blocked ? 'This driver will be eligible for your future bookings again. Your reports will stay on file.'
              : 'You won’t be matched with this driver on future bookings. Blocking does not cancel this ride, change your fare or send a report.')}</p>
            {favourite && <p>{tr('This will also remove the driver from your favourites.')}</p>}
            <button className="primary" disabled={busy} onClick={()=>save({action:'setDriverBlock',blocked:!blocked})}>
              {busy ? 'Saving…' : tr(blocked ? 'Confirm unblock' : 'Confirm block')}
            </button>
            <button className="ds-cancel" disabled={busy} onClick={back || close}>{tr('Cancel')}</button>
          </>}
        </>}
      </>}
      {error && <p className="error" role="alert">{tr(error)} {!data && <button className="text-link" onClick={refresh}>{tr('Retry')}</button>}</p>}
    </div>
  </Modal>
}

// A receipt can belong to another device's authorized history token. Keep
// only the two button states outside the dialog, and recheck before saving.
export function DriverSafety({ride,access}) {
  const [mode,setMode] = useState()
  const [{blocked,favourite},setPreferences] = useState({})
  const update = ({blocked,favourite})=>setPreferences({blocked,favourite})
  const id = ride?.id
  useEffect(()=>{
    if (!id) return
    let current=true
    async function load() {
      try {
        const result = await dispatch({action:'driverSafety',id,token:access ?? historyToken()})
        if (current && result.driver) {
          const {blocked,favourite} = result.driver
          // A dialog opened in the meantime may already have newer details.
          setPreferences(previous=>previous.blocked===undefined ? {blocked,favourite} : previous)
        }
      } catch { /* Recheck in the dialog and let the rider retry there. */ }
    }
    load()
    return ()=>{current=false}
  },[id,access])
  return <>
    {ride ? <div className="ds-actions" role="group" aria-label={tr('Driver preferences and safety')}>
      {!blocked && <button type="button" className="ds-favourite" aria-haspopup="dialog" onClick={()=>setMode('favourite')}>
        <Star size={16} aria-hidden fill={favourite?'currentColor':'none'}/>{tr(favourite?'Remove favourite':'Add favourite driver')}
      </button>}
      <button type="button" aria-haspopup="dialog" onClick={()=>setMode('block')}>
        <Ban size={16} aria-hidden/>{tr(blocked?'Unblock driver':'Block driver')}
      </button>
      <button type="button" aria-haspopup="dialog" onClick={()=>setMode('report')}>
        <Flag size={16} aria-hidden/>{tr('Report driver')}
      </button>
    </div> : <button type="button" className="ds-manager" aria-haspopup="dialog" onClick={()=>setMode('manage')}>
      <ShieldCheck size={19} aria-hidden/>{tr(managerName)}<ChevronRight size={17} aria-hidden/>
    </button>}
    {mode && <SafetyDialog mode={mode} ride={ride} access={access} close={()=>setMode(undefined)} onUpdate={update}/>}
  </>
}


// Drivers can check an existing report without loading rider details or
// making another request for every card shown in the dispatch list.
export function PassengerReport({auth,ride}) {
  const [open,setOpen]=useState(false)
  const [submitted,setSubmitted]=useState(false)
  const title=ride ? submitted?'View passenger report':'Report passenger' : 'My passenger reports'
  return <>
    <button type="button" aria-haspopup="dialog" className={ride?'ds-passenger':'tc-inbox'} onClick={()=>setOpen(true)}>
      <Flag size={17} aria-hidden/>{tr(title)}{!ride && <ChevronRight size={17} aria-hidden/>}
    </button>
    {open && <PassengerDialog auth={auth} ride={ride} close={()=>setOpen(false)} onReported={()=>setSubmitted(true)}/>}
  </>
}

function PassengerDialog({auth:{key,token},ride,close,onReported}) {
  const [reports,setReports]=useState()
  const [attempt,retry]=useState(0)
  const [error,setError]=useState('')
  const [submitted,setSubmitted]=useState(false)
  const [busy,setBusy]=useState(false)
  const sending=useRef(false)
  const id=ride?.id
  useEffect(()=>{
    let current=true
    dispatch({action:'passengerReports',id,key,token}).then(result=>{
      if (!current) return
      if (!Array.isArray(result.reports)) throw new Error('Unable to load reports.')
      const items=id?result.reports.filter(r=>r.rideId===id):result.reports
      if (id && items.length) onReported()
      setReports(items)
    }).catch(e=>{if (current) setError(errorText(e))})
    return ()=>{current=false}
  },[key,token,id,attempt])
  async function send(payload) {
    if (sending.current || !id) return
    sending.current=true
    setBusy(true)
    setError('')
    try {
      const {report}=await dispatch({...payload,id,key,token})
      if (report?.rideId!==id) throw new Error('Refresh the report to confirm submission.')
      setReports([report])
      setSubmitted(true)
      onReported()
    } catch(e) {setError(errorText(e))}
    finally {sending.current=false;setBusy(false)}
  }
  const refresh=()=>{setReports(undefined);setError('');setSubmitted(false);retry(n=>n+1)}
  const create=id&&reports?.length===0
  return <Modal title={!id?'My passenger reports':reports?.length?'Passenger report':'Report passenger'}
    close={()=>{if (!sending.current) close()}}>
    <div className="ds-panel">
      {!reports && !error && <p role="status">{tr('Loading reports…')}</p>}
      {submitted && <p className="ds-success" role="status"><Check size={19} aria-hidden/>{tr('Report submitted for review.')}</p>}
      {create ? <>
        <EmergencyGuidance/>
        <div className="ds-card">
          <strong>Ride #{id.slice(0,8).toUpperCase()}</strong>
          <span>{tr('Booked by')} <bdi>{ride.riderName||tr('Rider')}</bdi></span>
          {(ride.guest || ride.service?.type==='parcel') && <p>{tr('This report is linked to the booking profile. Describe who was involved without naming them.')}</p>}
        </div>
        <ReportForm passenger busy={busy} onSend={send}/>
      </> : reports && <>
        {!reports.length && <p>{tr('Open a current ride or a receipt in Ride history to report a passenger.')}</p>}
        {reports.map(report=><ReportDetails passenger key={report.id} report={report}/>)}
        <button type="button" className="secondary" onClick={refresh}>{tr('Refresh')}</button>
      </>}
      {error && <p className="error" role="alert">{tr(error)} {!reports && <button className="text-link" onClick={refresh}>{tr('Retry')}</button>}</p>}
    </div>
  </Modal>
}
