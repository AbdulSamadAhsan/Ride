import {currentLanguage,tr} from './language.mjs'
import {useEffect,useState} from 'react'
import {ChartNoAxesCombined, ChevronRight, Download, Share2} from 'lucide-react'
import {Modal} from './Shared.jsx'
import {dispatch} from './dispatch.js'
import {money} from './Earnings.jsx'
import {dateStamp} from './time.js'
import {financeRows,historyCSV,monthKey,monthlyReceipts,savedTools,spending,splitFare,toolsScope} from './ride-tools.mjs'
import './ride-tools.css'

const ref=row=>row.ref.slice(0,8).toUpperCase()
const read=key=>savedTools(JSON.parse(localStorage.getItem(key)||'{}'))

function Split({ride}) {
  const [count,setCount]=useState(2)
  const [message,setMessage]=useState('')
  const [notice,setNotice]=useState('')
  const fare=Math.max(0,ride.total-ride.earlier-(ride.refunded??0))
  const shares=splitFare(fare,count)
  async function share(amount) {
    const text=currentLanguage()==='ur'
      ? 'روم کے سفر کے لیے اپنا حصہ '+money(amount)+' بھیج دیں۔ کل کرایہ '+money(fare)+' تھا جو '+count+' افراد میں تقسیم ہوا۔'
      : 'Could you send me '+money(amount)+' for your share of our Roam ride? The trip cost '+money(fare)+' split between '+count+' people.'
    setNotice('')
    setMessage(text)
    try {
      if (navigator.share) await navigator.share({title:'Roam fare split',text})
      else {
        await navigator.clipboard.writeText(text)
        setNotice('Request copied. Send it to the person sharing your ride.')
      }
    } catch(error) {
      if (error.name!=='AbortError') setNotice('Copy the request below and send it yourself.')
    }
  }
  if (!fare)return null
  return <section className="rt-split">
    <h3>{tr('Split fare')}</h3>
    <p>{tr('Fare after refunds, excluding earlier fees')} · <bdi>{money(fare)}</bdi></p>
    <p>{tr('Roam only prepares the request. Settle each share separately.')}</p>
    <label>{tr('People including you')}
      <select value={count} onChange={e=>{setCount(Number(e.target.value));setMessage('');setNotice('')}}>
        {Array.from({length:11},(_,i)=><option key={i} value={i+2}>{i+2}</option>)}
      </select>
    </label>
    <div className="rt-line"><span>{tr('Your share')}</span><strong>{money(shares[0])}</strong></div>
    {[...new Set(shares.slice(1))].map(amount=><div className="rt-line" key={amount}>
      <span>{shares.slice(1).filter(v=>v===amount).length} × {money(amount)}</span>
      {!!amount && <button type="button" onClick={()=>share(amount)}><Share2 size={15} aria-hidden/>{tr('Share request')}</button>}
    </div>)}
    {notice && <p role="status">{tr(notice)}</p>}
    {message && <textarea dir="auto" readOnly aria-label={tr('Payment request')} rows="4" onFocus={e=>e.target.select()} value={message}/>}
  </section>
}

