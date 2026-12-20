import {currentLanguage,tr} from './language.mjs'
import { useEffect, useId, useState } from 'react'
import { ArrowLeft, ArrowRightLeft, Banknote, Check, ChevronDown, ChevronRight, Wallet } from 'lucide-react'
import { dispatch, historyToken } from './dispatch.js'
import { money } from './Earnings.jsx'
import { bookingWalletPaid, cashPortion, driverTipAmount, maxCashCents, parseCashCents, splitAmounts, walletReservation } from '../shared/totals.mjs'
import { SplitChoice } from './SplitPayments.jsx'
import { customerFare, withBookingTip } from '../shared/customer.mjs'
import { catalogRevision, rideRules } from './rides.js'
import { BookingTip } from './WalletTip.jsx'
import './wallet.css'

// An undefined input means the driver is recording the exact amount due.
// An open but empty or invalid field must never silently record an exact fare.
export function cashEntry(input, fare) {
  if (input === undefined) return {valid:true}
  const amount = parseCashCents(input)
  if (amount === undefined) return {valid:false, error:input.trim()
    ? 'Enter up to '+money(maxCashCents)+' with at most two decimal places.' : ''}
  if (amount <= fare) return {valid:false, error:amount < fare
    ? 'The cash received must cover the '+money(fare)+' fare.'
    : 'No change is due. Close this option to collect the exact fare.'}
  return {valid:true, amount, credit:amount-fare}
}

export function CashChange({input,entry,setInput,disabled,forGuest}) {
  const open = input !== undefined
  const id = useId()
  return <div className="cash-change">
    <button className="wallet-toggle" type="button" aria-expanded={open} disabled={disabled}
      onClick={()=>setInput(open ? undefined : '')}>
      {forGuest ? <><ArrowRightLeft size={19}/>Return change to passenger</> :
        <><Wallet size={19}/>Add change to wallet</>}<ChevronDown size={17}/>
    </button>
    {open && <div className="wallet-input">
      {forGuest && <p className="change-instructions">Send any extra cash back to the passenger using your own Easypaisa, JazzCash or banking app. Roam only records the transfer.</p>}
      <label htmlFor={id}>Cash received</label>
      <div><span>Rs</span><input id={id} inputMode="decimal" autoComplete="off" placeholder="0.00"
        value={input} onChange={event=>setInput(event.target.value)} disabled={disabled}
        aria-invalid={!!entry.error} aria-describedby={id+'-help'}/><span>PKR</span></div>
      <div id={id+'-help'} aria-live="polite">
        {entry.credit ? <div className="wallet-change">{forGuest ? 'Change to return' : 'Rider wallet'}
          <strong>{!forGuest && '+'}{money(entry.credit)}</strong></div>
          : <span className={entry.error ? 'cash-warning' : ''}>{entry.error || 'Enter the full amount the passenger handed you.'}</span>}
      </div>
    </div>}
  </div>
}

export function WalletCredit({fare,driver}) {
  if (!fare.paidAt || fare.method !== 'cash' || !fare.walletCreditCents || !fare.cashReceivedCents) return null
  return <div className="wallet-credit">
    <div>Cash received <strong>{money(fare.cashReceivedCents)}</strong></div>
    <div><span><Wallet size={16}/>{driver ? 'Rider wallet' : 'Your wallet'}</span><strong>+{money(fare.walletCreditCents)}</strong></div>
  </div>
}

export function RiderWallet({balance,held,active,toggle}) {
  return <section className="rider-wallet" aria-label={tr('Rider wallet')}>
    <div className="wallet-balance">
      <span><Wallet size={20}/>{tr(held ? 'Available balance' : 'Wallet balance')}</span><strong>{money(balance)}</strong>
    </div>
    {held > 0 && <small>{money(held)} reserved for active rides</small>}
    <button type="button" onClick={toggle}>
      {active ? <><ArrowLeft size={15}/>{tr('All rides')}</> : <>{tr('View wallet activity')}<ChevronRight size={16}/></>}
    </button>
  </section>
}

function tipQuote(input='',{tipLimitCents:limit,driverTipPercent:percent=100}) {
  if (!limit) return
  const amount=input.trim() ? parseCashCents(input) : 0
  if (amount===undefined || amount>limit) {
    return {input,limit,percent,error:'Enter an amount within the limit with up to two decimal places.'}
  }
  const share=driverTipAmount(amount,percent)
  if (amount && !share) return {input,limit,percent,error:'Increase the tip so the driver receives at least one paisa.'}
  return {input,amount,limit,percent,share}
}

