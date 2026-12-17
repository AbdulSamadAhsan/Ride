import { useEffect, useState } from 'react'
import { Camera, Check, ChevronRight, CircleAlert, RefreshCw, Search, ShieldCheck } from 'lucide-react'
import { AccessError, incidents } from './client.js'
import { Dialog } from './Dialog.jsx'
import { busDriverRef, matches, ref, stamp, time } from './model.js'
import './incidents.css'

const expired='Your session ended. Sign in again.'
const status=report=>report.status==='pending'?'Pending':'Reviewed'
const photos=n=>n+' '+(n===1?'photo':'photos')
const source=report=>report.trip?(report.trip.kind==='bus'?'Bus ':'Ride ')+ref(report.trip.id):'No linked trip'

function Photo({item,index,access,logout,busy}) {
  const [src,setSrc]=useState('')
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(false)
  async function view() {
    if(src)return setSrc('')
    setError('')
    setLoading(true)
    try {
      const file=await incidents(access,{action:'viewIncidentPhoto',id:item.id,index})
      if(!['image/png','image/jpeg'].includes(file.type)||!file.data)throw new Error('Couldn’t verify this photo.')
      setSrc('data:'+file.type+';base64,'+file.data)
    } catch(e) {
      if(e instanceof AccessError)logout(expired)
      else setError(e.message)
    } finally {setLoading(false)}
  }
  return <div className="accident-image">
    <button type="button" className="secondary" onClick={view} disabled={loading||busy} aria-expanded={!!src}>
      <Camera size={17}/>{loading?'Loading…':(src?'Hide':'View')+' photo '+(index+1)}
    </button>
    {error&&<div role="alert" className="form-error">{error}</div>}
    {src&&<img src={src} alt={'Accident photo '+(index+1)} onError={()=>{
      setSrc('')
      setError('Couldn’t display this photo. Try again.')
    }}/>}
  </div>
}

function Review({item,access,logout,close,saved}) {
  const [busy,setBusy]=useState(false)
  const [note,setNote]=useState('')
  const [error,setError]=useState('')
  async function submit(event) {
    event.preventDefault()
    if(busy||note.trim().length<3)return
    setError('')
    setBusy(true)
    try {
      const {report}=await incidents(access,{action:'reviewIncident',id:item.id,decision:'resolved',note:note.trim()})
      saved(report)
    } catch(e) {
      if(e instanceof AccessError)logout(expired)
      else setError(e.message)
    } finally {setBusy(false)}
  }
  return <Dialog title={'Accident · '+ref(item.id)} close={close} busy={busy}>
    <div className="accident-detail">
      <div className="accident-header">
        <strong><bdi>{item.driver}</bdi> · {busDriverRef(item.driverId)}</strong>
        <span className={'status s-'+item.status}>{status(item)}</span>
      </div>
      <dl>
        <div><dt>Vehicle</dt><dd>{item.plate||'Unspecified'}</dd></div>
        <div><dt>Trip</dt><dd>{source(item)}</dd></div>
        <div><dt>Accident</dt><dd>{stamp(item.occurredAt)}</dd></div>
        <div><dt>Reported</dt><dd>{stamp(item.createdAt)}</dd></div>
        <div><dt>Location</dt><dd><bdi>{item.location}</bdi></dd></div>
      </dl>
      <section><b>Driver’s report</b><p dir="auto">{item.description}</p></section>
      {item.photoCount?<section>
        <b>Private photos</b>
        <p>Keep these photos within the fleet review.</p>
        {Array.from({length:item.photoCount},(_,index)=><Photo key={index} {...{item,index,access,logout,busy}}/>)}
      </section>:<p>No photos attached.</p>}
      {item.status==='pending'?<form onSubmit={submit}>
        <label>Response to driver<textarea required rows="3" minLength={3} maxLength={300} autoComplete="off"
          placeholder="Describe the follow-up or next steps" value={note} disabled={busy} onChange={e=>setNote(e.target.value)}/></label>
        <small>The driver can read this response in My reports. Reviewing leaves the trip and payments unchanged.</small>
        {error&&<div role="alert" className="form-error">{error}</div>}
        <button type="submit" className="primary" disabled={busy||note.trim().length<3}>
          <Check size={17}/>{busy?'Saving…':'Send response and mark reviewed'}
        </button>
      </form>:<section className="accident-note">
        <b>Response to driver</b><p dir="auto">{item.note}</p><small>{stamp(item.reviewedAt)}</small>
      </section>}
    </div>
  </Dialog>
}

