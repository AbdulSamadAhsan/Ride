import { useId, useState } from 'react'
import { Banknote, Check, ChevronDown, CirclePlus, Copy, RefreshCw } from 'lucide-react'
import { maxCashCents, parseCashCents } from '../shared/totals.mjs'
import { dispatch } from './dispatch.js'
import { money } from './Earnings.jsx'
import { dateStamp } from './time.js'
import './wallet-top-up.css'

const methods = ['easypaisa','jazzcash','bank']
const labels = {easypaisa:'Easypaisa',jazzcash:'JazzCash',bank:'Bank transfer',admin:'Admin credit',refund:'Ride refund',group:'Group allowance',riderPass:'Monthly rider pass',split:'Fare share',splitRefund:'Fare share refund',bus:'Bus ticket',busRefund:'Bus ticket refund'}
const statuses = {pending:'Pending',confirmed:'Credited',rejected:'Rejected'}

function Destination({account}) {
  const [result,setResult] = useState()
  async function copy() {
    try {
      await navigator.clipboard.writeText(account.number)
      setResult('copied')
    } catch {
      setResult('manual')
    }
  }
  return <div className="topup-destination">
    <span>Send to <strong>{account.title}</strong></span>
    {account.bank && <span>{account.bank}</span>}
    <div>
      <strong dir="ltr" className={account.number.length>18 ? 'topup-long' : undefined}>{account.number}</strong>
      <button type="button" onClick={copy} aria-label="Copy account number">
        {result==='copied' ? <Check size={16}/> : <Copy size={16}/>}Copy
      </button>
    </div>
    {result && <span role="status">{result==='copied' ? 'Account number copied.' : 'Select the number above to copy it manually.'}</span>}
  </div>
}

function Transfer({token,method,account,revision,busy,setBusy,onSent}) {
  const id = useId()
  const [amount,setAmount] = useState('')
  const [reference,setReference] = useState('')
  const [sent,setSent] = useState(false)
  const [error,setError] = useState('')
  const amountCents = parseCashCents(amount)
  const validAmount = amountCents!==undefined && amountCents>0 && amountCents<=maxCashCents
  const ref = reference.trim()
  const validRef = /^[A-Za-z0-9 ._/-]{3,64}$/.test(ref) && /[A-Za-z0-9]/.test(ref) && !/^www\./i.test(ref)
  const ready = validAmount && validRef

  return <form autoComplete="off" className="topup-form" onSubmit={async event=>{
    event.preventDefault()
    if (busy || !sent || !ready) return
    setError('')
    setBusy(true)
    try {
      await dispatch({action:'requestTopUp',token,method,revision,amountCents,reference:ref})
      onSent(amountCents)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t submit the transfer.')
    } finally {setBusy(false)}
  }}>
    <p>Use your {method==='bank'?'banking':labels[method]} app to send money. Check the account name and number before paying.</p>
    <Destination account={account}/>
    <label>Amount in PKR
      <input required inputMode="decimal" value={amount} placeholder="0.00" maxLength={10} disabled={busy}
        aria-invalid={!!amount && !validAmount} aria-describedby={amount && !validAmount ? id+'-amount' : undefined}
        onChange={event=>{setAmount(event.target.value);setSent(false);setError('')}}/>
    </label>
    {amount && !validAmount && <p id={id+'-amount'} className="error">Enter {money(1)} to {money(maxCashCents)} with up to two decimal places.</p>}
    <label>Transfer reference
      <input required value={reference} placeholder="Transaction ID on your receipt" minLength={3} maxLength={64}
        disabled={busy} spellCheck={false} autoCorrect="off" autoCapitalize="off"
        aria-invalid={!!reference && !validRef} aria-describedby={id+'-ref'}
        onChange={event=>{setReference(event.target.value);setSent(false);setError('')}}/>
    </label>
    <p id={id+'-ref'} className={reference && !validRef ? 'error' : ''}>
      {reference && !validRef ? 'Use 3–64 letters or digits. Spaces, periods, dashes, underscores and slashes are allowed.' : 'Never enter your PIN, password or OTP.'}
    </p>
    <label className="topup-sent">
      <input type="checkbox" checked={sent} disabled={!ready || busy} onChange={event=>setSent(event.target.checked)}/>
      <span>I sent {validAmount ? <b>{money(amountCents)}</b> : 'this amount'} to the account above.</span>
    </label>
    <p>Roam will credit your wallet after an admin verifies the transfer.</p>
    {error && <p role="alert" className="error">{error} If you already sent the money, check your top-ups before retrying. Do not pay twice.</p>}
    <button className="primary" type="submit" disabled={!ready || !sent || busy}>
      {busy ? 'Submitting…' : 'Submit for verification'}
    </button>
  </form>
}

