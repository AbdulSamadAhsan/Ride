import { useEffect, useRef, useState } from 'react'
import { Check, CircleAlert, Download, Eye, Flag, IdCard, LoaderCircle, ZoomIn, ZoomOut } from 'lucide-react'
import { AccessError, adminDocuments, viewDocument } from './client.js'
import { Dialog } from './Dialog.jsx'
import { PassengerAccess } from './PassengerAccess.jsx'
import { Records } from './Records.jsx'
import { documentKinds, labels, passengerTopics, ref, reportTopics, stamp } from './model.js'
import './review.css'
import './driver-review.css'

const expired='Your session ended. Sign in again.'

export function DriverDocuments({access,logout,data,refreshKey,filter,select,onCount}) {
  const [items,setItems]=useState([])
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [retry,setRetry]=useState(0)
  useEffect(()=>{
    let active=true
    setLoading(true)
    setError('')
    adminDocuments(access).then(rows=>{
      if (!active) return
      setItems(rows)
      onCount(rows.filter(d=>d.status==='pending').length)
    }).catch(e=>{
      if (!active) return
      if (e instanceof AccessError) logout(expired)
      else setError(e.message)
    }).finally(()=>{if(active) setLoading(false)})
    return ()=>{active=false}
  },[access,refreshKey,retry])
  if (error) return <div className="flash warn" role="alert">
    <CircleAlert size={17}/>{error}<button onClick={()=>setRetry(n=>n+1)}>Retry</button>
  </div>
  return <Records page="Driver documents" documents={items} data={data} select={select} filter={filter} loading={loading}/>
}

function DocumentFile({item,index,access,logout,inspected,disabled}) {
  const file=item.files[index]
  const pdf=file.type==='application/pdf'
  const format=pdf?'PDF':file.type==='image/png'?'PNG':'JPEG'
  const label=item.files.length===1?'Document':index===0?'Front':'Back'
  const [image,setImage]=useState('')
  const [zoom,setZoom]=useState(false)
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const url=useRef()
  const active=useRef(true)
  useEffect(()=>{
    active.current=true
    return ()=>{
      active.current=false
      if (url.current) URL.revokeObjectURL(url.current)
    }
  },[])

  async function open() {
    if (loading||disabled) return
    if (image) return setZoom(!zoom)
    setLoading(true)
    setError('')
    try {
      if (!url.current) {
        const blob=await viewDocument(access,item.id,index,file)
        if (!active.current) return
        url.current=URL.createObjectURL(blob)
      }
      if (pdf) {
        const link=document.createElement('a')
        link.href=url.current
        link.download='Roam-'+item.kind+'-'+item.id.slice(0,8)+'-'+(index+1)+'.pdf'
        link.click()
        inspected()
      } else setImage(url.current)
    } catch(e) {
      if (!active.current) return
      if (e instanceof AccessError) logout(expired)
      else setError(e.message)
    } finally {if(active.current) setLoading(false)}
  }

  return <div className="driver-file">
    <div>
      <span><b>{label}</b><small>{format} · {Math.ceil(file.size/1024)} KB</small></span>
      <button className="secondary" type="button" onClick={open} disabled={loading||disabled}>
        {loading?<><LoaderCircle className="spin" size={16}/>Loading…</>:
          pdf?<><Download size={16}/>Download PDF</>:
          !image?<><Eye size={16}/>View image</>:
          zoom?<><ZoomOut size={16}/>Fit image</>:<><ZoomIn size={16}/>Zoom in</>}
      </button>
    </div>
    {image&&<div className={'driver-image'+(zoom?' zoom':'')} tabIndex={zoom?0:undefined}>
      <img src={image} alt={documentKinds[item.kind]+' · '+label} onLoad={inspected} onError={()=>{
        URL.revokeObjectURL(url.current)
        url.current=undefined
        setImage('')
        setError('Couldn’t display this image. Try again or ask for a new copy.')
      }}/>
    </div>}
    {error&&<div className="form-error" role="alert">{error}</div>}
  </div>
}

function DriverSummary({item,document,passenger}) {
  const topics=passenger?passengerTopics:reportTopics
  const Icon=document?IdCard:Flag
  return <>
    <div className="review-summary driver-summary">
      <span className="review-symbol"><Icon size={21}/></span>
      <div>
        <strong>{document?documentKinds[item.kind]:topics[item.topic]}</strong>
        <span dir="auto">{document?item.name:item.driver}</span>
      </div>
      <b className={'status s-'+item.status}>{labels[item.status]}</b>
    </div>
    <dl className="review-facts">
      {document?<div><dt>Driver email</dt><dd dir="ltr">{item.email}</dd></div>:<>
        <div><dt>Ride</dt><dd>{ref(item.rideId)}</dd></div>
        <div><dt>Rider</dt><dd><bdi>{item.rider||'Rider'}</bdi>{item.riderId&&' · '+ref(item.riderId)}</dd></div>
      </>}
      <div><dt>Driver ID</dt><dd>{ref(item.driverId)}</dd></div>
      <div><dt>Vehicle</dt><dd>{document&&<bdi>{item.car}</bdi>}{item.plate}</dd></div>
      <div><dt>Submitted</dt><dd>{stamp(item.createdAt)}</dd></div>
      {!!item.reviewedAt&&<div><dt>Reviewed</dt><dd>{stamp(item.reviewedAt)}</dd></div>}
    </dl>
  </>
}

