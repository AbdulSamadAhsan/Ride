import { useEffect, useState } from 'react'
import { ArrowRight, ArrowRightLeft, Banknote, Bookmark, Check, ChevronRight, CircleCheck, Clock3, History, LoaderCircle, ReceiptText, RotateCcw, Star } from 'lucide-react'
import { Car, Modal } from './Shared.jsx'
import { dispatch, displayRating, historyToken } from './dispatch.js'
import { countLabel, vehicleFor } from './rides.js'
import { DriverEarnings, EarningsSummary, money } from './Earnings.jsx'
import { PersonScore, RideRating } from './Rating.jsx'
import { cashPortion } from '../shared/totals.mjs'
import { HistoryAccess } from './HistoryAccess.jsx'
import { riderSession } from './rider-scope.mjs'
import { dateStamp as stamp } from './time.js'
import { RiderCases } from './TripCases.jsx'
import { cashEntry, CashChange, RiderWallet, WalletCredit, WalletPayment } from './Wallet.jsx'
import { CashTopUp, collectorLabel, visibleCashTopUp } from './CashTopUp.jsx'
import { WalletTopUp } from './WalletTopUp.jsx'
import { changeLabel, PassengerChangeReceipt, PassengerTransfer } from './PassengerChange.jsx'

const methodLabel = {cash:'Cash',transfer:'Direct transfer',wallet:'Wallet payment'}
const reference = (ride) => ride.id.slice(0,8).toUpperCase()

function PaymentStatus({fare}) {
  return fare.paidAt
    ? <span className="payment-tag paid"><CircleCheck size={14}/>Paid</span>
    : <span className="payment-tag"><Clock3 size={14}/>Due</span>
}

function Total({fare,driver=false}) {
  const partial = !!fare.walletPaidCents && !fare.paidAt
  const label = partial ? (driver ? 'Cash to collect' : 'Cash due to driver') : (driver ? 'Rider total' : 'Total fare')
  return <div className={'fare-total' + (fare.paidAt ? ' settled' : '')} aria-live="polite">
    <div><span>{label} · PKR</span><strong>{money(partial ? cashPortion(fare) : fare.totalCents)}</strong></div>
    <PaymentStatus fare={fare}/>
  </div>
}

export function RiderCharges({fare,driver=false}) {
  if (fare.subtotalCents === undefined) return null
  return <>
    <div className="receipt-subtotal"><dt>Fare before tax</dt><dd>{money(fare.subtotalCents)}</dd></div>
    {fare.commissionCents !== undefined &&
      <div><dt>{driver ? 'Rider commission' : 'Commission'} · {fare.commissionPercent}%</dt><dd>{money(fare.commissionCents)}</dd></div>}
    {fare.gstCents !== undefined &&
      <div><dt>{driver ? 'Rider GST' : 'GST'} · {fare.gstPercent}%</dt><dd>{money(fare.gstCents)}</dd></div>}
    {fare.insuranceCents !== undefined &&
      <div><dt>{driver ? 'Rider insurance' : 'Insurance'} · {fare.insurancePercent}%</dt><dd>{money(fare.insuranceCents)}</dd></div>}
    {fare.airportCents !== undefined &&
      <div><dt>{driver ? 'Rider airport fee' : 'Airport fee'} · {fare.airportPercent}%</dt><dd>{money(fare.airportCents)}</dd></div>}
    {!!fare.waitingCents && <div><dt>Pickup waiting · {fare.waitingMinutes} min</dt><dd>{money(fare.waitingCents)}</dd></div>}
    {!!fare.discountCents &&
      <div className="receipt-discount"><dt>Promo · {fare.promoCode}</dt><dd>−{money(fare.discountCents)}</dd></div>}
    {!!fare.priorFeeCents && (fare.priorFeeCents > (fare.priorPenaltyCents ?? 0)) &&
      <div><dt>{driver ? 'Earlier fees' : 'Earlier cancellation fees'}</dt><dd>{money(fare.priorFeeCents - (fare.priorPenaltyCents ?? 0))}</dd></div>}
    {!!fare.priorPenaltyCents && <div><dt>{driver ? 'Earlier fees' : 'Dispute penalty'}</dt><dd>{money(fare.priorPenaltyCents)}</dd></div>}
  </>
}

