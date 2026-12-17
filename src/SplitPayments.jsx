import {useEffect,useRef,useState} from 'react'
import {Banknote,Check,ChevronDown,Copy,RefreshCw,Share2,UsersRound} from 'lucide-react'
import {dispatch} from './dispatch.js'
import {money} from './Earnings.jsx'
import {dateStamp} from './time.js'
import {remainingCash,splitAmounts} from '../shared/totals.mjs'
import './split-payments.css'

const due=share=>share.amountCents-share.walletCents-share.cashCents
const label=number=>number===1?'Booker':'Passenger '+number
const parts=share=>[
  share.walletCents && money(share.walletCents)+' wallet',
  share.cashCents && money(share.cashCents)+(share.covered?' from booker':' cash'),
].filter(Boolean).join(' · ')

export function SplitChoice({plan,disabled}) {
  const {count,enabled,toggle}=plan.split
  if(count<2 || !plan.ready || !plan.fare)return null
  const amounts=splitAmounts(plan.fare,count)
  const possible=amounts.at(-1)>0
  return <section className="sp-box sp-choice">
    <label>
      <UsersRound size={20} aria-hidden/>
      <span>Split fare between {count} passengers</span>
      <input type="checkbox" checked={enabled} disabled={disabled||!possible} onChange={e=>toggle(e.target.checked)}/>
    </label>
    {!possible?<p>This fare is too small to split.</p>:enabled?<div className="sp-info">
      {amounts.map((amount,i)=><div className="sp-line" key={i}><span>{i?label(i+1):'Your share'}</span><b>{money(amount)}</b></div>)}
      <p>At drop-off, send each passenger a wallet code from the receipt or pay the driver in cash. You cover any unpaid balance.</p>
      <p>Earlier fees and tips stay with you. Waiting fees and route changes update the final shares.</p>
    </div>:<p>Pay separately by Roam wallet or cash at drop-off.</p>}
  </section>
}

function Invite({share,reference}) {
  const [message,setMessage]=useState('')
  const code=share.inviteCode
  async function send(copy) {
    try {
      if(copy) await navigator.clipboard.writeText(code)
      else await navigator.share({title:'Your Roam fare share',
        text:'Your share for ride #'+reference+' is '+money(due(share))+'. In Roam, open My rides → History → Pay a fare share and enter this code\n'+code})
      setMessage(copy?'Share code copied.':'')
    } catch(e) {
      if (e.name!=='AbortError')setMessage('Select the code and copy it manually.')
    }
  }
  return <div className="sp-invite">
    <code dir="ltr">{code}</code>
    <button type="button" className="sp-action" onClick={()=>send(true)}
      aria-label={'Copy code for '+label(share.number)}><Copy size={15}/>Copy</button>
    {typeof navigator.share==='function' && <button type="button" className="sp-action" onClick={()=>send(false)}
      aria-label={'Share code for '+label(share.number)}><Share2 size={15}/>Share</button>}
    {message && <small role="status">{message}</small>}
  </div>
}

export function PayShare({token,onPaid,signedIn}) {
  const [open,setOpen]=useState(false)
  const [code,setCode]=useState('')
  const [quote,setQuote]=useState()
  const [payment,setPayment]=useState()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  async function submit(event) {
    event.preventDefault()
    if (busy || !code.trim())return
    setError('')
    setBusy(true)
    try {
      const result=await dispatch({token,inviteCode:code.trim(),
        ...(quote ? {action:'paySplit',confirmed:true,expectedCents:quote.amountCents,
          expectedRemainingCents:quote.remainingCents,expectedBalanceCents:quote.walletBalanceCents}
        : {action:'reviewSplit'})})
      if (result.payment) {
        setPayment(result.payment)
        setCode('')
        setQuote(undefined)
        onPaid()
      } else setQuote(result.quote)
    } catch (e) {
      setQuote(undefined)
      setError(e.message)
    } finally {setBusy(false)}
  }
  return <section className="sp-box sp-pay">
    <button type="button" className="sp-open" aria-expanded={open} disabled={busy} onClick={()=>{
      setOpen(!open);setError('');setQuote(undefined);setPayment(undefined);setCode('')
    }}><UsersRound size={19}/>Pay a fare share<ChevronDown size={17}/></button>
    {open && (!signedIn ? <p>Sign in to a rider account to pay from your wallet, or pay cash to the driver.</p>
      : payment ? <div role="status">
        <div className="sp-line"><b>Wallet payment</b><b>{money(payment.amountCents)}</b></div>
        <p>{payment.reference} · {dateStamp(payment.paidAt)}</p>
        {!!payment.remainingCents && <p>Cash balance at payment time was {money(payment.remainingCents)}. Confirm any outstanding amount with the driver.</p>}
        <p>Find your payment under View wallet activity.</p>
      </div> : <form onSubmit={submit}>
        {!quote?<label>Passenger share code
          <input required dir="ltr" autoComplete="off" spellCheck={false} autoCapitalize="none" autoCorrect="off" value={code}
            placeholder="Code from the booker’s receipt" maxLength={32} disabled={busy}
            onChange={e=>{setCode(e.target.value);setError('')}}/>
        </label>:<>
          <strong>{quote.reference}</strong>
          <div className="sp-line"><span>Share total</span><b>{money(quote.amountCents+quote.remainingCents)}</b></div>
          <div className="sp-line"><span>Available balance</span><b>{money(quote.walletBalanceCents)}</b></div>
          <div className="sp-line"><span>From your wallet</span><b>{money(quote.amountCents)}</b></div>
          {!!quote.remainingCents && <div className="sp-line"><span>Cash to driver</span><b>{money(quote.remainingCents)}</b></div>}
          <p>{quote.amountCents ? 'Confirm only if the ride reference and share match the booker’s receipt. Your wallet will be charged immediately.' :
            'Your wallet is empty. Pay cash to the driver or top up and review again.'}</p>
          <button type="button" className="sp-action" disabled={busy} onClick={()=>setQuote(undefined)}>Change code</button>
        </>}
        {error&&<p role="alert" className="error">{error}</p>}
        {(!quote || quote.amountCents>0) && <button type="submit" className="primary" disabled={busy||!code.trim()}>
          {busy?'Checking…':quote?'Pay '+money(quote.amountCents)+' from wallet':'Review share'}
        </button>}
      </form>)}
  </section>
}

