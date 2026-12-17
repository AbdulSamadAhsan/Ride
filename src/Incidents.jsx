import { useEffect, useRef, useState } from 'react'
import { Camera, ChevronRight, RefreshCw, ShieldAlert, Trash2, Upload } from 'lucide-react'
import { pickupFields, pickupTimestamp } from '../shared/pakistan-time.mjs'
import { photo } from './DriverDocuments.jsx'
import { dispatch, newToken } from './dispatch.js'
import { Modal } from './Shared.jsx'
import { dateStamp } from './time.js'
import './incidents.css'

const reference=id=>'#'+id.slice(0,8).toUpperCase()
const tripName=t=>(t.kind==='bus'?'Bus ':'Ride ')+reference(t.id)
const tripKey=t=>t?t.kind+'-'+t.id:''

function History({reports}) {
  if(!reports.length)return <p>You haven’t submitted any accident reports.</p>
  return reports.map(r=><article className="di-record" key={r.id}>
    <div className="di-row"><b>{reference(r.id)}</b>
      <span className={'di-state '+r.status}>{r.status==='pending'?'Pending review':'Reviewed'}</span>
    </div>
    <b>{r.location}</b>
    <small>{dateStamp(r.occurredAt)}{r.plate&&' · '+r.plate}</small>
    <small>{r.trip?tripName(r.trip):'No linked trip'} · {r.photoCount} {r.photoCount===1?'photo':'photos'}</small>
    <p dir="auto">{r.description}</p>
    {r.note&&<div className="di-reply"><b>Fleet response</b><p dir="auto">{r.note}</p>
      <small>{dateStamp(r.reviewedAt)}</small></div>}
  </article>)
}

