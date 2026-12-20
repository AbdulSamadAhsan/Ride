import {Deliveries} from './RoamServices.jsx'
import {beforeReturn,isRoundTrip} from '../shared/round-trip.mjs'
import {pickupOpensAt} from '../shared/arrival.mjs'
import {appendProgress,describeProgress,nextProgress,progressKey,readProgress,storeProgress,syncProgress} from './trip-sync.mjs'
import NoShow from './NoShow.jsx'
import DriverRewards from './DriverRewards.jsx'
import DriverShifts from './DriverShifts.jsx'
import Incidents from './Incidents.jsx'
import {BusDriver} from './BusDriver.jsx'
import {PoolStatus} from './Carpool.jsx'
import {NextRide} from './NextRide.jsx'
import {DriverCounter} from './Negotiation.jsx'
import {ServiceDetails} from './BookingServices.jsx'
import {DriverRouteChange} from './RouteChange.jsx'
import {currentLanguage,tr} from './language.mjs'
import { Itinerary, directions } from './Itinerary.jsx'
import { DriverTools, useDriverTools } from './DriverTools.jsx'
import { RideAlerts } from './RideAlerts.jsx'
import { DriverDemand } from './DriverDemand.jsx'
import { sortedOffers } from './DriverTools.mjs'
import { callSounds } from './callSounds.js'
import { useDriverBell } from './DriverBell.jsx'
import { isOffline, offlineKey, rememberAvailability, setDriverAvailability } from './driver-online.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Check, Clock3, History, LogOut, MapPinned, Navigation, Pencil, Power, RefreshCw, ShieldCheck, UserRound } from 'lucide-react'
import { Car, Logo, Modal, Help, HelpButton, RideRates } from './Shared.jsx'
import { RoleSwitch } from './Accounts.jsx'
import { Avatar } from './Avatar.jsx'
import { ProfileEditor } from './ProfileEditor.jsx'
import { DriverMatching } from './Matching.jsx'
import { DriverDocuments } from './DriverDocuments.jsx'
import { VehicleButton, DriverVehicles } from './DriverVehicles.jsx'
import { driverKey, loadDriver, publicDriver, rememberAccount, restoreAccount, sameProfile, signOut } from './profiles.js'
import { DriverSignIn } from './DriverSignIn.jsx'
import { ReceiptDialog, RideHistory } from './Receipts.jsx'
import { DriverEarnings, money } from './Earnings.jsx'
import { WalletHold } from './Wallet.jsx'
import { AccountRating, PersonScore } from './Rating.jsx'
import { mergeReceipt } from './receipt-updates.mjs'
import { ShareArrival } from './Arrival.jsx'
import { ShareDriverLocation } from './DriverLocation.jsx'
import { DriverMeter, MeterStart, MeterTerms, meterPosition } from './DriverMeter.jsx'
import { Bulletin } from './Bulletin.jsx'
import { usePickupWaiting } from './Waiting.jsx'
import { PickupInfo, StartPin } from './Pickup.jsx'
import { FinishRide } from './EndRide.jsx'
import { DriverFunds } from './DriverFunds.jsx'
import { PassengerReport } from './DriverSafety.jsx'
import { DriverCases } from './TripCases.jsx'
import { RideChat } from './RideChat.jsx'
import { countLabel, timeLabel, vehicleFor, vehicles } from './rides.js'
import { calculateFare, estimateTrip, routePoints } from '../shared/fare.mjs'
import { dispatch, DispatchError, updateCall } from './dispatch.js'
import './driver.css'

function message(error) {
  return error instanceof Error ? error.message : 'Could not reach Roam. Check your connection and try again.'
}

const offerKey=ride=>ride.id+'.'+(ride.matchRound ?? 0)+'.'+(ride.offerRound ?? 0)+'.'+(ride.manualOfferId??'')+'.'+(ride.pool?.revision??'')

const steps = {
  searching: { title: 'Ride request', label: 'Accept ride', command: 'accept' },
  accepted: { title: 'Head to pickup', label: 'Mark arrived', command: 'arrive' },
  arrived: { title: 'At the pickup', label: 'Start ride', command: 'start' },
  riding: { title: 'Ride in progress' },
}

function Deadline({until,compact=false}) {
  const remaining = () => Math.max(0,Math.ceil((until-performance.now())/1000))
  const [seconds,setSeconds] = useState(remaining)
  useEffect(() => {
    let timer
    const tick=()=>{
      clearTimeout(timer)
      const left=remaining()
      setSeconds(left)
      if (left) timer=window.setTimeout(tick,Math.max(1,until-performance.now()-(left-1)*1000))
    }
    tick()
    document.addEventListener('visibilitychange',tick)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',tick)}
  },[until])
  if (compact) return <span className="dr-seconds" aria-hidden>{seconds}s</span>
  return <span className={'dr-countdown'+(seconds<=10?' dr-urgent':'')} role="timer" aria-live="off">
    <Clock3 size={14} aria-hidden/>{currentLanguage()==='ur' ? 'قبول کرنے کے لیے '+seconds+' سیکنڈ' : seconds+'s to accept'}
  </span>
}

function PendingUpdates({queue,ride,save,discard,retry,busy}) {
  const panel=useRef(null)
  useEffect(()=>{
    if(ride && !document.hidden)panel.current?.scrollIntoView({block:'nearest'})
  },[queue.steps.length])
  const next=nextProgress(ride,queue)
  const nextLabel=next==='start'?'Save ride start':typeof next==='number'?'Save stop '+next+' · '+ride.plan.stops[next-1].name:null
  return <section ref={panel} className="dr-sync" aria-label="Saved trip updates">
    <strong>{busy?'Syncing trip updates…':'Saved on this device · waiting to sync'}</strong>
    <p role="status">#{queue.id.slice(0,8).toUpperCase()} · {describeProgress(queue)}</p>
    <p>Updates sync automatically when you reconnect. Roam uses the time it confirms each step.
      {!nextLabel && ' Reconnect before the next step.'}</p>
    {nextLabel && <button className="secondary" disabled={busy} onClick={()=>save(next)}>{nextLabel}</button>}
    <div>
      <button className="text-link" disabled={busy} onClick={retry}>Sync now</button>
      <button className="text-link" disabled={busy} onClick={discard}>Discard unsent updates</button>
    </div>
  </section>
}