export default function Incidents({access,logout}) {
  const [data,setData]=useState()
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [item,setItem]=useState()
  const [query,setQuery]=useState('')
  const [state,setState]=useState('')
  const [retry,setRetry]=useState(0)
  useEffect(()=>{
    let stopped=false
    setLoading(true)
    setError('')
    incidents(access).then(result=>{
      if(!stopped)setData(result)
    }).catch(e=>{
      if(stopped)return
      if(e instanceof AccessError)logout(expired)
      else setError(e.message)
    }).finally(()=>{if(!stopped)setLoading(false)})
    return ()=>{stopped=true}
  },[access,retry])
  const refresh=()=>{setNotice('');setRetry(n=>n+1)}
  const rows=(data?.reports??[]).filter(r=>(!state||r.status===state)&&
    matches(query,r.driver,r.plate,r.location,busDriverRef(r.driverId),ref(r.id),source(r)))
  function saved(report) {
    setItem(undefined)
    setNotice('Report '+ref(report.id)+' reviewed. The driver can now read your response.')
    setData({...data,reports:data.reports.map(r=>r.id===report.id?report:r)})
  }
  return <div className="accident-review">
    <header className="heading">
      <div><h1>Accident reports</h1><p>Review reports from ride and bus drivers and respond privately.</p></div>
      <div className="sync">
        {data&&<span className={error?'stale':''}>Updated {time(data.now)} PKT</span>}
        <button type="button" className="icon" aria-label="Refresh accident reports" disabled={loading||!!item} onClick={refresh}>
          <RefreshCw size={17} className={loading?'spin':''}/>
        </button>
      </div>
    </header>
    {notice&&<div role="status" className="flash"><Check size={17}/>{notice}</div>}
    {error&&<div role="alert" className="flash warn"><CircleAlert size={17}/>{error}<button type="button" onClick={refresh}>Retry</button></div>}
    {!data&&loading&&<div role="status" className="panel empty">Loading accident reports…</div>}
    {data&&<section className="panel" aria-label="Driver accident reports">
      {!data.reports.length?<div className="empty"><ShieldCheck size={30}/><h2>No accident reports</h2>
        <p>Reports and photos will be available here when drivers submit them.</p>
      </div>:<>
        <div className="filters">
          <label className="search"><Search size={17}/><input type="search" aria-label="Search accident reports"
            placeholder="Driver, plate, location or ID" value={query} onChange={e=>setQuery(e.target.value)}/></label>
          <select aria-label="Review status" value={state} onChange={e=>setState(e.target.value)}>
            <option value="">All reports</option>
            <option value="pending">Pending ({data.reports.filter(r=>r.status==='pending').length})</option>
            <option value="resolved">Reviewed</option>
          </select>
        </div>
        {!rows.length&&<div className="empty">No matching accident reports.
          <button type="button" className="link" onClick={()=>{setQuery('');setState('')}}>Clear filters</button>
        </div>}
        {rows.map(r=><button type="button" key={r.id} className="accident-row" disabled={loading} onClick={()=>{setNotice('');setItem(r)}}>
          <span><b>{r.driver}</b><small>{r.plate&&r.plate+' · '}{source(r)}</small></span>
          <span><b>{r.location}</b><small>{stamp(r.occurredAt)}</small></span>
          <span>{ref(r.id)}<small>{photos(r.photoCount)}</small></span>
          <span className={'status s-'+r.status}>{status(r)}</span><ChevronRight size={18}/>
        </button>)}
      </>}
    </section>}
    {item&&<Review {...{item,access,logout,saved}} close={()=>setItem(undefined)}/>}
  </div>
}
