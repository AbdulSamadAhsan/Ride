import { useId, useRef, useState } from 'react'
import { Banknote, Check, ClipboardList, Landmark, PackageSearch, Scale, Wallet } from 'lucide-react'
import { Dialog } from './Dialog.jsx'
import { caseTitle, labels, money, ref, stamp } from './model.js'
import './review.css'

const replies = {agree:'Agrees', disagree:'Disagrees', unsure:'Unsure', found:'Found', not_found:'Not found'}
const checks = {supported:'Supported', contradicted:'Contradicted', uncertain:'Uncertain'}

function Summary({entry}) {
  const direct = entry.method==='admin'
  const topUp = direct || 'account' in entry
  const payment = 'method' in entry
  const date = payment ? entry.reviewedAt : entry.resolvedAt
  const Icon = topUp ? Wallet : payment ? entry.method==='cash' ? Banknote : Landmark : entry.type==='lost' ? PackageSearch : ClipboardList
  return <>
    <div className="review-summary">
      <span className="review-symbol"><Icon aria-hidden size={21}/></span>
      <div>
        <strong>{payment ? labels[entry.method] : caseTitle(entry)}</strong>
        <span dir="auto">{topUp?'Rider '+ref(entry.riderId):entry.plate}</span>
      </div>
      <div className="review-sum">
        <strong>{money(payment ? entry.amountCents : entry.fareCents)}</strong>
        <span>{direct ? 'Credited' : payment ? 'Submitted' : 'Ride fare'}</span>
      </div>
    </div>
    <dl className="review-facts">
      <div>
        <dt>{direct ? 'Credit reference' : payment ? 'Payment reference' : 'Ride reference'}</dt>
        <dd dir="auto">{payment ? entry.reference : ref(entry.rideId)}</dd>
      </div>
      {direct && entry.note && <div><dt>Internal note</dt><dd dir="auto">{entry.note}</dd></div>}
      {topUp && !direct && <>
        <div><dt>Account title</dt><dd dir="auto">{entry.account.title}</dd></div>
        {entry.account.bank&&<div><dt>Bank</dt><dd dir="auto">{entry.account.bank}</dd></div>}
        <div><dt>Receiving account</dt><dd dir="ltr">{entry.account.number}</dd></div>
      </>}
      {!direct && <div><dt>Submitted</dt><dd>{stamp(entry.createdAt)}</dd></div>}
      <div>
        <dt>Status</dt>
        <dd>{date && <time dateTime={new Date(date).toISOString()}>{stamp(date)}</time>}
          <span className={'review-status review-'+entry.status}>{labels[entry.status]}</span>
        </dd>
      </div>
    </dl>
  </>
}

function Evidence({entry}) {
  const {driverReply, assessment, penalty} = entry
  return <div className="review-records">
    <div><strong>Rider’s report</strong><p dir="auto">{entry.description}</p></div>
    <div>
      <strong>Driver’s reply{driverReply && ' · '+replies[driverReply.answer]}</strong>
      <p dir="auto">{driverReply?.note || 'No reply yet.'}</p>
    </div>
    <div className="review-assessment">
      <strong><Scale size={16} aria-hidden/>{assessment.source==='ai' ? 'AI assessment' : 'Record check'} · {checks[assessment.verdict]}</strong>
      <p dir="auto">{assessment.reason}</p>
      {assessment.check && <p dir="auto">{assessment.check}</p>}
    </div>
    {entry.resolution && <div><strong>Resolution</strong><p dir="auto">{entry.resolution}</p></div>}
    {penalty && <div><strong>Penalty · {money(penalty.totalCents)}</strong>
      <p>{money(penalty.walletPaidCents)} from the wallet · {money(penalty.deferredCents)} carried forward</p>
    </div>}
    {entry.type==='lost' && entry.status==='open' &&
      <p>The rider can mark the item as returned or close the report in My rides.</p>}
  </div>
}

export function Review(props) {
  const {entry} = props
  // A new driver reply invalidates a decision made against the previous evidence.
  const revision = 'method' in entry ? entry.reviewedAt : entry.driverReply?.at
  return <ReviewPanel key={[entry.id,entry.status,revision].join('/')} {...props}/>
}