function PickupAction({ride,act,pending}) {
  const {status,plan,id,serverNow}=ride
  const opens=pickupOpensAt(plan)
  // Follow dispatch time on phones with a skewed clock. Wake at the boundary
  // even if polling disconnects, so eligible offline actions remain available.
  const deadline=useMemo(()=>performance.now()+opens-(serverNow??Date.now()),[opens,serverNow])
  const [,wake]=useState(0)
  const locked=opens>0 && performance.now()<deadline
  useEffect(()=>{
    if(!locked)return
    let timer
    function check() {
      clearTimeout(timer)
      const delay=deadline-performance.now()
      if(delay>0)timer=window.setTimeout(check,Math.min(2_147_483_647,Math.ceil(delay)))
      else wake(n=>n+1)
    }
    check()
    document.addEventListener('visibilitychange',check)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',check)}
  },[locked,deadline])
  if(locked)return <p className="dr-hint" role="status">
    You can mark arrival and start the ride from {timeLabel(opens)}, 15 minutes before pickup.
  </p>
  if(status==='arrived' && plan.pickupOnly)return <MeterStart key={ride.id} ride={ride} act={act} pending={pending}/>
  if(status==='arrived' && ride.pinRequired)return <StartPin pending={pending} start={pin=>act('start',id,pin)}/>
  return <button className="primary" disabled={pending} onClick={()=>act(steps[status].command,id)}>
    {pending ? 'Updating…' : <>{tr(steps[status].label)} <ArrowRight size={19}/></>}
  </button>
}

function RequestCard({ ride:bookedRide, savedUpdates, pending, act, chat, auth, refresh, plate, asNext }) {
  const [confirm, setConfirm] = useState()
  const {ride,notice:waitingNotice} = usePickupWaiting(bookedRide,true)
  const { status, plan } = ride
  if (status === 'cancelled' || status === 'completed' || status === 'expired') return null
  const step = steps[status]
  const open = status === 'searching'
  const parcel = ride.service?.type==='parcel'
  const readingPending=ride.meter?.mode==='odometer' && !ride.meter.confirmed
  const vehicle = vehicleFor(plan.vehicle,ride.category)
  const reached = ride.reachedStops ?? 0
  const nextStop = status === 'riding' && plan.stops?.[reached]
  const turnaround = nextStop && isRoundTrip(ride.service) && reached+1===plan.stops.length
  const awaitingReturn = status==='riding' && beforeReturn(ride.service)
  const estimate = open || plan.pickupOnly ? null : estimateTrip(routePoints(plan))
  const scheduled = plan.when !== null && plan.when > Date.now()
  return <article className="dr-card">
    <div className="dr-title">
      <h3>{asNext==='reserved' ? 'Next pickup' : open && ride.manualOfferId ? 'Admin offer' : scheduled && status === 'accepted' ? 'Scheduled pickup' : tr(step.title)}</h3>
      {open && asNext!=='reserved' && (ride.renewing ? <span className="dr-countdown">{tr('Checking availability…')}</span> : <Deadline until={ride.until}/>)}
    </div>
    <div className="dr-reference">Ride reference · {ride.id.slice(0,8).toUpperCase()}</div>
    {!open && (ride.assignedByAdmin || ride.adminOfferAccepted) && <p role="status" className="dr-hint">
      {ride.adminOfferAccepted ? 'You accepted a ride offered by Roam admin.' : 'Roam admin assigned this ride to you.'}
      {status==='accepted' && ' Check the pickup and vehicle before heading out.'}
    </p>}
    {waitingNotice}
    <ServiceDetails ride={ride} driver/>
    {ride.pool&&<PoolStatus ride={ride} driver/>}
    {ride.splitFare&&<p className="dr-hint">Split fare · Each passenger can pay separately at drop-off.</p>}
    {!open && auth && !plan.pickupOnly && <DriverRouteChange ride={bookedRide} auth={auth} refresh={refresh} disabled={pending}/>}
    <div className="dr-person">
      <div className="dr-rider"><UserRound size={18}/>{!open && (ride.guest?.name || ride.riderName) || (parcel?'Sender':'Rider')}</div>
      <PersonScore score={ride.riderScore} role="rider"/>
      {!open && auth && <PassengerReport key={ride.id} auth={auth} ride={ride}/>}
    </div>
    {!open && ride.guest && <div className="dr-guest">
      <p>Passenger · <strong>{ride.guest.name}</strong><br/>Booked by {ride.riderName || 'another rider'}. The booker handles chat and calls and can share the end OTP with the passenger at drop-off.</p>
      {ride.guest.phone && <a className="secondary" href={'tel:'+ride.guest.phone}>Call passenger · {ride.guest.phone}</a>}
    </div>}
    <div className="dr-meta">
      <span><Clock3 size={16}/>{timeLabel(plan.when)}</span>
      <span><UserRound size={16}/>{parcel?'No passengers':countLabel(plan.riders)}</span>
      <span>{vehicle.title}</span>
    </div>
    <Itinerary plan={plan} approximate={open} reached={ride.reachedStops}/>
    {plan.pickupOnly && <MeterTerms ride={ride}/>}
    {status === 'accepted' && auth && <ShareArrival ride={ride} auth={auth}/>}
    {!open && auth && <ShareDriverLocation key={offerKey(ride)} ride={ride} auth={auth}/>}
    {!open && <PickupInfo ride={ride} driver/>}
    {!open && chat && <RideChat role="driver" ride={ride} disabled={pending} {...chat}/>}
    {(estimate || ride.quoteCents !== undefined) && <div className="dr-estimate">
      <span>{plan.pickupOnly ? tr(status!=='riding' ? 'Minimum rider fare' : readingPending ? ride.meter.proposal ? 'Proposed fare':'Before distance' : ride.meter?.stoppedAt ? 'Meter stopped' : 'Meter so far') :
        estimate ? 'Estimated ' + estimate.minutes + ' min · ' + estimate.km + ' km' :
        ride.service?.type==='rental' ? 'Rental estimate' : isRoundTrip(ride.service) ? 'Travel fare' : 'Rider total'}
        {ride.quoteCommissionCents !== undefined && <small>Rider commission {money(ride.quoteCommissionCents)}</small>}
        {ride.quoteGstCents !== undefined && <small>Rider GST {money(ride.quoteGstCents)}</small>}
        {ride.quoteInsuranceCents !== undefined && <small>Rider insurance {money(ride.quoteInsuranceCents)}</small>}
        {!!ride.returnWaitCents && <small>Return wait · {ride.returnWaitMinutes} min · {money(ride.returnWaitCents)}</small>}
        {!!ride.waitingCents && <small>Pickup waiting · {ride.waitingMinutes} min · {money(ride.waitingCents)}</small>}
        {!!ride.quoteDiscountCents && <small>Roam discount −{money(ride.quoteDiscountCents)}</small>}
        {!!ride.quoteTipCents && <small>{tr('Tip included')} · {money(ride.quoteTipCents)}</small>}
        {!!ride.quotePriorFeeCents && <small>Earlier fees {money(ride.quotePriorFeeCents)}</small>}
        {ride.quoteAirportCents !== undefined && <small>Rider airport fee{ride.quoteAirportPercent !== undefined && <> · {ride.quoteAirportPercent}%</>} <span className="dr-airport-amount">{money(ride.quoteAirportCents)}</span></small>}
      </span>
      <strong>{money(ride.quoteCents ?? calculateFare(plan,ride.category).totalCents)}</strong>
    </div>}
    {!open && <WalletHold ride={ride} driver/>}
    {open ? <div className="dr-offer">
      {/* Offer locations are approximate. Always use the terms locked at booking. */}
      <RideRates category={vehicle} driver/>
      <DriverEarnings offer amounts={ride.earnings} subtotalCents={ride.quoteSubtotalCents ?? ride.quoteCents}/>
    </div> : ride.earnings && <DriverEarnings amounts={ride.earnings} subtotalCents={ride.quoteSubtotalCents ?? ride.quoteCents}/>}
    {scheduled && (open || status === 'accepted') && <p className="dr-hint">
      To return for this scheduled pickup, sign in with the same driver account.
    </p>}
    {!open && !(plan.pickupOnly && status==='riding') && <a target="_blank" rel="noreferrer" className="secondary"
      href={directions(plan,status === 'riding',reached)}>
      <Navigation size={17}/>{nextStop ? 'Directions via stops' : 'Directions to ' + (status === 'riding' ? 'destination' : 'pickup')}
    </a>}
    {savedUpdates || <>
    {nextStop && <>
      <strong className="next-destination">Next stop · {nextStop.name}</strong>
      <button className="secondary" disabled={pending} onClick={()=>act('stopReached',ride.id)}>
        <Check size={17}/>{turnaround?'Mark arrival and start waiting':'Mark stop '+(reached+1)+' reached'}
      </button>
    </>}
    {status === 'arrived' && !ride.pinRequired && !plan.pickupOnly && <p className="dr-hint">{parcel?'Check the contents and delivery address with the sender before pickup.':'Check the rider’s destination before you start the ride.'}</p>}
    {status==='riding' && plan.pickupOnly && auth && <DriverMeter key={ride.id} ride={ride} auth={auth} act={act} pending={pending}/>}
    {open && !asNext && auth && <DriverCounter ride={ride} auth={auth} plate={plate} disabled={pending||ride.renewing} refresh={refresh}/>}
    {asNext==='reserved' ? null : asNext==='offer' ?
      <button type="button" className="primary" disabled={pending || ride.renewing} onClick={()=>act('acceptNext',ride.id)}>
        Accept next ride {!ride.renewing && <Deadline until={ride.until} compact/>}
      </button> :
    open ? <div className="dr-decision">
      <button className="secondary" disabled={pending || ride.renewing} onClick={()=>setConfirm('reject')}>{tr('Reject ride')}</button>
      <button className="primary" disabled={pending || ride.renewing} onClick={()=>act('accept',ride.id)}>{tr('Accept ride')} {!ride.renewing && <Deadline until={ride.until} compact/>}</button>
    </div> : awaitingReturn ? (ride.service.waitingSince!=null &&
      <button className="primary" disabled={pending} onClick={()=>act('startReturn',ride.id)}>
        Start return trip <ArrowRight size={19}/>
      </button>) : status === 'riding'
      ? (!plan.pickupOnly || (ride.meter?.stoppedAt && (ride.meter.mode!=='odometer' || ride.meter.confirmed))) && <FinishRide parcel={parcel} key={ride.routeVersion??0} pending={pending} finish={otp=>act('finish',ride.id,otp)}/>
      : <PickupAction ride={ride} act={act} pending={pending}/>}
    {status==='arrived' && <NoShow key={ride.id} ride={bookedRide} pending={pending} act={act}/>}
    {!open && status !== 'riding' && <button className="dr-cancel" disabled={pending} onClick={() => setConfirm('cancelDriver')}>{tr('Cancel ride')}</button>}
    </>}
    {open && !ride.renewing && confirm === 'reject' && <Modal title="Reject this ride?" close={()=>setConfirm(undefined)}>
      <p>{ride.manualOfferId ? 'Decline this offer from Roam admin?' : tr('You won’t see this request again. Other available drivers can still accept it.')}</p>
      <button className="primary" onClick={()=>setConfirm(undefined)}>{tr('Keep request')}</button>
      <button className="secondary" disabled={pending} onClick={()=>{setConfirm(undefined); act('reject',ride.id)}}>{tr('Confirm rejection')}</button>
    </Modal>}
    {!open && status !== 'riding' && confirm === 'cancelDriver' && <Modal title="Cancel this ride?" close={() => setConfirm(undefined)}>
      <p>Roam will look for another online driver. The rider keeps their booking and pays no cancellation fee.</p>
      <button className="primary" onClick={() => setConfirm(undefined)}>{tr('Keep ride')}</button>
      <button className="secondary" disabled={pending} onClick={() => { setConfirm(undefined); act('cancelDriver', ride.id) }}>{tr('Confirm cancellation')}</button>
    </Modal>}
  </article>
}

