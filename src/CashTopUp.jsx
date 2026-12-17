import {useEffect, useId, useState} from 'react'
import {Banknote, Check, ChevronDown} from 'lucide-react'
import {cashCollector,parseCashCents} from '../shared/totals.mjs'
import {dispatch, historyToken} from './dispatch.js'
import {money} from './Earnings.jsx'
import './cash-top-up.css'

const collectors={company:'Roam office',driver:'Ride driver'}

export const collectorLabel=deposit=>collectors[cashCollector(deposit)]
export function visibleCashTopUp(ride,driver) {
  const deposit=ride.cashTopUp
  if (!deposit || !driver) return deposit
  return deposit.status==='confirmed' && cashCollector(deposit)==='driver' ? deposit : undefined
}

// A paid personal receipt can have one deposit, separate from any change
// already credited during fare collection. Only the office reviews requests.
export function CashTopUp({ride,driver,access,onUpdate}) {
  const group=useId()
  const [open,setOpen]=useState(false)
  const [cash,setCash]=useState('')
  const [collector,setCollector]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [local,setLocal]=useState()
  const saved=visibleCashTopUp(ride,driver)
  const deposit=!driver && local && (!saved || saved.status==='pending') ? local : saved
  const amountCents=parseCashCents(cash)
  const validAmount=amountCents>0
  const ready=validAmount && !!collector
  // History refreshes the receipt and balance together. On the end screen
  // only the rider's history credential remains after payment.
  const pending=!driver && !onUpdate && deposit?.status==='pending'
  useEffect(()=>{
    if (!pending) return
    let stopped=false
    let loading=false
    const refresh=async()=>{
      if (document.hidden || loading) return
      loading=true
      try {
        const {ride:updated}=await dispatch({action:'cashTopUpStatus',id:ride.id,token:historyToken()})
        if (!stopped && updated.cashTopUp) setLocal(updated.cashTopUp)
      } catch { /* Retain the last known status until a successful read. */ }
      finally {loading=false}
    }
    let timer=setInterval(refresh,5000)
    const slow=setTimeout(()=>{clearInterval(timer);timer=setInterval(refresh,60000)},120000)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('online',refresh)
    return ()=>{
      stopped=true
      clearTimeout(slow)
      clearInterval(timer)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('online',refresh)
    }
  },[pending,ride.id])

  if (ride.guest || !ride.fare?.paidAt || !ride.driver || ride.status!=='completed') return null
  const own=!driver && (!access || access===historyToken())
  if (!own && !deposit) return null

  async function send() {
    if (busy || !own || !ready || deposit) return
    setBusy(true)
    setError('')
    try {
      const token=access ?? historyToken()
      const {ride:updated}=await dispatch({action:'requestCashTopUp',amountCents,collector,token,id:ride.id})
      setLocal(updated.cashTopUp)
      onUpdate?.(updated)
    } catch (e) {
      // Another tab may have submitted first, or a successful response may
      // have been lost. Recover the existing receipt before offering a retry.
      if (e.status===409 || e.status===0) {
        try {
          const result=await dispatch({action:'cashTopUpStatus',id:ride.id,token:access ?? historyToken()})
          setLocal(result.ride.cashTopUp)
          onUpdate?.(result.ride)
          return
        } catch { /* Show the original request error below. */ }
      }
      setError((e instanceof Error ? e.message : 'Could not submit the request.')+' Check My rides → History before retrying. Do not pay again.')
    } finally {setBusy(false)}
  }
  return <section className="cash-deposit" aria-label="Cash top-up">
    {deposit ? <>
      <div className="deposit-head"><Banknote size={18}/>Cash top-up <strong>{money(deposit.amountCents)}</strong></div>
      {!driver && collectorLabel(deposit) && <p>Cash given to <b>{collectorLabel(deposit)}</b></p>}
      {deposit.status==='pending' && <p role="status"><b>Waiting for admin approval.</b> Your balance will update once approved. Do not pay again.</p>}
      {deposit.status==='confirmed' && <p role="status"><Check size={16} aria-hidden/> {driver
        ? 'Credited to the rider’s wallet. This extra cash is included in your balance due to Roam.'
        : 'Added to your wallet.'}</p>}
      {deposit.status==='rejected' && <p role="status"><b>Rejected. No credit was added.</b> Contact Help with your receipt before paying again.</p>}
    </> : <>
      <button type="button" className="deposit-head" disabled={busy} aria-expanded={open} onClick={()=>setOpen(!open)}>
        <Banknote size={18}/>Request cash top-up<ChevronDown size={16}/>
      </button>
      {open && <>
        <p>Enter the extra cash you already handed over. Exclude the fare and any change already credited. You can request one cash top-up per ride.</p>
        <label>Top-up amount in PKR
          <input inputMode="decimal" value={cash} placeholder="0.00" autoComplete="off" disabled={busy} maxLength={9}
            aria-invalid={!!cash && !validAmount} onChange={e=>{setCash(e.target.value);setError('')}}/>
        </label>
        {cash && !validAmount && <p className="error">Enter Rs 0.01 to Rs 999,999.99 with up to two decimal places.</p>}
        <fieldset className="deposit-collector" disabled={busy}>
          <legend>Who received the cash?</legend>
          {Object.entries(collectors).map(([value,label])=>
            <label key={value}>
              <input type="radio" name={group} value={value} required checked={collector===value}
                onChange={()=>{setCollector(value);setError('')}}/>{label}
            </label>)}
        </fieldset>
        <p>Only an admin can approve this request. Keep your receipt and do not pay twice.</p>
        <button type="button" className="primary" disabled={!ready || busy} onClick={send}>
          {busy ? 'Sending…' : 'Request '+(validAmount ? money(amountCents) : 'top-up')}</button>
      </>}
    </>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>
}