export function CancellationSummary({ride}) {
  if (!ride.cancellation) return null
  const {by,chargeCents,walletPaidCents,deferredCents,releasedCents} = ride.cancellation
  return <section className="cancellation-summary" aria-label="Cancellation details">
    <strong>{by==='expiry' ? 'Request expired' : by==='driver' ? 'Your driver cancelled' : 'You cancelled'}</strong>
    <dl className="fare-lines">
      <div><dt>Cancellation fee</dt><dd>{money(chargeCents)}</dd></div>
      {walletPaidCents>0 && <div><dt>Paid from wallet</dt><dd>{money(walletPaidCents)}</dd></div>}
      {deferredCents>0 && <div><dt>Carried to next ride</dt><dd>{money(deferredCents)}</dd></div>}
      {releasedCents>0 && <div className="receipt-discount"><dt>Wallet hold released</dt><dd>{money(releasedCents)}</dd></div>}
    </dl>
  </section>
}

function Breakdown({fare,driver=false}) {
  return <dl className="fare-lines">
    <div><dt>Base fare</dt><dd>{money(fare.baseCents)}</dd></div>
    <div><dt>Distance · {fare.km} km</dt><dd>{money(fare.distanceCents)}</dd></div>
    <div><dt>Time · {fare.minutes} min</dt><dd>{money(fare.timeCents)}</dd></div>
    {fare.minimumCents > 0 && <div><dt>Minimum fare adjustment</dt><dd>{money(fare.minimumCents)}</dd></div>}
    <RiderCharges fare={fare} driver={driver}/>
  </dl>
}

function PaymentNote({fare,forGuest}) {
  if (forGuest && !fare.paidAt) return <p className="payment-note">
    Your passenger pays {fare.walletPaidCents ? 'the remaining cash' : 'the fare'} directly to the driver. Any cash change goes back to the passenger.
  </p>
  return <p className="payment-note">{fare.paidAt && fare.method
    ? (fare.walletPaidCents && fare.method==='cash' ? 'Wallet and cash' : methodLabel[fare.method]) + ' received · ' + stamp(fare.paidAt)
    : fare.walletPaidCents ? 'Pay only the remaining cash to your driver. They’ll confirm when they receive it.'
    : 'Pay your driver directly. Your receipt updates when the driver records payment.'}</p>
}

export function RiderFare({fare,forGuest}) {
  return <section className="rider-receipt">
    <Total fare={fare}/>
    <WalletPayment fare={fare}/>
    <PaymentNote fare={fare} forGuest={forGuest}/>
    <WalletCredit fare={fare} driver={false}/>
    <PassengerChangeReceipt fare={fare}/>
    <details>
      <summary><ReceiptText size={17}/>Fare breakdown<ChevronRight size={17}/></summary>
      <Breakdown fare={fare}/>
      <p className="payment-note">Based on the distance and time estimated at booking.</p>
    </details>
  </section>
}

function TripDetails({ride, driver, score}) {
  const {plan} = ride
  return <div className="receipt-trip">
    <div className="receipt-route">
      <strong>{plan.pickup.name}</strong><ArrowRight size={15}/><strong>{plan.dropoff.name}</strong>
    </div>
    {plan.stops?.map((stop,i)=><div key={i}>Stop {i+1} · {stop.name}</div>)}
    <div>{vehicleFor(plan.vehicle,ride.category).title} · {countLabel(plan.riders)} · {stamp(ride.expiresAt)}</div>
    {ride.guest && <div>Booked for {ride.guest.name}</div>}
    {ride.driver && <div className="receipt-person">
      <span>{driver ? 'Rider · ' + (ride.riderName || 'Guest') : 'Driver · ' + ride.driver.name + ' · ' + ride.driver.plate}</span>
      {score && <PersonScore role={driver ? 'rider' : 'driver'} score={score}/>}
    </div>}
    <div>Ride reference · {reference(ride)}</div>
  </div>
}

