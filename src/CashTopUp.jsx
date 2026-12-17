import {useEffect, useState} from 'react'
import {Banknote, Check, ChevronDown} from 'lucide-react'
import {parseCashCents} from '../shared/totals.mjs'
import {dispatch, historyToken} from './dispatch.js'
import {money} from './Earnings.jsx'
import './cash-top-up.css'

// A personal receipt has one additional cash deposit. Its immutable amount
// is separate from any change the driver already credited with the fare.
export function CashTopUp({ride,driver,access,onUpdate}) {
  const [open,setOpen]=useState(false)
  const [cash,setCash]=useState('')
  const [received,setReceived]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [local,setLocal]=useState()
  const deposit=ride.cashTopUp ?? local
  const amountCents=parseCashCents(cash)
  const ready=!!amountCents && amountCents>0
  // History refreshes itself. The end screen otherwise stops polling as
  // soon as the fare is settled and the trip credential is cleared.
  const pending=!onUpdate && deposit?.status==='pending'
  useEffect(()=>{
    if (!pending) return
    let stopped=false
    const refresh=async()=>{
      if (document.hidden) return
      try {
        const {ride:updated}=await dispatch({action:'cashTopUpStatus',id:ride.id,token:historyToken()})
        if (!stopped && updated.cashTopUp) setLocal(updated.cashTopUp)
      } catch { /* Retain the last known status until a successful read. */ }
    }
    let timer=setInterval(refresh,5000)
    const slow=setTimeout(()=>{clearInterval(timer);timer=setInterval(refresh,60000)},120000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{stopped=true;clearTimeout(slow);clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[pending,ride.id])

  if (ride.guest || !ride.fare?.paidAt || !ride.driver || ride.status!=='completed') return null
  if (driver && !deposit) return null
  const own=!driver && (!access || access===historyToken())
  if (!own && !driver && !deposit) return null
  async function send(decision) {
    if (busy || (driver ? !decision || (decision==='confirmed' && !received) : !own || !ready)) return
    setBusy(true)
    setError('')
    try {
      const {ride:updated}=driver && decision
        ? await dispatch({action:'reviewCashTopUp',...driver,decision,id:ride.id})
        : await dispatch({action:'requestCashTopUp',amountCents:amountCents,token:access ?? historyToken(),id:ride.id})
      setLocal(updated.cashTopUp)
      onUpdate?.(updated)
    } catch (e) {
      setError((e instanceof Error ? e.message : 'Could not confirm the update.')+' Check Ride history before handing over any more cash.')
    } finally {setBusy(false)}
  }
  return <section className="cash-deposit" aria-label="Cash top-up">
    {deposit ? <>
      <div className="deposit-head"><Banknote size={18}/>Cash top-up <strong>{money(deposit.amountCents)}</strong></div>
      {deposit.status==='pending' && (driver ? <>
        <p>Collect this amount separately from the fare and any change already credited. It will be added to your balance due to Roam.</p>
        <label className="deposit-check"><input type="checkbox" checked={received} disabled={busy}
          onChange={e=>setReceived(e.target.checked)}/>I received {money(deposit.amountCents)} in extra cash for this top-up.</label>
        <button type="button" className="primary" disabled={!received || busy} onClick={()=>send('confirmed')}>Confirm cash top-up</button>
        <button type="button" className="deposit-reject" disabled={received || busy} onClick={()=>send('rejected')}>Decline · Cash not received</button>
      </> : <p role="status">Waiting for driver confirmation. Give the extra cash directly to your driver only once. They can confirm on this receipt in Ride history.</p>)}
      {deposit.status==='confirmed' && <p role="status"><Check size={16}/> {driver ? 'Credited to the rider’s wallet.' : 'Added to your wallet.'}</p>}
      {deposit.status==='rejected' && <p role="status">Declined. No credit was added. Contact Help if cash changed hands.</p>}
    </> : <>
      <button type="button" className="deposit-head" disabled={busy} aria-expanded={open} onClick={()=>setOpen(!open)}>
        <Banknote size={18}/>Request cash top-up<ChevronDown size={16}/>
      </button>
      {open && <>
        <p>Use this once, while you’re with your driver. Enter only new cash for your wallet. Exclude the fare and any change already credited.</p>
        <label>Top-up amount in PKR
          <input inputMode="decimal" value={cash} placeholder="0.00" autoComplete="off" disabled={busy} maxLength={9}
            onChange={e=>{setCash(e.target.value);setError('')}}/>
        </label>
        {cash && !ready && <p className="error">Enter Rs 0.01 to Rs 999,999.99 with up to two decimal places.</p>}
        <button type="button" className="primary" disabled={!ready || busy} onClick={()=>send()}>
          {busy ? 'Sending…' : 'Request '+(ready ? money(amountCents) : 'top-up')}</button>
        <p>Credit appears after your driver confirms receipt of cash.</p>
      </>}
    </>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>
}
