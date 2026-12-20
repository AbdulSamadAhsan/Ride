import {beforeReturn,isRoundTrip,outboundRoute,reservedWaitMinutes,roundTripRoute} from '../shared/round-trip.mjs'
import {ReturnTime} from './RoundTrip.jsx'
import {BookingKind} from './BookingKind.jsx'
import {BookingServices,ServiceDetails} from './BookingServices.jsx'
import {PoolChoice,PoolStatus,poolError} from './Carpool.jsx'
import {poolOffer} from '../shared/pool-price.mjs'
import {BidPicker,CounterOffers} from './Negotiation.jsx'
import {driverOfferSeconds} from '../shared/rules.mjs'
import {bidFare} from '../shared/bids.mjs'
import {serviceError,serviceFare,minimumRentalHours} from '../shared/services.mjs'
import {RiderRouteChange} from './RouteChange.jsx'
import {MeterPanel} from './MeterPanel.jsx'
import {bookingPlan} from './booking-retry.mjs'
import {RepeatBooking,validRepeat} from './RepeatBooking.jsx'
import {currentLanguage,tr} from './language.mjs'
import { MatchChoice } from './Matching.jsx'
import { Itinerary } from './Itinerary.jsx'
import { SwapStops } from './SwapStops.jsx'
import { callSounds } from './callSounds.js'
import { useEffect, useState } from 'react'
import { airportRestricted, canServeAirport, isAirport } from '../shared/airport.mjs'
import { canCancelRide } from '../shared/customer.mjs'
import { calculateFare, estimatePlan, supportsRoute, cityFor } from '../shared/fare.mjs'
import { ArrowLeft, ArrowRight, ArrowUpRight, Bookmark, CalendarPlus, Check, ChevronLeft, CircleCheck, Clock3, Gauge, LoaderCircle, Radio, RotateCcw, Siren, UserRound, X } from 'lucide-react'
import { TripSafety } from './TripSafety.jsx'
import { DriverSafety } from './DriverSafety.jsx'
import { CompletedRideCases } from './TripCases.jsx'
import { RiderEndOtp } from './EndRide.jsx'
import { NearbyRoute } from './NearbyDrivers.jsx'
import { RideMap } from './RideMap.jsx'
import { Car, RideRates } from './Shared.jsx'
import { Arrival } from './Arrival.jsx'
import { DriverMapStatus, useDriverMap } from './DriverLocation.jsx'
import { WalletTip } from './WalletTip.jsx'
import { CashTopUp } from './CashTopUp.jsx'
import { usePickupWaiting } from './Waiting.jsx'
import { CancelDialog, CancellationLimit, CancellationTerms, PromoCode } from './CustomerOptions.jsx'
import { RiderProfile } from './Accounts.jsx'
import { GuestChoice, GuestTrip } from './GuestRide.jsx'
import { CancellationSummary, RiderCharges, RiderFare, PrintReceipt } from './Receipts.jsx'
import { PaymentPlan, useWalletPlan, WalletHold } from './Wallet.jsx'
import { money } from './Earnings.jsx'
import { MyRating, PersonScore, RideRating, useReceiptScores } from './Rating.jsx'
import { countLabel, travelTime, ratesFor, directionsLink, samePlan, timeLabel, tripCalendar, vehicleFor, vehicles } from './rides.js'
import {riderSession} from './rider-scope.mjs'
import { activeRide } from './dispatch.js'
import { PickupInfo, PickupSettings } from './Pickup.jsx'
import { RideChat } from './RideChat.jsx'
import { CallAlertControl } from './VoiceCall.jsx'
import './ride-screen.css'

export const titles = {
  searching:'Searching for a driver',
  accepted:'Ride confirmed',
  arrived:'Your driver is here',
  riding:'Ride in progress',
  completed:'Ride complete',
  cancelled:'Ride cancelled',
  expired:'Search ended',
}