function IncidentDialog({auth,rideId,close}) {
  const [data,setData]=useState()
  const [history,setHistory]=useState(false)
  const [retry,setRetry]=useState(0)
  const [loading,setLoading]=useState(true)
  const [loadError,setLoadError]=useState('')
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [id,setId]=useState(()=>newToken().slice(0,32))
  const [date,setDate]=useState('')
  const [source,setSource]=useState()
  const [location,setLocation]=useState('')
  const [description,setDescription]=useState('')
  const [files,setFiles]=useState([])
  const [busy,setBusy]=useState('')
  const dialog=useRef()
  const picker=useRef(),camera=useRef()
  const {key,token}=auth
  useEffect(()=>{
    let current=true
    setLoading(true)
    setLoadError('')
    dispatch({action:'driverIncidents',key,token}).then(result=>{
      if(!current)return
      setData(result)
      setDate(value=>value||pickupFields(result.now))
      setSource(value=>value??tripKey(result.trips.find(t=>t.kind==='ride'&&t.id===rideId)??result.trips.find(t=>t.active)))
    }).catch(e=>{if(current)setLoadError(e.message)})
      .finally(()=>{if(current)setLoading(false)})
    return ()=>{current=false}
  },[key,token,retry])
  async function select(event) {
    const chosen=Array.from(event.target.files)
    event.target.value=''
    if(!chosen.length||busy)return
    if(files.length+chosen.length>2)return setError('Choose up to two photos.')
    if(chosen.some(f=>!f.type.startsWith('image/')||!f.size))return setError('Choose a JPG or PNG photo.')
    setBusy('photo')
    setError('')
    try {
      const next=[...files]
      // Resize sequentially to reduce phone memory use and strip EXIF data.
      for(const file of chosen)next.push(await photo(file))
      setFiles(next)
    } catch {setError('Couldn’t prepare that photo. Try a smaller JPG or PNG.')}
    finally {setBusy('')}
  }
  function view(past) {
    setHistory(past)
    setNotice('')
    if(past)setRetry(value=>value+1)
    dialog.current.closest('dialog').scrollTop=0
  }
  async function submit(event) {
    event.preventDefault()
    if(busy||!data)return
    const occurredAt=pickupTimestamp(...date.split('T'))
    if(!Number.isSafeInteger(occurredAt))return setError('Check the accident date and time.')
    if(location.trim().length<3||description.trim().length<10)return setError('Enter a location and describe what happened in at least 10 characters.')
    const trip=data.trips.find(t=>tripKey(t)===source)
    if(source&&!trip)return setError('Choose an available trip or select No linked trip.')
    setBusy('submit')
    setError('')
    try {
      const {report}=await dispatch({action:'reportIncident',key,token,id,occurredAt,
        trip:trip&&{id:trip.id,kind:trip.kind},description,location,files:files.map(({type,data})=>({type,data}))})
      setData({...data,reports:[report,...data.reports.filter(r=>r.id!==report.id)]})
      setHistory(true)
      setLoadError('')
      setNotice('Report '+reference(report.id)+' sent to the fleet owner.')
      setId(newToken().slice(0,32))
      setFiles([])
      setLocation('')
      setDescription('')
      setDate(pickupFields(report.createdAt))
      dialog.current.closest('dialog').scrollTop=0
    } catch(e){setError(e.message)}
    finally {setBusy('')}
  }
  return <Modal title="Accident reports" close={()=>{if(busy!=='submit')close()}}>
    <div className="driver-incidents" ref={dialog}>
      <div className="di-tabs" role="group" aria-label="Accident reports">
        <button type="button" disabled={!!busy} aria-pressed={!history} onClick={()=>view(false)}>New report</button>
        <button type="button" disabled={!!busy} aria-pressed={history} onClick={()=>view(true)}>My reports</button>
      </div>
      {!history&&<p className="di-safety">Park safely first. For an emergency in Pakistan, call <a href="tel:15">Police 15</a> or <a href="tel:1122">Rescue 1122</a> where available. Roam cannot dispatch emergency help.</p>}
      {loadError&&<div role="alert" className="error">{loadError}
        <button type="button" onClick={()=>setRetry(value=>value+1)}><RefreshCw size={16}/>Retry</button></div>}
      {loading&&<p role="status">Loading reports…</p>}
      {notice&&<p role="status" className="di-reply">{notice}</p>}
      {data&&(history?<History reports={data.reports}/>:<form autoComplete="off" onSubmit={submit}>
        <label>Trip (optional)
          <select disabled={!!busy} value={source} onChange={e=>setSource(e.target.value)}>
            <option value="">No linked trip</option>
            {data.trips.map(t=><option key={tripKey(t)} value={tripKey(t)}>
              {t.active?'Active · ':''}{tripName(t)} · {dateStamp(t.at)} · {t.plate}
            </option>)}
          </select>
        </label>
        <label>When did it happen? (PKT)
          <input type="datetime-local" required disabled={!!busy} value={date} onChange={e=>setDate(e.target.value)}/>
        </label>
        <label>Where did it happen?
          <input required dir="auto" minLength={3} maxLength={120} placeholder="Road, landmark and city"
            value={location} disabled={!!busy} onChange={e=>setLocation(e.target.value)}/>
        </label>
        <label>What happened?
          <textarea rows={3} dir="auto" required minLength={10} maxLength={600} value={description}
            disabled={!!busy} onChange={e=>setDescription(e.target.value)} placeholder="Describe the accident and any damage"/>
        </label>
        <small>10–600 characters. Leave out contact, ID and medical details.</small>
        <div><b>Photos (optional)</b>
          <p>Add up to two photos of the damage when safe. Keep people and personal information out of view.</p></div>
        {files.map((file,i)=><div className="di-row di-photo" key={i}>
          <img src={'data:'+file.type+';base64,'+file.data} alt={'Accident photo '+(i+1)}/>
          <small>{Math.ceil(file.size/1024)} KiB</small>
          <button type="button" disabled={!!busy} aria-label={'Remove photo '+(i+1)} onClick={()=>{
            setFiles(files.filter((_,j)=>j!==i))
            setError('')
          }}><Trash2 size={18}/></button>
        </div>)}
        {files.length<2&&<div className="di-sources">
          <input type="file" hidden multiple ref={picker} onChange={select} aria-label="Accident photos"
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif"/>
          <input type="file" hidden capture="environment" accept="image/*" ref={camera} onChange={select} aria-label="Camera photo"/>
          <button type="button" disabled={!!busy} onClick={()=>picker.current.click()}><Upload size={16}/>Choose photos</button>
          <button type="button" disabled={!!busy} onClick={()=>camera.current.click()}><Camera size={17}/>Take photo</button>
        </div>}
        {busy==='photo'&&<small role="status">Resizing photo…</small>}
        <p>Only the fleet owner can review this report and open your photos. Sending it leaves your trip and fare unchanged.</p>
        {error&&<div role="alert" className="error">{error}</div>}
        <button className="primary" disabled={!!busy||loading}>{busy==='submit'?'Sending…':'Submit accident report'}</button>
      </form>)}
    </div>
  </Modal>
}

export default function Incidents({auth,rideId}) {
  const [open,setOpen]=useState(false)
  return <>
    <button type="button" className="di-launch" aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      <ShieldAlert size={18} aria-hidden/>Report accident<ChevronRight size={17} aria-hidden/>
    </button>
    {open&&<IncidentDialog key={auth.token} auth={auth} rideId={rideId} close={()=>setOpen(false)}/>}
  </>
}
