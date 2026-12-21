import {isRoundTrip,outboundRoute,roundTripRouteError,roundTripStops} from '../shared/round-trip.mjs'
import {NearbyButton,NearbyPicker} from './NearbyDrivers.jsx'
import {BusBooking} from './BusBooking.jsx'
import {UpcomingRides} from './RepeatBooking.jsx'
import {tr} from './language.mjs'
import {useLanguage} from './Language.jsx'
import { createRef, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Ticket, Check, ChevronDown, Clock3, History, Menu, Package, Plus, Siren, UserRound, X } from 'lucide-react'
import { LocationInput, fieldFor } from './LocationInput.jsx'
import { Bulletin } from './Bulletin.jsx'
import { SwapStops } from './SwapStops.jsx'
import { swapDestination, swapStops } from './stop-order.mjs'
import { AddressShortcuts, useAddresses } from './SavedAddresses.jsx'
import { AdminPanelLink, Explore, Safety } from './Explore.jsx'
import { Logo, Modal, CarDetail, Help, HelpButton, TimePicker } from './Shared.jsx'
import { MyRides, Prices } from './Trip.jsx'
import { Driver, useDriver } from './Driver.jsx'
import { RideLibrary } from './Receipts.jsx'
import { FollowTrip } from './FollowTrip.jsx'
import { Office } from './Office.jsx'
import { Emergency } from './Emergency.jsx'
import { canShareTrip, ShareTripButton } from './TripSafety.jsx'
import { MerchantDashboard } from './MerchantDashboard.jsx'
import { Marketplace } from './Marketplace.jsx'
import {marketKinds} from '../shared/market-kinds.mjs'
import { RiderServices,ServiceLinks } from './RoamServices.jsx'
import { BookingKind,bookingHint } from './BookingKind.jsx'
import {checkoutDraft,receiptBooking,retryBooking} from './booking-retry.mjs'
import { PoolJoin } from './Carpool.jsx'
import { RoleSwitch, RiderProfile } from './Accounts.jsx'
import { RiderAccount } from './RiderAccount.jsx'
import { RememberedAccounts } from './RememberedAccounts.jsx'
import { currentRider, updateRiderName } from './rider-session.js'
import { GuestChoice } from './GuestRide.jsx'
import { Avatar } from './Avatar.jsx'
import { ProfileEditor } from './ProfileEditor.jsx'
import { loadRider, saveRider, riderKey, restoreAccount, signOut } from './profiles.js'
import { Recover, RideScreen, titles } from './RideScreen.jsx'
import { VoiceProvider } from './VoiceCall.jsx'
import { IncomingCall } from './IncomingCall.jsx'
import { useRequest } from './useRequest.js'
import { useCatalog } from './useCatalog.js'
import { readToken } from './dispatch.js'
import { countLabel, loadPlans, samePlan, savedKey, timeLabel, vehicles } from './rides.js'
import { isPakistanPoint } from '../shared/region.mjs'
import { CityPicker } from './CityPicker.jsx'
import { differentCities, estimatePlan, intercityMaxKm, supportsRoute, maxKm, maxStops, routePoints, validRoute } from '../shared/fare.mjs'
import { airportRestricted, canServeAirport, isAirportTrip } from '../shared/airport.mjs'
import './style.css'
import './accounts.css'
import './rider-account.css'
import './receipts.css'
import './pickup-booking.css'

function routeError(plan) {
  if (!routePoints(plan).every(isPakistanPoint)) return 'Choose a pickup, stops and destination in Pakistan.'
  if (validRoute(plan)) return
  if (plan.intercity && plan.stops?.length) return 'Remove the stops to book a direct city-to-city ride.'
  if (plan.intercity && !differentCities(plan)) return 'Choose pickup and drop-off locations in two different supported cities.'
  const limit=plan.intercity?intercityMaxKm:maxKm
  if (estimatePlan(plan).km > limit) return 'Choose a shorter route. Estimates are available for trips up to ' + limit + ' km.' + (plan.intercity?'':' For longer journeys, choose City to city.')
  return plan.stops?.length ? 'Choose different places for consecutive stops.' : 'Choose two different locations.'
}

// Keep both driver views in the same session and preserve any active rider trip.
const driverRoute=()=>['#driver','#bus-driver'].includes(location.hash) ? location.hash : ''

