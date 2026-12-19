import { useEffect, useState } from 'react'
import { ChevronRight, Pencil, Search, Wallet } from 'lucide-react'
import { withdrawalCents, withdrawalInput } from '../../shared/change-recipient.mjs'
import { AccessError, driverRewards } from './client.js'
import { labels, matches, money, ref, stamp } from './model.js'

const active=item=>item.status==='pending'||item.status==='approved'
const tones={pending:'pending',approved:'accepted',rejected:'rejected',paid:'confirmed'}
const statusLabel=item=>item.status==='paid'?'Paid':labels[item.status]

export function withdrawalTitle(item) {
  if(item.status==='pending')return 'Review withdrawal'
  if(item.status==='approved')return 'Record withdrawal payment'
  return statusLabel(item)+' withdrawal'
}

export function MinimumEditor({setting,busy,save}) {
  const [value,setValue]=useState(()=>setting.minimumCents?withdrawalInput(setting.minimumCents):'')
  const minimumCents=withdrawalCents(value)
  const invalid=minimumCents===undefined
  function submit(event) {
    event.preventDefault()
    if (busy||invalid)return
    return save({action:'saveWithdrawalMinimum',minimumCents,revision:setting.revision},
      minimumCents?'Minimum withdrawal set to '+money(minimumCents)+'.':'Withdrawal minimum removed.')
  }
  return <form className="rewards-form" onSubmit={submit}>
    <p>Applies to new driver wallet requests through Easypaisa, JazzCash and bank transfer. Existing requests stay unchanged.</p>
    <label>Minimum withdrawal (Rs)
      <input required inputMode="decimal" autoComplete="off" value={value} placeholder="0.00" disabled={busy}
        aria-invalid={!!value&&invalid} aria-describedby="withdrawal-guidance" onChange={e=>setValue(e.target.value)}/>
    </label>
    <small id="withdrawal-guidance">Enter 0 to remove the minimum. Roam checks the requested amount before deducting company dues.</small>
    {value&&invalid&&<p className="form-error" role="alert">Enter zero or a positive amount with up to two decimal places.</p>}
    <button type="submit" className="primary" disabled={busy||invalid}>{busy?'Saving…':'Save minimum'}</button>
  </form>
}

export function RewardWithdrawals({items=[],minimum,busy,select}) {
  const [filter,setFilter]=useState('active')
  const [query,setQuery]=useState('')
  const [limit,setLimit]=useState(5)
  const pending=items.filter(item=>item.status==='pending').length
  const approved=items.filter(item=>item.status==='approved').length
  const shown=items.filter(item=>
    (filter==='active'?active(item):filter==='history'?!active(item):item.status===filter)
    &&matches(query,item.driverName,item.plate,item.driverId,item.id,ref(item.id),labels[item.method],item.paymentReference,item.offsetReference))
    .sort((a,b)=>filter==='history'?(b.paidAt??b.reviewedAt)-(a.paidAt??a.reviewedAt):a.createdAt-b.createdAt)
  return <section className="panel reward-withdrawals" aria-label="Reward withdrawals">
    <div className="panel-title">
      <h2><Wallet size={19} aria-hidden/>Reward withdrawals</h2>
      <b>{pending} pending · {approved} approved</b>
    </div>
    <p>Approval applies the withdrawal to any outstanding balance due to Roam first. Transfer the remainder outside Roam and record it here.</p>
    {minimum&&<div className="withdrawal-minimum">
      <div><small>Minimum withdrawal</small><strong>{minimum.minimumCents?money(minimum.minimumCents):'Off'}</strong></div>
      <button className="secondary" type="button" aria-haspopup="dialog" disabled={busy} onClick={()=>select('minimum')}>
        <Pencil size={15} aria-hidden/>{minimum.minimumCents?'Edit minimum':'Set minimum'}
      </button>
    </div>}
    {items.length>0&&<div className="filters">
      <label className="search"><Search size={17} aria-hidden/><input type="search" aria-label="Search withdrawals"
        placeholder="Driver or reference" value={query} onChange={e=>{setQuery(e.target.value);setLimit(5)}}/></label>
      <select aria-label="Withdrawal status" value={filter} onChange={e=>{setFilter(e.target.value);setLimit(5)}}>
        <option value="active">Open requests ({pending+approved})</option>
        <option value="pending">Pending ({pending})</option>
        <option value="approved">Approved ({approved})</option>
        <option value="history">History ({items.length-pending-approved})</option>
      </select>
    </div>}
    {items.length>0&&!shown.length&&<p>{filter==='active'&&!query?'No open requests. Choose History to see past withdrawals.':'No matching withdrawals.'}</p>}
    {shown.slice(0,limit).map(item=><button type="button" className="rewards-item" key={item.id} aria-haspopup="dialog"
      disabled={busy} onClick={()=>select({withdrawal:item})}>
      <span><b>{item.driverName}</b><small>{ref(item.driverId)}{item.plate?' · '+item.plate:''}</small></span>
      <span>{labels[item.method]}
        <small>{ref(item.id)} · {stamp(item.createdAt)}</small>
        {item.paymentReference&&<small>Payment · {item.paymentReference}</small>}</span>
      <b>{money(item.amountCents)}
        {item.offsetCents>0&&<small>{money(item.offsetCents)} to Roam</small>}
        {item.status==='approved'&&item.offsetCents>0&&<small>Transfer {money(item.transferCents)}</small>}
      </b>
      <span className={'status s-'+tones[item.status]}>{statusLabel(item)}</span>
      <ChevronRight size={17} aria-hidden/>
    </button>)}
    {shown.length>limit&&<button type="button" className="secondary" onClick={()=>setLimit(limit+10)}>Show more withdrawals</button>}
  </section>
}