export function useWalletPlan(estimate,version,forGuest,vehicle,splitCount=0,forcedOffer,initialSplitCount=0) {
  const [attempt,retry] = useState(0)
  const [state,setState] = useState()
  // Keep choices when stops move. Never carry a discount or reward quote
  // into a different ride category or a newer set of terms.
  const key = [!!estimate,version,attempt,vehicle,catalogRevision].join('/')
  useEffect(()=>{
    const refresh=()=>retry(n=>n+1)
    window.addEventListener('roam-pass-changed',refresh)
    return ()=>window.removeEventListener('roam-pass-changed',refresh)
  },[])
  useEffect(()=>{
    if (!estimate) {
      setState(undefined)
      return
    }
    let stopped = false
    async function load() {
      try {
        const {riderPass,rewards,walletBalanceCents,pendingFeeCents,pendingPenaltyCents,welcomeEligible,favourites} =
          await dispatch({action:'wallet',token:historyToken(),checkout:true,vehicle})
        if (!stopped) setState({key,riderPass,rewards,balance:walletBalanceCents,pendingFeeCents,pendingPenaltyCents,welcomeEligible,favourites,
          splitCount:initialSplitCount===splitCount ? splitCount : 0})
      } catch {
        if (!stopped) setState({key,failed:true})
      }
    }
    load()
    return ()=>{stopped=true}
  },[key])
  const current = state?.key === key ? state : undefined
  const balance = current?.balance ?? 0
  const priorFees = current?.pendingFeeCents ?? 0
  // Compute discounts and taxes on the ride first. Only then include a tip
  // in the total used for wallet reservations and the cash remainder.
  const tip = tipQuote(current?.tipInput,rideRules)
  const offer=forcedOffer??current?.offer
  const base = estimate && customerFare(estimate,offer,priorFees,current?.pendingPenaltyCents)
  const fare = base && tip?.amount ? withBookingTip(base,tip.amount,tip.percent) : base
  const total = fare?.totalCents
  const count=splitCount>1 && !forcedOffer ? splitCount : 0
  const amounts=count && fare ? splitAmounts(fare,count) : []
  const splitFare=!!(amounts.at(-1)>0 && current?.splitCount===count)
  const limit=splitFare ? amounts[0] : total
  const canChoose = limit !== undefined && balance > 0 && (forGuest || balance >= limit)
  // A choice to pay just one share never authorizes a newly selected
  // full-fare service or a booking for a different group size.
  const useWallet = canChoose && !!current?.chosen && current.walletSeats===(splitFare?count:1)
  const expectedWalletCents = limit === undefined ? 0 : walletReservation(balance,limit,{forGuest,useWallet})
  return {
    fare, forGuest, vehicle, canChoose, favourites:current?.favourites, offer, welcomeEligible:!!current?.welcomeEligible,
    split:{count,enabled:splitFare,limit,toggle:enabled=>setState(old=>old?.key===key
      ? {...old,splitCount:enabled?count:0,chosen:false} : old)},
    apply:(offer)=>setState(old=>old?.key === key ? {...old,offer} : old),
    ready:total === undefined || current?.balance !== undefined,
    failed:current?.failed, balance,
    rewards:current?.rewards,
    passOffer:current?.riderPass?.offer,
    referral:current?.referral ?? '',
    refer:(referral)=>setState(old=>old?.key===key ? {...old,referral} : old),
    tip,
    editTip:(tipInput)=>setState(old=>old?.key===key ? {...old,tipInput} : old),
    resetPassenger:()=>setState(old=>old?.key===key ? {...old,tipInput:'',chosen:false,splitCount:0} : old),
    choice:{...(!forGuest && current?.rewards?.eligible && current.referral?.trim() && {referralCode:current.referral.trim()}),
      ...(tip?.amount && {tipCents:tip.amount,expectedDriverTipPercent:tip.percent}),
      ...(splitFare && {splitFare:true}),
      useWallet,expectedWalletCents,promoCode:forcedOffer ? undefined : current?.offer?.code,expectedPriorFeeCents:priorFees,expectedTotalCents:total},
    select:(chosen)=>setState(old=>old?.key === key ? {...old,chosen,walletSeats:splitFare?count:1} : old),
    retry:()=>retry(n=>n+1),
  }
}

export function PaymentPlan(props) {
  const {plan,disabled}=props
  const {rewards,forGuest}=plan
  const referral=rewards?.eligible && !forGuest
  return <>
    {(!!rewards?.loyaltyCents || referral) && <section className="ride-rewards" aria-label="Rider rewards">
      {!!rewards.loyaltyCents && <p>Earn <strong>{money(rewards.loyaltyCents)}</strong> in your wallet after payment.</p>}
      {referral && <label>{tr('Referral code (optional)')}
        <input value={plan.referral} onChange={e=>plan.refer(e.target.value.toUpperCase())} maxLength={14}
          placeholder={tr('A friend’s code')} autoComplete="off" spellCheck="false" disabled={disabled} dir="ltr"/>
        <span>After your first personal ride is paid, your friend gets {money(rewards.referralCents)}. Your fare stays the same.</span>
      </label>}
    </section>}
    <BookingTip plan={plan} disabled={disabled}/>
    <SplitChoice plan={plan} disabled={disabled}/>
    <PaymentDetails {...props}/>
  </>
}

