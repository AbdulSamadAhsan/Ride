import { useState } from 'react'
import { TicketPercent } from 'lucide-react'
import { dispatch, newToken } from './dispatch.js'
import { money } from './Earnings.jsx'
import { dateStamp } from './time.js'
import './rider-pass.css'

export function RiderPass({pass,token,balance,refresh}) {
  const [quote,setQuote]=useState()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const {amountCents,percent}=pass
  const changed=quote && (amountCents!==quote.amountCents || percent!==quote.percent || balance!==quote.expectedBalanceCents)
  async function pay() {
    if (!quote || changed || busy || pass.active) return
    setBusy(true)
    setError('')
    try {
      const result=await dispatch({action:'buyRiderPass',token,...quote,confirmed:true})
      if (!result.riderPass?.active) throw Error('Check wallet activity for your pass payment.')
      setQuote(undefined)
      window.dispatchEvent(new Event('roam-pass-changed'))
    } catch (e) {setError(e.message)}
    finally {setBusy(false);refresh()}
  }
  return <section className="monthly-pass" aria-label="Monthly rider pass">
    <strong><TicketPercent size={18} aria-hidden/>Monthly rider pass{pass.active?' · Active':''}</strong>
    <p>Use <b>PASS</b> at checkout for {percent}% off each ride. One offer per ride.</p>
    {pass.active ? <p role="status">Valid until {dateStamp(pass.expiresAt)}. No automatic renewal.</p> : <>
      <p><b>{money(amountCents)}</b> for 30 days. Pay once from your wallet. No automatic renewal.</p>
      {balance<amountCents ? <p>Top up {money(amountCents-balance)} more to buy this pass.</p>
        : quote && !changed ? <>
          <p>Pay {money(amountCents)} now? Your available balance will be {money(balance-amountCents)}.</p>
          <div>
            <button type="button" disabled={busy} onClick={pay}>{busy?'Paying…':'Confirm wallet payment'}</button>
            <button type="button" disabled={busy} onClick={()=>{setQuote();setError('')}}>Cancel</button>
          </div>
        </> : <>
          {changed && <p role="status">Your balance or pass terms changed. Review the updated details.</p>}
          <button type="button" disabled={busy} onClick={()=>{
            setQuote({amountCents,percent,expectedBalanceCents:balance,requestId:newToken().slice(0,32)})
            setError('')
          }}>Buy monthly pass</button>
        </>}
      {error && <p role="alert">{error}</p>}
    </>}
  </section>
}