function ReviewPanel({entry,save,close}) {
  const [receipt,setReceipt] = useState()
  const [verified,setVerified] = useState(false)
  const [outcome,setOutcome] = useState()
  const [note,setNote] = useState('')
  const [error,setError] = useState('')
  const [working,setWorking] = useState(false)
  const sending = useRef(false)
  const hint = useId()
  const payment = 'method' in entry
  const topUp = entry.method==='admin' || 'account' in entry
  const lost = !payment && entry.type==='lost'
  const editable = payment ? entry.method!=='admin' && entry.status==='pending' : !lost && entry.status==='open'
  const ready = payment ? verified && receipt : outcome && note.trim().length>=5
  const title = topUp ? editable ? 'Review wallet top-up' : 'Wallet top-up details'
    : payment ? editable ? 'Review payment' : 'Payment details'
    : lost ? 'Lost item report' : editable ? 'Review dispute' : 'Dispute details'
  function dismiss() {
    if (!sending.current) close()
  }
  async function submit(event) {
    event.preventDefault()
    if (!editable || !ready || sending.current) return
    const decision = topUp
      ? receipt && {action:'reviewTopUp',id:entry.id,decision:receipt}
      : payment
      ? receipt && {action:'reviewPayment',id:entry.id,decision:receipt}
      : outcome && {action:'reviewCase',id:entry.id,decision:outcome,resolution:note.trim(),replyAt:entry.driverReply?.at ?? null}
    if (!decision) return
    sending.current = true
    setWorking(true)
    setError('')
    try {
      await save(decision)
    } catch (reason) {
      setError(reason instanceof Error && reason.message || 'Couldn’t save this decision. Refresh the record and try again.')
    } finally {
      sending.current = false
      setWorking(false)
    }
  }
  return <Dialog title={title} close={dismiss} busy={working}>
    <div className="review-panel">
      <Summary entry={entry}/>
      {!payment && <Evidence entry={entry}/>}
      {editable ? <form onSubmit={submit} autoComplete="off" aria-busy={working}>
        {payment ? <>
          {topUp ? <p>Check the receiving account’s statement. Match the transfer reference and amount, and make sure the funds have arrived. Approval immediately credits the rider’s wallet.</p>
            : <p>Match the amount and reference to the {entry.method==='cash' ? 'cash receipt' : 'bank statement'}.
              Confirming receipt reduces the driver’s balance due.</p>}
          <fieldset disabled={working}>
            <legend>Payment decision</legend>
            <div className="review-options">
              {(['confirmed','rejected']).map(value=>
                <label key={value}><input type="radio" name="payment" checked={receipt===value} value={value} required
                  onChange={()=>{setReceipt(value);setVerified(false);setError('')}}/>
                  {value==='confirmed' ? 'Payment received' : 'Reject submission'}
                </label>)}
            </div>
          </fieldset>
          {receipt && <label className="review-check">
            <input type="checkbox" checked={verified} required disabled={working} onChange={e=>setVerified(e.target.checked)}/>
            <span>{receipt==='rejected' ? 'I checked the records and want to reject this submission.'
              : topUp ? 'I verified the reference and received '+money(entry.amountCents)+' in this account.'
              : 'I verified receipt of '+money(entry.amountCents)+' for '+entry.plate+'.'}</span>
          </label>}
        </> : <>
          <fieldset disabled={working}>
            <legend>Fleet decision</legend>
            <div className="review-options">
              {(['supported','inconclusive','false']).map(value=>
                <label key={value}><input type="radio" name="outcome" value={value} checked={outcome===value}
                  required onChange={()=>{setOutcome(value);setError('')}}/>{labels[value]}</label>)}
            </div>
          </fieldset>
          <div className="review-reason">
            <label htmlFor={hint+'-note'}>Reason for the decision</label>
            <span>{note.length}/300</span>
            <textarea id={hint+'-note'} dir="auto" rows={3} minLength={5} maxLength={300} required disabled={working}
              value={note} onChange={e=>setNote(e.target.value)} aria-describedby={hint}/>
            <p id={hint}>Both parties will see your reason. Use at least 5 characters and leave out personal details and codes. Manual decisions leave balances unchanged.</p>
          </div>
        </>}
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="review-actions">
          <button type="button" className="secondary" disabled={working} onClick={dismiss}>Cancel</button>
          <button type="submit" className={'primary'+(receipt==='rejected' ? ' review-reject' : '')} disabled={!ready || working}>
            {!working && <Check aria-hidden size={17}/>}
            {working ? 'Saving…' : !payment ? 'Save decision'
              : topUp ? receipt==='rejected' ? 'Reject top-up' : 'Credit wallet'
              : receipt==='rejected' ? 'Reject payment' : 'Confirm receipt'}
          </button>
        </div>
      </form> : <div className="review-actions">
        <button className="secondary" type="button" onClick={dismiss}>Done</button>
      </div>}
    </div>
  </Dialog>
}
