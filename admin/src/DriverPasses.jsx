import { useRef, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Dialog } from './Dialog.jsx'
import { labels, money, ref, stamp } from './model.js'
import './payouts.css'

export function DriverPasses({items=[],select,busy,now}) {
  if(!items.length)return null
  const pending=items.filter(p=>p.status==='pending')
  const previous=items.filter(p=>p.status!=='pending')
  function row(item) {
    return <div key={item.id} className="po-row">
      <div>
        <strong><bdi>{item.name}</bdi> · {item.plate}</strong>
        <small>{labels[item.method]} · {item.reference}</small>
        <small>{item.percent}% cap · {stamp(item.createdAt)}</small>
        {!!item.expiresAt&&<small>Valid until {stamp(item.expiresAt)}</small>}
      </div>
      <strong>{money(item.feeCents)}</strong>
      {item.status==='pending'?<button disabled={busy} className="secondary" onClick={()=>select({kind:'driverPass',item})}>
        Review pass <ArrowUpRight size={16}/>
      </button>:<span className={'po-state '+item.status}>{item.status==='confirmed'?item.expiresAt>now?'Active':'Expired':'Rejected'}</span>}
    </div>
  }
  return <section className="panel po-panel" aria-label="Driver passes">
    <div className="panel-title"><h2>Driver passes</h2><span>{pending.length} pending</span></div>
    <p>Verify the separate payment for each 30-day pass. Pass fees do not settle driver balances.</p>
    {pending.map(row)}
    {!!previous.length&&<details><summary>Past decisions · {previous.length}</summary>{previous.map(row)}</details>}
  </section>
}

export function PassReview({entry,save,close}) {
  const [decision,setDecision]=useState('')
  const [verified,setVerified]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const sending=useRef(false)
  const confirming=decision==='confirmed'
  async function submit(event) {
    event.preventDefault()
    if(!decision||!verified||sending.current)return
    sending.current=true
    setBusy(true)
    setError('')
    try {
      await save({action:'reviewDriverPass',id:entry.id,feeCents:entry.feeCents,percent:entry.percent,decision,verified})
    } catch(e) {
      setError(e.message)
    } finally {
      setBusy(false)
      sending.current=false
    }
  }
  return <Dialog title="Review driver pass" close={close} busy={busy}>
    <form className="po-review" onSubmit={submit} autoComplete="off">
      <h3><bdi>{entry.name}</bdi> · {entry.plate}</h3>
      <p>Driver {ref(entry.driverId)} · {stamp(entry.createdAt)}</p>
      <div className="po-values">
        <span>Pass fee<strong>{money(entry.feeCents)}</strong></span>
        <span>Commission cap<strong>{entry.percent}%</strong></span>
      </div>
      <strong>{labels[entry.method]} · {entry.reference}</strong>
      <p>Verify the reference, driver and full fee against Roam’s records. Approval starts a 30-day pass at the submitted rate. There is no automatic renewal.</p>
      <div className="po-choices">
        {['confirmed','rejected'].map(choice=><button type="button" className="secondary" key={choice} disabled={busy}
          aria-pressed={decision===choice} onClick={()=>{setDecision(choice);setVerified(false);setError('')}}>
          {choice==='confirmed'?'Payment received':'Reject request'}
        </button>)}
      </div>
      {decision&&<label className="po-check">
        <input type="checkbox" required checked={verified} disabled={busy} onChange={e=>setVerified(e.target.checked)}/>
        {confirming?'I verified the separate pass payment and confirmed it has not been used before.':'I checked the records and want to decline this request.'}
      </label>}
      {error&&<p role="alert" className="form-error">{error}</p>}
      <button className="primary" disabled={busy||!verified||!decision} type="submit">
        {busy?'Saving…':decision==='rejected'?'Reject pass':'Activate pass'}
      </button>
    </form>
  </Dialog>
}