export function ReceiptDialog({ride,driver,close,back,onUpdate,rebook,riderAccess,counterpartScore,refreshCases}) {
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
  const guestChange = ride.guest ? entry.credit : undefined
  const passengerChange = guestChange && returned?.amountCents===guestChange
    ? {method:returned.method,amountCents:guestChange,confirmed:true} : undefined
  const ready = entry.valid && (!guestChange || !!passengerChange)
  const canCollect = driver && fare && !fare.paidAt
  const title = canCollect ? (confirm ? 'Confirm payment' : 'Collect fare')
    : driver && fare?.paidAt && confirm ? 'Fare collected' : fare ? 'Ride receipt' : 'Ride details'

  function changeCash(value) {
    setCash(value)
    setReturned(undefined)
    setError('')
  }

  async function collect() {
    if (busy || !driver || !canCollect || !ready) return
    setBusy(true)
    setError('')
    try {
      const result = await dispatch({action:'collect',token:driver.token,key:driver.key,id:ride.id,method,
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
      {fare ? <Total fare={fare} driver={!!driver}/> : !driver && ride.cancellation ? <CancellationSummary ride={ride}/>
        : <b>{ride.status === 'expired' ? 'Expired' : ride.status === 'cancelled' ? 'Cancelled' : 'Completed'}</b>}
      {fare && <WalletPayment fare={fare}/>}
      {ride.status==='completed' && !driver && riderAccess && refreshCases &&
        <RiderCases ride={ride} token={riderAccess} onChange={refreshCases}/>}
      {driver && ride.earnings && <DriverEarnings amounts={ride.earnings} paid={!!fare?.paidAt} subtotalCents={fare?.subtotalCents ?? fare?.totalCents}/>}
      {canCollect && confirm ? <>
        {!fare.walletPaidCents && <>
          <p className="payment-prompt">How did you receive the fare?</p>
          <div className="payment-methods" role="group" aria-label="Payment method">
            {(['cash','transfer']).map(option=>
              <button key={option} disabled={busy} aria-pressed={option===method} onClick={()=>{
                if (option !== method) {changeCash();setMethod(option)}
              }}>
                {option==='cash'?<Banknote size={21}/>:<ArrowRightLeft size={19}/>}
                {methodLabel[option]}{option===method&&<Check size={17}/>}
              </button>)}
          </div>
        </>}
        {method==='cash' && <CashChange input={cash} entry={entry} setInput={changeCash} disabled={busy} forGuest={!!ride.guest}/>}
        {guestChange ? <PassengerTransfer amountCents={guestChange} disabled={busy} confirmed={returned}
          onConfirm={change=>{setReturned(change);setError('')}}/> :
          entry.credit && entry.amount ? <p className="note">Confirm you received {money(entry.amount)} and the rider agreed to put {money(entry.credit)} in their wallet. This is a final credit. The fleet handles settlement.</p>
          : cash === undefined && <p className="note">Confirm only after receiving {money(due)}{fare.walletPaidCents ? ' in cash' : ''} from the {ride.guest ? 'passenger' : 'rider'}. This records the payment for both of you.</p>}
        {error && <p className="error" role="alert">{error}{passengerChange && ' If you already sent the change, retry only the collection confirmation.'}</p>}
        <button className="primary" disabled={busy || !ready} onClick={collect}>
          {busy ? <><LoaderCircle size={19} className="spin"/>Recording…</> : <>Confirm collection <Check size={18}/></>}
        </button>
      </> : <>
        {fare && <>
          {differentPayment && <p className="error" role="alert">This payment was already recorded with different details. Check the receipt before returning any change.</p>}
          {(!driver || fare.paidAt) && <PaymentNote fare={fare} forGuest={!!ride.guest}/>}
          <WalletCredit fare={fare} driver={!!driver}/>
          <PassengerChangeReceipt fare={fare}/>
          <CashTopUp ride={ride} driver={driver} access={riderAccess} onUpdate={onUpdate}/>
          <Breakdown fare={fare} driver={!!driver}/>
          {!driver && <p className="payment-note">Based on the distance and time estimated at booking.</p>}
        </>}
        <TripDetails ride={ride} driver={!!driver} score={counterpartScore}/>
        {ride.status==='completed' && <RideRating driver={driver} ride={ride} onRated={onUpdate} access={riderAccess}/>}
        {canCollect ? <>
          <button className="primary" onClick={()=>setConfirm(true)}><Banknote size={21}/>Collect fare</button>
          <button className="later" onClick={close}>Later</button>
        </> : !driver && rebook ? <>
          <button className="primary" onClick={()=>rebook({...ride.plan,when:null})}><RotateCcw size={18}/>Book again</button>
          <button className="later" onClick={close}>Done</button>
        </> : <button className="primary" onClick={close}>Done <Check size={18}/></button>}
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
    <span className="history-date">{stamp(walletOnly && fare?.paidAt ? fare.paidAt : ride.expiresAt)} · {reference(ride)}</span>
    {fare ? <PaymentStatus fare={fare}/> : <span className="history-state">{
      ride.status === 'cancelled' ? 'Cancelled' : ride.status === 'expired' ? 'Expired' : 'Completed'
    }</span>}
    <span className="history-route">
      <span className="pickup"><span className="point"/>{plan.pickup.name}</span>
      {plan.stops?.map((stop,i)=><span key={i}><span className="stop-number">{i+1}</span>{stop.name}</span>)}
      <span className="dropoff"><span className="point"/>{plan.dropoff.name}</span>
    </span>
    <ChevronRight size={19}/>
    <span className="history-car"><Car index={plan.vehicle} template={vehicle.template}/>{vehicle.title} · {countLabel(plan.riders)}
      {outgoing && <span className="score-chip" title="Rating you gave" aria-label={'You gave '+outgoing+' out of 5'}><Star size={13} fill="currentColor"/>{outgoing}</span>}
    </span>
    {fare && <strong>{money(fare.totalCents)}</strong>}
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
    {!!fare?.walletPaidCents && <span className="history-credit history-debit">Wallet payment <b>−{money(fare.walletPaidCents)}</b></span>}
    {!!fare?.walletPaidCents && !fare.paidAt && <span className="history-credit">Cash due <b>{money(cashPortion(fare))}</b></span>}
    {deposit && <span className="history-credit">
      Cash top-up · {collectorLabel(deposit) && collectorLabel(deposit)+' · '}{deposit.status==='pending' ? 'Pending admin approval' : deposit.status==='confirmed' ? 'Credited' : 'Rejected'}
      <b>{!driver && deposit.status==='confirmed' && '+'}{money(deposit.amountCents)}</b>
    </span>}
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
    const opened=Date.now()
    async function load() {
      if (document.hidden || loading) return
      loading = true
      try {
        if (!access) throw new Error('Allow site storage to open history on this device.')
        const page = (cursor, detailsId) => dispatch(key ? {action:'driverHistory',key,token:access,cursor,detailsId}
          : {action:'riderHistory',token:access,cursor,detailsId,walletOnly:walletOnly || undefined})
        const result = await page(undefined,choice || undefined)
        const trips = [...result.rides]
        let cursor = result.nextCursor
        for (let n=1; !stopped && cursor && n<pages; n++) {
          const next = await page(cursor)
          trips.push(...next.rides)
          cursor = next.nextCursor
        }
        if (!stopped) {
          setTopUps(result.topUps ?? [])
          setAccounts(result.topUpAccounts ?? {revision:0})
          // An admin credit can arrive without a pending transfer request.
          pending = (!key && ((walletOnly && !!riderSession())
            || !!result.topUps?.some(t=>t.status==='pending') || trips.some(r=>r.cashTopUp?.status==='pending')))
            || trips.slice(0,50).some(r=>r.fare && !r.fare.paidAt) || trips.some(r=>r.id===choice && (r.fare && !r.fare.paidAt || r.cases?.some(c=>c.status==='open')))
          setMore(!!cursor)
          setRides(trips)
          setBalance(result.walletBalanceCents ?? 0)
          setHeld(result.walletReservedCents ?? 0)
          setPendingFee(result.pendingFeeCents ?? 0)
          setPendingPenalty(result.pendingPenaltyCents ?? 0)
          setRatings(key ? result.ratingSummary : result.riderRatingSummary)
          setCounterpart(choice ? {id:choice, score:displayRating(result.counterpartScore)} : undefined)
          setTotals(result.earningsSummary)
          setError('')
        }
      } catch (reason) {
        if (!stopped) setError(reason instanceof Error ? reason.message : 'Could not load your history.')
      } finally {
        loading = false
        if (!stopped) setFetching(false)
        clearTimeout(timer)
        if (pending && !stopped) timer = window.setTimeout(load,Date.now()-opened<120000 ? 9000 : 60000)
      }
    }
    load()
    document.addEventListener('visibilitychange',load)
    return ()=>{
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange',load)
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
    {error && <div className="error" role="alert">{error} <button className="text-link" onClick={()=>setRefresh(refresh+1)}>Retry</button></div>}
    {!rides && !error && <div className="history-loading" role="status"><LoaderCircle size={18} className="spin"/>Loading rides…</div>}
    {rides && !walletOnly && (!driver || !rides.length) && <div className="history-rating">
      {driver ? 'Your driver rating' : 'Your rider rating'}
      <PersonScore role={driver ? 'driver' : 'rider'} score={ratings}/>
    </div>}
    {rides && !driver && <RiderWallet balance={balance} held={held} active={walletOnly} toggle={toggleWallet}/>}
    {rides && !driver && access===historyToken() && <WalletTopUp token={access} items={topUps} accounts={accounts}
      signedIn={!!riderSession()} active={walletOnly} onRefresh={()=>setRefresh(n=>n+1)}/>}
    {!driver && pendingFee>pendingPenalty && <div className="history-fee">Cancellation fees for your next ride <strong>{money(pendingFee-pendingPenalty)}</strong></div>}
    {!driver && pendingPenalty>0 && <div className="history-fee">Dispute penalty for your next ride <strong>{money(pendingPenalty)}</strong></div>}
    {walletOnly && !!rides?.length && <div className="history-wallet-note">Select a trip to review payments, cash top-ups, change, penalties and cancellation charges.</div>}
    {rides?.length===0 && !(walletOnly && topUps.length) && <div className="history-empty">
      <span><History size={30}/></span>
      <h3>{walletOnly ? 'No wallet activity yet' : 'No past rides yet'}</h3>
      <p>{walletOnly ? 'Ask your driver to add your cash change to your wallet.' : driver ? 'Your assigned trips will appear here after they end.' : 'After a ride ends, you can find its receipt here. You can dispute a ride or fare once the trip is complete.'}</p>
    </div>}
    {!!rides?.length && <>
      {driver && <EarningsSummary rides={rides} ratings={ratings} totals={totals}/>}
      <p className="history-caption">{walletOnly ? 'Wallet activity' : 'All trips'} · Most recent first</p>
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
      counterpartScore={selected.status==='completed' && counterpart?.id===choice ? counterpart.score : undefined}
      onUpdate={ride=>{
        setRides(prev=>prev?.map(r=>r.id===ride.id ? ride : r))
        setRefresh(n=>n+1)
        onUpdate(ride)
      }}/>}
  </div>
}

export function RideLibrary({children,history,setHistory,rebook,onRated,latest}) {
  return <>
    <div className="library-tabs" role="group" aria-label="My rides">
      <button aria-pressed={history} onClick={()=>setHistory(true)}><History size={18}/>History</button>
      <button aria-pressed={!history} onClick={()=>setHistory(false)}><Bookmark size={17}/>Saved plans</button>
    </div>
    {history ? <RideHistory onUpdate={onRated} rebook={rebook} latest={latest}/> : <div className="saved-panel">{children}</div>}
  </>
}
