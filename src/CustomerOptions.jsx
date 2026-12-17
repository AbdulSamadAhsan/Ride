import { useEffect, useState } from 'react'
import { ChevronRight, CircleCheck, TicketPercent } from 'lucide-react'
import { cancellationPercent, configuredOffers, promotionActive } from '../shared/customer.mjs'
import { noShowMinutes } from '../shared/no-show.mjs'
import { pakistanOffset } from '../shared/pakistan-time.mjs'
import { dateStamp } from './time.js'
import {programsFor,vehicleFor} from './rides.js'
import { money } from './Earnings.jsx'
import { Modal } from './Shared.jsx'
import './customer-options.css'

export function PromoCode({plan,disabled}) {
  const [open,setOpen] = useState(false)
  const [code,setCode] = useState('')
  const [error,setError] = useState('')
  // Refresh at midnight in Pakistan even if the rider leaves checkout open.
  // Keep expired quotes in view until the rider reviews the replacement.
  const [,setDay] = useState()
  useEffect(()=>{
    let timer
    const schedule=()=>{
      clearTimeout(timer)
      const now=Date.now()
      const day=86400000
      setDay(Math.floor((now+pakistanOffset)/day))
      timer=window.setTimeout(schedule,day-(now+pakistanOffset)%day)
    }
    schedule()
    document.addEventListener('visibilitychange',schedule)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',schedule)}
  },[])
  const choices=configuredOffers(programsFor(plan.vehicle))
  if (plan.passOffer) choices.unshift(plan.passOffer)
  const now=Date.now()
  const available=choices.filter(o=>promotionActive(o,now) && (!o.first || plan.welcomeEligible))
  const active=plan.offer
  const current=active && available.find(o=>o.code===active.code)
  const stale=active && (!current || current.percent!==active.percent || current.cap!==active.cap)
  const select = (offer) => {
    if (!offer) return setError('This code isn’t valid. Check the code and try again.')
    if (!promotionActive(offer,Date.now())) return setError('This code is unavailable right now. Check the current offers.')
    if (offer.first && !plan.welcomeEligible) return setError(offer.code+' is for your first ride only.')
    plan.apply(offer)
    setOpen(false)
  }
  return <>
    <button className={'promo-trigger'+(current && !stale?' applied':'')} disabled={disabled || !plan.ready}
      onClick={()=>{setCode('');setError('');setOpen(true)}}>
      {current && !stale ? <CircleCheck size={20}/> : <TicketPercent size={21}/>}
      <span>{active ? active.code + (stale ? ' changed' : ' applied') : 'Promo code'}</span>
      <b>{active ? 'Change' : available.length===1?'1 offer':available.length+' offers'}</b><ChevronRight size={17}/>
    </button>
    {stale && <p className="error" role="alert">This discount changed or expired. Choose a current offer or remove the promo to review the new total.</p>}
    {open && <Modal title="Promo code" close={()=>setOpen(false)}>
      <form className="promo-input" onSubmit={e=>{e.preventDefault();select(choices.find(o=>o.code===code.trim().toUpperCase()))}}>
        <input placeholder="Enter code" aria-label="Promo code" value={code} autoCapitalize="characters" autoComplete="off"
          aria-invalid={!!error} maxLength={32} onChange={e=>{setCode(e.target.value);setError('')}}/>
        <button disabled={!plan.ready || !code.trim()}>Apply</button>
      </form>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="promo-list">
        <strong>Offers for <bdi>{vehicleFor(plan.vehicle).title}</bdi></strong>
        {!available.length && <p className="note">No promo codes are currently available for this ride.</p>}
        {available.map(o=>
          <button type="button" key={o.code} aria-pressed={!stale && o===current} disabled={!plan.ready}
            onClick={()=>select(o)}>
            <TicketPercent size={22}/><span><strong>{o.code}</strong>
              <small>{o.percent}% off {o.code==='PASS'?'with your monthly pass':(o.first?'your first ride':'this ride')+', up to '+money(o.cap)}</small>
              {o.schedule==='friday' && <small>Book on Friday (PKT)</small>}
              {o.schedule==='august14' && <small>Book on 14 August (PKT)</small>}
            </span>{!stale && current===o ? <CircleCheck size={19}/> : <ChevronRight size={19}/>}
          </button>)}
      </div>
      <p className="note">Use one offer per ride. Discounts apply to the trip total, including taxes and insurance. Earlier cancellation fees stay separate.</p>
      {active && <button className="secondary" onClick={()=>{plan.apply();setOpen(false)}}>Remove promo</button>}
    </Modal>}
  </>
}

// A configured zero overrides both the percentage and the legacy default.
function cancellationFee(category) {
  const flat = category?.cancelFlatCents
  if (flat !== undefined) return flat ? money(flat) : ''
  const percent = category?.cancelPercent ?? cancellationPercent
  return percent ? percent+'% of the fare after discounts' : ''
}

