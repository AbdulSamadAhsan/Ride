import { useId } from 'react'
import { Check, Heart } from 'lucide-react'
import { asciiDigits } from '../shared/phone.mjs'
import { money } from './Earnings.jsx'
import { currentLanguage, tr } from './language.mjs'
import './wallet-tip.css'

function TipSplit({amount,share,percent}) {
  const part=(rate,cents)=><bdi dir="ltr">{rate}%{!!amount && <> · {money(cents)}</>}</bdi>
  return <dl className="tip-split">
    <div><dt>{tr('Driver’s share')}</dt><dd>{part(percent,share)}</dd></div>
    <div><dt>{tr('Roam’s share')}</dt><dd>{part(100-percent,amount-share)}</dd></div>
  </dl>
}

// The controls only edit the current quote. Confirm ride submits the fare
// and tip together, so no separate transfer can be triggered from here.
export function BookingTip({plan,disabled}) {
  const id=useId()
  const {tip,editTip,forGuest}=plan
  if (!tip || !plan.ready) return null
  const {input,amount,limit,percent,share,error}=tip
  const options=[0,50,100,200].filter(rs=>rs*100<=limit)
  return <section className="tip-wallet booking-tip" aria-labelledby={id}
    lang={currentLanguage()} dir={currentLanguage()==='ur'?'rtl':'ltr'}>
    <strong id={id}><Heart size={18} aria-hidden/>{tr('Add a tip (optional)')}</strong>
    <p>{tr('Choose before booking. You won’t pay a tip if the ride is cancelled.')}</p>
    <div className="tip-options" role="group" aria-label={tr('Quick tip amounts')}>
      {options.map(rs=><button key={rs} type="button" disabled={disabled}
        aria-pressed={!error && amount===rs*100} onClick={()=>editTip(rs?String(rs):'')}>
        {rs?<bdi dir="ltr">Rs {rs}</bdi>:tr('No tip')}
      </button>)}
    </div>
    <label className="tip-entry">
      {tr('Custom tip')}
      <span dir="ltr">Rs
        <input inputMode="decimal" placeholder="0.00" value={input} autoComplete="off" disabled={disabled}
          aria-label={tr('Tip amount')} aria-invalid={!!error} aria-describedby={id+'-help'}
          onChange={event=>editTip(asciiDigits(event.target.value).replace('٫','.'))}/>
      </span>
    </label>
    <p id={id+'-help'} className={error?'tip-error':''} aria-live="polite">
      {error && <>{tr(error)} </>}{tr('Maximum tip')} <bdi>{money(limit)}</bdi>
    </p>
    {percent===100 ? <p>{tr('Your driver gets the full tip.')}</p>
      : <TipSplit amount={amount} share={share} percent={percent}/>}
    {forGuest && !plan.split.enabled && !!amount && <p>{tr('The passenger pays any amount your wallet doesn’t cover, including the tip.')}</p>}
  </section>
}

// Earlier rides had a separate wallet transfer. Show those as recorded,
// without adding them to the fare or offering a second payment.
export function WalletTip({ride}) {
  const {fare}=ride
  if (ride.status!=='completed' || !fare?.paidAt) return null
  const amount=fare.bookingTipCents ?? fare.tipCents
  if (!amount) return null
  return <div className="tip-wallet tip-sent" lang={currentLanguage()} dir={currentLanguage()==='ur'?'rtl':'ltr'}>
    <Check size={18} aria-hidden/>{tr(fare.bookingTipCents?'Tip included':'Wallet tip sent')}
    <strong><bdi>{money(amount)}</bdi></strong>
    {fare.driverTipPercent && <TipSplit amount={amount} share={fare.driverTipCents} percent={fare.driverTipPercent}/>}
  </div>
}