export function DriverReview({selection,access,logout,save,close}) {
  const {item}=selection
  const document=selection.kind==='document'
  const passenger=selection.kind==='passengerReport'
  const [changingAccess,setChangingAccess]=useState(false)
  const accessChanged=useRef(false)
  const [seen,setSeen]=useState([])
  const [decision,setDecision]=useState('')
  const [confirmed,setConfirmed]=useState(false)
  const [note,setNote]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const sending=useRef(false)
  const editable=item.status==='pending'
  const options=document?{approved:'Approve',rejected:'Reject'}:{resolved:'Resolve',dismissed:'Dismiss'}
  const subject=document?'document':passenger?'passenger report':'driver report'
  const title=editable?'Review '+subject:subject[0].toUpperCase()+subject.slice(1)+' details'
  const reviewed=document&&item.files.every((file,i)=>seen.includes(i))
  const message=note.replace(/[\x00-\x1f\x7f-\x9f]+/g,' ').trim()
  const min=document?3:5
  const max=document?200:300
  const valid=decision&&(decision==='approved'?reviewed&&confirmed:message.length>=min&&message.length<=max)
  const dismiss=()=>{if(!busy && !sending.current) close(!!error || accessChanged.current)}
  async function submit(event) {
    event.preventDefault()
    if (!valid||!editable||sending.current) return
    sending.current=true
    setBusy(true)
    setError('')
    try {
      await save(document
        ? {action:'reviewDocument',id:item.id,decision,reason:decision==='rejected'?message:''}
        : {action:passenger?'reviewPassengerReport':'reviewDriverReport',id:item.id,decision,resolution:message})
    } catch(e) {
      setError(e.message)
    } finally {
      sending.current=false
      setBusy(false)
    }
  }

  return <Dialog title={title} close={dismiss} busy={busy}>
    <div className="review-panel">
      <DriverSummary item={item} document={document} passenger={passenger}/>
      <div className="review-records">
        {document?<>
          {item.files.map((file,i)=><DocumentFile key={i} item={item} index={i} access={access} logout={logout} disabled={busy}
            inspected={()=>setSeen(previous=>previous.includes(i)?previous:[...previous,i])}/>)}
          {item.files.some(file=>file.type==='application/pdf')&&<p>Check the PDF on a trusted device. Delete the downloaded copy after review.</p>}
          {item.reason&&<div><strong>Reason for rejection</strong><p dir="auto">{item.reason}</p></div>}
        </>:<>
          <div><strong>{passenger?'Driver’s report':'Rider’s report'}</strong><p dir="auto">{item.description}</p></div>
          {item.resolution&&<div><strong>{passenger?'Reply to driver':'Reply to rider'}</strong><p dir="auto">{item.resolution}</p></div>}
        </>}
      </div>
      {passenger&&<PassengerAccess item={item} access={access} logout={logout} busy={busy} setBusy={setBusy}
        editing={changingAccess} setEditing={setChangingAccess} changed={()=>{accessChanged.current=true}}/>}
      {changingAccess?null:editable?<form onSubmit={submit} autoComplete="off" aria-busy={busy}>
        <fieldset disabled={busy}>
          <legend>{document?'Document decision':'Report decision'}</legend>
          <div className="review-options">
            {Object.entries(options).map(([value,label])=><label key={value}>
              <input type="radio" name="decision" value={value} required checked={decision===value}
                onChange={()=>{setDecision(value);setConfirmed(false)}}/>{label}
            </label>)}
          </div>
        </fieldset>
        {passenger&&<p>Resolving or dismissing this report leaves booking access unchanged.</p>}
        {document&&decision!=='rejected'&&!reviewed&&<p role="status">Open and inspect each file before approving this document.</p>}
        {decision==='approved'&&<label className="review-check">
          <input type="checkbox" checked={confirmed} disabled={busy||!reviewed} required onChange={e=>setConfirmed(e.target.checked)}/>
          <span>I inspected every file and verified the document against the driver’s details.</span>
        </label>}
        {(!document||decision==='rejected')&&<div className="review-reason">
          <label htmlFor="driver-review-note">{document?'Reason for rejection':passenger?'Reply to driver':'Reply to rider'}</label>
          <span>{note.length}/{max}</span>
          <textarea id="driver-review-note" rows={3} dir="auto" required disabled={busy} value={note} minLength={min}
            maxLength={max} aria-describedby="driver-review-help" onChange={e=>setNote(e.target.value)}/>
          <p id="driver-review-help">Visible to the {document||passenger?'driver':'rider'}. Use at least {min} characters and leave out personal details.</p>
        </div>}
        {error&&<div className="form-error" role="alert">{error}</div>}
        <div className="review-actions">
          <button className="secondary" type="button" disabled={busy} onClick={dismiss}>{error?'Close & refresh':'Cancel'}</button>
          <button className={'primary'+(decision==='rejected'?' review-reject':'')} type="submit" disabled={busy||!valid}>
            {!busy&&<Check size={17}/>}{busy?'Saving…':!document||!decision?'Save decision':options[decision]+' document'}
          </button>
        </div>
      </form>:<div className="review-actions"><button type="button" className="secondary" onClick={dismiss}>Done</button></div>}
    </div>
  </Dialog>
}
