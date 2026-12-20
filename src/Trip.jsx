import {tr} from './language.mjs'
import {roundTripRoute} from '../shared/round-trip.mjs'
import { ArrowRight, ChevronRight, Clock3, MapPinned, Plane, Trash2, UserRound } from 'lucide-react'
import { Car, NoMatchingRides, RideRates } from './Shared.jsx'
import { money } from './Earnings.jsx'
import { SwapStops } from './SwapStops.jsx'
import { customerFare } from '../shared/customer.mjs'
import { poolOffer } from '../shared/pool-price.mjs'
import { minimumRentalHours,serviceFare } from '../shared/services.mjs'
import { estimatePlan, supportsRoute, cityFor } from '../shared/fare.mjs'
import { canServeAirport, isAirportTrip } from '../shared/airport.mjs'
import { served } from '../shared/rules.mjs'
import { countLabel, travelTime, getEstimate, ratesFor, rideRules, timeLabel, vehicleFor, vehicles } from './rides.js'

function Route({ plan,parcel }) {
  return <div className="route-info">
    {plan.pickupOnly ? <strong className="route-order">
      <span>Pickup · <b>{plan.pickup.name}</b></span>
      <small>{tr('Metered ride')} · {tr('No destination set')}</small>
    </strong> : plan.stops?.length ? <strong className="route-order">
      <span>Pickup · <b>{plan.pickup.name}</b></span>
      {plan.stops.map((stop,i)=><small key={i}>Stop {i+1} · <b>{stop.name}</b></small>)}
      <span>Destination · <b>{plan.dropoff.name}</b></span>
    </strong> : <strong>{plan.pickup.name} <ArrowRight size={17}/> {plan.dropoff.name}</strong>}
    <small>{timeLabel(plan.when)} · {parcel?'1 parcel':countLabel(plan.riders)}</small>
  </div>
}

// The plan on each card is also the one used for its price and for checkout.
// Sorting the vehicles must never sort or recreate the passenger's stops.
export function rideOptions(plan) {
  const airport = isAirportTrip(plan)
  return vehicles
    .filter((v,i)=>v.seats >= plan.riders && supportsRoute(plan,v) && (!airport || canServeAirport(i,v)))
    .map(v=>{
      const selected = {...plan,vehicle:v.id}
      return {...ratesFor(selected),plan:selected,quote:getEstimate(selected)}
    })
    .sort((a,b)=>a.quote.totalCents-b.quote.totalCents)
}