export function SplitReceipt({ride,driver,onUpdate}) {
  const {id,fare,split}=ride
  const [confirm,setConfirm]=useState()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [version,refresh]=useState(0)
  const update=useRef(onUpdate)
  useEffect(()=>{update.current=onUpdate},[onUpdate])
  const {key,token}=driver??{}
  const balance=remainingCash(fare)
  useEffect(()=>{
    if (!key || !balance || busy) return
    let stopped=false,loading=false
    async function sync() {
      if (document.hidden || loading)return
      loading=true
      try {
        const result=await dispatch({action:'splitDriverStatus',key,token,id})
        if (stopped)return
        if (remainingCash(result.ride.fare)<balance) {
          setConfirm(undefined)
          update.current(result.ride)
        }
      } catch (e) {
        if(!stopped)setError(e.message)
      } finally {loading=false}
    }
    sync()
    const timer=setInterval(sync,6000)
    document.addEventListener('visibilitychange',sync)
    return ()=>{stopped=true;clearInterval(timer);document.removeEventListener('visibilitychange',sync)}
  },[balance,key,token,id,busy,version])

  async function collect() {
    if (!confirm||busy)return
    setBusy(true)
    setError('')
    try {
      const result=await dispatch({action:'collectSplit',key,token,id,confirmed:true,
        number:confirm.number,expectedCents:confirm.amount})
      update.current(result.ride)
    } catch(e) {
      setError(e.message)
    } finally {
      setConfirm(undefined)
      setBusy(false)
    }
  }
  const valid=confirm&&balance===confirm.balance
  function button(number,amount) {
    const all=number==='all'
    return valid && confirm.number===number ? <div className="sp-confirm">
      <p>Confirm you received <b>{money(amount)}</b> in cash from {all?'the booker for all unpaid shares':label(number).toLowerCase()}. Return any change directly.</p>
      <div className="sp-actions">
        <button type="button" className="sp-action" disabled={busy} onClick={()=>setConfirm(undefined)}>Cancel</button>
        <button type="button" className="sp-action sp-yes" disabled={busy} onClick={collect}>
          <Check size={16}/>{busy?'Saving…':'Confirm cash'}
        </button>
      </div>
    </div> : <button type="button" className="sp-action" disabled={busy||valid} aria-label={all?
      'Collect remaining balance from booker':'Record cash for '+label(number)}
      onClick={()=>{setError('');setConfirm({number,amount,balance})}}><Banknote size={17}/>
      {all?'Booker pays remaining balance':'Record cash'}
    </button>
  }
  const invites=split.shares.some(s=>s.inviteCode)
  const reference=id.slice(0,8).toUpperCase()
  return <section className="sp-box" aria-label="Split fare">
    <div className="sp-line"><strong><UsersRound size={18}/>Split fare</strong>
      {driver && !!balance && <button type="button" className="sp-action" disabled={busy}
        onClick={()=>{setError('');refresh(n=>n+1)}}><RefreshCw size={14}/>Refresh</button>}
    </div>
    {invites && <p>Give each passenger their code for ride <b>#{reference}</b>. In <b>My rides → History → Pay a fare share</b> they can pay by wallet until {dateStamp(split.until)}.</p>}
    {driver && !!balance && <p>Confirm cash only after receiving it. Wallet payments update automatically.</p>}
    {split.shares.map(s=><div className="sp-share" key={s.number}>
      <div className="sp-line"><strong>{label(s.number)}</strong><b>{money(s.amountCents)}</b></div>
      {parts(s) && <p>{parts(s)}</p>}
      <div className="sp-line">
        {due(s)>0?<span>{money(due(s))} due</span>:<b className="sp-settled"><Check size={15}/>Paid</b>}
        {driver && due(s)>0 && button(s.number,due(s))}
      </div>
      {s.inviteCode&&<Invite share={s} reference={reference}/>}
    </div>)}
    {balance>0 && <div className="sp-share">
      <div className="sp-line"><span>Still due</span><b>{money(balance)}</b></div>
      {driver ? button('all',balance) : <p>Pay outstanding shares in cash. The booker covers any unpaid amounts.</p>}
    </div>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>
}

export function PrintedShares({split}) {
  return split.shares.map(s=><div key={s.number}><dt>{label(s.number)} · {parts(s)||'Unpaid'}</dt>
    <dd>{due(s) ? money(due(s))+' due' : 'Paid'}</dd></div>)
}
