import {currentLanguage, tr} from './language.mjs'
import { useEffect, useRef, useState } from 'react'
import { BadgeCheck, Camera, CarFront, CreditCard, FileText, IdCard, LoaderCircle, LockKeyhole, RefreshCw, Trash2, Upload } from 'lucide-react'
import { Modal } from './Shared.jsx'
import { dispatch } from './dispatch.js'
import { dateStamp } from './time.js'
import './driver-documents.css'

const types=[
  {kind:'cnic',title:'CNIC',icon:IdCard,guide:'Show the front and back of your own CNIC.'},
  {kind:'licence',title:'Driving licence',icon:CreditCard,guide:'Include your name, licence number and expiry date.'},
  {kind:'vehicle',title:'Vehicle registration',icon:CarFront,guide:'Show the registration for the vehicle and plate on your profile.'},
]
const labels={pending:'Pending',approved:'Approved',rejected:'Rejected',missing:'Missing'}
const maxBytes=2621440
const pdf='application/pdf'
const sizeLabel=bytes=>bytes>=1048576 ? (bytes/1048576).toFixed(2)+' MiB' : Math.ceil(bytes/1024)+' KiB'

function encode(blob) {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=()=>reject(new Error('Couldn’t read this file. Please choose it again.'))
    reader.onload=()=>resolve({type:blob.type,size:blob.size,data:reader.result.split(',')[1]})
    reader.readAsDataURL(blob)
  })
}

// Only upload the visible pixels of photos. Re-encoding strips phone location
// metadata, and budgeting half per side leaves room for a second camera shot.
export async function photo(file) {
  if (!['image/jpeg','image/png','image/webp','image/heic','image/heif'].includes(file.type))
    throw new Error('Choose a JPG, PNG or PDF file.')
  const image=new Image()
  const url=URL.createObjectURL(file)
  const canvas=document.createElement('canvas')
  try {
    image.src=url
    await image.decode()
    const context=canvas.getContext('2d')
    if (!context) throw new Error('Couldn’t prepare this photo. Try another image or a PDF.')
    const longest=Math.max(image.naturalWidth,image.naturalHeight)
    for (const [side,quality] of [[2400,.92],[2048,.85],[1600,.8],[1280,.72]]) {
      const scale=Math.min(1,side/longest)
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale))
      canvas.height=Math.max(1,Math.round(image.naturalHeight*scale))
      context.fillStyle='#fff'
      context.fillRect(0,0,canvas.width,canvas.height)
      context.imageSmoothingQuality='high'
      context.drawImage(image,0,0,canvas.width,canvas.height)
      const type=file.type==='image/png' && side===2400 ? 'image/png' : 'image/jpeg'
      const blob=await new Promise(done=>canvas.toBlob(done,type,quality))
      if (blob?.size && blob.size<=maxBytes/2) return encode(blob)
    }
    throw new Error('This photo is too large. Take a closer photo or upload a smaller file.')
  } finally {
    URL.revokeObjectURL(url)
    canvas.width=canvas.height=0
  }
}

async function prepare(selected,previous) {
  if (selected.some(file=>!file.size)) throw new Error('This file is empty. Choose another file.')
  if (selected.some(file=>file.type===pdf)) {
    if (previous.length || selected.length!==1) throw new Error('Choose one PDF on its own or up to two photos.')
    const [file]=selected
    if (file.size>maxBytes) throw new Error('Choose a PDF up to 2.5 MiB.')
    if (await file.slice(0,5).text()!=='%PDF-') throw new Error('This PDF could not be read. Choose a valid PDF.')
    return [await encode(file)]
  }
  if (previous[0]?.type===pdf || previous.length+selected.length>2)
    throw new Error('Choose one PDF on its own or up to two photos.')
  const files=[...previous]
  // Decode one photo at a time to limit memory use on mobile.
  for (const file of selected) files.push(await photo(file))
  return files
}

