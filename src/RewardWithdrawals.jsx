import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check } from 'lucide-react'
import { bankRecipient, mobileRecipient, withdrawalName, withdrawalCents, withdrawalInput } from '../shared/change-recipient.mjs'
import { newToken } from './dispatch.js'
import { money } from './Earnings.jsx'
import { tr } from './language.mjs'
import { dateStamp } from './time.js'

const methods={easypaisa:'Easypaisa',jazzcash:'JazzCash',bank:'Bank transfer'}
const statuses={pending:'Pending review',approved:'Approved',paid:'Paid',rejected:'Rejected'}

export function RewardAllocation({item:{status,remainingCents,reservedCents,amountCents,offsetCents}}) {
  const partial=status==='approved'&&remainingCents!=null&&(reservedCents>0||remainingCents!==amountCents)
  return <>
    {!!offsetCents&&<small>{tr('Applied to company dues')} · <bdi>{money(offsetCents)}</bdi></small>}
    {partial&&<small>{tr('Remaining')} · <bdi>{money(remainingCents)}</bdi>
      {!!reservedCents&&<> · {tr('Reserved')} · <bdi>{money(reservedCents)}</bdi></>}
    </small>}
  </>
}

function WithdrawalForm({availableCents,minimumCents,companyDueCents,busy,submit,close}) {
  const [amount,setAmount]=useState(()=>withdrawalInput(availableCents))
  const [method,setMethod]=useState('easypaisa')
  const [title,setTitle]=useState('')
  const [bank,setBank]=useState('')
  const [account,setAccount]=useState('')
  const [review,setReview]=useState(false)
  const [error,setError]=useState('')
  // A retry after an interrupted response must refer to the same request.
  const [requestId]=useState(newToken)
  const submitting=useRef(false)
  const heading=useRef(null)
  useEffect(()=>{
    heading.current?.focus({preventScroll:true})
    heading.current?.scrollIntoView({block:'start'})
  },[review])

  const isBank=method==='bank'
  const amountCents=withdrawalCents(amount)
  const belowMinimum=amountCents<minimumCents
  const validAmount=amountCents>0&&!belowMinimum&&amountCents<=availableCents
  const offsetCents=Math.min(amountCents,Math.max(0,companyDueCents))
  const accountNumber=isBank?bankRecipient(account):mobileRecipient(account)
  const accountTitle=withdrawalName(title)
  const bankName=isBank?withdrawalName(bank):''
  const destination=isBank?'Account number or IBAN':'Mobile number'
  const validAccount=accountNumber&&accountTitle&&(!isBank||bankName)

  async function confirm() {
    if (submitting.current||busy||!validAmount||!validAccount) return
    submitting.current=true
    setError('')
    try {
      await submit({action:'requestRewardWithdrawal',requestId,amountCents,method,accountTitle,accountNumber,bankName})
      close(true)
    } catch (reason) {
      setError(reason.status>=400&&reason.status<500?tr(reason.message):
        tr('Couldn’t confirm your request. Check withdrawal history or retry here.'))
    } finally {submitting.current=false}
  }
  const amountError=!validAmount&&<p role="alert" className="error">
    {belowMinimum?<>{tr('Minimum withdrawal')} · <bdi dir="ltr">{money(minimumCents)}</bdi></>:
      tr('Enter a positive amount up to your available balance, with up to two decimal places.')}
  </p>
  const estimate=<div className="withdrawal-estimate">
    {validAmount&&<dl className="funds-list">
      <div><dt>{tr('Applied to company dues')}</dt><dd dir="ltr">{money(offsetCents)}</dd></div>
      <div><dt>{tr('Estimated transfer')}</dt><dd dir="ltr">{money(amountCents-offsetCents)}</dd></div>
    </dl>}
    <small>{tr('When the admin approves, your withdrawal pays company dues first. The amount transferred may change if your dues change.')}</small>
  </div>
  if (review) return <section className="funds-payment withdrawal-review">
    <h3 tabIndex={-1} ref={heading}>{tr('Review withdrawal')}</h3>
    <dl className="funds-list">
      <div><dt>{tr('Payment method')}</dt><dd>{tr(methods[method])}</dd></div>
      {isBank&&<div><dt>{tr('Bank name')}</dt><dd><bdi>{bankName}</bdi></dd></div>}
      <div><dt>{tr('Account title')}</dt><dd><bdi>{accountTitle}</bdi></dd></div>
      <div><dt>{tr(destination)}</dt><dd dir="ltr">•••• {accountNumber.slice(-4)}</dd></div>
      <div><dt>{tr('Amount in PKR')}</dt><dd dir="ltr">{money(amountCents)}</dd></div>
    </dl>
    {estimate}
    <p>{tr('By confirming, you send your account title and full account details to the Roam admin for manual payment.')}</p>
    {amountError}
    {error&&<p className="error" role="alert">{error}</p>}
    <button type="button" className="primary" disabled={busy||!validAmount} onClick={confirm}>
      {tr(busy?'Submitting…':'Confirm withdrawal')}
    </button>
    <div className="withdrawal-actions">
      <button type="button" disabled={busy} onClick={()=>{setError('');setReview(false)}}>{tr('Edit details')}</button>
      <button type="button" disabled={busy} onClick={()=>close(false)}>{tr('Cancel')}</button>
    </div>
  </section>

  return <form className="funds-payment withdrawal-form" autoComplete="off" onSubmit={event=>{
    event.preventDefault()
    if (validAmount&&validAccount&&!busy) setReview(true)
  }}>
    <h3 tabIndex={-1} ref={heading}>{tr('Withdraw')}</h3>
    <label>{tr('Amount in PKR')}
      <input dir="ltr" required inputMode="decimal" value={amount} aria-invalid={!validAmount}
        onChange={event=>setAmount(event.target.value)}/>
    </label>
    {minimumCents>0&&!belowMinimum&&<small>{tr('Minimum withdrawal')} · <bdi dir="ltr">{money(minimumCents)}</bdi></small>}
    {amountError}
    {estimate}
    <div role="group" aria-label={tr('Payment method')} className="funds-method withdrawal-methods">
      {Object.entries(methods).map(([value,label])=>
        <button key={value} type="button" aria-pressed={method===value} onClick={()=>{
          if (method!==value) {setMethod(value);setAccount('');setBank('')}
        }}>{tr(label)}</button>)}
    </div>
    <small>{tr('Use your own account. Never enter a PIN, password or OTP.')}</small>
    {isBank&&<label>{tr('Bank name')}
      <input required minLength={2} maxLength={80} value={bank} dir="auto" spellCheck={false}
        aria-invalid={!!bank&&!bankName} onChange={event=>setBank(event.target.value)}/>
    </label>}
    <label>{tr('Account title')}
      <input required minLength={2} maxLength={80} value={title} dir="auto" spellCheck={false}
        aria-invalid={!!title&&!accountTitle} onChange={event=>setTitle(event.target.value)}/>
    </label>
    {((title&&!accountTitle)||(isBank&&bank&&!bankName))&&<small className="error">
      {tr('Names must contain 2–80 characters. Leave out account numbers and links.')}
    </small>}
    <label>{tr(destination)}
      <input required dir="ltr" spellCheck={false} autoComplete="off" inputMode={isBank?'text':'tel'}
        value={account} onChange={event=>setAccount(event.target.value)} aria-invalid={!!account&&!accountNumber}/>
    </label>
    <small>{tr(isBank?'Use 6–24 digits or a valid Pakistani IBAN.':'Use a Pakistani mobile number starting with 03 or +923.')}</small>
    <button type="submit" className="primary" disabled={busy||!validAccount||!validAmount}>{tr('Review withdrawal')}</button>
    <button type="button" className="secondary" onClick={()=>close(false)}>{tr('Cancel')}</button>
  </form>
}

