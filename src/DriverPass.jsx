import {useRef, useState} from 'react'
import {Banknote, Landmark} from 'lucide-react'
import {money} from './Earnings.jsx'
import {dateStamp} from './time.js'
import {newToken} from './dispatch.js'

export const currentPass=pass=>pass?.entries.find(p=>p.status==='pending'||(p.status==='confirmed'&&p.expiresAt>pass.now))
const methods={transfer:'Bank transfer',cash:'Cash'}

function PassRequest({plan,busy,submit}) {
  const [method,setMethod]=useState('transfer')
  const [reference,setReference]=useState('')
  const [requestId]=useState(()=>newToken().slice(0,32))
  const [error,setError]=useState('')
  const sending=useRef(false)
  const valid=/^[a-z0-9._/-]{4,48}$/i.test(reference.trim())&&reference.trim().replace(/[._/-]/g,'').length>=4
  async function request(event) {
    event.preventDefault()
    if (busy||sending.current||!valid)return
    sending.current=true
    setError('')
    try {
      await submit({action:'requestDriverPass',requestId,feeCents:plan.feeCents,percent:plan.percent,method,reference:reference.trim()})
    } catch(e) {setError(e.message)}
    finally {sending.current=false}
  }
  return <form className="funds-payment" onSubmit={request} autoComplete="off">
    <h3>Confirm your pass payment</h3>
    <p>Pay {money(plan.feeCents)} directly to your fleet using their official payment instructions. Submit a separate receipt for this pass. The fee won’t reduce your balance due to Roam.</p>
    <div className="funds-method" role="group" aria-label="Pass payment method">
      {Object.entries(methods).map(([key,label])=><button type="button" key={key} aria-pressed={method===key} disabled={busy}
        onClick={()=>{setMethod(key);setError('')}}>{key==='transfer'?<Landmark size={17}/>:<Banknote size={17}/>}{label}</button>)}
    </div>
    <label>{method==='cash'?'Cash receipt number':'Transfer reference'}
      <input required disabled={busy} minLength={4} maxLength={48} value={reference} spellCheck={false}
        onChange={e=>{setReference(e.target.value);setError('')}} aria-describedby="pass-reference-help"/>
    </label>
    <small id="pass-reference-help">Use 4–48 letters or numbers. Dashes, dots, slashes and underscores are allowed. Leave out phone numbers, bank details and codes.</small>
    {error&&<p className="error" role="alert">{error}</p>}
    <button type="submit" className="primary" disabled={busy||!valid}>{busy?'Submitting…':'Submit pass payment'}</button>
  </form>
}

export function DriverPass({pass,busy,submit}) {
  if(!pass)return <p>Driver passes are currently off.</p>
  const current=currentPass(pass)
  const terms=current||pass.plan
  return <>
    {terms?<div className="funds-amount" role="status">
      <span>{current?.status==='pending'?'Awaiting fleet confirmation':current?'Active driver pass':'30-day driver pass'}</span>
      <strong>{terms.percent}% commission cap</strong>
      <small>{money(terms.feeCents)} · {current?.expiresAt?'Ends '+dateStamp(current.expiresAt):'30 days from confirmation'}</small>
    </div>:<p>New driver passes are currently off.</p>}
    <p>The pass caps commission on eligible rides. Lower category rates stay lower. Other deductions still apply. The 30 days begin when the fleet verifies payment. No automatic renewal.</p>
    {!current&&pass.plan&&<PassRequest key={pass.plan.feeCents+'-'+pass.plan.percent} plan={pass.plan} busy={busy} submit={submit}/>}
    {!!pass.entries.length&&<section className="funds-history">
      <h3>Pass history</h3>
      {pass.entries.map(p=><div key={p.id}>
        <div><strong>{money(p.feeCents)} · {p.percent}% cap</strong>
          <span className={'funds-status '+p.status}>{p.status==='pending'?'Pending':p.status==='rejected'?'Rejected':p.expiresAt>pass.now?'Active':'Expired'}</span>
        </div>
        <small>{dateStamp(p.createdAt)} · {methods[p.method]}</small>
        <div>Reference · {p.reference}</div>
        {p.expiresAt&&<small>{dateStamp(p.reviewedAt)} – {dateStamp(p.expiresAt)}</small>}
      </div>)}
    </section>}
  </>
}