function SearchProgress({ride}) {
  const [start] = useState(()=>performance.now())
  const [now, setNow] = useState(start)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(performance.now()),1000)
    return () => clearInterval(timer)
  },[])
  const continuous=ride.searchStartedAt!=null
  const elapsed=Math.max(0,Math.floor((now-(ride.searchClock ?? start))/1000))
  const remaining=continuous ? 0 : Math.max(0,Math.min(180,Math.ceil((ride.expiresAt-Date.now())/1000)))
  const seconds=continuous ? elapsed : remaining
  const category=vehicleFor(ride.plan.vehicle,ride.category).title
  if(ride.dispatchAt>Date.now())return <div className="rs-search" role="status"><strong>{tr('Scheduled pickup')}</strong><p>We’ll start matching at {timeLabel(ride.dispatchAt)} even if you close Roam. You can cancel for free until then.</p></div>
  return <div className="rs-search">
    <div><Radio size={20}/><strong>{tr(continuous ? 'Time searching' : 'Waiting for a driver')}</strong>
      <span role="timer" aria-live="off">{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</span>
    </div>
    <div className={'rs-progress'+(continuous?' rs-ongoing':'')} aria-hidden><span style={continuous ? undefined : {width:(remaining/180*100)+'%'}}/></div>
    {ride.womenOnly && <p>{tr('Matching only with women drivers who opted in.')}</p>}
    {continuous && elapsed<30 && ride.priority && ride.priority!=='all' && <p>First priority goes to {ride.priority==='nearby'?'the nearest available driver sharing GPS':'your favourite drivers'}.</p>}
    {isRoundTrip(ride.service) ? <p role="status">We’ll keep looking for a {category} driver until someone accepts, you cancel or the return time passes. Cancelling your search is free.</p> :
      continuous && currentLanguage()==='ur' ? <p role="status" dir="rtl" lang="ur">
      {ride.matchRound ? 'ڈرائیور نے سواری منسوخ کر دی۔ ' : ''}آپ کی درخواست ہر {driverOfferSeconds(ride)} سیکنڈ بعد <bdi>{category}</bdi> ڈرائیوروں کو بھیجی جائے گی جب تک کوئی قبول نہ کرے یا آپ منسوخ نہ کریں۔ تلاش منسوخ کرنے کی کوئی فیس نہیں۔
      {!!ride.walletReservedCents && ' تلاش کے دوران والیٹ کی رقم محفوظ رہے گی۔'}
    </p> : continuous ? <p role="status">{ride.matchRound ? 'Your driver cancelled. ' : ''}We’ll keep offering your ride to {category} drivers every {driverOfferSeconds(ride)} seconds until someone accepts or you cancel. You can cancel this search for free.
      {!!ride.walletReservedCents && ' Your wallet credit stays reserved while we search.'}</p>
      : <p>Your request is open to Roam’s {category} drivers. You’ll see their details here when someone accepts.</p>}
  </div>
}

function MeteredTerms({plan,vehicle,edit,disabled}) {
  const airport=canServeAirport(plan.vehicle,vehicle)
  return <section className="pickup-only-terms" aria-label={tr('Metered ride')}>
    <h2><Gauge size={20} aria-hidden/>{tr('No destination set')}</h2>
    <p>{tr('Pay for distance and each started minute, subject to the minimum fare. If GPS is unavailable, you’ll review the driver’s odometer readings before being charged for distance.')}</p>
    {!airport ? <p>{tr('This category cannot drop you off at the airport.')}</p> :
      !!vehicle.riderAirportPercent && !isAirport(plan.pickup) && <p>{tr('Airport drop-off fee')} · {vehicle.riderAirportPercent}%</p>}
    <button type="button" className="text-link" disabled={disabled} onClick={edit}>{tr('Add destination')} <ArrowRight size={16} aria-hidden/></button>
  </section>
}