function TopUpHistory({items,onRefresh}) {
  const [limit,setLimit] = useState(5)
  return <div className="topup-history">
    <div>
      <strong>{items.some(item=>['group','riderPass','split','splitRefund','bus','busRefund'].includes(item.method))?'Wallet transactions':items.some(item=>item.method==='refund')?'Top-ups and refunds':'Wallet top-ups'}</strong>
      <button type="button" onClick={onRefresh} aria-label="Refresh top-ups"><RefreshCw size={15}/>Refresh</button>
    </div>
    {!items.length && <p>No wallet top-ups yet.</p>}
    {items.slice(0,limit).map(item=><div key={item.id} className="topup-row">
      <strong>{item.status==='confirmed' && (item.amountCents<0?'−':'+')}{money(Math.abs(item.amountCents))}</strong>
      <span className={'topup-status '+item.status}>{['riderPass','split','bus'].includes(item.method)?'Paid':item.method==='group' && item.amountCents<0?'Sent':statuses[item.status]}</span>
      <span>{labels[item.method]} · {dateStamp(item.createdAt)}</span>
      <span>Reference · {item.reference}</span>
      {item.method==='riderPass' && <span>{item.percent}% off · Valid until {dateStamp(item.expiresAt)}</span>}
      {item.method==='group' && <span dir="auto">{item.groupName} · {item.amountCents<0?'To':'From'} {item.counterpart}</span>}
      {item.method==='refund' && <span dir="auto">{item.reason}</span>}
      {!!item.distributedCents && <span>{money(item.distributedCents)} also returned to passenger wallets.</span>}
      {item.status==='rejected' && <span>No credit added. Contact Help with your receipt if you paid.</span>}
    </div>)}
    {items.length>limit && <button type="button" onClick={()=>setLimit(limit+5)}>Show more transactions</button>}
  </div>
}

export function WalletTopUp({token,active,onRefresh,items,accounts,signedIn}) {
  const [open,setOpen] = useState(false)
  const [choice,choose] = useState()
  const [busy,setBusy] = useState(false)
  const [submitted,setSubmitted] = useState()
  const available = signedIn ? methods.filter(method=>accounts[method]) : []
  const method = choice?.method
  const account = method && method!=='cash' && signedIn ? accounts[method] : undefined
  const pending = items.filter(item=>item.status==='pending').length
  const history = (signedIn || items.some(t=>t.method==='refund')) && (open || (active && items.length>0))
  return <section className="wallet-topup" aria-label="Wallet top-ups">
    <button type="button" className="topup-open" aria-expanded={open} disabled={busy}
      onClick={()=>{setOpen(!open);choose(undefined);setSubmitted(undefined)}}>
      <CirclePlus size={19}/>Top up wallet<ChevronDown size={17}/>
    </button>
    {open && <div className="topup-panel">
      {!available.length ? <>
        <p>{signedIn ? 'Transfer accounts are unavailable right now.' : 'Sign in to see available transfer options.'}</p>
        <strong><Banknote size={18}/>Cash deposit</strong>
      </> : <div className="topup-methods" role="group" aria-label="Top-up method">
        {[...available,'cash'].map(option=><button type="button" key={option} disabled={busy}
          aria-pressed={method===option} onClick={()=>{
            choose({method:option,revision:accounts.revision})
            setSubmitted(undefined)
          }}>
          {option==='cash' ? 'Cash deposit' : labels[option]}
        </button>)}
      </div>}
      {!available.length || method==='cash' ? <>
        <p>Open a paid personal ride in <b>My rides → History</b> and choose <b>Request cash top-up</b>. Enter the extra amount you paid and select who received it, <b>Roam office</b> or <b>Ride driver</b>.</p>
        <p>An admin reviews your request. Check the receipt for its status and do not pay again.</p>
        <p>For change at drop-off, ask the driver to use <b>Add change to wallet</b> during fare collection. Exclude this change from your top-up request.</p>
        <p>Cash top-ups aren’t available for rides booked for someone else.</p>
      </> : method && choice.revision===accounts.revision && account ?
        <Transfer key={method} token={token} method={method} account={account} revision={accounts.revision}
          busy={busy} setBusy={setBusy} onSent={amount=>{setSubmitted(amount);choose(undefined);onRefresh()}}/>
        : !method && !submitted && <p>Choose how to add funds. Transfers need admin verification.</p>}
      {method && method!=='cash' && choice.revision!==accounts.revision &&
        <p className="error" role="alert">Payment details changed. Select a method again. If you already paid, contact Help with your receipt before sending more money.</p>}
      {submitted && <p role="status" className="topup-success">Submitted {money(submitted)} for verification. Check the status below.</p>}
    </div>}
    {signedIn && pending>0 && !history && <p className="topup-pending">{pending} {pending===1?'transfer':'transfers'} pending verification</p>}
    {history && <TopUpHistory items={items} onRefresh={onRefresh}/>}
  </section>
}