function App({busReturn,serviceReturn}) {
  const [panel, setPanel] = useState(() => readToken() ? 'tracking' : null)
  const [driverPage,setDriverPage] = useState(driverRoute)
  const driverMode=!!driverPage
  const overlay = useRef(null)
  const current = overlay.current ?? panel
  const comparing = current==='prices' || current==='details'
  const catalog=useCatalog(driverMode ? 'driver' : current==='review' ? 'review' : comparing ? 'prices' : 'browse')
  const priceStatus = catalog.status==='loading' ? <p role="status">Checking current fares…</p> :
    catalog.status==='retry' ? <p className="error" role="alert">Couldn’t load ride prices. <button className="text-link" onClick={catalog.retry}>{tr('Try again')}</button></p> : null
  const request = useRequest(panel === 'tracking' && !driverMode,catalog.revision)
  const [emergency, setEmergency] = useState(false)
  const [shareFor,setShareFor] = useState('')
  const showEmergency = () => setEmergency(true)
  const [rider, setRider] = useState(loadRider)
  const account=currentRider()
  const [accountMode,setAccountMode]=useState(null)
  const [service,setService]=useState(()=>{
    if(account&&serviceReturn.current)return serviceReturn.current
    const kind=location.hash.slice(1)
    return [...marketKinds,'merchant'].includes(kind)?{kind}:null
  })
  const ServicePanel=service&&['grocery','ambulance'].includes(service.kind)?RiderServices:Marketplace
  useEffect(()=>{serviceReturn.current=null},[serviceReturn])
  useEffect(()=>{if(driverMode)setService(null)},[driverMode])
  const [bus,setBus]=useState(()=>busReturn.current && account && !readToken()?'resume':null)
  // Authentication remounts the app to isolate each account. Return only to
  // a bus selection whose sign-in was initiated in this tab.
  useEffect(()=>{busReturn.current=false},[busReturn])
  useEffect(()=>{if(driverMode)setBus(null)},[driverMode])
  const [editingProfile,setEditingProfile] = useState(false)
  useEffect(()=>{
    const sync = (event) => {
      if (event.key === riderKey || event.key === null) setRider(loadRider())
    }
    window.addEventListener('storage',sync)
    return ()=>window.removeEventListener('storage',sync)
  },[])
  const [pickupOptions,setPickupOptions] = useState({})
  const [passenger,setPassenger] = useState({})
  const [kind,setKind]=useState(()=>location.hash==='#city-to-city'?'intercity':'ride')
  const [bookingDefaults,setBookingDefaults]=useState()
  const [selection,setSelection]=useState()
  const [returnAt,setReturnAt]=useState()
  const stopLimit=kind==='roundTrip' ? roundTripStops : maxStops
  const [invitation,setInvitation]=useState()
  function changeKind(value) {
    if(value==='bus')return setBus('find')
    if(value===(retryOptions?.kind??kind))return
    if((panel==='review' || retry) && (value==='intercity' || plan?.intercity)) {
      editRetry()
      populate(plan)
      setPassenger({guest})
      open(null)
    } else if(retryOptions){
      editRetry()
      setQuote(plan)
      populate(plan)
      setPassenger({guest})
      open('review')
    }
    setInvitation(undefined)
    setKind(value)
    setError('')
  }
  useEffect(()=>{
    if (request.active || driverMode) setPassenger({})
  },[request.active,driverMode])
  const driver = useDriver(driverMode, request.ride, request.onDriverUpdate)
  const [menu, setMenu] = useState(false)
  useEffect(() => {
    const change = () => {
      const next = driverRoute()
      const registering = location.hash === '#register'
      if (!registering && next === driverPage) return
      // Consume the shortcut once so sign-out or a refresh won't reopen the form.
      if (registering) window.history.replaceState(window.history.state,'','#ride')
      setMenu(false)
      setAccountMode(registering && !currentRider() ? 'register' : null)
      setEditingProfile(false)
      setEmergency(false)
      setShareFor('')
      setDriverPage(next)
      if (!next && readToken()) setPanel('tracking')
      window.scrollTo({top:0,behavior:'instant'})
    }
    change()
    window.addEventListener('hashchange',change)
    return () => window.removeEventListener('hashchange',change)
  },[driverPage])
  const [pickup, setPickup] = useState({text:''})
  const addresses = useAddresses()
  const [destination, setDestination] = useState({text:''})
  const [stops, setStops] = useState([])
  const nextStop = useRef(0)
  const [when, setWhen] = useState(null)
  const [riders, setRiders] = useState(1)
  const [preferred, setPreferred] = useState(-1)
  const [vehicle, setVehicle] = useState(0)
  // The price list, review, and submission share the exact itinerary that was
  // priced. Input fields can be remounted independently when navigating back.
  const [quote, setQuote] = useState()
  const [error, setError] = useState('')
  const [locating, setLocating] = useState(false)
  const [saved, setSaved] = useState(loadPlans)
  const [historyOpen, setHistoryOpen] = useState(true)
  const [storageError, setStorageError] = useState('')
  const geoRequest = useRef(0)
  const from = useRef(null)
  const to = useRef(null)
  const fromSaved = useRef(false)

  const open = (which) => {
    if (request.busy) return
    setShareFor('')
    if (which === null) setQuote(undefined)
    overlay.current = (which === 'help' || which === 'safety') ? panel : null
    if (which === 'review' && !request.active) request.clearError()
    setMenu(false)
    setPanel(which)
    setStorageError('')
  }
  const close = () => open(overlay.current)
  const update = (plans) => {
    try {
      localStorage.setItem(savedKey, JSON.stringify(plans))
      setSaved(plans)
      setStorageError('')
    } catch {
      setStorageError('Could not update My rides. Allow browser storage and try again.')
    }
  }
  const store = { saved, update, storageError }

  function focusField(input) {
    close()
    requestAnimationFrame(() => {
      const field = input.current
      field?.focus({preventScroll:true})
      // Keep the next tap on its target even when a place is chosen quickly.
      field?.scrollIntoView({block:'center',behavior:'instant'})
    })
  }

  function makeStop(field) {
    return {id:nextStop.current++,field,input:createRef()}
  }

  function addStop() {
    if (stops.length >= stopLimit) return
    const stop = makeStop({text:''})
    setStops([...stops,stop])
    setError('')
    focusField(stop.input)
  }

  function changeStop(index,field) {
    setStops(field ? stops.map((s,i)=>i===index ? {...s,field} : s) : stops.filter((_,i)=>i!==index))
    setError('')
  }

  function swapFields(first,second) {
    fromSaved.current = false
    if (second==='destination') {
      const next = swapDestination(stops,makeStop(destination),first)
      setStops(next.stops)
      setDestination(next.dropoff.field)
    } else setStops(current=>swapStops(current,first,second))
    setError('')
  }

  function reverseRoute() {
    if (!pickup.text && !destination.text && !stops.length) return focusField(to)
    changePickup(destination)
    setStops([...stops].reverse())
    setDestination(pickup)
  }

  const missingStop = stops.findIndex(s=>!s.field.place)
  function focusNext() {
    if (missingStop >= 0) stops[missingStop].input.current?.focus()
    else if (!destination.place) to.current?.focus()
  }

  function changePickup(field) {
    geoRequest.current++
    setPickupOptions({})
    setLocating(false)
    setPickup(field)
    setError('')
  }

  function getLocation() {
    if (locating) return
    const request = ++geoRequest.current
    setError('')
    const unavailable = () => {
      if (request !== geoRequest.current) return
      setLocating(false)
      setError('Location unavailable. Allow location access or enter your pickup.')
    }
    if (!navigator.geolocation) return unavailable()
    setLocating(true)
    navigator.geolocation.getCurrentPosition(({coords}) => {
      if (request !== geoRequest.current) return
      const { latitude: lat, longitude: lon } = coords
      if (!isPakistanPoint({lat,lon})) {
        setLocating(false)
        setError('Your location is outside the service area. Enter a pickup in Pakistan.')
        return
      }
      changePickup(fieldFor({ name: 'Current location', address: lat.toFixed(5) + ', ' + lon.toFixed(5), lat, lon }))
      if (!panel) focusNext()
    }, unavailable, {timeout: 10000, maximumAge: 60000})
  }

  const stopPlaces = stops.flatMap(s=>s.field.place ? [s.field.place] : [])
  // Unselected search text must never turn a planned route into a metered trip.
  const optionalDestination = kind==='ride' && !stops.length
  const pickupOnly = optionalDestination && !destination.place && !destination.text.trim()
  const trip = pickup.place && (destination.place || pickupOnly) && missingStop < 0 ? {
    pickup: pickup.place, ...(kind==='intercity' && {intercity:true}), ...(pickupOnly ? {pickupOnly:true} : {dropoff:destination.place}), when, riders, vehicle,
    ...(stopPlaces.length ? {stops:stopPlaces} : {}),
  } : null
  const airport = isAirportTrip({pickup:pickup.place, dropoff:destination.place, stops:stopPlaces})
  const preference = !vehicles[preferred] || riders>vehicles[preferred].seats ||
    (trip?.intercity && !supportsRoute(trip,vehicles[preferred])) || (airport && !canServeAirport(preferred,vehicles[preferred])) ? -1 : preferred

  function compareRides() {
    if (locating) return
    if(kind==='pool'&&!account)return openAccount('signin')
    if(kind==='pool'&&stops.length)return setError('Choose a direct route without stops to share a ride.')
    if((kind==='pool'||kind==='bid')&&when)return setError('Choose Pickup now for a carpool or fare offer.')
    if(kind==='parcel'&&riders!==1)return setError('Set the rider count to 1 for a parcel delivery.')
    if(kind!=='ride'&&kind!=='intercity'&&kind!=='roundTrip'&&guest)return setError('Select Myself in the rider menu to use this booking option.')
    setInvitation(undefined)
    if (!trip) {
      if (pickup.place && missingStop >= 0) {
        setError('Choose a place for stop ' + (missingStop+1) + ' or remove it.')
        focusField(stops[missingStop].input)
        return
      }
      const isPickup = !pickup.place
      const name = isPickup ? 'pickup' : 'destination'
      setError('Choose a ' + name + ' from the suggested places.')
      focusField(isPickup ? from : to)
      return
    }
    const problem = routeError(trip) || (kind==='roundTrip' && roundTripRouteError(trip))
    if (problem) return setError(problem)
    if (when && when <= Date.now()) {
      setError('Select a new pickup time. Your chosen time has passed.')
      open('time')
      return
    }
    setError('')
    fromSaved.current = false
    setQuote(trip)
    open('prices')
  }

  function populate(plan) {
    changePickup(fieldFor(plan.pickup))
    setStops((plan.stops ?? []).map(place=>makeStop(fieldFor(place))))
    setDestination(plan.dropoff ? fieldFor(plan.dropoff) : {text:''})
    setVehicle(plan.vehicle)
    setPreferred(plan.vehicle)
    setRiders(plan.riders)
    setWhen(plan.when)
  }

  function rebook(ride) {
    const {plan,booking}=receiptBooking(ride)
    selectPlan(plan,{booking})
  }

  function selectPlan({roundTrip,...plan},{booking,invite}={}) {
    setSelection(undefined)
    setBookingDefaults(booking)
    setKind(booking?.kind ?? (invite?'pool':plan.intercity?'intercity':roundTrip?'roundTrip':'ride'))
    setReturnAt(undefined)
    setInvitation(invite)
    setPassenger({})
    setPickupOptions({})
    fromSaved.current = !invite
    setQuote(plan)
    populate(plan)
    if (!routePoints(plan).every(isPakistanPoint)) {
      setError('This route is outside Pakistan. Choose new locations to continue.')
      open(null)
    } else if (plan.when && plan.when <= Date.now()) {
      setError('This planned pickup is in the past. Choose a new time.')
      open('time')
    } else if (catalog.status!=='ready' || !vehicles[plan.vehicle] || plan.riders>vehicles[plan.vehicle].seats || !supportsRoute(plan,vehicles[plan.vehicle]) || airportRestricted(plan,vehicles[plan.vehicle])) {
      setPreferred(-1)
      open('prices')
    } else open('review')
  }

  const editProfile = () => {setMenu(false); setAccountMode(null); setEditingProfile(true)}
  const openAccount = (mode) => {setMenu(false); setAccountMode(mode)}
  const riderDisplay = account && !rider.name ? {...rider,name:'Rider'} : rider
  const avatar = <Avatar name={rider.name} photo={rider.photo} size={38}/>
  const help = () => open('help')
  const safety = () => open('safety')
  const showRides = () => { setSaved(loadPlans()); setHistoryOpen(true); open('saved') }
  const tracking = current === 'tracking'
  // A retry is a new booking. Keep the name while requiring fresh
  // permission before sharing a number with another driver.
  const retry = tracking && (request.ride?.status==='cancelled' || request.ride?.status==='expired')
    ? request.ride.id : undefined
  // An existing ride is a separate, fixed itinerary. Keep a new draft
  // available while viewing it, including when the old search ends.
  const round=isRoundTrip(request.ride?.service)
  const original=round ? outboundRoute(request.ride.plan) : request.ride?.plan
  const pendingDraft = tracking && quote && original && !samePlan(quote,original) ? quote : undefined
  const retryOptions = retry && !pendingDraft ? retryBooking(request.ride) : undefined
  const retryRound = retryOptions?.kind==='roundTrip'
  const booking = retryOptions ?? bookingDefaults
  const checkout = checkoutDraft(retry,booking,selection,invitation)
  function editRetry() {
    if(!retry)return
    if(retryOptions)setKind(retryOptions.kind)
    setBookingDefaults({...booking,retryId:retry})
  }
  const plan = tracking ? (retry ? pendingDraft ?? original : request.ride?.plan) : quote
  const guest = passenger.retry===retry ? passenger.guest :
    retry && !pendingDraft && request.ride?.guest ? {name:request.ride.guest.name} : undefined
  const chooseGuest = (guest)=>setPassenger({retry,guest})
  function swapQuotedStops(first,second) {
    if (!plan?.stops || (tracking && !retry) || request.busy) return
    const next = second==='destination'
      ? {...plan,...swapDestination(plan.stops,plan.dropoff,first)}
      : {...plan,stops:swapStops(plan.stops,first,second)}
    // Quoted screens must never display or submit an invalid route.
    const problem = routeError(next) || ((retryRound || kind==='roundTrip') && roundTripRouteError(next))
    if (problem) return problem
    // Back must lead to the edited prices, never to the original bookmark.
    fromSaved.current = false
    setQuote(next)
    if (retry) {
      editRetry()
      // Start a fresh draft without changing the closed request in history.
      setPassenger({guest})
      populate(next)
      open('review')
    } else {
      // Commit the calculated order once instead of replaying the swap on
      // another array that may already have changed.
      setStops(next.stops.map(place=>makeStop(fieldFor(place))))
      setDestination(fieldFor(next.dropoff))
      setError('')
    }
  }
  const screen = tracking || current === 'review'
  const activity = request.ride ? titles[request.ride.status] : 'Check ride status'
  const enterRide = () => open('tracking')
  const goHome = () => open(null)
  const chooseAgain=()=>{
    if (!plan) return
    editRetry()
    setPassenger({guest})
    setQuote(plan)
    populate(plan)
    setPreferred(-1)
    open('prices')
  }
  const confirm = async (payment) => {
    if (!plan || request.active) return
    if (!vehicles[plan.vehicle] || plan.riders>vehicles[plan.vehicle].seats ||
      !supportsRoute(plan,vehicles[plan.vehicle]) || airportRestricted(plan,vehicles[plan.vehicle])) return chooseAgain()
    const result = await request.confirm(plan,rider.name,payment.pool?{}:pickupOptions,payment,guest)
    if (result === 'failed') return
    if (result === 'existing') {
      setQuote(plan)
      if (tracking) {
        populate(plan)
        open('review')
      }
      return
    }
    setQuote(result === 'booked' ? undefined : plan)
    setPassenger({})
    setPickupOptions({})
    setInvitation(undefined)
    setBookingDefaults(undefined)
    setSelection(undefined)
    setKind('ride')
    setReturnAt(undefined)
    enterRide()
  }
  const shareAssignment = request.ride && request.ride.id+':'+(request.ride.matchRound??0)
  const shareDialog = {
    open:shareFor===shareAssignment,
    show:()=>{
      if (!request.ride || !canShareTrip(request.ride) || request.busy) return
      enterRide()
      setShareFor(shareAssignment)
    },
    close:()=>setShareFor(''),
  }
  const statusShortcut = <button className="rs-shortcut" onClick={enterRide}>
    <span/>{tr(activity)}<ArrowRight size={18}/>
  </button>
  const rideShortcut = canShareTrip(request.ride) ? <div className="ride-shortcuts">
    {statusShortcut}
    <ShareTripButton active={!!request.ride?.tripShare} show={shareDialog.show}/>
  </div> : statusShortcut

  if (driverMode) return <VoiceProvider ride={driver.trip} role="driver" auth={driver.auth ?? undefined} signal={driver.signal} share={driver.share} phone={driver.profile?.phone}>
    <Driver account={driver} riding={request.active} busPanel={driverPage==='#bus-driver'}
    suggested={request.ride?.status === 'searching' ? request.ride.plan.vehicle : undefined}/>

  </VoiceProvider>

  return <VoiceProvider ride={request.ride} role="rider" signal={request.signal} share={request.share} phone={rider.phone}>
    <header id="ride" onKeyDown={e => {if(e.key === 'Escape') setMenu(false)}} onClick={e => {
      if ((e.target).closest('a.logo')) goHome()
    }}>
      <div className="wrap header-row">
        <Logo />
        <RoleSwitch driver={false} count={driver.connectionError ? 0 : driver.badgeCount}
          onTrip={!!driver.trip} riding={request.active}/>
        <nav aria-label="Main navigation" className={menu ? 'open' : ''}>
          <button className="menu-profile" aria-label={tr('Rider profile')} aria-haspopup="dialog" onClick={editProfile}>
            {avatar}<span>{tr('Rider profile')}</span>
          </button>
          <a href="#how" onClick={() => {
            goHome()
            requestAnimationFrame(() => document.getElementById('how')?.scrollIntoView())
          }}>{tr('How it works')}</a>
          <button onClick={safety}>{tr('Safety')}</button>
          <AdminPanelLink onClick={()=>setMenu(false)}/>
        </nav>
        <div className="account">
          <HelpButton onClick={help}/>
          <button aria-label={tr('My rides')} className="my-rides" onClick={showRides}><History size={19}/><span>{tr('My rides')}</span></button>
          <button className={'ra-trigger'+(account?' ra-connected':' ra-signin')} type="button" disabled={request.busy}
            aria-label={tr(account?'Rider account':'Sign in')} aria-haspopup="dialog" onClick={()=>openAccount('signin')}>
            {account ? <><Avatar name={rider.name} photo={rider.photo} size={32}/><span dir="auto">{rider.name || 'Account'}</span><ChevronDown size={15}/></> :
              <>{tr('Sign in')}</>}
          </button>
          {!account && <button className="ra-trigger ra-register" type="button" disabled={request.busy}
            aria-haspopup="dialog" onClick={()=>openAccount('register')}>{tr('Register')}</button>}
          {!account && <button className="account-profile" title="Rider profile" aria-label={tr('Rider profile')} aria-haspopup="dialog" onClick={editProfile}>
            {avatar}
          </button>}
          <button className="menu-button" aria-label={tr('Menu')} aria-expanded={menu} onClick={() => setMenu(!menu)}>
            {menu ? <X/> : <Menu/>}
          </button>
        </div>
      </div>
    </header>
    <Bulletin audience="rider"/>
    {screen ? plan ?
      <RideScreen key={checkout.key} {...store} kind={retryOptions?.kind??kind} initialBooking={booking}
        match={checkout.match} setMatch={match=>setSelection({...checkout,match})}
        rentalHours={checkout.hours} setRentalHours={hours=>setSelection({...checkout,hours})}
        returnAt={returnAt===undefined ? booking?.returnAt : returnAt} setReturnAt={value=>setReturnAt(value??null)}
        changeKind={changeKind} invitation={invitation} signIn={()=>openAccount('signin')} request={request} plan={plan} tracking={tracking}
        viewActive={enterRide} draft={pendingDraft} resumeDraft={()=>open('review')}
        emergency={showEmergency} shareDialog={shareDialog}
        pickupOptions={pickupOptions} setPickupOptions={setPickupOptions}
        guest={guest} chooseGuest={chooseGuest} swap={swapQuotedStops}
        rider={riderDisplay} editProfile={editProfile}
        close={goHome} confirm={confirm} showRides={showRides} chooseAgain={chooseAgain}
        edit={() => {editRetry(); setPassenger({guest}); populate(plan); focusField(plan.pickupOnly ? to : from)}}
        back={tracking || invitation ? goHome : () => open(fromSaved.current ? 'saved' : 'prices')} />
      : <Recover request={request} close={goHome} emergency={showEmergency}/>
    : <main onClick={() => menu && setMenu(false)}>
      {request.active && rideShortcut}
      {catalog.status==='retry' && <div className="service-banner" role="alert">
        {tr('Live prices and bookings are temporarily unavailable.')}
        <button onClick={catalog.retry}>{tr('Try again')}</button>
      </div>}
      <section className="hero" aria-labelledby="book-title">
        <div className="landscape" />
        <div className="wrap hero-content">
          <form className="booking" onSubmit={e => {e.preventDefault(); compareRides()}}>
            <div className="booking-title">
              <h1 id="book-title">{tr('Where to?')}</h1>
              {kind!=='intercity' && <button className="add-stop" type="button" onClick={addStop} disabled={stops.length >= stopLimit}>
                {stops.length >= stopLimit ? stopLimit + ' stops' : <><Plus size={17}/>{tr('Add stop')}</>}
              </button>}
            </div>
            <p>{tr(bookingHint[kind])}</p>
            <BookingKind value={kind} onChange={changeKind} disabled={request.busy}/>
            <ServiceLinks open={kind=>setService({kind})}/>
            {kind==='intercity' && <CityPicker pickup={pickup.place} dropoff={destination.place} ready={catalog.status==='ready'}
              choose={(first,place)=>{
                if(first)changePickup(fieldFor(place))
                else setDestination(fieldFor(place))
                setError('')
              }}/>}
            {kind==='pool' && <PoolJoin disabled={request.active||request.busy||catalog.status!=='ready'} signIn={()=>openAccount('signin')} onJoin={(plan,pool,womenOnly)=>selectPlan(plan,{invite:{pool,womenOnly}})}/>}
            {error && <p className="error" role="alert">{error}</p>}
            <div className="route-fields">
              <LocationInput pickup addresses={addresses.places} input={from} field={pickup} onChange={changePickup}
                onSelect={place => {
                  changePickup(fieldFor(place))
                  focusNext()
                }} locating={locating} onGeo={getLocation}/>
              {stops.map((stop,i)=><LocationInput key={stop.id} near={pickup.place} addresses={addresses.places} input={stop.input} field={stop.field}
                stop={{number:i+1, remove:()=>changeStop(i),
                  up:i>0 ? ()=>swapFields(i,i-1) : undefined,
                  down:()=>swapFields(i,i<stops.length-1 ? i+1 : 'destination')}}
                onChange={field=>changeStop(i,field)}
                onSelect={place=>changeStop(i,fieldFor(place))}/>)}
              <LocationInput near={pickup.place} addresses={addresses.places} input={to} field={destination} onChange={f => {setDestination(f); setError('')}}
                optionalDestination={optionalDestination} pickupOnlyAction={trip?.pickupOnly ? compareRides : undefined}
                onSelect={place => {setDestination(fieldFor(place)); setError('')}}
                swapLabel={stops.length ? 'Swap destination with last stop' : 'Swap locations'}
                onSwap={stops.length ? ()=>swapFields(stops.length-1,'destination') : reverseRoute}/>
            </div>
            <SwapStops names={stops.map(s=>s.field.text)} destination={destination.text} swap={swapFields} reverse={reverseRoute}/>
            <AddressShortcuts book={addresses} pickup={pickup.place} destination={destination.place}
              choose={(place,fromPickup)=>{
                if (fromPickup) changePickup(fieldFor(place))
                else {setDestination(fieldFor(place)); setError('')}
              }}/>
            <NearbyButton open={()=>{setError('');open('nearby')}}/>
            <div className="ride-settings">
              <button type="button" onClick={() => open('time')} aria-haspopup="dialog" className={when ? 'scheduled' : ''}>
                <Clock3 size={19}/><span>{timeLabel(when)}</span><ChevronDown size={17}/>
              </button>
              {kind==='parcel'&&riders===1&&!guest?<span className="parcel-count"><Package size={19}/>1 parcel</span>:
              <button type="button" onClick={() => open('riders')} aria-haspopup="dialog"
                className={guest ? 'guest-count' : undefined} aria-label={guest ? countLabel(riders)+' · Booking for '+guest.name : undefined}>
                <UserRound size={19}/><span>{guest ? 'For '+guest.name : countLabel(riders)}</span><ChevronDown size={17}/>
              </button>}
            </div>
            {preference >= 0 && <button type="button" className="preference" onClick={() => setPreferred(-1)}>
              {vehicles[preference].title} preferred <X size={15}/>
            </button>}
            <button className="primary" type="submit" disabled={locating}>{tr(trip?.pickupOnly ? 'See metered fares' : 'See prices')} <ArrowRight size={21} strokeWidth={2.25}/></button>
          </form>
        </div>
      </section>
      <Explore key={String(airport)} airport={airport} choose={i => {setVehicle(i); open('details')}} help={help} safety={safety}/>
    </main>}
    {panel==='nearby' && <NearbyPicker pickup={pickup} changePickup={changePickup} error={error}
      locating={locating} getLocation={getLocation} addresses={addresses.places}
      plan={{pickup:pickup.place,dropoff:destination.place,stops:stopPlaces,riders,when,intercity:kind==='intercity'}}
      edit={()=>focusField(from)} close={close}/>}
    {panel === 'help' && <Modal title="Help & privacy" close={close}><Help/></Modal>}
    {panel === 'safety' && <Modal title="Ride safety" close={close}>
      <button className="trip-sos" aria-haspopup="dialog" onClick={showEmergency}>
        <Siren aria-hidden="true" size={20}/>{tr('Emergency SOS')}
      </button>
      {request.active && rideShortcut}
      <Safety/>
    </Modal>}
    {emergency && <Emergency ride={request.ride} close={()=>setEmergency(false)}/>}
    {panel === 'time' && <Modal title="Pickup time" close={close}>
      <TimePicker when={when} select={t => {setWhen(t); setReturnAt(undefined); setError(''); close()}}/>
    </Modal>}
    {panel === 'riders' && <Modal title="Number of riders" close={close}>
      <div className="count-grid">
        {[1, 2, 3, 4, 5, 6].map(n => <button key={n} aria-pressed={n===riders} onClick={() => {
          setRiders(n)
          if (preferred >= 0 && (!vehicles[preferred] || n > vehicles[preferred].seats)) setPreferred(-1)
          close()
        }}>{countLabel(n)} {n === riders && <Check size={16}/>}</button>)}
      </div>
      <p className="note">We’ll show ride types with room for your group. {kind==='ride'&&'Set a destination and select two or more riders to split the fare at checkout.'}</p>
      {!request.active && (kind==='ride'||kind==='intercity'||kind==='roundTrip'||guest) && <GuestChoice guest={guest} update={value=>{chooseGuest(value);close()}}/>}
    </Modal>}
    {panel === 'details' && <Modal title={vehicles[vehicle].title} close={close}>
      {priceStatus ?? <CarDetail index={vehicle} riders={riders} airport={airport} editRoute={close} changeRiders={()=>open('riders')} onChoose={i => {
        setPreferred(i)
        setVehicle(i)
        close()
        if (trip) compareRides()
        else focusField(!pickup.place ? from : stops[missingStop]?.input ?? to)
      }}/>}
    </Modal>}
    {panel === 'prices' && quote && <Modal key="prices" title="Choose a ride" close={close}>
      {priceStatus ?? <Prices kind={kind} rentalHours={checkout.hours} plan={quote} preferred={preference} swap={swapQuotedStops} editRoute={close} changeRiders={()=>open('riders')} choose={selected => {
        // A fast second tap may select a card while a reorder is pending.
        // Apply its category to the latest order in the same update queue.
        setQuote(latest=>latest && latest.stops!==selected.stops ? {...latest,vehicle:selected.vehicle} : selected)
        setVehicle(selected.vehicle)
        open('review')
      }}/>}
    </Modal>}
    {panel === 'saved' && <Modal key="saved" title="My rides" close={close}>
      <RiderProfile value={riderDisplay} edit={editProfile}/>
      <button type="button" className="bus-library-link" aria-haspopup="dialog" onClick={()=>setBus('tickets')}>
        <Ticket size={19} aria-hidden/> Bus tickets <ArrowRight size={18} aria-hidden/>
      </button>
      <ServiceLinks open={kind=>setService({kind,history:true})}/>
      {request.active && rideShortcut}
      {account && <UpcomingRides key={account.id} token={account.id} refresh={request.restoreActive}/>}
      <RideLibrary history={historyOpen} setHistory={setHistoryOpen} latest={request.ride?.status}
        rebook={request.active ? undefined : rebook} onRated={request.onRated}>
        <MyRides {...store} select={selectPlan} start={() => {
          setPassenger({})
          changePickup({text:''})
          setStops([])
          setDestination({text:''})
          setWhen(null)
          setRiders(1)
          setPreferred(-1)
          focusField(from)
        }}/>
      </RideLibrary>
    </Modal>}
    {service&&<ServicePanel key={service.kind} {...service} account={account} close={()=>setService(null)}
      register={()=>{serviceReturn.current=service;openAccount('register')}}
      signIn={()=>{serviceReturn.current=service;openAccount('signin')}}/>}
    {bus && <Modal title="Roam Bus" close={()=>setBus(null)}>
      <BusBooking account={account} initialTickets={bus==='tickets'} resumeSignin={bus==='resume'}
        signIn={()=>{busReturn.current=true;openAccount('signin')}}/>
    </Modal>}
    {accountMode && <RiderAccount merchant={serviceReturn.current?.kind==='merchant'} initialMode={accountMode} profile={rider} active={request.active} close={()=>{busReturn.current=false;serviceReturn.current=null;setAccountMode(null)}} edit={editProfile}
      viewRide={()=>{setAccountMode(null);enterRide()}}/>}
    {editingProfile && <ProfileEditor value={rider} loginEmail={account?.email} close={()=>setEditingProfile(false)}
      save={async next=>{
        if (account && next.name!==account.name) await updateRiderName(next.name)
        saveRider(next)
        setRider(next)
      }}/>}
  </VoiceProvider>
}