export function RideScreen({kind:requestedKind='ride',initialBooking,match,setMatch,rentalHours,setRentalHours,changeKind,invitation,signIn,plan:outbound,returnAt,setReturnAt,request, tracking, saved, update, storageError, edit, chooseAgain, confirm, back, close,showRides,rider,editProfile,pickupOptions,setPickupOptions,emergency,shareDialog,guest,chooseGuest,swap,viewActive,draft,resumeDraft}) {
  const {ride,notice:waitingNotice} = usePickupWaiting(tracking ? request.ride : undefined)
  const receiptScores=useReceiptScores(ride)
  const status=ride?.status
  const metered=!!outbound.pickupOnly
  const kind=metered?'ride':requestedKind
  const readingPending=ride?.meter?.mode==='odometer' && !ride.meter.confirmed
  const showEndOtp=status==='riding' && !beforeReturn(ride.service) && (!metered || (ride.meter?.stoppedAt && !readingPending))
  const canRetry = status === 'expired' || status === 'cancelled'
  const roundBooking=(!ride || canRetry) && kind==='roundTrip'
  const plan=roundBooking ? roundTripRoute(outbound) : outbound
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    if(!roundBooking)return
    setNow(Date.now())
    if(outbound.when)return
    const timer=setInterval(()=>setNow(Date.now()),15000)
    return ()=>clearInterval(timer)
  },[roundBooking,outbound.when])
  const [pool,setPool]=useState(()=>invitation?.pool??{mode:initialBooking?.mode??'public'})
  const [bidPercent,setBid]=useState(initialBooking?.bidPercent??100)
  const [parcel,setParcel]=useState({type:'parcel',size:initialBooking?.size??'box'})
  const bidding=kind==='bid',pooling=kind==='pool'
  const service=roundBooking ? {type:'roundTrip',returnAt} : kind==='rental'
    ? {type:'rental',hours:Math.max(rentalHours??0,minimumRentalHours(outbound))} : kind==='parcel'?parcel:undefined
  const [schedule,setSchedule]=useState()
  const repeat=!metered && kind==='ride' && !tracking && plan.when && schedule?.when===plan.when ? schedule.repeat : undefined
  const [checking, setChecking] = useState(false)
  const bookmark=roundBooking || (!canRetry && isRoundTrip(ride?.service))
    ? {...outboundRoute(plan),roundTrip:true} : bookingPlan(plan)
  const sameBookmark=p=>!!p.roundTrip===!!bookmark.roundTrip && samePlan(p,bookmark)
  const isSaved = saved.some(sameBookmark)
  const reached = ride?.reachedStops ?? 0
  const searching = status === 'searching'
  const driver = ride && activeRide(ride) && ride.driver
  const shownDriver = status==='completed' ? ride.driver : driver
  const officeMatch=driver && (ride.assignedByAdmin || ride.adminOfferAccepted)
  const driverMap=useDriverMap(driver ? ride : undefined)
  // Retrying starts a new booking. Active rides keep their original charges.
  const booking = !ride || canRetry
  const selectedService=booking ? service : ride.service
  const hourly = selectedService?.type==='rental'
  const vehicle = vehicleFor(plan.vehicle,booking ? undefined : ride.category)
  const airportUnavailable = booking && airportRestricted(plan,vehicles[plan.vehicle])
  const unavailableCityFare = booking && !supportsRoute(plan,vehicles[plan.vehicle])
  const needsChoice = booking && (unavailableCityFare || airportUnavailable || !vehicles[plan.vehicle] || vehicle.seats < plan.riders)
  const estimate = booking && !needsChoice ? (bidding ? bidFare(plan,ratesFor(plan),bidPercent) :
    serviceFare(plan,ratesFor(plan),service)) : undefined
  const payment = useWalletPlan(request.active ? undefined : estimate, request.walletVersion, !!guest, plan.vehicle,
    !metered&&kind==='ride'&&!repeat&&plan.riders>1?plan.riders:0,pooling?poolOffer:undefined,
    !draft ? initialBooking?.splitCount : undefined)
  const selectionError=kind!=='ride'&&kind!=='intercity'&&!roundBooking&&guest?'Choose Myself to book this service.':
    bidding&&plan.when?'Choose Pickup now to make a fare offer.':undefined
  const issue=selectionError || (pooling?poolError(pool,plan):serviceError(service,outbound,now))
  const waitingForPool=searching&&ride.pool&&!ride.pool.matched&&!ride.pool.solo
  const sending=booking ? kind==='parcel' : ride?.service?.type==='parcel'
  const confirmText=roundBooking?'Confirm round trip':pooling?'Confirm shared ride':bidding?'Send fare offer':
    kind==='rental'?'Confirm rental':sending?'Confirm delivery':
    repeat?'Confirm schedule':plan.intercity?'Confirm city-to-city ride':metered?'Confirm metered ride':guest?'Confirm guest ride':'Confirm ride'
  const changePassenger = (next) => {
    // A tip and wallet choice belong only to the passenger who was selected.
    if (next?.name !== guest?.name || next?.phone !== guest?.phone) payment.resetPassenger()
    chooseGuest(next)
  }
  const reviewedFare = payment.fare ?? estimate
  const canSubmit = !issue && !request.busy && payment.ready && !payment.tip?.error && validRepeat(plan.when,repeat)
  const submit = () => {
    if (!canSubmit) return
    callSounds.prime()
    confirm({...payment.choice,...match,...(service&&{service}),
      ...(roundBooking && {expectedWaitMinutes:reservedWaitMinutes(outbound,returnAt,now)}),
      ...(pooling&&{pool}),...(bidding&&{bidPercent}),...(repeat && {repeat:{...repeat,expectedCents:estimate.totalCents}}),
      priority:match.priority==='favourite'&&!payment.favourites?'all':match.priority})
  }
  const { km, minutes } = estimate ?? estimatePlan(plan)
  const charges = reviewedFare ?? {
    bidPercent:ride?.bidPercent, adjustmentCents:ride?.adjustmentCents,
    promoCode:ride?.quotePromoCode, discountCents:ride?.quoteDiscountCents, priorFeeCents:ride?.quotePriorFeeCents,
    priorPenaltyCents:ride?.quotePriorPenaltyCents,
    bookingTipCents:ride?.quoteTipCents,
    subtotalCents:ride?.quoteSubtotalCents,
    commissionCents:ride?.quoteCommissionCents, commissionPercent:ride?.quoteCommissionPercent,
    gstCents:ride?.quoteGstCents, gstPercent:ride?.quoteGstPercent,
    insuranceCents:ride?.quoteInsuranceCents, insurancePercent:ride?.quoteInsurancePercent,
    airportCents:ride?.quoteAirportCents, airportPercent:ride?.quoteAirportPercent,
    returnWaitCents:ride?.returnWaitCents,returnWaitMinutes:ride?.returnWaitMinutes,
    waitingCents:ride?.waitingCents, waitingMinutes:ride?.waitingMinutes,
  }
  const previewOnly = !tracking && request.active
  const title = ride?.queuedDriver?'Next in line':waitingForPool?'Waiting for a co-rider':status ? titles[status] : previewOnly ? 'Route preview' : 'Confirm your ride'
  const showNearby=(!!estimate && !request.active) ||
    (searching && !ride.queuedDriver && !waitingForPool && !(ride.dispatchAt>Date.now()))
  const canCancel = canCancelRide(status)
  const validTime = !plan.when || plan.when > Date.now()
  const priceLabel = metered ? tr(status!=='riding' ? 'Minimum total' : readingPending ? ride.meter.proposal ? 'Proposed fare':'Before distance' : ride.meter?.stoppedAt ? 'Meter stopped' : 'Meter so far') :
    roundBooking ? 'Travel fare' : hourly ? 'Estimate' : canRetry ? 'New fare' : isRoundTrip(ride?.service) ? 'Estimate' : status==='arrived' && vehicle.waitPerMinuteCents ? 'Fare so far' : 'Trip fare'

  useEffect(() => {
    setChecking(false)
    window.scrollTo({top:0,behavior:'instant'})
    document.getElementById('ride-title')?.focus({preventScroll:true})
  }, [status,ride?.matchRound])

  return <main className="ride-page">
    <div className="rs-layout wrap">
      <div className="rs-side">
        <div className="rs-tools">
          <button onClick={back} disabled={request.busy} aria-label={tr('Go back')}>
            <ArrowLeft size={18}/>{tr(tracking ? 'Home' : 'Back')}
          </button>
          <button onClick={() => update(isSaved ? saved.filter(p => !sameBookmark(p)) : [bookmark,...saved])}
            aria-label={isSaved ? 'Saved to My rides' : 'Save ride plan'} aria-pressed={isSaved}>
            {isSaved ? <Check size={17}/> : <Bookmark size={17}/>}{tr(isSaved ? 'Saved' : 'Save plan')}
          </button>
        </div>
        {storageError && <p role="alert" className="error">{storageError}</p>}
        <div className="rs-head" aria-live="polite">
          {driver && <span className="rs-check"><CircleCheck size={26}/></span>}
          <h1 tabIndex={-1} id="ride-title">{tr(title)}</h1>
        </div>
        {estimate && plan.intercity && <p className="rs-note"><strong>City to city · {cityFor(plan.pickup)} → {cityFor(plan.dropoff)}</strong><br/>Fixed one-way fare. You can’t add stops or change the destination after booking.</p>}
        {estimate && !request.active && <>
          {metered ? <MeteredTerms plan={plan} vehicle={vehicle} edit={edit} disabled={request.busy}/> :
            <BookingKind value={kind} disabled={request.busy} onChange={changeKind}/>}
          {selectionError&&<p className="rs-note" role="alert">{selectionError}</p>}
          {pooling&&<PoolChoice value={pool} onChange={setPool} plan={plan} disabled={request.busy}/>}
          {pooling&&!riderSession()&&<button type="button" className="secondary" onClick={signIn}>Sign in for carpools</button>}
          {bidding&&<BidPicker value={bidPercent} onChange={setBid} plan={plan} category={ratesFor(plan)} disabled={request.busy}/>}
          {roundBooking && <ReturnTime outbound={outbound} now={now} category={ratesFor(plan)} returnAt={returnAt}
            total={reviewedFare.totalCents} onChange={setReturnAt} disabled={request.busy}/>}
          {sending && initialBooking?.kind==='parcel' && !parcel.confirmed &&
            <p className="rs-note">Enter the parcel and recipient details again and confirm permission to share them.</p>}
          {service&&!roundBooking&&<BookingServices value={service} onChange={sending?setParcel:next=>setRentalHours(next.hours)} plan={plan} disabled={request.busy}/>}
        </>}
        {ride&&!canRetry&&<>
          <PoolStatus ride={ride}/>
          <ServiceDetails ride={ride}/>
          {searching&&<CounterOffers ride={ride} token={request.token} refresh={request.retry} disabled={request.busy}/>}
          {ride.queuedDriver&&<div className="rs-draft" role="status">
            <strong>{ride.queuedDriver.name} accepted your pickup</strong>
            <p>Your driver is finishing another trip. You can cancel for free until they finish. We’ll show their pickup estimate when available.</p>
          </div>}
        </>}
        {ride?.repeat && <p className="rs-note">{ride.repeat.frequency==='daily'?'Daily':'Weekly'} ride {ride.repeat.number} of {ride.repeat.count} · <button className="text-link" onClick={showRides}>Manage upcoming rides</button></p>}
        {ride && activeRide(ride) && <TripSafety key={ride.id+':'+(ride.matchRound??0)} ride={ride} change={request.shareTrip} emergency={emergency} dialog={shareDialog}/>}
        {metered && status==='riding' && <MeterPanel ride={request.ride} token={request.token} refresh={request.retry} disabled={request.busy}/>}
        {driver && !metered && !ride.pool && !sending && !isRoundTrip(ride.service) && !ride.bidPercent && <RiderRouteChange key={'route-'+ride.id+':'+(ride.matchRound??0)} ride={request.ride} token={request.token} refresh={request.retry} disabled={request.busy}/>}
        {driver && <DriverMapStatus tracking={driverMap} riding={!metered && status==='riding'}/>}
        {waitingNotice}
        {previewOnly && <div className="rs-draft" role="status">
          <strong>You already have an active ride</strong>
          <p>This route hasn’t been booked. You can review it again after your active ride ends.</p>
        </div>}
        {draft && <div className="rs-draft" role="status">
          {canRetry ? <>Your edited route is below. Review the new fare and stop order before searching again.</> :
            <><strong>Your edited route is separate</strong>
              <p>This ride keeps its original stops. Your next route is still available.</p>
              <button type="button" className="text-link" disabled={request.busy} onClick={resumeDraft}>Return to edited route <ArrowRight size={16}/></button></>}
        </div>}
        {ride && status === 'completed' && <CompletedRideCases key={'reports-'+ride.id} ride={ride}/>}
        {showEndOtp && <RiderEndOtp key={'otp-'+ride.id+':'+(ride.routeVersion??0)} id={ride.id} guest={ride.guest} recipient={ride.service?.recipient}/>}
        {ride && !canRetry && <GuestTrip ride={ride}/>}
        {(!tracking || canRetry) && !request.active && (kind==='ride'||kind==='intercity'||roundBooking||guest) && <GuestChoice guest={guest} update={changePassenger} disabled={request.busy}/>}
        {ride && searching && !waitingForPool && !ride.queuedDriver && <SearchProgress ride={ride}/>}
        {ride && searching && <CallAlertControl disabled={request.busy}/>}
        {ride && canRetry && <CancellationSummary ride={ride}/>}
        {canRetry && <p className="rs-note">{status === 'expired'
          ? ride.driver ? 'This trip expired after a driver was assigned. Check My rides or contact support if you need help.'
            : ride.matchRound ? 'No replacement driver accepted in time. You can search again.' : 'No driver accepted this request. Try searching again.'
          : 'This request is closed. You can search again when you’re ready.'}</p>}
        {status === 'completed' && (ride?.fare ? <RiderFare ride={ride} fare={ride.fare} forGuest={!!ride.guest}/> :
          <p className="rs-note">Your driver marked this trip complete. Thanks for riding with Roam.</p>)}
        {status==='completed' && <WalletTip ride={ride}/>}
        {status==='completed' && ride.fare && <PrintReceipt ride={ride}/>}
        {ride && status==='completed' && <CashTopUp key={ride.id} ride={ride}/>}
        {shownDriver && <div className="rs-driver">
          <span className="rs-initial">{shownDriver.name.slice(0,1).toUpperCase()}</span>
          <div className="rs-identity">
            <div><strong>{shownDriver.name}</strong><PersonScore score={receiptScores?.other ?? ride.driverScore} role="driver"/></div>
            <small>{shownDriver.car}</small>
          </div>
          <b>{shownDriver.plate}</b>
        </div>}
        {ride?.driver && <DriverSafety key={'safety-'+ride.id+'-'+(ride.matchRound ?? 0)} ride={ride}/>}
        {officeMatch && status !== 'riding' && <div className="rs-draft" role="status">
          <strong>{ride.adminOfferAccepted
            ? (ride.matchRound ? 'Your new driver' : 'Your driver') + ' accepted an offer from Roam admin.'
            : ride.matchRound ? 'Roam admin assigned a new driver.' : 'Roam admin assigned your driver.'}</strong>
          <p>{sending ? 'Check the driver and plate before handing over the parcel.' : ride.guest ? 'Ask your passenger to check the vehicle and plate.' : 'Check the vehicle and plate before getting in.'}
            {!!ride.matchRound && <> Any earlier trip link has ended.{ride.pinRequired && ' Use the new start PIN.'}</>}</p>
        </div>}
        {driver && !officeMatch && status !== 'riding' && !!ride.matchRound && <p className="rs-note" role="status">
          A new driver accepted your ride. Check the new plate{ride.pinRequired ? ' and use the new start PIN' : ''}. Any earlier trip link has ended.
        </p>}
        {driver && !officeMatch && status !== 'riding' && !ride.matchRound && !sending && <p className="rs-note">{ride.guest
          ? 'Ask your passenger to check the vehicle and plate before getting in.'
          : status === 'arrived'
            ? 'Check the vehicle and plate before getting in.'
            : plan.when ? 'Your driver accepted the scheduled pickup.' : 'Your driver accepted your request. Check the vehicle and plate before getting in.'}</p>}
        {ride && status === 'accepted' && <Arrival ride={ride}/>}
        {ride && <PickupInfo key={ride.matchRound??0} ride={ride}/>}
        {ride && driver && <RideChat role="rider" ride={ride} send={request.send}
          onOpenChange={request.setChatOpen} disabled={request.busy}/>}
        {needsChoice && <p className="rs-note" role="status">{unavailableCityFare ? 'The city fare for this category is no longer available. Choose another ride.' : airportUnavailable ? 'This category is unavailable for airport trips. Check the available ride types.'
          : 'Choose a different ride type with space for '+countLabel(plan.riders)+'.'}</p>}
        {!needsChoice && status !== 'completed' && <div className="fare review" style={{backgroundColor:vehicle.color}}>
          <Car index={plan.vehicle} template={vehicle.template}/>
          <span>{vehicle.title}<small>{metered ? tr('Metered ride') : <>{travelTime(minutes,plan.intercity)} · {km} km</>}</small></span>
          <div className="rs-price" aria-live="polite"><b>{money(reviewedFare?.totalCents ?? ride?.quoteCents ?? calculateFare(plan,ride?.category).totalCents)}</b><small>{priceLabel}</small></div>
          {estimate ? <RideRates category={ratesFor(plan)}/> : metered && <RideRates category={vehicle}/>}
        </div>}
        {!needsChoice && charges.subtotalCents !== undefined && <dl className="customer-tax">
          {estimate && estimate.minimumCents > 0 && <div><dt>Minimum fare adjustment</dt><dd>+{money(estimate.minimumCents)}</dd></div>}
          <RiderCharges fare={charges}/>
        </dl>}
        {estimate && !request.active && !pooling && <PromoCode plan={payment} disabled={request.busy}/>}
        <Itinerary plan={plan} reached={ride?.reachedStops}/>
        {booking && !metered && <SwapStops names={outbound.stops?.map(stop=>stop.name) ?? []} destination={outbound.dropoff.name} swap={swap}
          disabled={request.busy} summary={reviewedFare && `Updated trip · ${minutes} min · ${km} km · ${money(reviewedFare.totalCents)}`}/>}
        <div className="rs-meta">
          <span><Clock3 size={17}/>{ride?.fare ? timeLabel(ride.expiresAt) : timeLabel(plan.when)}</span><i/>
          <span><UserRound size={17}/>{sending?'Parcel':countLabel(plan.riders)}</span>
          {(!tracking || canRetry) && <button className="text-link" onClick={edit} disabled={request.busy}>{tr('Edit')}</button>}
        </div>
        {!tracking && !request.active && !guest && <RiderProfile value={rider} edit={editProfile}/>}
        {(!tracking || canRetry) && !request.active && !needsChoice && !pooling &&
          <PickupSettings forGuest={!!guest} value={pickupOptions} update={setPickupOptions}/>}
        {estimate && !request.active && <MatchChoice choice={match} change={setMatch} scheduled={!!plan.when} favourites={payment.favourites}/>}
        {plan.when>Date.now()+900000 && match.autoDispatch && estimate && !request.active && <p>Matching starts automatically 15 minutes before pickup. Your wallet balance stays reserved until cancellation or payment.</p>}
        {reviewedFare && !request.active && <PaymentPlan plan={payment} total={reviewedFare.totalCents} disabled={request.busy} waitingEnabled={!!vehicle.waitPerMinuteCents} returnWaiting={roundBooking} hourly={hourly} parcel={sending} metered={metered}/>}
        {!metered && kind==='ride' && estimate && !tracking && !request.active && !!plan.when && <RepeatBooking plan={plan} value={repeat}
          onChange={value=>setSchedule({when:plan.when,repeat:value})} estimate={estimate} fare={reviewedFare}
          disabled={request.busy} useWallet={payment.choice.useWallet} forGuest={!!guest}/>}
        {ride && <WalletHold ride={ride}/>}
        {request.error && <div className="error" role="alert">{tr(request.error)} {tracking && request.active &&
          <button className="text-link" onClick={request.retry}>{tr('Reconnect')}</button>}</div>}
        {roundBooking && !request.active && <p className="rs-note">{issue ?? 'You can return early. We’ll adjust the fare when the ride ends. Pay any waiting charge in cash.'}</p>}
        {estimate && !request.active && <CancellationTerms category={vehicle} parcel={sending}/>}
        {!!reviewedFare?.bookingTipCents && <div className="tip-total" aria-live="polite"
          lang={currentLanguage()} dir={currentLanguage()==='ur'?'rtl':'ltr'}>
          {tr(metered?'Minimum including tip':'Total including tip')} <strong><bdi>{money(reviewedFare.totalCents)}</bdi></strong>
        </div>}
        {needsChoice && <button className="primary" disabled={request.busy} onClick={validTime ? chooseAgain : edit}>
          {!validTime ? 'Change pickup time' : 'Choose another ride'} <ArrowRight size={19}/>
        </button>}
        {previewOnly && <button className="secondary" disabled={request.busy} onClick={viewActive}>
          {tr('View active request')} <ArrowRight size={19}/>
        </button>}
        {!tracking && !request.active && !needsChoice && <>
          <button className="primary" disabled={!canSubmit} onClick={submit}>
            {request.busy ? <><LoaderCircle size={19} className="spin"/>{tr('Sending request…')}</> :
              <>{tr(confirmText)} <ArrowRight size={20}/></>}
          </button>
          <p className="rs-disclaimer">{roundBooking?'If no driver accepts by your return time, the request expires and any wallet hold is released.':sending?'Check the vehicle and driver before handing over your parcel. Only share the end OTP when the recipient has received it.':pooling?'Your route is fixed. Each booking has its own payment and end OTP. Pickup PINs are unavailable for carpools.':tr('The search continues even if you close Roam, until a registered driver accepts or you cancel. Check the vehicle and plate before boarding.')}</p>
        </>}
        {ride && (status === 'accepted' || status === 'arrived') && <CancellationLimit ride={ride}/>}
        {canCancel && <button className="secondary rs-cancel" onClick={() => setChecking(true)} disabled={request.busy}>
          <X size={18}/>{tr(searching ? 'Cancel search' : 'Cancel ride')}
        </button>}
        {status === 'riding' && !(beforeReturn(ride.service) && ride.service.waitingSince) && !!plan.stops?.length && <strong role="status" className="next-destination">
          {plan.stops[reached] ? 'Next stop · ' + plan.stops[reached].name : 'Final destination · ' + plan.dropoff.name}
        </strong>}
        {showEndOtp && !ride?.guest && !sending && <p className="rs-note">{tr('At your final destination, tap Show OTP above. Give the driver the six digits in person to complete your ride.')}</p>}
        {ride && status === 'completed' && <>
          {receiptScores?.own && <MyRating score={receiptScores.own}/>}
          <RideRating key={ride.id} ride={ride} scores={receiptScores} onRated={request.onRated}/>
          <button className="primary" onClick={close}>{tr('Done')} <Check size={18}/></button>
          <button className="past-rides-link text-link" onClick={showRides}>{tr('View past rides')}</button>
        </>}
        {canRetry && !needsChoice && <button className="primary" disabled={validTime ? !canSubmit : request.busy} onClick={validTime ? submit : edit}>
          <RotateCcw size={18}/>{!validTime ? 'Change pickup time' : tr('Search again')}
        </button>}
        {(!tracking || canRetry || (plan.when && driver)) && (!metered || plan.when) && <div className="rs-links">
          {!metered && (!tracking || canRetry) && <a href={directionsLink(plan)} target="_blank" rel="noreferrer">View route in Google Maps <ArrowUpRight size={16}/></a>}
          {plan.when && (!roundBooking || !issue) && <a href={tripCalendar(plan,selectedService?.returnAt,selectedService?.hours)} download="roam-reminder.ics"><CalendarPlus size={16}/>Add to calendar</a>}
        </div>}
        {ride && <div className="rs-id">Ride reference · {ride.id.slice(0,8).toUpperCase()}</div>}
      </div>
      <section aria-label="Your route" className="rs-map">
        {showNearby ? <NearbyRoute plan={plan} searching={searching} searchingId={searching?ride.id:undefined}
          womenOnly={match?.womenOnly} onRoad={driverMap.setRoad}/> :
          <RideMap plan={plan} searching={searching} driverPosition={driverMap.point} onRoad={driverMap.setRoad}/>}
      </section>
    </div>
    {checking && canCancel && <CancelDialog request={request} searching={searching} close={()=>setChecking(false)}/>}
  </main>
}

export function Recover({request,close,emergency}) {
  return <main className="ride-page rs-recover">
    {request.active && <LoaderCircle size={30} className="spin"/>}
    <h2>{request.active ? 'Checking your ride' : 'Request unavailable'}</h2>
    <button className="trip-sos" aria-haspopup="dialog" onClick={emergency}><Siren size={20} aria-hidden="true"/>{tr('Emergency SOS')}</button>
    {request.error && <p role="alert">{request.error}</p>}
    {request.active && request.error && <button className="secondary" onClick={request.retry}>{tr('Retry')}</button>}
    <button className="text-link" onClick={close}><ChevronLeft size={18}/>{tr('Back home')}</button>
  </main>
}