export function ParcelPayment({due,cashOnly,className}) {
  if (currentLanguage()==='ur') return <p className={className} lang="ur" dir="rtl">
    پارسل وصول کرنے والا ڈیلیوری پر <bdi>{money(due)}</bdi> {cashOnly?'نقد':'نقد یا ٹرانسفر کے ذریعے'} ادا کرے گا۔ ڈرائیور بقایا رقم اسی کو واپس کرے گا۔
  </p>
  return <p className={className}>Arrange for the recipient to pay {money(due)} in cash{!cashOnly && ' or by transfer'} on delivery. The driver returns any change directly to the recipient.</p>
}

function PaymentDetails({plan,total,disabled,waitingEnabled,returnWaiting,hourly,parcel,metered}) {
  const {balance,forGuest,choice:{useWallet,expectedWalletCents}} = plan
  const due = total-expectedWalletCents
  if (plan.failed) return <div className="error" role="alert">{tr('Couldn’t check your wallet.')} <button className="text-link" onClick={plan.retry}>{tr('Retry')}</button></div>
  if (!plan.ready) return <div className="rs-pay" role="status"><Wallet size={20}/>{tr('Checking your wallet…')}</div>
  if (plan.split.enabled) return <section className="wallet-plan" aria-label="Booker payment">
    <div className="wallet-balance"><span><Wallet size={18}/>Wallet balance</span><strong>{money(balance)}</strong></div>
    {plan.canChoose && <div className="wallet-options" role="group" aria-label="Your share">
      {[false,true].map(wallet=><button type="button" key={String(wallet)} disabled={disabled}
        onClick={()=>plan.select(wallet)} aria-pressed={wallet===useWallet}>
        {wallet===useWallet && <Check size={16} aria-hidden/>}{wallet?'Use my wallet':'Cash'}
      </button>)}
    </div>}
    <div className="wallet-line">Your wallet hold <strong>{money(expectedWalletCents)}</strong></div>
    <div className="wallet-line cash-due">Your share in cash <strong>{money(plan.split.limit-expectedWalletCents)}</strong></div>
    <p>Only your share can be reserved from your wallet. Other passengers pay separately.</p>
  </section>
  if (!balance && parcel) return <div className="rs-pay">
    <Banknote size={22}/><div>
      <strong>{currentLanguage()==='ur' ? 'ڈیلیوری پر ادائیگی' : 'Payment on delivery'}</strong>
      <ParcelPayment due={due}/>
    </div>
  </div>
  if (!balance) return <div className="rs-pay">
    <Banknote size={22}/><div><strong>{tr(forGuest ? 'Passenger pays the driver' : 'Pay the driver directly')}</strong>
      {currentLanguage()==='ur' ? <p lang="ur" dir="rtl">{forGuest?'مسافر':'آپ'} سفر کے اختتام پر {hourly||metered?'حتمی کرایہ':<bdi>{money(total)}</bdi>} نقد یا ٹرانسفر کے ذریعے ادا کریں گے۔</p>
        : <p>{forGuest ? <>Your wallet is empty. Your passenger pays {metered?'the final fare':money(total)} in cash or by transfer at drop-off.</>
          : 'Pay by cash or transfer after the ride. You can ask your driver to credit cash change to your wallet.'}</p>}
    </div>
  </div>
  return <section className="wallet-plan" aria-label="Ride payment">
    <div className="wallet-balance"><span><Wallet size={19}/>{tr(forGuest ? 'Your wallet' : 'Wallet balance')}</span><strong>{money(balance)}</strong></div>
    {plan.canChoose && <div className="wallet-options" role="group" aria-label={tr('Payment method')}>
      {[false,true].map(wallet=><button type="button" key={String(wallet)} disabled={disabled}
        onClick={()=>plan.select(wallet)} aria-pressed={wallet===useWallet}>
        {wallet===useWallet && <Check size={16} aria-hidden/>}
        {tr(forGuest ? (wallet ? 'Use my wallet' : 'Passenger pays') : (wallet ? 'Pay by wallet' : 'Pay driver'))}
      </button>)}
    </div>}
    <div aria-live="polite">
      {metered ? <>
        <div className="wallet-line">{tr('Wallet reserved')} <strong>{money(expectedWalletCents)}</strong></div>
        <div className="wallet-line cash-due">{tr('Minimum cash due')} <strong>{money(due)}</strong></div>
        {expectedWalletCents > 0 && <p>{tr('Only the amount shown is reserved from your wallet.')}</p>}
        <p>{tr(forGuest ? 'Your passenger pays any remaining fare in cash at drop-off.' : 'Pay any remaining fare in cash at drop-off.')}</p>
      </> : forGuest ? <>
        <div className="wallet-line">{tr('From your wallet')} <strong>{money(expectedWalletCents)}</strong></div>
        <div className="wallet-line cash-due">{tr('Passenger pays')} <strong>{money(due)}</strong></div>
        <p>{!useWallet ? 'Your passenger pays the driver in cash or by transfer. We won’t use your wallet for this fare.'
          : due ? 'We’ll reserve your wallet balance now. Your passenger pays the rest in cash at drop-off.'
          : waitingEnabled || returnWaiting ? 'We’ll reserve the booked fare now and charge your wallet when the ride ends.'
          : 'We’ll reserve the fare now and charge your wallet when the ride ends. Your passenger pays nothing.'}</p>
      </> : expectedWalletCents > 0 ? <>
        <div className="wallet-line">{tr('From wallet')} <strong>{money(expectedWalletCents)}</strong></div>
        <div className="wallet-line cash-due">{hourly?'Estimated cash':tr('Cash due to driver')} <strong>{money(due)}</strong></div>
        {parcel && due>0 ? <ParcelPayment due={due} cashOnly/> :
          <p>{useWallet ? 'We’ll reserve the fare and pay it from your wallet when the ride ends.'
            : 'We’ll use your wallet balance first. Pay the rest in cash at the end of the ride.'}</p>}
      </> : parcel ? <ParcelPayment due={due}/>
        : <p>Pay {hourly?'the final fare':money(total)} in cash or by transfer after the ride. Your wallet balance stays available.</p>}
      {hourly && expectedWalletCents>0 && <p>We’ll release any unused wallet credit when the rental ends. Overtime won’t increase the hold. Pay any extra balance to the driver.</p>}
      {returnWaiting && expectedWalletCents>0 ? <p>When your ride ends, we’ll release any unused wallet credit. Pay waiting charges separately in cash.</p>
        : waitingEnabled && expectedWalletCents>0 && <p>Any pickup waiting charge is payable in cash at drop-off, separately from this wallet hold.</p>}
    </div>
  </section>
}