// A trip link never mounts the rider or driver sessions, even on a device
// which has used Roam before. Fragments stay out of URL requests and referrers.
function Route() {
  useLanguage()
  const [hash,setHash] = useState(location.hash)
  const [session,setSession]=useState(0)
  const serviceReturn=useRef(null)
  const busReturn=useRef(false)
  useEffect(()=>{
    const change = () => setHash(location.hash)
    const reset = () => setSession(value=>value+1)
    const expired = (event) => {
      const key=(event).detail
      if (restoreAccount()?.key!==key) return
      signOut(key)
      reset()
    }
    window.addEventListener('hashchange',change)
    window.addEventListener('roam-rider-session',reset)
    window.addEventListener('roam-driver-session',reset)
    window.addEventListener('roam-driver-expired',expired)
    return ()=>{
      window.removeEventListener('hashchange',change)
      window.removeEventListener('roam-rider-session',reset)
      window.removeEventListener('roam-driver-session',reset)
      window.removeEventListener('roam-driver-expired',expired)
    }
  },[])
  if (hash.startsWith('#incoming=')) return <IncomingCall key={hash} hash={hash}/>
  if (hash.startsWith('#trip=')) return <FollowTrip key={hash} token={hash.slice(6)}/>
  if (hash==='#office') return <Office/>
  if (/^\/merchant\/?$/.test(location.pathname)) return <RememberedAccounts><MerchantDashboard key={session}/></RememberedAccounts>
  return <RememberedAccounts><App key={session} busReturn={busReturn} serviceReturn={serviceReturn}/></RememberedAccounts>
}

createRoot(document.getElementById('root')).render(<Route/>)