function Editor({auth,item,prior,back,close,saved}) {
  const picker=useRef(null)
  const camera=useRef(null)
  const [files,setFiles]=useState([])
  const [processing,setProcessing]=useState(false)
  const [sending,setSending]=useState(false)
  const [error,setError]=useState('')
  const busy=processing || sending
  const canAdd=files.length<2 && files[0]?.type!==pdf

  async function select(event) {
    const selected=Array.from(event.target.files)
    event.target.value=''
    if (!selected.length || busy) return
    setError('')
    setProcessing(true)
    try {
      setFiles(await prepare(selected,files))
    } catch (e) {
      setError(e instanceof Error && !(e instanceof DOMException) ? e.message : 'Couldn’t read this photo. Try a JPG or PNG image.')
    } finally {setProcessing(false)}
  }

  async function submit() {
    if (busy || !files.length) return
    setSending(true)
    setError('')
    try {
      const result=await dispatch({...auth,action:'uploadDocument',kind:item.kind,
        expectedPlate:item.plate,files:files.map(({type,data})=>({type,data}))})
      saved(result)
    } catch (e) {
      setError((e instanceof Error ? e.message : 'Couldn’t confirm the upload.')+' Go back and refresh the status before retrying.')
      setSending(false)
    }
  }

  return <Modal title={tr(item.title)} back={sending ? undefined : back} close={()=>{if (!sending) close()}}>
    <div className="driver-docs">
      {prior?.reason && <p className="doc-reason"><b>{tr('Reason for rejection')}</b>{prior.reason}</p>}
      {item.plate && <strong>{tr('Number plate')} · <bdi>{item.plate}</bdi></strong>}
      <p>{item.guide} Keep all corners visible and text readable.</p>
      <p>Choose one PDF or up to two photos, one for each side. The upload limit is 2.5 MiB per document. Large photos resize automatically.</p>
      {files.map((file,index)=><div key={index} className="doc-file">
        {file.type===pdf ? <FileText size={30} aria-hidden/> :
          <img src={'data:'+file.type+';base64,'+file.data} alt={'Selected photo '+(index+1)}/>}
        <span><b>{file.type===pdf ? 'PDF document' : 'Photo '+(index+1)}</b>{sizeLabel(file.size)}</span>
        <button type="button" aria-label={'Remove file '+(index+1)} disabled={busy}
          onClick={()=>{setFiles(files.filter((_,i)=>i!==index));setError('')}}><Trash2 size={18}/></button>
      </div>)}
      {canAdd && <div className="doc-sources">
        <input type="file" ref={picker} hidden multiple aria-label="Document files" onChange={select}
          accept={'image/jpeg,image/png,image/webp,image/heic,image/heif'+(files.length ? '' : ',application/pdf')}/>
        <input type="file" ref={camera} hidden capture="environment" accept="image/*" aria-label="Camera photo" onChange={select}/>
        <button type="button" disabled={busy} onClick={()=>picker.current?.click()}><Upload size={17}/>{tr('Choose files')}</button>
        <button type="button" disabled={busy} onClick={()=>camera.current?.click()}><Camera size={18}/>{tr('Take photo')}</button>
      </div>}
      {processing && <p role="status">Preparing files…</p>}
      <p className="doc-privacy"><LockKeyhole size={17} aria-hidden/>{tr('Only submit your own documents for review by Roam admins. Riders cannot see your files.')}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy || !files.length} onClick={submit}>
        {sending ? <><LoaderCircle size={18} className="spin"/>Uploading…</> : tr('Submit for review')}
      </button>
    </div>
  </Modal>
}

export function DriverDocuments({auth,plate,close}) {
  const [data,setData]=useState()
  const [selected,setSelected]=useState()
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(true)
  const [version,reload]=useState(0)
  const {key,token}=auth
  useEffect(()=>{
    if (selected) return
    let stopped=false
    setLoading(true)
    setError('')
    dispatch({action:'driverDocuments',key,token}).then(result=>{
      if (!stopped) setData(result)
    }).catch(reason=>{
      if (!stopped) setError(reason instanceof Error ? reason.message : 'Couldn’t refresh your documents.')
    }).finally(()=>{if (!stopped) setLoading(false)})
    return ()=>{stopped=true}
  },[key,token,version,selected,plate])

  const find=kind=>data?.documents.find(doc=>doc.kind===kind)
  if (selected) return <Editor item={selected} prior={find(selected.kind)} auth={auth} close={close}
    back={()=>setSelected(undefined)} saved={result=>{
      setData(result)
      setNotice(selected.title+' submitted for review.')
      setSelected(undefined)
    }}/>
  const approved=types.filter(item=>find(item.kind)?.status==='approved').length
  return <Modal title="Driver documents" close={close}>
    <div className="driver-docs">
      <div className="doc-summary">
        {data && <strong>{data.verified ? <><BadgeCheck size={18}/>{tr('Driver verified')}</> : approved+' of 3 approved'}</strong>}
        <button disabled={loading} onClick={()=>{setNotice('');reload(value=>value+1)}}>
          <RefreshCw size={16} className={loading ? 'spin' : ''}/>{loading ? 'Checking…' : tr('Refresh status')}
        </button>
      </div>
      {notice && <p className="doc-success" role="status">{notice}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {data && types.map(item=>{
        const record=find(item.kind)
        const vehiclePlate=item.kind==='vehicle' ? data.plate ?? plate : undefined
        const status=record?.status ?? 'missing'
        const action=(status==='rejected' ? 'Resubmit ' : 'Upload ')+(item.kind==='cnic' ? item.title : item.title.toLowerCase())
        return <section key={item.kind} className="doc-card" aria-label={tr(item.title)}>
          <div><h3><item.icon size={19} aria-hidden/>{tr(item.title)}</h3><span className={'doc-state '+status}>{tr(labels[status])}</span></div>
          {vehiclePlate && <strong>{tr('Number plate')} · <bdi>{vehiclePlate}</bdi></strong>}
          {record && <p>{record.reviewedAt ? 'Reviewed' : 'Submitted'} · {dateStamp(record.reviewedAt ?? record.createdAt)}</p>}
          {status==='rejected' && record.reason && <p className="doc-reason"><b>{tr('Reason for rejection')}</b>{record.reason}</p>}
          {(status==='missing' || status==='rejected') &&
            <button disabled={loading} onClick={()=>{setNotice('');setSelected({...item,plate:vehiclePlate})}}><Upload size={16}/>{currentLanguage()==='ur' ? tr(item.title)+' '+tr(status==='rejected'?'Resubmit':'Upload') : action}</button>}
        </section>
      })}
      <p className="doc-privacy"><LockKeyhole size={17} aria-hidden/>{tr('Roam admins review your files privately. Keep documents out of chat and never share a PIN or OTP.')}</p>
      <p>Each vehicle keeps its own registration. Editing a vehicle’s car details or plate requires new proof.</p>
    </div>
  </Modal>
}