export function RewardWithdrawals({wallet:{availableCents,minimumCents=0,withdrawals=[]},companyDueCents,busy,submit}) {
  const [open,setOpen]=useState(false)
  const [submitted,setSubmitted]=useState(false)
  const result=useRef(null)
  useEffect(()=>{if (submitted) result.current?.focus()},[submitted])
  return <div className="reward-withdrawals">
    {open?<WithdrawalForm availableCents={availableCents} minimumCents={minimumCents} companyDueCents={companyDueCents} busy={busy} submit={submit}
      close={success=>{setOpen(false);setSubmitted(success)}}/>:<>
      {submitted&&withdrawals[0]?.status==='pending'&&<div className="funds-success" role="status" ref={result} tabIndex={-1}>
        <Check size={18} aria-hidden/>{tr('Withdrawal submitted for admin review.')}
      </div>}
      {minimumCents>0&&<div className="withdrawal-limit" role="status">
        <div>{tr('Minimum withdrawal')} <strong dir="ltr">{money(minimumCents)}</strong></div>
        {availableCents<minimumCents&&<small>{tr('Additional rewards needed')} · <bdi dir="ltr">{money(minimumCents-availableCents)}</bdi></small>}
      </div>}
      <button className="primary" type="button" disabled={busy||availableCents<=0||availableCents<minimumCents}
        onClick={()=>{setSubmitted(false);setOpen(true)}}>
        <ArrowUpRight size={20} aria-hidden/>{tr('Withdraw')}
      </button>
      <p>{tr(minimumCents?'The minimum applies before company dues are deducted.':
        'Claim rewards in Challenges & expenses. After admin approval, you can withdraw all or part of your balance.')}</p>
      <small>{tr('Requests reserve funds. At approval, Roam deducts any company dues and holds the rest for transfer. Rejection releases only the reserved amount.')}</small>
    </>}
    {!!withdrawals.length&&<section className="funds-history reward-activity withdrawal-history">
      <h3>{tr('Withdrawal history')}</h3>
      {withdrawals.map(item=><div key={item.id}>
        <div><strong dir="ltr">{money(item.amountCents)}</strong>
          <span className={'funds-status '+item.status}>{tr(statuses[item.status])}</span>
        </div>
        <div>{tr(methods[item.method])} · <bdi dir="ltr">•••• {item.accountLast4}</bdi></div>
        <small>{dateStamp(item.createdAt)}</small>
        {item.reviewedAt&&<small>{tr('Reviewed')} · {dateStamp(item.reviewedAt)}</small>}
        {!!item.offsetCents&&<small>{tr('Applied to company dues')} · <bdi>{money(item.offsetCents)}</bdi>
          {item.offsetReference&&<> · <bdi>{item.offsetReference}</bdi></>}</small>}
        {item.status==='rejected'?<small>{tr('Returned to wallet')} · <bdi>{money(item.amountCents-item.offsetCents)}</bdi></small>:
          item.status!=='pending'&&<small>{item.transferCents===0?tr('No transfer needed'):
            <>{tr('Transfer amount')} · <bdi>{money(item.transferCents)}</bdi></>}</small>}
        {item.reviewNote&&<small>{item.status==='rejected'&&tr('Reason for rejection')+' · '}<bdi>{item.reviewNote}</bdi></small>}
        {item.paidAt&&<small>{tr('Paid')} · {dateStamp(item.paidAt)}{item.paymentReference&&<> · <bdi>{item.paymentReference}</bdi></>}</small>}
      </div>)}
    </section>}
  </div>
}
