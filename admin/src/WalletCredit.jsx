import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Wallet } from 'lucide-react'
import { maxCashCents, parseCashCents } from '../../shared/totals.mjs'
import { AccessError, adminWallet, adminCreditWallet } from './client.js'
import { Dialog } from './Dialog.jsx'
import { money } from './model.js'

const expired='Your session ended. Sign in again.'

export function WalletCredit({account,access,logout,close,credited,children}) {
  const [balance,setBalance]=useState()
  const [refresh,setRefresh]=useState(0)
  const [amount,setAmount]=useState('')
  const [note,setNote]=useState('')
  const [review,setReview]=useState()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const sending=useRef(false)
  const cents=parseCashCents(amount)
  const valid=Number.isSafeInteger(cents) && cents>0 && cents<=maxCashCents

  useEffect(()=>{
    let cancelled=false
    adminWallet(access,account.id).then(data=>{
      if (!cancelled) setBalance(data)
    }).catch(e=>{
      if (cancelled) return
      if (e instanceof AccessError) logout(expired)
      else setError(e.message)
    })
    return ()=>{cancelled=true}
  },[account.id,access,refresh])

  function preview(event) {
    event.preventDefault()
    if (!balance || !valid || review) return
    setReview({accountId:account.id,amountCents:cents,expectedBalanceCents:balance.walletBalanceCents,
      id:crypto.randomUUID().replaceAll('-',''),note:note.trim()})
  }

  async function confirm() {
    if (!review || sending.current) return
    sending.current=true
    setBusy(true)
    setError('')
    try {
      credited(await adminCreditWallet(access,review))
    } catch(e) {
      if (e instanceof AccessError) logout(expired)
      else if (e.status>=400 && e.status<500) {
        // The server rejected this request. Reload the rider's balance and
        // require a new review before confirming a different transaction.
        setReview(undefined)
        setBalance(undefined)
        setError(e.message)
      } else {
        // Keep the full reviewed request, including its original ID, when
        // the connection drops before the result reaches this browser.
        setError('Couldn’t confirm the result. Retry this same top-up safely, or check Wallet top-ups before entering a new one.')
      }
    } finally {
      sending.current=false
      setBusy(false)
    }
  }
  const dismiss=()=>{if (!sending.current) close(!!error)}
  return <Dialog title={review?'Review top-up':'Top up wallet'} busy={busy} close={dismiss}>
    <div className="access-form">
      <div className="access-summary">{children}</div>
      {!balance && !error && <p role="status"><LoaderCircle size={16} className="spin"/> Checking wallet…</p>}
      {balance && <dl className="credit-balance">
        <div><dt>Available balance</dt><dd>{money(balance.walletBalanceCents)}</dd></div>
        <div><dt>Reserved for rides</dt><dd>{money(balance.walletReservedCents)}</dd></div>
        {review && <>
          <div><dt>Top-up</dt><dd>+{money(review.amountCents)}</dd></div>
          <div className="credit-total"><dt>New available balance</dt><dd>{money(balance.walletBalanceCents+review.amountCents)}</dd></div>
        </>}
      </dl>}
      {balance && !review && <form onSubmit={preview} autoComplete="off">
        <label>Amount (PKR)
          <input type="text" inputMode="decimal" required value={amount} placeholder="0.00" dir="ltr"
            aria-invalid={!!amount && !valid} aria-describedby="credit-hint" onChange={e=>setAmount(e.target.value)}/>
        </label>
        <small id="credit-hint" className={amount&&!valid?'credit-invalid':''}>Enter Rs 0.01 to {money(maxCashCents)} with up to two decimal places.</small>
        <label>Internal note (optional)
          <input type="text" maxLength={160} dir="auto" value={note} aria-describedby="credit-privacy"
            onChange={e=>setNote(e.target.value)}/>
        </label>
        <small id="credit-privacy">Only admins can see this note.</small>
        <div className="access-actions">
          <button className="secondary" type="button" onClick={dismiss}>Cancel</button>
          <button type="submit" className="primary" disabled={!valid}>Review top-up</button>
        </div>
      </form>}
      {review && <>
        {review.note && <p><b>Internal note</b><br/><bdi>{review.note}</bdi></p>}
        <p>Confirm to add <b>{money(review.amountCents)}</b> to this wallet immediately. The rider will see the credit in wallet activity.</p>
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {review ? <div className="access-actions">
        {error ? <button className="secondary" onClick={dismiss}>Close &amp; refresh</button>
          : <button className="secondary" onClick={()=>setReview(undefined)} disabled={busy}>Edit</button>}
        <button className="primary" onClick={confirm} disabled={busy}>
          <Wallet size={16} aria-hidden/>{busy?'Crediting…':error?'Retry top-up':'Confirm top-up'}
        </button>
      </div> : error && <div className="access-actions">
        <button className="secondary" onClick={dismiss}>Close</button>
        <button className="primary" onClick={()=>{setError('');setRefresh(n=>n+1)}}>Refresh balance</button>
      </div>}
    </div>
  </Dialog>
}