export function WalletHold({ride,driver=false}) {
  if (!driver && ride.splitFare && ride.quoteCents) {
    const amounts=splitAmounts({totalCents:ride.quoteCents,priorFeeCents:ride.quotePriorFeeCents,
      bookingTipCents:ride.quoteTipCents},ride.plan.riders)
    return <section className="sp-box">
      <div className="sp-line"><b>Split fare · {amounts.length} passengers</b></div>
      <div className="sp-line">Your share so far<strong>{money(amounts[0])}</strong></div>
      {!!ride.walletReservedCents && <div className="sp-line">Wallet reserved<strong>{money(ride.walletReservedCents)}</strong></div>}
      <p>Passenger wallet codes appear on your receipt at drop-off. You cover any unpaid shares.</p>
    </section>
  }
  if (!ride.walletReservedCents || !ride.quoteCents) return null
  const due = ride.quoteCents - ride.walletReservedCents
  return <div className="wallet-hold">
    <div className="wallet-line"><span><Wallet size={16}/>Wallet reserved</span><strong>{money(ride.walletReservedCents)}</strong></div>
    <div className="wallet-line cash-due">{ride.splitFare?'All shares remaining':ride.plan?.pickupOnly && !ride.meter?.stoppedAt ? tr(ride.status==='riding'?'Cash so far':'Minimum cash due') : (ride.service?.reservedWaitMinutes!=null || ride.service?.type==='rental')?'Estimated cash':driver ? 'Cash to collect' : 'Cash due at drop-off'}<strong>{money(due)}</strong></div>
  </div>
}

export function WalletPayment({fare}) {
  if (!fare.walletPaidCents) return null
  const cash = cashPortion(fare)
  return <div className="wallet-payment">
    {!fare.paidAt && <div className="wallet-line">Total fare <strong>{money(fare.totalCents)}</strong></div>}
    {fare.passengerWalletCents ? <>
      <div className="wallet-line"><span><Wallet size={16}/>Booker wallet</span><strong>{money(bookingWalletPaid(fare))}</strong></div>
      <div className="wallet-line">Passenger wallets<strong>{money(fare.passengerWalletCents)}</strong></div>
    </> : <div className="wallet-line"><span><Wallet size={16}/>Paid by wallet</span><strong>{money(fare.walletPaidCents)}</strong></div>}
    {fare.paidAt && (cash > 0
      ? <div className="wallet-line cash-due">Cash toward fare <strong>{money(cash)}</strong></div>
      : <div className="wallet-line cash-due">No cash due <Check size={17}/></div>)}
  </div>
}
