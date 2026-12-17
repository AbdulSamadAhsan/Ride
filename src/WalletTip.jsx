import { useState } from 'react'
import { Check, ChevronDown, Heart } from 'lucide-react'
import { parseCashCents } from '../shared/totals.mjs'
import { dispatch, historyToken } from './dispatch.js'
import { riderSession } from './rider-scope.mjs'
import { rideRules } from './rides.js'
import { money } from './Earnings.jsx'
import { currentLanguage, tr } from './language.mjs'
import { asciiDigits } from '../shared/phone.mjs'
import './wallet-tip.css'

// A tip is a separate wallet transfer. Never infer consent from the amount
// of cash collected or from a rider's rating.
export function WalletTip({ride,access,onUpdate}) {
  const [open,setOpen]=useState(false)
  const [balance,setBalance]=useState()
  const [input,setInput]=useState('')
  const [busy,setBusy]=useState(false)
  const [confirm,setConfirm]=useState(false)
  const [error,setError]=useState('')
  const {fare,driver}=ride
  if (!fare?.paidAt || ride.status!=='completed' || ride.guest) return null
  if (fare.tipCents) return <div className="tip-wallet tip-sent" role="status">
    <Check size={18} aria-hidden/>{tr('Wallet tip sent')} <strong>{money(fare.tipCents)}</strong>
  </div>
  const limit=rideRules.tipLimitCents
  if (!driver || !riderSession() || !limit || (access && access!==riderSession().id)) return null
  const urdu=currentLanguage()==='ur'
  const amount=parseCashCents(input)
  const valid=amount>0 && amount<=limit && amount<=balance
  async function toggle() {
    if (open) {setOpen(false);return}
    setOpen(true)
    setBusy(true)
    setConfirm(false)
    setError('')
    setInput('')
    setBalance(undefined)
    try {
      const result=await dispatch({action:'wallet',token:access ?? historyToken()})
      setBalance(result.walletBalanceCents)
    } catch (reason) {
      setError(reason.message)
    } finally {setBusy(false)}
  }
  async function send() {
    if (!valid || !confirm || busy) return
    setBusy(true)
    setError('')
    try {
      const {tipCents,tippedAt}=await dispatch({action:'tipDriver',token:access ?? historyToken(),id:ride.id,amountCents:amount})
      onUpdate({...ride,fare:{...fare,tipCents,tippedAt}})
    } catch (reason) {
      setError(reason.message+' Check your receipt before retrying.')
      setConfirm(false)
    } finally {setBusy(false)}
  }
  return <section className="tip-wallet">
    <button className="tip-toggle" type="button" onClick={toggle} disabled={busy} aria-expanded={open}>
      <Heart size={18} aria-hidden/>{tr('Tip your driver')}<ChevronDown size={18} aria-hidden/>
    </button>
    {open && <div className="tip-details">
      {busy && balance===undefined && <p role="status">{tr('Checking your wallet…')}</p>}
      {balance!==undefined && <>
        {urdu ? <p lang="ur" dir="rtl">والیٹ میں دستیاب رقم <bdi>{money(balance)}</bdi> ہے۔ <bdi>{driver.name}</bdi> کو کرائے کے علاوہ پوری ٹپ ملے گی۔</p>
          : <p>Available wallet balance <strong>{money(balance)}</strong>. {driver.name} receives the full tip, separately from the fare.</p>}
        {!balance ? <p>{tr('Top up your wallet to send a tip.')}</p> : confirm ? <>
          {urdu ? <p lang="ur" dir="rtl">اپنے والیٹ سے <bdi>{driver.name}</bdi> کو <bdi>{money(amount)}</bdi> بھیجیں؟ ہر سفر میں صرف ایک بار ٹپ دے سکتے ہیں۔ منتقلی کے بعد رقم واپس نہیں ہو سکتی۔</p>
            : <p>Send <strong>{money(amount)}</strong> from your wallet to <strong>{driver.name}</strong>? You can tip once per ride. This transfer is final.</p>}
          <button type="button" className="primary" disabled={busy} onClick={send}>{busy?tr('Sending…'):tr('Send tip')+' · '+money(amount)}</button>
          <button type="button" className="text-link" disabled={busy} onClick={()=>setConfirm(false)}>{tr('Cancel')}</button>
        </> : <>
          <label>{tr('Tip amount')} · PKR
            <input inputMode="decimal" maxLength={9} placeholder="0.00" value={input} autoComplete="off"
              onChange={e=>{setInput(asciiDigits(e.target.value).replace('٫','.'));setError('')}} aria-invalid={!!input && !valid}/>
          </label>
          <p className={input && !valid?'error':''}>{urdu ? <span lang="ur" dir="rtl">زیادہ سے زیادہ <bdi>{money(Math.min(balance,limit))}</bdi> درج کریں۔ اعشاریہ کے بعد دو ہندسے تک لکھیں۔</span>
            : <>Enter up to {money(Math.min(balance,limit))} with at most two decimal places.</>}</p>
          <button type="button" className="primary" disabled={busy || !valid} onClick={()=>setConfirm(true)}>{tr('Review tip')}</button>
        </>}
      </>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>}
  </section>
}