function ToolsPanel({access}) {
  const [key,setKey]=useState('')
  const [prefs,setPrefs]=useState({tags:[]})
  const [rows,setRows]=useState()
  const [month,setMonth]=useState('')
  const [choice,setChoice]=useState('')
  const [includeRefunds,setIncludeRefunds]=useState(false)
  const [error,setError]=useState('')
  const [storageError,setStorageError]=useState('')
  const [attempt,retry]=useState(0)
  const [cached,setCached]=useState(false)
  const [offline,setOffline]=useState(!navigator.onLine)
  const [ready,setReady]=useState(false)
  useEffect(()=>{
    function online(){setOffline(false);retry(n=>n+1)}
    function disconnected(){setOffline(true)}
    window.addEventListener('online',online)
    window.addEventListener('offline',disconnected)
    return ()=>{window.removeEventListener('online',online);window.removeEventListener('offline',disconnected)}
  },[])
  useEffect(()=>{
    let stopped=false
    setReady(false)
    setError('')
    async function load(){
      let local={tags:[]}
      try {
        const scope=await toolsScope(access)
        if (stopped) return
        local=read(scope)
        setStorageError('')
        setPrefs(local)
        setKey(scope)
      } catch {setStorageError('Device storage is unavailable. Business labels and offline saving are disabled.')}
      try {
        if(!navigator.onLine)throw new Error('You’re offline.')
        const trips=new Map(),seen=new Set(),topUps=[]
        let cursor
        do {
          const result=await dispatch({action:'riderHistory',token:access,cursor})
          if(stopped)return
          for(const ride of result.rides)trips.set(ride.id,ride)
          if(result.topUps)topUps.push(...result.topUps)
          cursor=result.nextCursor
          if(cursor && seen.has(cursor))throw new Error('History changed while loading. Please retry.')
          seen.add(cursor)
        }while(cursor)
        setRows(financeRows([...trips.values()],topUps))
        setCached(false)
      } catch(reason) {
        if(stopped)return
        const fallback=!reason.status || reason.status>=500 ? local.rows : undefined
        setRows(fallback)
        setCached(!!fallback)
        setError(reason.message)
      }
      if(!stopped)setReady(true)
    }
    load()
    return ()=>{stopped=true}
  },[access,attempt])
  const readOnly=offline || cached
  function save(change) {
    try {
      const next=savedTools(change(read(key)))
      if (!next.rows && !next.tags.length) localStorage.removeItem(key)
      else localStorage.setItem(key,JSON.stringify(next))
      setPrefs(next)
      setStorageError('')
      return true
    } catch {setStorageError('Could not save this change. Check your browser storage and try again.')}
  }
  function exportCSV() {
    const url=URL.createObjectURL(new Blob([historyCSV(rows,prefs.tags,includeRefunds)],{type:'text/csv;charset=utf-8'}))
    const a=document.createElement('a')
    a.href=url
    a.download='roam-rider-history.csv'
    a.click()
    window.setTimeout(()=>URL.revokeObjectURL(url),30000)
  }
  const months=[...new Set((rows ?? []).map(r=>monthKey(r.at)))]
  const selected=months.includes(month)?month:months[0]
  const totals=spending(rows ?? [],prefs.tags,selected)
  const receipts=monthlyReceipts(rows ?? [],selected)
  const ride=receipts.find(r=>r.ref===choice) ?? receipts[0]
  const business=ride && prefs.tags.includes(ride.ref)
  return <div className="rt-panel">
    {!ready && <p role="status">{tr('Loading your full ride history…')}</p>}
    {error && <p role="alert" className="error">{tr(error)} <button className="text-link" onClick={()=>retry(n=>n+1)}>{tr('Retry')}</button></p>}
    {storageError && <p role="alert" className="error">{tr(storageError)}</p>}
    {ready && readOnly && rows && <p className="rt-offline">{tr('Read-only history')}{cached?' · '+tr('Last saved')+' '+dateStamp(prefs.savedAt):''}. {tr('Reconnect to check for changes.')}</p>}
    {ready && !rows?.length && !error && <p>{tr('Your ride tools will be available after you complete a trip or pay a cancellation fee.')}</p>}
    {ready && !!rows?.length && <>
      <section className="rt-overview">
        <label>{tr('Monthly spend')}
          <select value={selected} onChange={e=>{setMonth(e.target.value);setChoice('')}}>
            {months.map(m=><option key={m} value={m}>{new Date(m+'-01T12:00:00Z').toLocaleDateString(currentLanguage()==='ur'?'ur-PK':'en-PK',{month:'long',year:'numeric',timeZone:'Asia/Karachi'})}</option>)}
          </select>
        </label>
        <span className="rt-net-label">{tr('Net spend')}</span>
        <strong><bdi dir="ltr">{totals.total<0?'−':''}{money(Math.abs(totals.total))}</bdi></strong>
        <dl className="rt-totals">
          <div><dt>{tr('Gross payments')}</dt><dd dir="ltr">{money(totals.gross)}</dd></div>
          <div><dt>{tr('Ride refunds')}</dt><dd dir="ltr">{totals.refunds>0?'−':''}{money(totals.refunds)}</dd></div>
        </dl>
        <p>{tr('Refunds count in the month they reach your wallet.')}</p>
        <dl>
          <div><dt>{tr('Ride payments')}</dt><dd>{money(totals.rides)}</dd></div>
          <div><dt>{tr('Fees paid separately')}</dt><dd>{money(totals.fees)}</dd></div>
          {!!totals.tips && <div><dt>{tr('Tips')}</dt><dd>{money(totals.tips)}</dd></div>}
          <div><dt>{tr('Paid from wallet')}</dt><dd>{money(totals.wallet)}</dd></div>
          <div><dt>{tr('Business ride payments')}</dt><dd>{money(totals.business)}</dd></div>
          {!!totals.due && <div><dt>{tr('Still due')}</dt><dd>{money(totals.due)}</dd></div>}
        </dl>
        <p>{tr('Pakistan time. Includes wallet payments and business rides. Excludes unpaid amounts, top-ups and change.')}</p>
      </section>
      {ride && <>
        <label>{tr('Choose a ride')}
          <select value={ride.ref} onChange={e=>setChoice(e.target.value)}>
            {receipts.map(r=><option key={r.ref} value={r.ref}>{ref(r)} · {money(r.monthTotal)}{prefs.tags.includes(r.ref)?' · Business':''}</option>)}
          </select>
        </label>
        <p>{dateStamp(ride.at)} · {tr(ride.paid?'Paid':'Payment pending')}</p>
        <label className="rt-tag">
          <input type="checkbox" disabled={readOnly || !key} checked={business} onChange={()=>save(old=>({...old,
            tags:business ? old.tags.filter(t=>t!==ride.ref) : [...old.tags,ride.ref]}))}/>
          {tr('Business trip on this device')}
        </label>
        {!!ride.refunded&&<p>{tr('Refunded for this ride')} · <bdi dir="ltr">{money(ride.refunded)}</bdi></p>}
        {!readOnly && !ride.split && <Split key={ride.ref+'-'+(ride.refunded??0)} ride={ride}/>}
      </>}
      {rows.some(row=>row.kind==='Refund')&&<label className="rt-tag">
        <input type="checkbox" checked={includeRefunds} onChange={e=>setIncludeRefunds(e.target.checked)}/>
        {tr('Include refunds in CSV')}
      </label>}
      <button type="button" className="secondary" onClick={exportCSV}><Download size={17} aria-hidden/>{tr('Export all months (CSV)')}</button>
      <p>{tr('Includes amounts and business labels. Names, locations and payment details stay private.')}</p>
    </>}
    {ready && key && (rows?.length>0 || prefs.rows) && <section className="rt-storage">
      <h3>{tr('Offline copy')}</h3>
      <p>{tr('Save ride references, dates and amounts in this browser for connection interruptions. Anyone with access to this device may see them.')}</p>
      {prefs.rows && <p>{tr('Last saved')} {dateStamp(prefs.savedAt)}</p>}
      {!readOnly && rows?.length>0 && <button className="secondary" onClick={()=>save(old=>({...old,rows,savedAt:Date.now()}))}>
        {tr(prefs.rows?'Update offline copy':'Save offline copy')}
      </button>}
      {prefs.rows && <button className="text-link" onClick={()=>{if(save(old=>({tags:old.tags})) && cached){setRows(undefined);setCached(false)}}}>{tr('Delete offline copy')}</button>}
    </section>}
  </div>
}

export function RideTools({access}) {
  const [open,setOpen]=useState(false)
  return <>
    <button className="ds-manager" aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      <ChartNoAxesCombined size={19} aria-hidden/>{tr('Ride tools')}<ChevronRight size={17} aria-hidden/>
    </button>
    {open && <Modal title="Ride tools" close={()=>setOpen(false)}><ToolsPanel access={access}/></Modal>}
  </>
}
