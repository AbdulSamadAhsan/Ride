import {isRoundTrip} from '../shared/round-trip.mjs'
import {tr} from './language.mjs'
import { useEffect, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { ArrowRight, ArrowRightLeft, Banknote, Bookmark, Check, ChevronRight, CircleCheck, Clock3, History, LoaderCircle, Printer, ReceiptText, RotateCcw, Star } from 'lucide-react'
import { Car, Modal } from './Shared.jsx'
import { dispatch, displayRating, historyToken } from './dispatch.js'
import { countLabel, vehicleFor } from './rides.js'
import { DriverEarnings, EarningsSummary, money } from './Earnings.jsx'
import { MyRating, PersonScore, RideRating, useReceiptScores } from './Rating.jsx'
import { mergeReceipt } from './receipt-updates.mjs'
import { bookingWalletPaid,cashPortion,remainingCash } from '../shared/totals.mjs'
import { PayShare,PrintedShares,SplitReceipt } from './SplitPayments.jsx'
import { ServiceDetails } from './BookingServices.jsx'
import { HistoryAccess } from './HistoryAccess.jsx'
import { riderSession } from './rider-scope.mjs'
import { dateStamp as stamp } from './time.js'
import { RiderCases } from './TripCases.jsx'
import { DriverSafety, PassengerReport } from './DriverSafety.jsx'
import { WalletTip } from './WalletTip.jsx'
import { RideTools } from './RideTools.jsx'
import { cashEntry, CashChange, ParcelPayment, RiderWallet, WalletCredit, WalletPayment } from './Wallet.jsx'
import { CashTopUp, collectorLabel, visibleCashTopUp } from './CashTopUp.jsx'
import { ReferralPanel } from './ReferralPanel.jsx'
import { RiderPass } from './RiderPass.jsx'
import { RiderGroups } from './RiderGroups.jsx'
import { WalletTopUp } from './WalletTopUp.jsx'
import { changeLabel, PassengerChangeReceipt, PassengerTransfer } from './PassengerChange.jsx'

const methodLabel = {cash:'Cash',transfer:'Direct transfer',wallet:'Wallet payment'}
const reference = (ride) => ride.id.slice(0,8).toUpperCase()

function PaymentStatus({fare}) {
  return fare.paidAt
    ? <span className="payment-tag paid"><CircleCheck size={14}/>{tr('Paid')}</span>
    : <span className="payment-tag"><Clock3 size={14}/>{tr('Due')}</span>
}

function Total({fare,driver=false,split}) {
  const partial = !!(fare.walletPaidCents || fare.splitCashCents) && !fare.paidAt
  const label = partial ? (split?'All shares remaining':driver ? 'Cash to collect' : 'Cash due to driver') : (fare.bookingTipCents ? 'Total including tip' : driver ? 'Rider total' : 'Total fare')
  return <div className={'fare-total' + (fare.paidAt ? ' settled' : '')} aria-live="polite">
    <div><span>{tr(label)} · PKR</span><strong>{money(partial ? remainingCash(fare) : fare.totalCents)}</strong></div>
    <PaymentStatus fare={fare}/>
  </div>
}

function TimeSummary({fare,driver=false}) {
  if(fare.metered)return <section className="return-summary" aria-label="Metered fare">
    <strong>{tr('Metered ride')}</strong>
    <div><span>{tr(fare.meterSource==='odometer' ? 'Odometer distance' : 'GPS distance')}</span><b>{fare.km} km</b></div>
    <div><span>{tr('Trip time billed')}</span><b>{fare.minutes} min</b></div>
    {fare.meterSource==='odometer' && Number.isInteger(fare.odometerStart) && Number.isInteger(fare.odometerEnd) && <>
      <div><span>{tr('Start reading')}</span><b dir="ltr">{(fare.odometerStart/10).toFixed(1)} km</b></div>
      <div><span>{tr('End reading')}</span><b dir="ltr">{(fare.odometerEnd/10).toFixed(1)} km</b></div>
    </>}
    {fare.meterGap && <p>{tr('GPS coverage was incomplete.')}</p>}
  </section>
  if(fare.rentalAdjustment) {
    const {reservedMinutes,savingsCents,walletReleasedCents,extraMinutes,extraCents}=fare.rentalAdjustment
    if(extraMinutes>0)return <section className="return-summary rental-overtime" aria-label="Hourly rental overtime">
      <strong>Overtime · {extraMinutes} min</strong>
      <div><span>Reserved time</span><b>{reservedMinutes} min</b></div>
      <div><span>Rental time billed</span><b>{fare.minutes} min</b></div>
      <div><span>Increase included in fare</span><b>+{money(extraCents)}</b></div>
    </section>
    return <section className="return-summary" aria-label="Hourly rental fare adjustment">
      <strong>{savingsCents>0 ? (driver?'Rider saved ':'You saved ')+money(savingsCents) : 'Hourly rental'}</strong>
      <div><span>Rental time billed</span><b>{fare.minutes} of {reservedMinutes} min</b></div>
      {!driver && walletReleasedCents>0 && <p>Wallet hold released · <b>{money(walletReleasedCents)}</b></p>}
    </section>
  }
  const adjustment=fare.roundTripAdjustment
  if(!adjustment)return null
  const {estimatedMinutes,reservedWaitMinutes,travelSavingsCents,waitSavingsCents,walletReleasedCents}=adjustment
  const saved=travelSavingsCents+waitSavingsCents
  return <section className="return-summary" aria-label="Round-trip fare adjustment">
    <strong>{saved>0 ? (driver?'Rider saved ':'You saved ')+money(saved) : 'Round-trip time billed'}</strong>
    <div><span>Driving · {fare.minutes} of {estimatedMinutes} min</span>
      {travelSavingsCents>0 && <b>{money(travelSavingsCents)} less</b>}</div>
    <div><span>Waiting · {fare.returnWaitMinutes} of {reservedWaitMinutes} min</span>
      {waitSavingsCents>0 && <b>{money(waitSavingsCents)} less</b>}</div>
    {!driver && walletReleasedCents>0 && <p>Wallet hold released · <b>{money(walletReleasedCents)}</b></p>}
  </section>
}

function FareBasis({fare}) {
  if(fare.metered)return <p className="payment-note">Based on distance travelled and elapsed trip time. The minimum fare applies.</p>
  if(fare.rentalAdjustment)return <p className="payment-note">Rental time runs from trip start to end OTP confirmation, rounded up once to a whole minute. The time charge includes any overtime. The minimum fare applies.</p>
  return <p className="payment-note">{fare.roundTripAdjustment
    ? 'Driving time combines both legs, rounded up once and capped at the estimate. Base fare and distance stay the same. The minimum fare applies.'
    : 'Based on the estimated distance and time for the agreed route.'}</p>
}

export function RiderCharges({fare,driver=false,print=false}) {
  if (fare.subtotalCents === undefined) return null
  return <>
    {!!fare.bidPercent && <div><dt>Negotiated fare · {fare.bidPercent}% of regular fare</dt>
      <dd>{fare.adjustmentCents<0?'−':'+'}{money(Math.abs(fare.adjustmentCents))}</dd></div>}
    <div className="receipt-subtotal"><dt>{tr('Fare before tax')}</dt><dd>{money(fare.subtotalCents)}</dd></div>
    {fare.commissionCents !== undefined &&
      <div><dt>{driver ? 'Rider commission' : 'Commission'} · {fare.commissionPercent}%</dt><dd>{money(fare.commissionCents)}</dd></div>}
    {fare.gstCents !== undefined &&
      <div><dt>{driver ? 'Rider GST' : 'GST'} · {fare.gstPercent}%</dt><dd>{money(fare.gstCents)}</dd></div>}
    {fare.insuranceCents !== undefined &&
      <div><dt>{driver ? 'Rider insurance' : 'Insurance'} · {fare.insurancePercent}%</dt><dd>{money(fare.insuranceCents)}</dd></div>}
    {fare.airportCents !== undefined &&
      <div><dt>{driver ? 'Rider airport fee' : 'Airport fee'} · {fare.airportPercent}%</dt><dd>{money(fare.airportCents)}</dd></div>}
    {(fare.returnWaitCents>0 || !!fare.roundTripAdjustment) && <div><dt>Return wait · {fare.returnWaitMinutes} min</dt><dd>{money(fare.returnWaitCents)}</dd></div>}
    {!!fare.waitingCents && <div><dt>Pickup waiting · {fare.waitingMinutes} min</dt><dd>{money(fare.waitingCents)}</dd></div>}
    {!!fare.discountCents &&
      <div className="receipt-discount"><dt>{print ? 'Discount' : 'Promo · '+fare.promoCode}</dt><dd>−{money(fare.discountCents)}</dd></div>}
    {!!fare.priorFeeCents && (fare.priorFeeCents > (fare.priorPenaltyCents ?? 0)) &&
      <div><dt>{driver ? 'Earlier fees' : 'Earlier cancellation fees'}</dt><dd>{money(fare.priorFeeCents - (fare.priorPenaltyCents ?? 0))}</dd></div>}
    {!!fare.bookingTipCents && <div><dt>{tr(driver?'Tip included':'Driver tip')}</dt><dd>{money(fare.bookingTipCents)}</dd></div>}
    {!!fare.priorPenaltyCents && <div><dt>{driver ? 'Earlier fees' : 'Dispute penalty'}</dt><dd>{money(fare.priorPenaltyCents)}</dd></div>}
  </>
}

export function CancellationSummary({ride}) {
  if (!ride.cancellation) return null
  const {by,chargeCents,walletPaidCents,deferredCents,releasedCents} = ride.cancellation
  return <section className="cancellation-summary" aria-label="Cancellation details">
    <strong>{by==='noShow' ? 'Your driver reported a passenger no-show' : by==='expiry' ? 'Request expired' : by==='driver' ? 'Your driver cancelled' : 'You cancelled'}</strong>
    <dl className="fare-lines">
      <div><dt>Cancellation fee</dt><dd>{money(chargeCents)}</dd></div>
      {walletPaidCents>0 && <div><dt>{tr('Paid from wallet')}</dt><dd>{money(walletPaidCents)}</dd></div>}
      {deferredCents>0 && <div><dt>Carried to next ride</dt><dd>{money(deferredCents)}</dd></div>}
      {releasedCents>0 && <div className="receipt-discount"><dt>Wallet hold released</dt><dd>{money(releasedCents)}</dd></div>}
    </dl>
  </section>
}

function Breakdown({fare,driver=false,print=false}) {
  return <dl className="fare-lines">
    {fare.intercity ? <div><dt>Fixed city-to-city fare</dt><dd>{money(fare.baseCents)}</dd></div> : <>
      <div><dt>{tr('Base fare')}</dt><dd>{money(fare.baseCents)}</dd></div>
      <div><dt>Distance · {fare.km} km</dt><dd>{money(fare.distanceCents)}</dd></div>
      <div><dt>Time · {fare.minutes} min</dt><dd>{money(fare.timeCents)}</dd></div>
    </>}
    {fare.minimumCents > 0 && <div><dt>Minimum fare adjustment</dt><dd>{money(fare.minimumCents)}</dd></div>}
    <RiderCharges fare={fare} driver={driver} print={print}/>
  </dl>
}

// Print an explicit projection of one receipt outside the nested history
// dialogs. The rider copy never includes the driver's earnings or deductions.
function ReceiptPaper({ride,driver}) {
  const {plan,fare,earnings} = ride
  const balance = cashPortion(fare)
  const paidBy = fare.walletPaidCents && balance ? 'Wallet and cash' : methodLabel[fare.method]
  return <article className="rp-receipt">
    <div className="rp-heading">
      <strong>Roam</strong>
      <span>{driver ? 'Driver' : 'Rider'} receipt · {reference(ride)}</span>
    </div>
    <p>{stamp(ride.expiresAt)} · {vehicleFor(plan.vehicle,ride.category).title} · {countLabel(plan.riders)}</p>
    <dl className="rp-itinerary">
      <div><dt>Pickup</dt><dd>{plan.pickup.name}</dd></div>
      {plan.stops?.map((s,i)=><div key={i}><dt>Stop {i+1}</dt><dd>{s.name}</dd></div>)}
      {isRoundTrip(ride.service) && <div><dt>Scheduled return</dt><dd>{stamp(ride.service.returnAt)}</dd></div>}
      <div><dt>Drop-off</dt><dd>{plan.dropoff?.name ?? tr('No destination set')}</dd></div>
      {!!ride.driver && <div><dt>{tr('Driver')}</dt><dd>{ride.driver.name} · {ride.driver.car} · {ride.driver.plate}</dd></div>}
    </dl>
    <h2>Fare breakdown · PKR</h2>
    <TimeSummary fare={fare} driver={driver}/>
    <Breakdown fare={fare} driver={driver} print/>
    <dl className="rp-totals">
      <div><dt>{tr(fare.bookingTipCents?'Total including tip':'Total fare')}</dt><dd>{money(fare.totalCents)}</dd></div>
      {!!fare.walletPaidCents && <div><dt>{tr('Paid from wallet')}</dt><dd>{money(fare.walletPaidCents)}</dd></div>}
      {!!fare.walletPaidCents && !!balance && fare.paidAt && <div><dt>Paid in cash</dt><dd>{money(balance)}</dd></div>}
      {ride.split && <PrintedShares split={ride.split}/>}
      {!fare.paidAt && <div><dt>Amount due</dt><dd>{money(remainingCash(fare))}</dd></div>}
      {!driver && !!fare.tipCents && <div><dt>{tr('Separate wallet tip')}</dt><dd>{money(fare.tipCents)}</dd></div>}
      {!driver && fare.driverTipPercent && <>
        <div><dt>{tr('Driver’s tip share')} · {fare.driverTipPercent}%</dt><dd>{money(fare.driverTipCents)}</dd></div>
        <div><dt>{tr('Roam’s tip share')} · {100-fare.driverTipPercent}%</dt><dd>{money((fare.bookingTipCents ?? fare.tipCents)-fare.driverTipCents)}</dd></div>
      </>}
      {!!fare.cashReceivedCents && <div><dt>Cash received</dt><dd>{money(fare.cashReceivedCents)}</dd></div>}
      {!driver && !!fare.loyaltyCents && <div><dt>Loyalty credit to wallet</dt><dd>+{money(fare.loyaltyCents)}</dd></div>}
      {!driver && !!fare.referralRewardCents && <div><dt>Reward sent to referrer</dt><dd>{money(fare.referralRewardCents)}</dd></div>}
      {!!fare.walletCreditCents && <div><dt>Change added to wallet</dt><dd>{money(fare.walletCreditCents)}</dd></div>}
      {fare.passengerChange && <div><dt>Change returned to passenger</dt><dd>{money(fare.passengerChange.amountCents)}</dd></div>}
    </dl>
    <p>{fare.paidAt ? ['Paid',paidBy,stamp(fare.paidAt)].filter(Boolean).join(' · ') : 'Payment pending'}</p>
    {driver && earnings && <>
      <h2>Driver earnings</h2>
      <DriverEarnings amounts={earnings} paid={!!fare.paidAt} subtotalCents={fare.subtotalCents ?? fare.totalCents}/>
    </>}
  </article>
}

export function PrintReceipt({ride,driver=false}) {
  const [printing,setPrinting] = useState(false)
  const [error,setError] = useState('')
  useEffect(()=>{
    if (!printing) return
    const end=()=>setPrinting(false)
    window.addEventListener('afterprint',end)
    return ()=>window.removeEventListener('afterprint',end)
  },[printing])
  function print() {
    setError('')
    try {
      flushSync(()=>setPrinting(true))
      window.print()
    } catch {
      setPrinting(false)
      setError('Printing is unavailable in this browser. Open the receipt in your device’s browser and try again.')
    }
  }
  return <>
    <button type="button" className="rp-button" onClick={print}><Printer size={17} aria-hidden/>{tr('Print / Save PDF')}</button>
    {error && <p role="alert" className="error">{error}</p>}
    {printing && createPortal(<ReceiptPaper ride={ride} driver={driver}/>,document.body)}
  </>
}

function PaymentNote({fare,forGuest,parcel}) {
  if (parcel && !fare.paidAt) return <ParcelPayment className="payment-note" due={cashPortion(fare)} cashOnly={!!fare.walletPaidCents}/>
  if (forGuest && !fare.paidAt) return <p className="payment-note">
    Your passenger pays {fare.walletPaidCents ? 'the remaining cash' : 'the fare'} directly to the driver. Any cash change goes back to the passenger.
  </p>
  return <p className="payment-note">{fare.paidAt && fare.method
    ? (fare.walletPaidCents && fare.method==='cash' ? 'Wallet and cash' : methodLabel[fare.method]) + ' received · ' + stamp(fare.paidAt)
    : fare.walletPaidCents ? 'Pay only the remaining cash to your driver. They’ll confirm when they receive it.'
    : 'Pay your driver directly. Your receipt updates when the driver records payment.'}</p>
}

export function RiderFare({fare,forGuest,ride}) {
  return <section className="rider-receipt">
    <Total fare={fare} split={ride?.splitFare}/>
    <TimeSummary fare={fare}/>
    {ride?.split && <SplitReceipt ride={ride}/>}
    <WalletPayment fare={fare}/>
    {(!ride?.split || fare.paidAt) && <PaymentNote fare={fare} forGuest={forGuest} parcel={ride?.service?.type==='parcel'}/>}
    {!!fare.loyaltyCents && <p className="history-credit">Loyalty credit to wallet <b>+{money(fare.loyaltyCents)}</b></p>}
    {!!fare.referralRewardCents && <p className="payment-note">Your referrer received {money(fare.referralRewardCents)} from Roam.</p>}
    <WalletCredit fare={fare} driver={false}/>
    <PassengerChangeReceipt fare={fare}/>
    <details>
      <summary><ReceiptText size={17}/>{tr('Fare breakdown')}<ChevronRight size={17}/></summary>
      <Breakdown fare={fare}/>
      <FareBasis fare={fare}/>
    </details>
  </section>
}

function TripDetails({ride, driver, score}) {
  const {plan} = ride
  return <div className="receipt-trip">
    <div className="receipt-route">
      <strong>{plan.pickup.name}</strong>
      {isRoundTrip(ride.service) && <><ArrowRight size={15}/><strong>{plan.stops.at(-1).name}</strong></>}
      {plan.dropoff ? <><ArrowRight size={15}/><strong>{plan.dropoff.name}</strong></> : <strong>· {tr('Metered ride')}</strong>}
    </div>
    {(isRoundTrip(ride.service) ? plan.stops.slice(0,-1) : plan.stops)?.map((stop,i)=><div key={i}>Stop {i+1} · {stop.name}</div>)}
    <div>{vehicleFor(plan.vehicle,ride.category).title} · {countLabel(plan.riders)} · {stamp(ride.expiresAt)}</div>
    {ride.guest && <div>Booked for {ride.guest.name}</div>}
    {ride.driver && <div className="receipt-person">
      <span>{driver ? 'Rider · ' + (ride.riderName || 'Guest') : 'Driver · ' + ride.driver.name + ' · ' + ride.driver.plate}</span>
      {score && <PersonScore role={driver ? 'rider' : 'driver'} score={score}/>}
    </div>}
    <div>Ride reference · {reference(ride)}</div>
  </div>
}

export function ReceiptDialog({ride,driver,close,back,onUpdate,rebook,riderAccess,historyScores,refreshCases}) {
  const liveScores=useReceiptScores(historyScores ? undefined : ride,driver)
  const scores=historyScores ?? liveScores
  const [method,setMethod] = useState('cash')
  const [cash,setCash] = useState()
  const [returned,setReturned] = useState()
  const [differentPayment,setDifferentPayment] = useState(false)
  const [confirm,setConfirm] = useState(false)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const fare = ride.fare
  const due = fare ? cashPortion(fare) : 0
  const entry = cashEntry(method === 'cash' ? cash : undefined, due)
  const returnChange=!!ride.guest || ride.service?.type==='parcel'
  const guestChange = returnChange ? entry.credit : undefined
  const passengerChange = guestChange && returned?.amountCents===guestChange
    ? {method:returned.method,amountCents:guestChange,confirmed:true} : undefined
  const ready = entry.valid && (!guestChange || !!passengerChange)
  const canCollect = driver && fare && !fare.paidAt && !ride.splitFare
  const title = driver && ride.split && !fare?.paidAt ? 'Collect split fare' : canCollect ? (confirm ? 'Confirm payment' : 'Collect fare')
    : driver && fare?.paidAt && confirm ? 'Fare collected' : fare ? 'Ride receipt' : 'Ride details'

  function changeCash(value) {
    setCash(value)
    setReturned(undefined)
    setError('')
  }

  function updateSplit(updated) {
    // Split payments return the rating snapshot from assignment. Keep the
    // fresh score from a review saved while the driver collects shares.
    onUpdate(driver && ride.riderScore && updated.riderRating===ride.riderRating
      ? {...updated,riderScore:ride.riderScore} : updated)
  }

  async function collect() {
    if (busy || !driver || !canCollect || !ready) return
    setBusy(true)
    setError('')
    try {
      const result = await dispatch({action:'collect',token:driver.token,key:driver.key,id:ride.id,method,includeScore:true,
        cashReceivedCents:entry.amount,passengerChange})
      const paid = result.ride.fare
      setDifferentPayment(paid?.method !== method || paid.cashReceivedCents !== entry.amount ||
        paid.passengerChange?.method !== passengerChange?.method ||
        paid.passengerChange?.amountCents !== passengerChange?.amountCents)
      onUpdate(result.ride)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not record your payment. Please retry.')
    } finally { setBusy(false) }
  }

  const previous = confirm && canCollect ? () => {setConfirm(false);changeCash()} : back
  return <Modal key={title} title={title} close={()=>{if(!busy)close()}} back={busy ? undefined : previous}>
    <div className="receipt">
      {fare ? <Total fare={fare} driver={!!driver} split={ride.splitFare}/> : !driver && ride.cancellation ? <CancellationSummary ride={ride}/>
        : <b>{ride.noShow ? 'Passenger no-show reported' : ride.status === 'expired' ? 'Expired' : ride.status === 'cancelled' ? 'Cancelled' : 'Completed'}</b>}
      {ride.split && <SplitReceipt ride={ride} driver={driver} onUpdate={updateSplit}/>}
      {fare && <TimeSummary fare={fare} driver={!!driver}/>}
      {ride.service && <ServiceDetails ride={ride} driver={!!driver}/>}
      {!driver && <WalletTip ride={ride}/>}
      {fare && <WalletPayment fare={fare}/>}
      {ride.status==='completed' && !driver && riderAccess && refreshCases &&
        <RiderCases ride={ride} token={riderAccess} onChange={refreshCases}/>}
      {driver && ride.earnings && <DriverEarnings amounts={ride.earnings} paid={!!fare?.paidAt} subtotalCents={fare?.subtotalCents ?? fare?.totalCents}/>}
      {canCollect && confirm ? <>
        {!fare.walletPaidCents && <>
          <p className="payment-prompt">How did you receive the fare?</p>
          <div className="payment-methods" role="group" aria-label={tr('Payment method')}>
            {(['cash','transfer']).map(option=>
              <button key={option} disabled={busy} aria-pressed={option===method} onClick={()=>{
                if (option !== method) {changeCash();setMethod(option)}
              }}>
                {option==='cash'?<Banknote size={21}/>:<ArrowRightLeft size={19}/>}
                {methodLabel[option]}{option===method&&<Check size={17}/>}
              </button>)}
          </div>
        </>}
        {method==='cash' && <CashChange input={cash} entry={entry} setInput={changeCash} disabled={busy} forGuest={returnChange}/>}
        {guestChange ? <PassengerTransfer amountCents={guestChange} disabled={busy} confirmed={returned}
          onConfirm={change=>{setReturned(change);setError('')}}/> :
          entry.credit && entry.amount ? <p className="note">Confirm you received {money(entry.amount)} and the rider agreed to put {money(entry.credit)} in their wallet. This is a final credit. The fleet handles settlement.</p>
          : cash === undefined && <p className="note">Confirm only after receiving {money(due)}{fare.walletPaidCents ? ' in cash' : ''} from the {ride.service?.type==='parcel' ? 'recipient' : ride.guest ? 'passenger' : 'rider'}. This records the payment for both of you.</p>}
        {error && <p className="error" role="alert">{error}{passengerChange && ' If you already sent the change, retry only the collection confirmation.'}</p>}
        <button className="primary" disabled={busy || !ready} onClick={collect}>
          {busy ? <><LoaderCircle size={19} className="spin"/>Recording…</> : <>{tr('Confirm collection')} <Check size={18}/></>}
        </button>
      </> : <>
        {fare && <>
          {differentPayment && <p className="error" role="alert">This payment was already recorded with different details. Check the receipt before returning any change.</p>}
          {((!driver && !ride.split) || fare.paidAt) && <PaymentNote fare={fare} forGuest={!!ride.guest} parcel={ride.service?.type==='parcel'}/>}
          <WalletCredit fare={fare} driver={!!driver}/>
          <PassengerChangeReceipt fare={fare}/>
          <CashTopUp ride={ride} driver={driver} access={riderAccess} onUpdate={onUpdate}/>
          <Breakdown fare={fare} driver={!!driver}/>
          {!driver && <FareBasis fare={fare}/>}
        </>}
        <TripDetails ride={ride} driver={!!driver} score={ride.status==='completed'
          ? scores?.other ?? displayRating(driver ? ride.riderScore : ride.driverScore) : undefined}/>
        {ride.status==='completed' && scores?.own && <MyRating driver={driver} score={scores.own}/>}
        {fare && <PrintReceipt ride={ride} driver={!!driver}/>}
        {!driver && ride.driver && <DriverSafety ride={ride} access={riderAccess}/>}
        {driver && <PassengerReport key={ride.id} auth={driver} ride={ride}/>}
        {ride.status==='completed' && <RideRating driver={driver} ride={ride} scores={scores} onRated={onUpdate} access={riderAccess}/>}
        {canCollect ? <>
          <button className="primary" onClick={()=>setConfirm(true)}><Banknote size={21}/>{tr('Collect fare')}</button>
          <button className="later" onClick={close}>Later</button>
        </> : !driver && rebook ? <>
          <button className="primary" onClick={()=>rebook(ride)}><RotateCcw size={18}/>{tr('Book again')}</button>
          <button className="later" onClick={close}>{tr('Done')}</button>
        </> : <button className="primary" onClick={close}>{tr('Done')} <Check size={18}/></button>}
      </>}
    </div>
  </Modal>
}

function HistoryItem({ride,select,walletOnly,driver}) {
  const {plan,fare,cancellation} = ride
  const deposit=visibleCashTopUp(ride,driver)
  const vehicle = vehicleFor(plan.vehicle,ride.category)
  const outgoing = ride.rating ?? ride.riderRating
  return <button className="history-item" onClick={select}>
    <span className="history-date">{stamp(walletOnly && fare?.paidAt ? fare.tippedAt ?? fare.paidAt : ride.expiresAt)} · {reference(ride)}</span>
    {fare ? <PaymentStatus fare={fare}/> : <span className="history-state">{
      ride.noShow ? 'No-show reported' : ride.status === 'cancelled' ? 'Cancelled' : ride.status === 'expired' ? 'Expired' : 'Completed'
    }</span>}
    <span className="history-route">
      <span className="pickup"><span className="point"/>{plan.pickup.name}</span>
      {plan.stops?.map((stop,i)=><span key={i}><span className="stop-number">{i+1}</span>{stop.name}</span>)}
      {plan.dropoff && <span className="dropoff"><span className="point"/>{plan.dropoff.name}</span>}
      {plan.pickupOnly && <span>{tr('Metered ride')}{fare?.metered && ' · '+fare.km+' km · '+fare.minutes+' min'}</span>}
    </span>
    <ChevronRight size={19}/>
    <span className="history-car"><Car index={plan.vehicle} template={vehicle.template}/>{vehicle.title} · {countLabel(plan.riders)}
      {outgoing && <span className="score-chip" title="Rating you gave" aria-label={'You gave '+outgoing+' out of 5'}><Star size={13} fill="currentColor"/>{outgoing}</span>}
    </span>
    {fare && <strong>{money(fare.totalCents)}</strong>}
    {fare?.rentalAdjustment && <span className="history-credit">Hourly rental · {fare.minutes} min billed{fare.rentalAdjustment.extraMinutes ? ' · '+fare.rentalAdjustment.extraMinutes+' min overtime' : ' of '+fare.rentalAdjustment.reservedMinutes+' reserved'}</span>}
    {isRoundTrip(ride.service) && <span className="history-credit">Round trip · {ride.service.returnStartedAt?'Return started':'Scheduled return'} {stamp(ride.service.returnStartedAt??ride.service.returnAt)}</span>}
    {ride.guest && <span className="history-credit">Passenger · {ride.guest.name}</span>}
    {ride.cases?.filter(c=>walletOnly || driver || c.type==='lost').map(c=><span key={c.id} className="history-credit">
      {c.type==='lost' ? 'Lost item' : 'Dispute'} · {c.status==='open' ? c.driverReply ? 'Driver replied' : 'Submitted' :
        ({false:'Denied',supported:'Upheld',returned:'Returned',closed:'Closed',inconclusive:'Inconclusive'})[c.status]}
      {c.penalty && <b>Penalty {money(c.penalty.totalCents)}</b>}
    </span>)}
    {!driver && !!fare?.discountCents && <span className="history-credit">Promo · {fare.promoCode}<b>−{money(fare.discountCents)}</b></span>}
    {!!cancellation?.walletPaidCents && <span className="history-credit history-debit">Cancellation fee from wallet <b>−{money(cancellation.walletPaidCents)}</b></span>}
    {!!cancellation?.deferredCents && <span className="history-credit history-debit">Fee carried to next ride <b>{money(cancellation.deferredCents)}</b></span>}
    {!!cancellation?.releasedCents && <span className="history-credit">Wallet hold released <b>{money(cancellation.releasedCents)}</b></span>}
    {!!fare?.bookingTipCents && <span className="history-credit">{tr('Tip included')} <b>{money(fare.bookingTipCents)}</b></span>}
    {!!fare?.tipCents && <span className={driver?'history-credit':'history-credit history-debit'}>{tr('Wallet tip')} <b>{driver?'+':'−'}{money(driver ? fare.driverTipCents ?? fare.tipCents : fare.tipCents)}</b></span>}
    {fare && !!bookingWalletPaid(fare) && <span className="history-credit history-debit">Wallet payment <b>−{money(bookingWalletPaid(fare))}</b></span>}
    {!!fare?.passengerWalletCents && <span className="history-credit">Passenger wallets <b>{money(fare.passengerWalletCents)}</b></span>}
    {ride.split && <span className="history-credit">Split fare · {ride.split.shares.length} passengers<b>{fare.paidAt?'Paid':money(remainingCash(fare))+' due'}</b></span>}
    {!!fare?.walletPaidCents && !fare.paidAt && !ride.split && <span className="history-credit">Cash due <b>{money(cashPortion(fare))}</b></span>}
    {deposit && <span className="history-credit">
      Cash top-up · {collectorLabel(deposit) && collectorLabel(deposit)+' · '}{deposit.status==='pending' ? 'Pending admin approval' : deposit.status==='confirmed' ? 'Credited' : 'Rejected'}
      <b>{!driver && deposit.status==='confirmed' && '+'}{money(deposit.amountCents)}</b>
    </span>}
    {!driver && !!fare?.loyaltyCents && <span className="history-credit">Loyalty credit <b>+{money(fare.loyaltyCents)}</b></span>}
    {!!fare?.walletCreditCents && <span className="history-credit">Wallet credit <b>+{money(fare.walletCreditCents)}</b></span>}
    {fare?.passengerChange && <span className="history-credit">Passenger change · {changeLabel[fare.passengerChange.method]}
      <b>{money(fare.passengerChange.amountCents)}</b></span>}
    {ride.earnings && <span className="history-net">
      {fare?.paidAt ? 'Net earnings' : 'After payment'} <b>{money(ride.earnings.netCents)}</b>
    </span>}
  </button>
}

export function RideHistory(props) {
  const [remote,setRemote] = useState()
  const [walletOnly,setWalletOnly] = useState(false)
  const [local] = useState(()=>{
    try { return props.driver?.token ?? historyToken() } catch { return '' }
  })
  return <>
    {remote && <div className="remote-history">History from another device
      <button type="button" className="text-link" onClick={()=>{setWalletOnly(false);setRemote(undefined)}}>Return to this device</button>
    </div>}
    <HistoryList {...props} key={(remote ? 'remote' : 'local') + walletOnly} access={remote ?? local}
      walletOnly={walletOnly} toggleWallet={()=>setWalletOnly(!walletOnly)}/>
    {!remote && !props.driver && !riderSession() && <HistoryAccess token={local} role="rider" onOpen={token=>{setWalletOnly(false);setRemote(token)}}/>}
  </>
}

function HistoryList({driver,onUpdate,rebook,latest,access,walletOnly,toggleWallet}) {
  const [rides,setRides] = useState()
  const [referrals,setReferrals] = useState()
  const [riderPass,setRiderPass] = useState()
  const [topUps,setTopUps] = useState([])
  const [accounts,setAccounts] = useState({revision:0})
  const [balance,setBalance] = useState(0)
  const [held,setHeld] = useState(0)
  const [pendingFee,setPendingFee] = useState(0)
  const [pendingPenalty,setPendingPenalty] = useState(0)
  const [ratings,setRatings] = useState()
  const [counterpart,setCounterpart] = useState()
  const [totals,setTotals] = useState()
  const [more,setMore] = useState(false)
  const [fetching,setFetching] = useState(false)
  const [error,setError] = useState('')
  const [choice,setChoice] = useState('')
  const [pageSize,setPageSize] = useState(10)
  const [refresh,setRefresh] = useState(0)
  const selected = rides?.find(r=>r.id===choice)
  const key = driver?.key
  const pages = Math.ceil(pageSize / 50)
  useEffect(()=>{
    let stopped = false
    let loading = false
    let timer
    let pending = false
    let watchScores = false
    const opened=Date.now()
    function updateScores(result) {
      setRatings(key ? result.ratingSummary : result.riderRatingSummary)
      setCounterpart(choice ? {id:choice, score:displayRating(result.counterpartScore)} : undefined)
    }
    async function load(mode) {
      if (stopped || document.hidden || loading) return
      loading = true
      try {
        if (!access) throw new Error('Allow site storage to open history on this device.')
        const page = (cursor, detailsId) => dispatch({token:access,cursor,detailsId,scoresOnly:mode==='scores'||undefined,
          ...(key ? {action:'driverHistory',key} : {action:'riderHistory',walletOnly:walletOnly || undefined})})
        const result = await page(undefined,choice || undefined)
        // Reviews can change after payment. Refresh just the visible scores
        // without replacing receipts, form drafts or other history pages.
        if (mode==='scores') {
          if (!stopped) {
            updateScores(result)
            if(choice && result.submittedRating) {
              const field=key ? 'riderRating' : 'rating'
              setRides(previous=>previous?.map(r=>r.id===choice && r[field]!==result.submittedRating
                ? {...r,[field]:result.submittedRating} : r))
            }
          }
          return
        }
        const trips = [...result.rides]
        let cursor = result.nextCursor
        for (let n=1; !stopped && cursor && n<pages; n++) {
          const next = await page(cursor)
          trips.push(...next.rides)
          cursor = next.nextCursor
        }
        if (!stopped) {
          setReferrals({program:result.rewards,credits:result.referralCredits})
          setRiderPass(result.riderPass)
          setTopUps(result.topUps ?? [])
          setAccounts(result.topUpAccounts ?? {revision:0})
          // An admin credit can arrive without a pending transfer request.
          pending = (!key && ((walletOnly && !!riderSession())
            || !!result.topUps?.some(t=>t.status==='pending') || trips.some(r=>r.cashTopUp?.status==='pending')))
            || trips.slice(0,50).some(r=>r.fare && !r.fare.paidAt) || trips.some(r=>r.id===choice && (r.fare && !r.fare.paidAt || r.cases?.some(c=>c.status==='open')))
          watchScores = (!walletOnly || !!choice) && trips.some(r=>r.status==='completed')
          setMore(!!cursor)
          setRides(trips)
          setBalance(result.walletBalanceCents ?? 0)
          setHeld(result.walletReservedCents ?? 0)
          setPendingFee(result.pendingFeeCents ?? 0)
          setPendingPenalty(result.pendingPenaltyCents ?? 0)
          updateScores(result)
          setTotals(result.earningsSummary)
          setError('')
        }
      } catch (reason) {
        if (!stopped && mode!=='scores') setError(reason instanceof Error ? reason.message : 'Could not load your history.')
      } finally {
        loading = false
        if (!stopped) setFetching(false)
        clearTimeout(timer)
        if ((pending || watchScores) && !stopped) {
          const delay=Date.now()-opened<120000 ? (pending ? 9000 : 5000) : 60000
          timer = window.setTimeout(()=>load(pending?'history':'scores'),delay)
        }
      }
    }
    const focus=()=>load(watchScores && !pending ? 'scores' : 'history')
    load()
    document.addEventListener('visibilitychange',load)
    window.addEventListener('focus',focus)
    window.addEventListener('online',load)
    if (!key) window.addEventListener('roam-bus-wallet',load)
    return ()=>{
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange',load)
      window.removeEventListener('focus',focus)
      window.removeEventListener('online',load)
      window.removeEventListener('roam-bus-wallet',load)
    }
  },[key,access,refresh,latest,pages,choice,walletOnly])

  const dismiss = ()=>setChoice('')
  const refreshCases = (report)=>{
    // Keep the history button and receipt in sync immediately after a write.
    if (report) setRides(previous=>previous?.map(r=>r.id===report.rideId
      ? {...r,cases:[report,...(r.cases ?? []).filter(c=>c.id!==report.id)]} : r))
    setRefresh(n=>n+1)
  }
  return <div className="history-body">
    {error && <div className="error" role="alert">{tr(error)} <button className="text-link" onClick={()=>setRefresh(refresh+1)}>{tr('Retry')}</button></div>}
    {!rides && !error && <div className="history-loading" role="status"><LoaderCircle size={18} className="spin"/>{tr('Loading rides…')}</div>}
    {rides && !walletOnly && (!driver || !rides.length) && <MyRating driver={driver} score={ratings}/>}
    {rides && !driver && <RiderWallet balance={balance} held={held} active={walletOnly} toggle={toggleWallet}/>}
    {rides && !driver && access===historyToken() && <PayShare token={access} signedIn={!!riderSession()} onPaid={()=>setRefresh(n=>n+1)}/>}
    {rides && !driver && riderPass && riderSession()?.id===access && <RiderPass key={'pass-'+access} token={access}
      pass={riderPass} balance={balance} refresh={()=>setRefresh(n=>n+1)}/>}
    {rides && !driver && access===historyToken() && riderSession() && <ReferralPanel {...referrals} walletOnly={walletOnly}/>}
    {rides && !driver && access===historyToken() && <WalletTopUp token={access} items={topUps} accounts={accounts}
      signedIn={!!riderSession()} active={walletOnly} onRefresh={()=>setRefresh(n=>n+1)}/>}
    {rides && !driver && riderSession()?.id===access && <RiderGroups key={access} token={access} refreshHistory={()=>setRefresh(n=>n+1)}/>}
    {rides && !driver && !walletOnly && <DriverSafety access={access}/>}
    {!driver && !walletOnly && access && <RideTools access={access}/>}
    {!driver && pendingFee>pendingPenalty && <div className="history-fee">Cancellation fees for your next ride <strong>{money(pendingFee-pendingPenalty)}</strong></div>}
    {!driver && pendingPenalty>0 && <div className="history-fee">Dispute penalty for your next ride <strong>{money(pendingPenalty)}</strong></div>}
    {walletOnly && !!rides?.length && <div className="history-wallet-note">Select a trip to review payments, cash top-ups, change, penalties and cancellation charges.</div>}
    {rides?.length===0 && !(walletOnly && (topUps.length || referrals?.credits?.length)) && <div className="history-empty">
      <span><History size={30}/></span>
      <h3>{tr(walletOnly ? 'No wallet activity yet' : 'No past rides yet')}</h3>
      <p>{walletOnly ? 'Ask your driver to add your cash change to your wallet.' : driver ? 'Your assigned trips will appear here after they end.' : 'After a ride ends, you can find its receipt here. You can dispute a ride or fare once the trip is complete.'}</p>
    </div>}
    {!!rides?.length && <>
      {driver && <EarningsSummary rides={rides} ratings={ratings} totals={totals}/>}
      <p className="history-caption">{tr(walletOnly ? 'Wallet activity' : 'All trips')} · {tr('Most recent first')}</p>
      {!driver && !walletOnly && !rides.slice(0,pageSize).some(r=>r.status==='completed') &&
        <p className="history-caption">Look for “Dispute ride or fare” under a completed ride.</p>}
      <div className="history-list">
        {rides.slice(0,pageSize).map(ride=><div key={ride.id} className="history-entry">
          <HistoryItem ride={ride} driver={!!driver} walletOnly={walletOnly} select={()=>setChoice(ride.id)}/>
          {!driver && !walletOnly && ride.status==='completed' &&
            <RiderCases ride={ride} token={access} onChange={refreshCases} disputeOnly/>}
        </div>)}
      </div>
      {(rides.length>pageSize || more) && <button className="secondary" disabled={fetching} onClick={()=>{
        if (pageSize>=rides.length) setFetching(true)
        setPageSize(n=>n+10)
      }}>{fetching ? 'Loading…' : 'Show more rides'}</button>}
    </>}
    {selected && <ReceiptDialog key={selected.id} ride={selected}
      driver={driver ? {key:driver.key,token:access} : undefined} riderAccess={driver ? undefined : access}
      close={dismiss} back={dismiss} rebook={rebook}
      refreshCases={refreshCases}
      historyScores={{own:displayRating(ratings),other:counterpart?.id===choice ? counterpart.score : undefined}}
      onUpdate={(ride,score,kind)=>{
        setRides(prev=>prev?.map(r=>mergeReceipt(r,ride,kind)))
        if(score) setCounterpart({id:ride.id,score})
        setRefresh(n=>n+1)
        onUpdate(ride,score,kind)
      }}/>}
  </div>
}

export function RideLibrary({children,history,setHistory,rebook,onRated,latest}) {
  return <>
    <div className="library-tabs" role="group" aria-label={tr('My rides')}>
      <button aria-pressed={history} onClick={()=>setHistory(true)}><History size={18}/>{tr('History')}</button>
      <button aria-pressed={!history} onClick={()=>setHistory(false)}><Bookmark size={17}/>{tr('Saved plans')}</button>
    </div>
    {history ? <RideHistory onUpdate={onRated} rebook={rebook} latest={latest}/> : <div className="saved-panel">{children}</div>}
  </>
}