export function useDriver(driverMode, riderRide, onChange) {
  const [session, setSession] = useState(restoreAccount)
  const busOnly=session?.driver.busOnly===true
  const [progress,setProgress]=useState(()=>readProgress(session?.token))
  const [syncing,setSyncing]=useState(false)
  const [deliveryCount,setDeliveryCount]=useState(0)
  const [busDuty,setBusDuty]=useState(false)
  const [duesStatus,setDuesStatus]=useState()
  const [offline,setOffline]=useState(()=>!!session && !busOnly && isOffline(session.token))
  const [checkAssignment,setCheckAssignment]=useState(offline)
  const [signInError,setSignInError] = useState('')
  const [offers, setOffers] = useState([])
  const [badgeCount,setBadgeCount] = useState(0)
  const [trip, setTrip] = useState()
  const [companion,setCompanion]=useState()
  // Keep separate contact and OTP screens for the two booking owners.
  const otherBooking=trip?.pool?.matched && companion?.forId===trip.id && companion.other?.status===trip.status ?
    companion.other:undefined
  function selectCompanion() {
    if(!otherBooking || pending || trip.call)return
    ++sequence.current
    setChatOpen(false)
    setCompanion({forId:otherBooking.id,other:trip})
    setTrip(otherBooking)
  }
  const [queuedRide,setQueuedRide]=useState()
  const [nextFor,setNextFor]=useState()
  // A private offer may refer to a ride already seen in the general inbox.
  const bellOffers=useMemo(()=>offers.map(offer=>offer.manualOfferId
    ? {...offer,id:offer.id+'.'+offer.manualOfferId} : offer),[offers])
  const rideBell = useDriverBell(!!session && !busOnly && !offline && !duesStatus?.paused,bellOffers,driverMode && !busOnly,trip?.id)
  const [checkout, setCheckout] = useState()
  const [notice, setNotice] = useState('')
  const [connectionError, setConnectionError] = useState('')
  const [pending, setPending] = useState(false)
  const [signingOut,setSigningOut]=useState(false)
  const [availabilityError,setAvailabilityError]=useState('')
  const [loading, setLoading] = useState(!!session && !busOnly)
  const [attempt, setAttempt] = useState(0)
  const [chatOpen,setChatOpen] = useState(false)
  const tripId = trip?.id
  const nextOpen=!!tripId && nextFor===tripId && trip.status==='riding' && !trip.pool
  function toggleNext(open) {
    ++sequence.current
    if(open)setNotice('')
    setNextFor(open?tripId:undefined)
    setOffers([])
    setLoading(open)
    setAttempt(a=>a+1)
  }
  const callDelay = trip?.call ? trip.call.answered ? 3000 : 1300 : 0
  const riderOffer = riderRide?.status === 'searching' ? offerKey(riderRide) : null
  const profile = session && {...session.driver,...trip?.driver}
  const tools = useDriverTools(busOnly ? undefined : session?.token,offline || busOnly,tripId)
  const sequence = useRef(0)
  const sessionRef = useRef(session)
  useEffect(()=>{sessionRef.current=session},[session])

  // Refresh immediately at the boundary. Disable the old controls until
  // dispatch confirms availability, keeping other offers in place on mobile.
  useEffect(()=>{
    const until=Math.min(...offers.filter(r=>!r.renewing).map(r=>r.until))
    if (!Number.isFinite(until)) return
    let timer
    const expire=()=>{
      clearTimeout(timer)
      const left=until-performance.now()
      if (left>0) {
        timer=window.setTimeout(expire,Math.ceil(left))
        return
      }
      const now=performance.now()
      setOffers(current=>current.map(r=>r.until<=now ? {...r,renewing:true} : r))
      setAttempt(a=>a+1)
    }
    expire()
    document.addEventListener('visibilitychange',expire)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',expire)}
  },[offers])

  function clearSession(reason='') {
    setAvailabilityError('')
    ++sequence.current
    if(session)storeProgress(session.token)
    setProgress(undefined)
    try {signOut(session?.key)} catch { /* A private browser may disable storage. */ }
    setOffers([])
    setBusDuty(false)
    setDeliveryCount(0)
    setDuesStatus(undefined)
    setSession(null)
    setNextFor(undefined)
    setCompanion(undefined)
    setQueuedRide(undefined)
    setOffline(false)
    setCheckAssignment(false)
    setTrip(undefined)
    setCheckout(undefined)
    setConnectionError('')
    setNotice('')
    setLoading(false)
    setChatOpen(false)
    setSignInError(reason)
  }

  function changeAvailability(nextOffline) {
    setAvailabilityError('')
    ++sequence.current
    setOffline(nextOffline)
    setCheckAssignment(false)
    setLoading(!nextOffline)
    setConnectionError('')
    setNotice('')
    setOffers([])
  }

  useEffect(()=>{
    if (!session || busOnly) return
    const sync = (event) => {
      if (event.key===progressKey(session.token)) {
        setProgress(readProgress(session.token))
        setAttempt(a=>a+1)
        return
      }
      if (event.key===offlineKey(session.token)) {
        const next=isOffline(session.token)
        if (next && tripId) {
          // An assignment accepted in this tab takes priority over a stale
          // offline change sent from another tab.
          rememberAvailability(session.token,false)
        } else if (offline!==next) changeAvailability(next)
        return
      }
      if (event.key !== driverKey(session.token)) return
      const updated = loadDriver(session.token)
      if (!updated) return
      ++sequence.current
      setLoading(!offline || checkAssignment)
      setOffers([])
      setSession({...session,driver:updated})
    }
    window.addEventListener('storage',sync)
    return ()=>window.removeEventListener('storage',sync)
  },[session,offline,checkAssignment,tripId])

  useEffect(() => {
    // Dedicated bus accounts read only their assigned departures.
    if (!session || busOnly || pending) return
    if (offline && !checkAssignment && !tripId) {
      // Another tab may have paused requests during a profile update.
      setLoading(false)
      return
    }
    setSyncing(false)
    const account=session
    const { key, token, driver } = session
    const version = ++sequence.current
    let fetching = false
    let failures = 0
    let resumeAt = 0
    async function sync(event) {
      if (!event && Date.now()<resumeAt) return
      if (fetching || (!offline && document.hidden && !driverMode && !tripId && event?.type !== 'roam-call-wake')) return
      fetching = true
      try {
        const result = await dispatch({ action: 'list', key, token, vehicle: driver.vehicle, previousId: tripId,
          includeNext:nextOpen && driverMode && !document.hidden || undefined,
          tripOnly:offline || undefined, countOnly:!driverMode || undefined,
          sessionAvailability:true,includeScore:!!tripId || driverMode,expectedPlate:driver.plate })
        if (version !== sequence.current) return
        let syncNotice=''
        const saved=readProgress(token)
        if(saved) {
          const valid=()=>version===sequence.current && JSON.stringify(readProgress(token))===JSON.stringify(saved)
          setSyncing(true)
          try {
            const outcome=await syncProgress(result.ride,saved,fields=>dispatch({...fields,key,token}),valid)
            if(outcome.interrupted || !valid())return
            storeProgress(token)
            setProgress(undefined)
            result.ride=outcome.ride
            if(outcome.conflict)syncNotice='Saved updates stopped because this trip changed. Check the latest ride.'
            else {
              syncNotice='Trip updates synced.'
              onChange(outcome.ride)
            }
          } finally {if(version===sequence.current)setSyncing(false)}
        }
        // A dues pause doesn't change the saved shift. Keep checking dispatch
        // for a confirmed settlement, even while no new offers are allowed.
        setDuesStatus(result.duesStatus)
        if(result.duesStatus?.paused && !result.queuedRide)setNextFor(undefined)
        setDeliveryCount(result.deliveryCount??0)
        setBusDuty(result.deliveryDuty?'delivery':result.busVehicleBusy ? 'vehicle' : result.busDuty===true)
        const serverOffline=result.online===false
        if (!result.ride && !tripId && result.online!=null && offline!==serverOffline) {
          // Another device can stop the shift while this browser is asleep.
          rememberAvailability(token,serverOffline)
          changeAvailability(serverOffline)
          return
        }
        failures=0
        resumeAt=0
        setConnectionError('')
        if (result.driver) {
          // Reconcile changes made from other devices without overwriting the
          // private contact details and photo saved only in this browser.
          const latest={...account,driver:{...driver,...publicDriver(result.driver)}}
          if (!sameProfile(driver,latest.driver)) {
            rememberAccount(latest)
            setSession(latest)
          }
        }
        if (result.ride && result.ride.id!==tripId) {setNotice('');setAvailabilityError('')}
        if (offline && result.ride) {
          rememberAvailability(token,false)
          setOffline(false)
          setNotice('You have an active ride. Finish it before going offline.')
        }
        setBadgeCount(result.duesStatus?.paused ? 0 : result.offerCount ?? result.rides.length)
        // Use the server's remaining time even on phones with a skewed clock.
        const received=performance.now()
        const localTime=Date.now()
        setOffers(offline || !driverMode || result.duesStatus?.paused ? [] : result.rides.map(r=>{
          const ms=(r.acceptBy ?? r.expiresAt)-(result.now ?? localTime)
          return {...r,until:received+ms,alertUntil:localTime+ms}
        }).filter(r=>r.until>received))
        setCompanion(result.poolRide?{forId:result.ride.id,other:result.poolRide}:undefined)
        setQueuedRide(result.queuedRide)
        if (tripId && (result.ride?.id!==tripId))setNextFor(undefined)
        if (tripId && (!result.ride || result.completedRide?.id===tripId)) {
          // A fleet admin or another driver tab may have finished this trip.
          const receipt = result.completedRide
          if (receipt?.id === tripId && receipt.status === 'completed' && receipt.fare) {
            setCheckout(receipt)
            setNotice('Ride completed.')
          } else setNotice(result.reassigned ? 'Roam admin reassigned this pickup to another driver.' : 'This trip is no longer active.')
        }
        if(syncNotice && !result.completedRide && !result.reassigned)setNotice(syncNotice)
        setTrip(result.ride)
      } catch (reason) {
        if (version !== sequence.current) return
        if (reason instanceof DispatchError && reason.status===401) {
          clearSession('Your session ended. Sign in again to return to your dashboard.')
        } else {
          if (reason instanceof DispatchError && reason.status===403) setOffers([])
          if (!tripId) resumeAt=Date.now()+Math.min(120000,7000*2**++failures)
          setConnectionError(message(reason))
        }
      } finally {
        fetching = false
        if (version === sequence.current) {
          setLoading(false)
          if (offline) setCheckAssignment(false)
        }
      }
    }
    sync()
    // An offline login or restore checks once for an existing assignment.
    // No offer polling, alert wakeups or idle refreshes run while offline.
    if (offline) return ()=>{sequence.current++}
    const timer = setInterval(sync, callDelay || (chatOpen ? 2400 : tripId ? 4500 : 7000))
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('roam-call-wake', sync)
    window.addEventListener('roam-ride-wake', sync)
    window.addEventListener('online', sync)
    window.addEventListener('pageshow', sync)
    return () => {
      sequence.current++
      clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('roam-call-wake', sync)
      window.removeEventListener('roam-ride-wake', sync)
      window.removeEventListener('online', sync)
      window.removeEventListener('pageshow', sync)
    }
  }, [session, tripId, nextOpen, pending, attempt, driverMode, riderOffer, chatOpen, callDelay,offline,checkAssignment])

  async function share(phone) {
    if (!session || !trip) throw new Error('This ride has ended.')
    const {key,token} = session
    const {phones} = await dispatch({action:'contactDriver',id:trip.id,key,token,phone})
    setTrip(current=>current?.id===trip.id ? {...current,phones} : current)
    ++sequence.current
    setAttempt(a=>a+1)
  }

  async function signal(info) {
    if (!session || !trip) throw new Error('This ride has ended.')
    const {key,token} = session
    const {call} = await dispatch({action:'callDriver',id:trip.id,key,token,...info})
    setTrip(current=>updateCall(current,trip.id,info,call))
    ++sequence.current
    setAttempt(a=>a+1)
  }

  async function send(text,messageId) {
    if (!session || !trip) throw new Error('Chat is closed for this ride.')
    const {key,token} = session
    const {ride} = await dispatch({action:'messageDriver',id:trip.id,key,token,text,messageId})
    setTrip(current=>current?.id===ride.id ? {...current,messages:ride.messages} : current)
    // Invalidate an older in-flight list request, then resume normal polling.
    ++sequence.current
    setAttempt(a=>a+1)
  }

  function saveProgress(step) {
    if(!session || !trip || sessionRef.current?.key!==session.key)return false
    const queue=appendProgress(trip,readProgress(session.token),step)
    if(!queue || !storeProgress(session.token,queue))return false
    setProgress(queue)
    setNotice('')
    setAttempt(a=>a+1)
    return true
  }
  function discardProgress() {
    if(!session || syncing)return
    if(!storeProgress(session.token))return setNotice('Could not remove saved updates. Check your browser storage.')
    setProgress(undefined)
    setNotice('Removed unsent updates. Confirmed actions still apply.')
    refresh()
  }

  async function act(command, id, code, reading) {
    if (!session || pending || (offline && !tripId)) return
    const offer=offers.find(r=>r.id===id)
    if (command==='acceptNext' && (!offer || performance.now()>=offer.until)) {
      refresh()
      return 'This offer has expired. Check the latest requests.'
    }
    if ((command==='accept'||command==='reject') && (!offer || performance.now()>=offer.until)) {
      setOffers(current=>current.filter(r=>r.id!==id))
      setNotice('This offer has expired. Check your latest requests.')
      return
    }
    if (command === 'accept') callSounds.prime()
    ++sequence.current
    const { key, token, driver } = session
    setPending(true)
    setNotice('')
    const meterStep=trip?.plan.pickupOnly && (command==='start' || command==='stopMeter')
    try {
      if(command==='acceptNext'||command==='releaseNext') {
        const accepting=command==='acceptNext'
        await dispatch({action:command,id,key,token,currentId:tripId,...(accepting && {
          expectedPlate:driver.plate,expectedNetCents:offer.earnings?.netCents,matchRound:offer.matchRound??0,offerRound:offer.offerRound??0,
        })})
        setQueuedRide(accepting?offer:undefined)
        setNextFor(undefined)
        setOffers([])
        if(accepting)tools.record('accept',id)
        else setNotice('Next ride released. Other drivers can now accept it.')
        return
      }
      if (command === 'reject') {
        await dispatch({action:command,id,key,token,manualOfferId:offer.manualOfferId,poolRevision:offer.pool?.revision,vehicle:driver.vehicle,matchRound:offer.matchRound ?? 0,offerRound:offer.offerRound ?? 0})
        tools.record(command,id)
        setOffers(previous=>previous.filter(request=>request.id!==id))
        setNotice(offer.manualOfferId ? 'Admin offer declined.' : 'Request rejected. Other drivers can still accept it.')
        return
      }
      let fix
      if(meterStep && !reading) {
        // Never replay a stale start. A missing final sample can be handled
        // by the meter without running up extra time at the destination.
        fix=command==='start' ? await meterPosition() : await meterPosition(4000).catch(()=>undefined)
        if(sessionRef.current?.key!==key)return
      }
      const { ride, rematching } = await dispatch(command === 'accept'
        ? { action: command, id, key, token, driver:publicDriver(driver), expectedPlate:driver.plate,
            expectedNetCents:offer.earnings?.netCents,expectedPartnerNetCents:offer.pool?.partnerNetCents,
            manualOfferId:offer.manualOfferId,poolRevision:offer.pool?.revision, matchRound:offer.matchRound ?? 0, offerRound:offer.offerRound ?? 0 }
        : command==='reportNoShow' ? {action:command,id,key,token,expectedChargeCents:code}
        : command === 'stopReached'
          ? {action:command,id,key,token,routeVersion:trip?.routeVersion,stopNumber:(trip?.reachedStops ?? 0)+1}
          : command === 'finish'
            ? {action:command,id,key,token,routeVersion:trip?.routeVersion,otp:code ?? '',includeScore:true}
            : { action: command, id, key, token, pin:code, fix, ...reading })
      if (command==='accept' || command==='cancelDriver') tools.record(command,id)
      onChange(ride)
      setOffers([])
      if (ride.status === 'completed' || ride.status === 'cancelled' || ride.status === 'expired') {
        setTrip(undefined)
        if (ride.status === 'completed' && ride.fare) setCheckout(ride)
        setNotice(rematching ? 'You’re off this ride. Roam is looking for another driver.'
          : ride.status === 'completed' ? 'Ride completed.' : ride.noShow ? 'Passenger no-show reported.' : 'Ride closed.')
      } else {
        // A different tab may have chosen offline while acceptance was pending.
        rememberAvailability(session.token,false)
        setOffline(false)
        setTrip(ride)
      }
    } catch (reason) {
      if(meterStep)return tr(message(reason))
      if((reason.status===0||reason.status===503) && trip?.id===id &&
         ['arrive','start','stopReached'].includes(command)) {
        const step=command==='stopReached'?(trip.reachedStops??0)+1:command
        if(saveProgress(step))return
        if(command==='start'&&code)return 'Reconnect to verify the PIN. No code was saved.'
        setNotice('Reconnect and check your ride before continuing. This step could not be saved offline.')
        return
      }
      if (command==='acceptNext' || command==='releaseNext') {
        setOffers([])
        return message(reason)
      }
      if (command === 'finish' || (command === 'start' && code)) return message(reason)
      if ((command==='accept'||command==='reject') && reason.status===409)
        setOffers(current=>current.filter(r=>r.id!==id))
      setNotice(message(reason))
    } finally {
      setPending(false)
    }
  }

  async function toggleAvailability() {
    if (pending || loading || trip || !session) return
    ++sequence.current
    setPending(true)
    setNotice('')
    setAvailabilityError('')
    try {
      await setDriverAvailability(session,offline)
      changeAvailability(!offline)
    } catch (error) {
      setAvailabilityError('Couldn’t confirm your change. '+message(error))
      setCheckAssignment(true)
    } finally {
      setPending(false)
    }
  }

  async function logout() {
    if (pending || loading || trip || !session) return
    ++sequence.current
    setPending(true)
    setAvailabilityError('')
    setSigningOut(true)
    setOffers([])
    try {
      await dispatch({action:'logoutDriver',token:session.token,key:session.key,sessionAvailability:true})
      clearSession()
    } catch (error) {
      // A failed request can leave a driver eligible on the server. Keep the
      // controls available so they can reconnect and actually end the shift.
      if (error.status===401) clearSession()
      else setAvailabilityError(error.status===409 ? message(error) : 'Couldn’t confirm sign-out. Check your connection and try signing out again.')
    } finally {
      setPending(false)
      setSigningOut(false)
    }
  }

  function connect(current,historyOnly) {
    setSignInError('')
    if (!current.driver.busOnly) rememberAvailability(current.token,historyOnly)
    setOffline(historyOnly && !current.driver.busOnly)
    setCheckAssignment(historyOnly && !current.driver.busOnly)
    setLoading(!current.driver.busOnly)
    if (!rememberAccount(current,true)) setNotice('Browser storage is unavailable. Sign in again after a refresh.')
    setProgress(readProgress(current.token))
    setSession(current)
  }

  async function updateProfile(driver, previous) {
    if (!session || trip || pending || loading) throw new Error('Wait until your current ride or update finishes.')
    if (previous && !sameProfile(session.driver,previous)) throw new Error('Your profile changed. Reopen the editor and try again.')
    ++sequence.current
    setPending(true)
    try {
      const {key,token}=session
      const current=publicDriver(session.driver)
      const changed=driver.name!==current.name || driver.plate!==current.plate || driver.car!==current.car || driver.vehicle!==current.vehicle
      const latest=changed ? (await dispatch({action:'updateDriver',key,token,expectedPlate:previous?.plate ?? current.plate,driver:publicDriver(driver)})).driver : current
      const next={...session,driver:{...driver,...publicDriver(latest)}}
      const saved=rememberAccount(next)
      setLoading(!offline)
      setOffers([])
      setSession(next)
      setNotice(saved ? 'Profile saved.' : 'Couldn’t save private profile details in this browser. Allow browser storage and try again.')
    } finally {
      setPending(false)
      setAttempt(a=>a+1)
    }
  }

  async function vehicleRequest(payload) {
    if (!session || trip || pending || loading) throw new Error('Wait until your current ride or update finishes.')
    const {key,token,driver}=session
    ++sequence.current
    setPending(true)
    try {
      const result=await dispatch({...payload,key,token})
      if (session!==sessionRef.current) throw new Error('Refresh your vehicles to check the latest changes.')
      // Save only the active vehicle to this device. Keep private contact
      // fields and the same driver identity, history and availability.
      const next={...session,driver:{...driver,...publicDriver(result.driver)}}
      if (!sameProfile(driver,next.driver)) {
        const saved=rememberAccount(next)
        setOffers([])
        setBadgeCount(0)
        setLoading(!offline)
        setSession(next)
        setNotice(saved ? '' : 'Browser storage is unavailable. Refresh to check your active vehicle.')
      }
      return result
    } finally {
      setPending(false)
      setAttempt(a=>a+1)
    }
  }

  async function changeCategory(vehicle) {
    if (!session) return
    try {await updateProfile({...session.driver,vehicle})}
    catch (reason) {setNotice(message(reason))}
  }
  function refresh() {
    if (busOnly) return
    if (offline) setCheckAssignment(true)
    setLoading(true)
    setAttempt(a => a+1)
  }
  function onPaid(ride,score,kind) {
    setCheckout(current=>mergeReceipt(current,ride,kind))
    if(kind!=='review')onChange(ride)
    if(duesStatus && ride.fare?.paidAt && kind!=='review')refresh()
  }
  return {profile,trip,deliveryCount,duesStatus,progress,syncing,saveProgress,discardProgress,busDuty,otherBooking,selectCompanion,queuedRide,nextOpen,toggleNext,tools,offers:sortedOffers(offers,tools.data.destination),badgeCount:session && !offline ? badgeCount : 0,rideBell,loading,pending,notice,connectionError,signInError,email:session?.email,act,offline,toggleAvailability,logout,signingOut,connect,changeCategory,updateProfile,refresh,signal,share,chat:{send,onOpenChange:setChatOpen},
    auth:session && {token:session.token,key:session.key},availabilityError,checkout,dismiss:()=>setCheckout(undefined),onPaid,vehicleRequest}
}