export function Prices({ plan, kind='ride', rentalHours, preferred, choose, changeRiders, editRoute, swap }) {
  const route=kind==='roundTrip' ? roundTripRoute(plan) : plan
  const estimate = plan.pickupOnly ? undefined : estimatePlan(route)
  const airport = isAirportTrip(plan)
  const hours=kind==='rental'?Math.max(rentalHours??0,minimumRentalHours(plan)):0
  const options = rideOptions(plan).filter(v=>kind!=='pool'||v.seats>plan.riders).map(v=>{
    if(kind==='roundTrip')return {...v,quote:getEstimate(roundTripRoute(v.plan))}
    if(kind==='pool')return {...v,quote:customerFare(v.quote,poolOffer)}
    if(hours)return {...v,quote:serviceFare(v.plan,v,{type:'rental',hours})}
    return v
  }).sort((a,b)=>a.quote.totalCents-b.quote.totalCents)
  if(!served(plan.pickup,rideRules))return <div className="empty">
    <h3>Outside our pickup area</h3>
    <p>Pickups are available in {rideRules.areas.map(a=>a.name).join(', ')}.</p>
    <button className="primary" onClick={editRoute}>Change pickup</button>
  </div>
  return <>
    <div className="route-summary"><MapPinned size={24}/><Route plan={route} parcel={kind==='parcel'}/></div>
    {estimate ? <>
      <SwapStops names={plan.stops?.map(stop=>stop.name) ?? []} destination={plan.dropoff.name} swap={swap}/>
      <div className="distance"><Clock3 size={16}/> About {travelTime(estimate.minutes,plan.intercity)} · {estimate.km} km</div>
    </> : <p className="note">{tr('Tell your driver where to go. Your fare starts at the minimum and adjusts to the distance travelled and time on the meter.')}</p>}
    {plan.intercity && <p className="note"><b>City to city · {cityFor(plan.pickup)} → {cityFor(plan.dropoff)}</b><br/>Direct, one-way ride. Time and distance are estimates and do not change the fixed fare.</p>}
    {kind==='roundTrip'&&<p className="note">Includes the return to {plan.pickup.name} with the same driver. Set your return time at checkout. Waiting costs the category’s per-minute rate.</p>}
    {kind==='rental'&&<p className="note">Estimates for {hours} {hours===1?'hour':'hours'}. Choose a duration at checkout. The fare adjusts to the minutes used, including overtime. The minimum fare applies.</p>}
    {kind==='pool'&&<p className="note">Includes 20% off. Shared rides need room for at least one more passenger.</p>}
    {kind==='bid'&&<p className="note">Choose a category to offer 80–120% of its regular fare.</p>}
    {airport && options.length>0 && <div className="airport-note"><Plane size={18} aria-hidden/>
      <span>Showing only rides available for airport trips. Each estimate includes the airport fee shown below.</span>
    </div>}
    {!options.length && plan.intercity ? <div className="empty">
      <h3>No matching city fare</h3>
      <p>No car is priced for this city pair, group size and pickup or drop-off requirements.</p>
      <button className="primary" onClick={editRoute}>Edit route</button>
    </div> : !options.length ? <NoMatchingRides riders={plan.riders} airport={airport} changeRiders={changeRiders} editRoute={editRoute}/> : <>
      <div className="fares">
        {options.map(v => (
          <button type="button" className={'fare' + (preferred === v.id ? ' preferred' : '')} key={v.id} onClick={() => choose(v.plan)}>
            <Car index={v.id}/>
            <span>{v.title}<small><UserRound size={14}/> {v.seats}</small></span>
            <b>{plan.pickupOnly ? tr('From')+' '+money(v.quote.totalCents) : v.quote.price}
              {v.quote.airportPercent !== undefined && <small className="fare-airport">Airport fee · {v.quote.airportPercent}%</small>}
            </b>
            <ChevronRight size={18}/>
            <RideRates category={v}/>
          </button>
        ))}
      </div>
      <p className="note">{plan.intercity ? 'Prices include applicable rider charges. Review the breakdown before requesting your ride.' : plan.pickupOnly
        ? 'Starting fares include applicable rider charges. Base, per-km and per-minute rates are before taxes and fees.'
        : 'Rates are before taxes and fees. Estimates include any rider commission, GST and insurance. Choose a ride to review the total and route.'}</p>
    </>}
  </>
}

export function MyRides({ saved, update, storageError, select, start }) {
  if (!saved.length) return <div className="empty">
    <div className="car-scene" style={{background:vehicles[0].color}}><Car index={0}/></div>
    <h3>No saved rides yet</h3>
    <p>Plan a trip and save it here to revisit your route and price estimate on this device.</p>
    <button className="primary" onClick={start}>Plan a ride <ArrowRight size={19}/></button>
  </div>
  return <>
    <p className="note">Plans are saved in this browser. Open History to view your past rides.</p>
    <div className="saved-list">
      {saved.map((p, i) => <div key={i} className="saved-ride">
        <button onClick={() => select(p)}>
          <strong>{vehicleFor(p.vehicle).title}</strong>
          {p.intercity && <strong>City to city</strong>}{p.roundTrip && <strong>Round trip</strong>}<Route plan={p} />
        </button>
        <button className="circle" aria-label={p.pickupOnly ? 'Delete metered ride from ' + p.pickup.name : 'Delete plan to ' + p.dropoff.name}
          onClick={() => update(saved.filter((_, n) => n !== i))}><Trash2 size={17}/></button>
      </div>)}
    </div>
    {storageError && <p className="error" role="alert">{storageError}</p>}
    <button className="primary" onClick={start}>Plan another ride <ArrowRight size={19}/></button>
  </>
}
