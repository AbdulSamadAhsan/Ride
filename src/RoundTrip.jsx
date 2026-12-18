import {ArrowLeftRight} from 'lucide-react'
import {pickupFields,pickupTimestamp} from '../shared/pakistan-time.mjs'
import {beforeReturn,returnCharge,returnTimeError,returnWindow,roundTripRouteError} from '../shared/round-trip.mjs'
import {money} from './Earnings.jsx'
import {pickupStamp} from './time.js'

export function ReturnTime({outbound,returnAt,onChange,category,total,now,disabled}) {
  const {earliest,latest,returning}=returnWindow(outbound,now)
  const error=returnTimeError(outbound,returnAt,now)
  const {returnWaitMinutes,returnWaitCents}=error ? {} : returnCharge({waitingSince:earliest,returnAt},category,returnAt)
  const rate=money(category.perMinuteCents)
  return <section className="booking-service return-time" aria-label="Round trip">
    <div className="service-heading"><ArrowLeftRight size={19} aria-hidden/>Plan your return</div>
    <p>Arrive at <strong>{outbound.dropoff.name}</strong> around {pickupStamp(earliest)}. Your driver waits there and takes you straight back to {outbound.pickup.name}.</p>
    <label>Return departure (PKT)
      <input required type="datetime-local" disabled={disabled} min={pickupFields(earliest)} max={pickupFields(latest)}
        value={returnAt ? pickupFields(returnAt) : ''}
        onChange={e=>onChange(e.target.value ? pickupTimestamp(...e.target.value.split('T')) : undefined)}/>
    </label>
    <div className="return-presets" role="group" aria-label="Wait after estimated arrival">
      {[15,30,60].map(min=>{
        const next=earliest+min*60000
        return <button type="button" key={min} onClick={()=>onChange(next)} aria-pressed={next===returnAt}
          disabled={disabled || next>latest}>{min} min wait</button>
      })}
    </div>
    {error && (returnAt || earliest>latest || roundTripRouteError(outbound)) ?
      <p className="error" role="alert">{error}</p> :
      <p>Choose when to leave {outbound.dropoff.name}, by {pickupStamp(latest)}. Both legs and waiting must fit within 9 hours.</p>}
    <p>Finish early and pay for fewer driving minutes, subject to the minimum fare. Driving time is capped at the estimate for both legs combined.</p>
    <p>Waiting costs {rate} in cash per started minute, up to the reserved wait. Charges stop when you leave or at the booked time, whichever comes first. Pickup waiting is separate.</p>
    {!error && <div className="return-estimate" aria-live="polite">
      <div>Travel both ways <b>{money(total)}</b></div>
      <div>Reserved wait · {returnWaitMinutes} min <b>+{money(returnWaitCents)}</b></div>
      <div>Estimated total <strong>{money(total+returnWaitCents)}</strong></div>
      <p>Back at {outbound.pickup.name} around {pickupStamp(returnAt+returning)}.</p>
    </div>}
  </section>
}

export function RoundTripDetails({ride,driver}) {
  const {status,plan,service,category}=ride
  const {waitingSince,returnAt,returnStartedAt,reservedWaitMinutes}=service
  const active=['searching','accepted','arrived','riding'].includes(status)
  const waiting=waitingSince!=null && beforeReturn(service)
  const destination=plan.stops.at(-1).name
  return <section className="booked-service" aria-label="Round trip">
    <div className="service-heading"><ArrowLeftRight size={19} aria-hidden/>Round trip · {status==='riding' ?
      waiting ? 'Waiting' : returnStartedAt ? 'Returning' : 'Outbound' : 'One driver'}</div>
    <p>Scheduled return · {pickupStamp(returnAt)}<br/><strong>{destination}</strong> → <strong>{plan.pickup.name}</strong></p>
    {status==='riding' && service.serverNow-service.startedAt>=10*3600000 && <p role="status">
      Your round trip is still active after 10 hours. The original travel and waiting limits still apply. Finish with the end OTP at the final destination.
    </p>}
    {active && reservedWaitMinutes!=null && <p>{driver?'Earnings adjust':'Your fare adjusts'} at completion if driving takes fewer minutes than estimated. The category minimum applies.</p>}
    {active && !returnStartedAt && <p>{driver?'You keep':'Pay the driver'} {money(category.perMinuteCents)} per started minute of waiting at {destination}{reservedWaitMinutes!=null?' (up to '+reservedWaitMinutes+' min)':''}. Billing stops at the booked time or an earlier departure.</p>}
    {status==='riding' && !waitingSince && <p>{driver?'Mark arrival only when you reach the destination.':'Your driver will wait at the destination. The end OTP is available on the return leg.'}</p>}
    {waiting && status==='riding' && <p role="status">Waiting since {pickupStamp(waitingSince)}. {driver?'Start the return when the passenger is back on board.':'Tell your driver when you’re ready to head back.'}</p>}
    {returnStartedAt!=null && <p>Return started {pickupStamp(returnStartedAt)}.</p>}
    {status==='riding' && returnStartedAt!=null && ride.returnWaitMinutes<reservedWaitMinutes &&
      <p>Return wait · {ride.returnWaitMinutes} of {reservedWaitMinutes} min billed. {money((reservedWaitMinutes-ride.returnWaitMinutes)*category.perMinuteCents)} saved.</p>}
  </section>
}