export function CancellationTerms({category,parcel}) {
  const fee = cancellationFee(category)
  return <p className="rs-disclaimer">{fee
    ? <>You can cancel until the ride starts. Searching is free. A fee of {fee} applies when your driver marks arrival or 2 minutes after acceptance, whichever comes first.
      {!parcel && <> The same fee applies if your driver reports a no-show after waiting {noShowMinutes(category)} minutes from arrival or the scheduled pickup, whichever is later.</>} We use your wallet first and add any unpaid amount to your next completed ride.</>
    : 'You can cancel for free until the ride starts.'}</p>
}

export function CancellationLimit({ride}) {
  const fee = cancellationFee(ride.category)
  const deadline = ride.status === 'accepted' ? ride.feeStartsAt : undefined
  const [now,setNow] = useState(Date.now)
  useEffect(()=>{
    if (!fee || !deadline || Date.now() >= deadline) return
    const timer = window.setInterval(()=>{
      setNow(Date.now())
      if (Date.now() >= deadline) clearInterval(timer)
    },1000)
    return ()=>clearInterval(timer)
  },[fee,deadline])
  if (!fee || !ride.feeStartsAt) return <p className="rs-cancel-limit">You can cancel for free until the ride starts.</p>
  const remaining = deadline ? Math.max(0,Math.ceil((deadline-now)/1000)) : 0
  return <p className="rs-cancel-limit">{remaining
    ? <>Free cancellation for {Math.floor(remaining/60)}:{String(remaining%60).padStart(2,'0')} or until your driver marks arrival, whichever comes first. After that, cancellation costs {fee}.</>
    : <>You can cancel until the ride starts. Cancellation costs {fee}.
      {ride.noShowAt!==undefined && <> Your driver can report a no-show from {dateStamp(ride.noShowAt)}. The same fee applies.</>} We use your wallet first and add any unpaid amount to your next completed ride.</>}</p>
}

export function CancelDialog({request,searching,close}) {
  const [quote,setQuote] = useState()
  const [error,setError] = useState('')
  const [attempt,setAttempt] = useState(0)
  const {busy,cancelQuote,cancel} = request
  const fee = cancellationFee(request.ride?.category)
  // Freeze the quote while the dialog is open. After the grace period the
  // rider must review the new amount before any paid cancellation.
  useEffect(()=>{
    let ignore = false
    let timer
    const start = performance.now()
    cancelQuote().then(result=>{
      if (ignore) return
      setQuote(result)
      if (fee && result.feeStartsAt && result.feeStartsAt > result.now) {
        timer = window.setTimeout(()=>{
          setQuote(undefined)
          setError('The free cancellation period has ended. Review the fee before you decide.')
        },Math.max(0,result.feeStartsAt-result.now-(performance.now()-start)))
      }
    }).catch(reason=>{if (!ignore) setError(reason.message || 'Unable to check cancellation fees.')})
    return ()=>{ignore=true;window.clearTimeout(timer)}
  },[attempt,fee])
  const amounts = quote?.cancellation
  const grace = !!quote?.feeStartsAt && quote.feeStartsAt > quote.now
  return <Modal title={searching ? 'Cancel search?' : 'Cancel this ride?'} close={()=>{if (!busy) close()}}>
    {quote && amounts ? <>
      <p>{amounts.chargeCents
        ? <>Cancellation costs {fee || money(amounts.chargeCents)}. We use your wallet first and add any unpaid amount to your next completed ride.</>
        : <>You can cancel for free. No fare will be charged.{fee && (grace || searching) &&
          <> A fee of {fee} applies once your driver marks arrival or 2 minutes after acceptance, whichever comes first.</>}</>}</p>
      <dl className="fare-lines cancel-amounts">
        <div><dt>Cancellation fee</dt><dd>{money(amounts.chargeCents)}</dd></div>
        {!!amounts.walletPaidCents && <div><dt>From your wallet</dt><dd>{money(amounts.walletPaidCents)}</dd></div>}
        {!!amounts.deferredCents && <div><dt>Added to next completed ride</dt><dd>{money(amounts.deferredCents)}</dd></div>}
        {!!amounts.releasedCents && <div className="receipt-discount"><dt>Wallet hold released</dt><dd>{money(amounts.releasedCents)}</dd></div>}
      </dl>
      {!!amounts.releasedCents && <p className="note">The unused reservation will be available in your wallet immediately.</p>}
      <button className="primary" disabled={busy} onClick={async()=>{
        const reason = await cancel(quote)
        if (reason) {setQuote(undefined);setError(reason)}
      }}>{busy ? 'Cancelling…' : amounts.chargeCents ? 'Cancel for '+money(amounts.chargeCents) : 'Yes, cancel'}</button>
    </> : error ? <>
      <p className="error" role="alert">{error}</p>
      <button className="primary" disabled={busy} onClick={()=>{setError('');setAttempt(n=>n+1)}}>Review cancellation</button>
    </> : <p role="status">Checking cancellation fee…</p>}
    <button className="secondary" disabled={busy} onClick={close}>{searching ? 'Keep searching' : 'Keep ride'}</button>
  </Modal>
}
