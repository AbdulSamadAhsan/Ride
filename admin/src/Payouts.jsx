import { useRef, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Dialog } from './Dialog.jsx'
import { labels, money, ref, stamp } from './model.js'
import './payouts.css'

export function Payouts({items=[],drivers,select,busy}) {
  const pending=items.filter(p=>p.status==='pending')
  const closed=items.filter(p=>p.status!=='pending')
  const row=entry=>{
    const driver=drivers.get(entry.driverId)
    const open=entry.status==='pending'
    return <div key={entry.id} className="po-row">
      <div><strong>{driver?.name || 'Driver'} · {driver?.plate || 'Unknown'}</strong>
        <small>{ref(entry.id)} · {stamp(entry.createdAt)}</small>
        {entry.reference && <small>Transfer · {entry.reference}</small>}
        {!!entry.reviewedAt && <small>Reviewed {stamp(entry.reviewedAt)}</small>}
      </div>
      <strong>{money(entry.amountCents)}</strong>
      {open ? <button disabled={busy} className="secondary"
        onClick={()=>select({kind:'payout',item:entry,driver})}>Review payout<ArrowUpRight size={16}/></button> :
        <span className={'po-state '+entry.status}>{labels[entry.status]}</span>}
    </div>
  }
  return <section className="panel po-panel" aria-label="Driver payouts">
    <div className="panel-title"><h2>Driver payouts</h2><span>{pending.length} pending</span></div>
    <p>Outgoing transfers are made outside Roam. Confirm a payout only after verifying the completed transfer.</p>
    {pending.map(row)}
    {!pending.length && <p>No payouts awaiting review.</p>}
    {!!closed.length && <details><summary>Past payouts · {closed.length}</summary>{closed.map(row)}</details>}
  </section>
}

export function PayoutReview({entry,driver,save,close}) {
  const [decision,setDecision]=useState('')
  const [reference,setReference]=useState('')
  const [verified,setVerified]=useState(false)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const inFlight=useRef(false)
  const owed=Math.max(0,-(driver?.dueCents ?? 0))
  const covered=owed>=entry.amountCents
  const confirming=decision==='confirmed'
  const ready=decision && verified && (!confirming || (covered && reference.trim().length>=4))
  async function submit(event) {
    event.preventDefault()
    if (!ready || inFlight.current) return
    inFlight.current=true
    setBusy(true)
    setError('')
    try {
      await save({action:'reviewPayout',id:entry.id,amountCents:entry.amountCents,decision,verified,
        ...(confirming && {transferReference:reference.trim()})})
    } catch (e) {
      setError(e.message)
    } finally {
      inFlight.current=false
      setBusy(false)
    }
  }
  return <Dialog title="Review driver payout" busy={busy} close={close}>
    <form className="po-review" onSubmit={submit} autoComplete="off">
      <h3>{driver?.name || 'Driver'} · {driver?.plate || 'Unknown'}</h3>
      <p>{entry.driverId && 'Driver '+ref(entry.driverId)+' · '}Payout {ref(entry.id)}</p>
      <p>Requested {stamp(entry.createdAt)}</p>
      <div className="po-values">
        <span>Requested<strong>{money(entry.amountCents)}</strong></span>
        <span>Owed to driver<strong>{money(owed)}</strong></span>
      </div>
      <p>Check your fleet records for any earlier transfer. Verify the driver and destination privately. Roam only records your decision and never sends money.</p>
      {!covered && <p role="alert" className="form-error">The balance no longer covers this request. Refresh and reconcile it before any transfer.</p>}
      <div className="po-choices">
        {['confirmed','rejected'].map(option=><button type="button" key={option} className="secondary" aria-pressed={decision===option}
          disabled={busy || (!covered && option==='confirmed')} onClick={()=>{setDecision(option);setError('');setVerified(false)}}>
          {option==='confirmed'?'Transfer paid':'Reject request'}
        </button>)}
      </div>
      {confirming && <label>Transfer reference
        <input required type="text" minLength={4} maxLength={48} disabled={busy}
          value={reference} onChange={e=>{setReference(e.target.value);setVerified(false)}}/>
        <small>Use the unique receipt reference only. Avoid phone numbers, bank details and access codes.</small>
      </label>}
      {decision && <label className="po-check">
        <input type="checkbox" required disabled={busy} checked={verified} onChange={e=>setVerified(e.target.checked)}/>
        {confirming ? 'I verified that this driver received the exact amount and checked the reference against our transfer records.' :
          'I checked the request and confirmed that no transfer was made.'}
      </label>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="primary" disabled={!ready || busy}>{busy?'Saving…':confirming?'Record paid transfer':decision?'Confirm rejection':'Save decision'}</button>
    </form>
  </Dialog>
}