export function Driver({account, riding, suggested, busPanel=false}) {
  const {profile,trip,busDuty,offers,loading,pending,notice,connectionError,act,offline,toggleAvailability,logout,signingOut,connect,changeCategory,updateProfile,refresh,auth,checkout,dismiss,onPaid} = account
  const [history,setHistory] = useState(false)
  const [documents,setDocuments] = useState(false)
  const [showVehicles,setShowVehicles] = useState(false)
  const [helpOpen,setHelpOpen] = useState(false)
  const [editing,setEditing] = useState()
  const feed=useRef(null)
  const fundsRef=useRef(null)
  const savedUpdates=account.progress && <PendingUpdates queue={account.progress} ride={trip} save={step=>{
    if(!account.saveProgress(step))refresh()
  }} retry={refresh} discard={account.discardProgress} busy={pending||account.syncing}/>
  const suspended = /account is suspended/i.test(connectionError)
  // An assigned car trip must remain accessible if a combined driver opens a bus link.
  const busDashboard=profile?.busOnly || (busPanel && !trip)
  const {duesStatus}=account
  const paused=duesStatus?.paused===true
  const vehicle = vehicleFor(trip?.plan.vehicle ?? profile?.vehicle ?? 0, trip?.category)
  useEffect(()=>{if (trip) {setEditing(undefined);setShowVehicles(false)}},[trip])
  useEffect(()=>{if (!auth) {setHistory(false);setEditing(undefined);setDocuments(false);setShowVehicles(false)}},[auth?.token])
  return <div className="dr-page">
    <header>
      <div className="wrap header-row dr-top">
        <Logo/>
        <RoleSwitch driver count={offers.length} onTrip={!!trip} riding={riding}/>
        <HelpButton onClick={()=>setHelpOpen(true)}/>
        <div className="dr-account">{profile ? <Avatar name={profile.name} photo={profile.photo} size={36}/> : <UserRound size={18}/>}
          <span>{profile?.name || 'Driver account'}</span>
        </div>
      </div>
    </header>
    <Bulletin audience="driver"/>
    {helpOpen && <Modal title="Driver help" close={()=>setHelpOpen(false)}><Help role="driver"/></Modal>}
    {!profile ? <DriverSignIn key={busPanel?'bus':'ride'} busPanel={busPanel} onConnect={(current,historyOnly)=>{
      connect(current,historyOnly)
      setHistory(!busPanel && historyOnly)
    }} suggested={suggested} initialError={account.signInError}/> : <main className={'dr-view'+(busDashboard?' bd-dashboard':'')}>
      <div className="dr-heading">
        <h1>{busDashboard ? (currentLanguage()==='ur'?'بس ڈرائیور ڈیش بورڈ':'Bus driver dashboard') : tr('Driver dashboard')}</h1>
        {!trip && !busDashboard && <div className="dr-availability">
          {account.rideBell}
          <button disabled={pending || loading} onClick={toggleAvailability} className={'dr-off'+(offline?' dr-online':'')}>
            <Power size={17}/>{tr(offline?'Go online':'Go offline')}
          </button>
        </div>}
        <button className="dr-logout" disabled={pending || loading || !!trip} onClick={logout}>
          <LogOut size={17}/>{tr(signingOut?'Signing out…':'Sign out')}
        </button>
      </div>
      {account.availabilityError && <p className="dr-warning dr-shift-error" role="alert">{account.availabilityError}</p>}
      {busDashboard ? <>
        {!profile.busOnly && <a className="bd-ride-link" href="#driver">{tr('Driver dashboard')} <ArrowRight size={16} aria-hidden/></a>}
        {notice && <p className="dr-message" role="status">{notice}</p>}
        <BusDriver key={auth.token} auth={auth} dedicated initialHistory={profile.busOnly && history} onChange={refresh}/>
        <div className="bd-work">
          <DriverShifts key={'shifts-'+auth.token} auth={auth}/>
          <Incidents key={'reports-'+auth.token} auth={auth}/>
        </div>

      </> : <div className="dr-grid">
        {(trip || offers.length>0) && <button className="dr-jump" type="button"
          onClick={()=>feed.current?.scrollIntoView({block:'start'})}>
          {trip?'View current ride':offers.length===1?'View ride request':'View '+offers.length+' ride requests'}
          <ArrowRight size={17} aria-hidden/>
        </button>}
        <aside className="dr-profile">
          <div className="dr-preview" style={{background:vehicle.color}}><Car index={profile.vehicle} template={vehicle.template}/></div>
          <div className="dr-identity">
            <strong>{profile.photo && <Avatar name={profile.name} photo={profile.photo} size={34}/>}{profile.name}</strong>
            <div>{profile.car}</div>
            <div>{profile.plate} · {vehicle.title}</div>
            <AccountRating driver={auth} paused={history || !!checkout}/>
            <span className={'dr-connection' + (offline || (paused && !trip) ? ' dr-paused' : loading || connectionError ? ' dr-waiting' : '')}>
              {busDuty==='delivery' ? 'On delivery' : busDuty==='vehicle' ? 'Vehicle in use' : busDuty ? 'On bus duty' : offline ? 'Offline' : loading ? 'Connecting' : connectionError ? 'Reconnecting' : trip ? 'On a ride' : paused ? tr('Requests paused') : 'Online'}
            </span>
          </div>
          <VehicleButton disabled={!!trip || loading || pending} open={()=>setShowVehicles(true)}/>
          <div className="dr-profile-actions">
            <button className="dr-edit" aria-label={tr('Edit profile')} aria-haspopup="dialog" disabled={!!trip || pending || loading}
              onClick={()=>setEditing(profile)}><Pencil size={17}/>{tr('Edit profile')}</button>
            <button type="button" aria-haspopup="dialog" disabled={pending} onClick={()=>setDocuments(true)}>
              <ShieldCheck size={18} aria-hidden/>{tr('Documents')}
            </button>
            <button className="dr-history" aria-label={tr('Ride history')} disabled={pending} onClick={()=>setHistory(true)}>
              <History size={18}/>{tr('Ride history')}
            </button>
          </div>
          {trip && <p className="dr-profile-locked">Finish this ride before switching vehicles, editing your profile, going offline or signing out.</p>}
          {auth && <DriverFunds key={'funds-'+auth.token} auth={auth} fundsRef={fundsRef} refreshKey={[trip?.id,checkout?.id,checkout?.fare?.paidAt,history,duesStatus?.limitCents,duesStatus?.balanceCents,paused].join('/')}/>}
          {auth && <Deliveries key={'deliveries-'+auth.token} auth={auth} refresh={refresh} count={account.deliveryCount}/>}
          {auth && <BusDriver key={'bus-'+auth.token} auth={auth} active={busDuty===true} onChange={refresh}/>}
          {auth && <DriverShifts key={'shifts-'+auth.token} auth={auth}/>}
          {auth && <DriverRewards key={'rewards-'+auth.token} auth={auth} onOpenWallet={()=>fundsRef.current?.openWallet()}
            onRewardsChange={()=>fundsRef.current?.refresh()}/>}
          {auth && <Incidents key={'reports-'+auth.token} auth={auth} rideId={trip?.id}/>}
          {auth && <DriverTools key={'tools-'+auth.token} auth={auth} trip={trip} tools={account.tools}/>}
          {auth && !trip && !offline && !busDuty && <DriverMatching key={'matching-'+auth.token} auth={auth} driver={profile}/>}
          {auth && <DriverCases key={'cases-'+auth.token} auth={auth}/>}
          {auth && <PassengerReport key={'passengers-'+auth.token} auth={auth}/>}
          {editing && !trip && <ProfileEditor driver loginEmail={account.email} value={editing} save={next=>updateProfile(next,editing)} close={()=>setEditing(undefined)}/>}
        </aside>
        <section className="dr-feed" ref={feed} aria-label="Ride requests">
          {!offline && !trip && !busDuty && <div className="dr-inbox">
            <h2>{tr('Requests')} <span>{offers.length}</span></h2>
            <select aria-label={tr('Ride type')} value={profile.vehicle} disabled={pending || loading}
              onChange={e=>changeCategory(Number(e.target.value))}>
              {vehicles.map((v,i)=><option key={v.id} value={i}>{v.title}</option>)}
            </select>
            <button className="circle" aria-label="Refresh requests" onClick={refresh} disabled={loading || pending}>
              <RefreshCw className={loading ? 'spin' : ''} size={17}/>
            </button>
          </div>}
          {auth && !trip && !busDuty && !suspended && <RideAlerts key={'alerts-'+auth.token} auth={auth} offline={offline} paused={paused}/>}
          {!offline && !trip && !busDuty && !paused && !connectionError && !suspended && !loading && <DriverDemand offers={offers}/>}
          {!offline && !trip && !busDuty && !paused && suggested !== undefined && vehicles[suggested] && profile.vehicle !== suggested &&
            <p className="dr-category">Your rider request is for {vehicles[suggested].title}. Choose that ride type if your vehicle qualifies.</p>}
          {connectionError && <div role="alert" className="dr-warning">
            <span>{connectionError}{!offline && !suspended && ' Retrying automatically.'}</span>
            <button className="text-link" onClick={refresh}>Retry now</button>
          </div>}
          {notice && <p role="status" className="dr-message">{notice}
            {notice==='Ride completed.' && <> <button className="text-link" onClick={()=>setHistory(true)}>View fares in Ride history</button></>}
          </p>}
          {!trip && savedUpdates}
          {account.otherBooking&&<section aria-label="Other carpool booking" className="pool-switch-booking">
            <strong>Carpool · {trip.riderName||'Rider'} · #{trip.id.slice(0,8).toUpperCase()}</strong>
            <p>{trip.status==='riding'?'Use each booking’s own OTP and collect its fare separately.':
              'Arrival and start apply to both bookings. Check that everyone is ready.'}</p>
            {account.otherBooking.call&&<p role="status">Call on the other booking</p>}
            <button type="button" disabled={!!pending||!!trip.call} onClick={account.selectCompanion}>
              Switch to {account.otherBooking.riderName||'rider'} · #{account.otherBooking.id.slice(0,8).toUpperCase()}
            </button>
          </section>}
          {trip?.status==='riding' && !trip.pool && (!paused || account.queuedRide) && <NextRide key={trip.id} account={account} render={(ride,asNext,decide)=>
            <RequestCard key={offerKey(ride)} ride={ride} asNext={asNext} pending={pending} act={decide}/>}/>}
          <div className="dr-feed" aria-live="polite">
            {trip ? <RequestCard key={offerKey(trip)} ride={trip} savedUpdates={savedUpdates} pending={pending || !!account.progress} act={act} chat={account.chat} auth={auth ?? undefined} refresh={refresh}/>
            : busDuty ? <div className="dr-empty">
              <span><MapPinned size={30}/></span>
              <h3>{busDuty==='delivery'?'On grocery delivery':busDuty==='vehicle'?'Vehicle in use':'On bus duty'}</h3>
              <p>{busDuty==='delivery'?'Open Grocery deliveries to update this order. Ride requests resume after the delivery.':busDuty==='vehicle'
                ? 'Your plate is in use on a bus trip. Switch vehicles or wait until that trip ends to receive requests.'
                : 'Open Bus departures to check tickets and update stops. Regular ride requests are paused until the bus journey ends.'}</p>
            </div>
            : offline ? <div className="dr-empty dr-offline">
              <span><Power size={30}/></span>
              <h3>You’re offline</h3>
              <p>You’re still signed in. Ride requests and sounds are paused until you go online.</p>
            </div>
            : paused && !suspended ? <div className="dr-empty dr-dues-paused">
              <span><Clock3 size={30} aria-hidden/></span>
              <h3>{tr('New ride requests paused')}</h3>
              <p>{tr('Due to Roam')} · <bdi dir="ltr">{money(duesStatus.balanceCents)}</bdi></p>
              <p>{tr('Requests resume when your full balance clears. Payments under review still count as due.')}</p>
              <button type="button" className="primary" aria-haspopup="dialog" onClick={()=>fundsRef.current?.openCompany()}>
                {tr('Review company balance')} <ArrowRight size={18} aria-hidden/>
              </button>
            </div>
            : !connectionError && offers.length ? offers.map(offer =>
              <RequestCard key={offerKey(offer)} ride={offer} pending={pending} act={act} auth={auth} plate={profile.plate} refresh={refresh}/>)
            : <div className="dr-empty">
              <span><MapPinned size={32}/></span>
              <h3>{suspended ? 'Requests paused' : loading || connectionError ? 'Connecting to Roam' : tr('Waiting for requests')}</h3>
              {!suspended && (currentLanguage()==='ur' ? <p lang="ur" dir="rtl"><bdi>{vehicle.title}</bdi> کی سواریوں کے لیے ٹیب بدلنے پر بھی آپ آن لائن رہتے ہیں۔ منتظمین آپ کو سواری دے سکتے ہیں یا محدود وقت کی پیشکش بھیج سکتے ہیں۔ ہر پیشکش کا باقی وقت دکھایا جاتا ہے۔ کام ختم کرنے سے پہلے آف لائن ہو جائیں۔</p> : <p>You stay online for {vehicle.title} rides when you switch tabs. Admins can assign pickups or send timed offers. Each offer shows its own countdown. Choose Go offline before you stop taking rides.</p>)}
            </div>}
          </div>
        </section>
      </div>}
    </main>}
    {auth && showVehicles && !trip && <DriverVehicles key={auth.token} request={account.vehicleRequest}
      activePlate={profile.plate} busy={loading || pending} close={()=>setShowVehicles(false)}
      documents={()=>{setShowVehicles(false);setDocuments(true)}} edit={()=>{setShowVehicles(false);setEditing(profile)}}/>}
    {auth && documents && <DriverDocuments key={auth.token} auth={auth} plate={profile.plate} close={()=>setDocuments(false)}/>}
    {auth && !busDashboard && history && <Modal title="Ride history" close={()=>setHistory(false)}>
      <RideHistory driver={auth} onUpdate={onPaid}/>
    </Modal>}
    {auth && checkout && <ReceiptDialog key={checkout.id} driver={auth} ride={checkout} close={dismiss} onUpdate={onPaid}/>}
  </div>
}