export function WithdrawalReview({item,access,logout,busy,save}) {
  const [details,setDetails]=useState()
  const [error,setError]=useState('')
  const [reject,setReject]=useState(false)
  const [note,setNote]=useState('')
  const [reference,setReference]=useState('')
  const [verified,setVerified]=useState(false)
  const {id,amountCents,status}=item
  const payment=status==='approved'&&!reject
  const amount=money(amountCents)
  const offset=details?.offsetCents??item.offsetCents??0
  const transfer=amountCents-offset
  const preview=status==='pending'
  const showSplit=!preview||(details&&!reject)
  const transferLabel={rejected:'Released to wallet',paid:'Transferred to driver'}[status]??
    (reject?'Release on rejection':'Transfer to driver')
  const ready=details&&!busy&&(payment?verified&&reference.trim().length>=3:!reject||note.trim().length>=5)

  // Keep transfer details local to this dialog. History only uses the masked record.
  useEffect(()=>{
    if(!active(item))return
    let closed=false
    driverRewards(access,{action:'rewardWithdrawalDetails',id:item.id}).then(({withdrawal})=>{
      if(closed)return
      if(!withdrawal||['id','driverId','status','amountCents','method','accountLast4'].some(key=>withdrawal[key]!==item[key])
        ||!Number.isSafeInteger(withdrawal.offsetCents)||withdrawal.offsetCents<0||withdrawal.offsetCents>item.amountCents
        ||withdrawal.transferCents!==item.amountCents-withdrawal.offsetCents
        ||(item.status==='pending'&&(!Number.isSafeInteger(withdrawal.companyDueCents)
          ||withdrawal.offsetCents!==Math.min(item.amountCents,Math.max(0,withdrawal.companyDueCents))))
        ||(item.status==='approved'&&withdrawal.transferCents===0)
        ||!withdrawal.accountTitle||!withdrawal.accountNumber?.endsWith(item.accountLast4)
        ||(item.method==='bank'&&!withdrawal.bankName)) {
        throw new Error('Couldn’t verify this withdrawal. Close this window and refresh driver rewards.')
      }
      setDetails(withdrawal)
    }).catch(e=>{
      if(closed)return
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    })
    return ()=>{closed=true}
  },[access,item,logout])

  function guidance() {
    if(reject&&preview)return 'Rejection releases '+amount+' back to the wallet without settling any balance due to Roam.'
    if(reject)return 'Reject only if no money was transferred. This releases '+money(transfer)+' to the driver wallet.'+
      (offset?' The '+money(offset)+' applied to Roam stays settled.':'')
    if(payment)return 'Check for previous transfers before paying. Send '+money(transfer)+' to the account above outside Roam, then record the completed transfer.'
    if(!transfer)return 'Approval settles the full '+amount+' against the balance due to Roam and closes this withdrawal. No external payment is due.'
    return 'Verify this account before approving. '+(offset?'Approval applies '+money(offset)+' to Roam. ':'')+
      money(transfer)+' stays on hold. Roam does not send money.'
  }

  async function submit(e) {
    e.preventDefault()
    if(!ready)return
    if(payment) {
      await save({action:'payRewardWithdrawal',id,amountCents,reference:reference.trim(),verified:true},
        'Recorded the '+money(transfer)+' transfer to '+item.driverName+' and deducted it from the driver wallet.')
    } else {
      await save({action:'reviewRewardWithdrawal',id,amountCents,expectedStatus:status,
        decision:reject?'rejected':'approved',note:note.trim(),...(!reject&&{expectedOffsetCents:offset})},reject?
        'Withdrawal rejected. '+(preview?amount:money(transfer))+' is available in the driver wallet again.'+
          (!preview&&offset?' The '+money(offset)+' applied to Roam stays settled.':''):
        'Withdrawal approved. '+(offset?money(offset)+' applied to Roam. ':'')+
          (transfer?money(transfer)+' stays on hold until you record the external payment.':'No external payment is due.'))
    }
  }
  return <div className="rewards-form">
    <h3>{item.driverName} · {ref(item.driverId)}</h3>
    <small>Withdrawal {ref(item.id)} · {statusLabel(item)}{item.plate?' · '+item.plate:''}</small>
    <dl className="facts">
      <div><dt>Withdrawal amount</dt><dd>{amount}</dd></div>
      {preview&&details&&!reject&&<div><dt>Due to Roam<small>Excludes pending payments</small></dt>
        <dd className="withdrawal-due">{money(details.companyDueCents)}</dd></div>}
      {showSplit&&<>
        <div><dt>{preview?'To Roam on approval':'Applied to Roam'}</dt><dd>{money(offset)}</dd></div>
        <div><dt>{transferLabel}</dt><dd>{money(transfer)}</dd></div>
      </>}
      {item.offsetReference&&<div><dt>Roam reference</dt><dd>{item.offsetReference}</dd></div>}
      <div><dt>Requested</dt><dd>{stamp(item.createdAt)}</dd></div>
      <div><dt>Method</dt><dd>{labels[item.method]}</dd></div>
      {details?.bankName&&<div><dt>Bank</dt><dd>{details.bankName}</dd></div>}
      {details&&<div><dt>Account title</dt><dd><bdi>{details.accountTitle}</bdi></dd></div>}
      <div className="withdrawal-account"><dt>Account</dt><dd><bdi dir="ltr">{details?.accountNumber??'•••• '+item.accountLast4}</bdi></dd></div>
      {item.approvedAt&&<div><dt>Approved</dt><dd>{stamp(item.approvedAt)}</dd></div>}
      {item.reviewedAt&&item.reviewedAt!==item.approvedAt&&<div><dt>Reviewed</dt><dd>{stamp(item.reviewedAt)}</dd></div>}
      {item.reviewNote&&<div><dt>Review note</dt><dd>{item.reviewNote}</dd></div>}
      {item.paidAt&&<div><dt>{transfer?'Payment recorded':'Settled'}</dt><dd>{stamp(item.paidAt)}</dd></div>}
      {item.paymentReference&&<div><dt>Payment reference</dt><dd>{item.paymentReference}</dd></div>}
    </dl>
    {error&&<p className="form-error" role="alert">{error}</p>}
    {active(item)&&!details&&!error&&<p role="status">Checking withdrawal details…</p>}
    {details&&<form autoComplete="off" onSubmit={submit}>
      <p>{guidance()}</p>
      <div className="rewards-choice" role="group" aria-label="Withdrawal decision">
        <button type="button" disabled={busy} aria-pressed={!reject} onClick={()=>{if(reject)setNote('');setReject(false)}}>
          {status==='pending'?'Approve':'Record payment'}</button>
        <button type="button" disabled={busy} aria-pressed={reject} onClick={()=>{if(!reject)setNote('');setReject(true);setVerified(false)}}>Reject</button>
      </div>
      {payment?<><label>Payment reference
        <input required minLength={3} maxLength={48} value={reference} disabled={busy}
          onChange={e=>{setReference(e.target.value);setVerified(false)}} placeholder="e.g. PAY-3207"/></label>
        <small>Use a unique reference of 3–48 characters. Omit phone numbers and bank details.</small>
        <label className="rewards-check">
          <input type="checkbox" required disabled={busy} checked={verified} onChange={e=>setVerified(e.target.checked)}/>
          I verified that the driver received {money(transfer)} and checked the transfer receipt.
        </label>
      </>:<>
        <label>{reject?'Reason for rejection':'Note for driver (optional)'}
          <textarea rows={3} required={reject} minLength={reject?5:undefined} maxLength={240}
            disabled={busy} value={note} onChange={e=>setNote(e.target.value)}/></label>
        <small>{reject&&'Enter at least 5 characters. '}Visible to the driver. Omit personal and bank details.</small>
      </>}
      <button type="submit" className="primary" disabled={!ready}>
        {busy?'Saving…':payment?'Record paid transfer':reject?'Reject withdrawal':'Approve withdrawal'}
      </button>
    </form>}
  </div>
}
