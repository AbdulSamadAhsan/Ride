import { Check } from 'lucide-react'
import { directionsLink } from './rides.js'
import './itinerary.css'

export function Itinerary({plan,approximate,reached=0}) {
  return <div className={'review-locations'+(plan.stops?.length ? ' via-route' : '')}>
    <div className="pickup"><span className="point"/><span>{plan.pickup.name}{!approximate && <small>{plan.pickup.address}</small>}</span></div>
    {plan.stops?.map((point,i)=><div className="route-stop" key={i}>
      <span className={'stop-number'+(i<reached?' reached':'')} aria-label={'Stop '+(i+1)+(i<reached?' reached':'')}>
        {i<reached ? <Check size={13} strokeWidth={3}/> : i+1}
      </span>
      <span>{point.name}{!approximate && <small>{point.address}</small>}</span>
    </div>)}
    <div className="dropoff"><span className="point"/><span>{plan.dropoff.name}{!approximate && <small>{plan.dropoff.address}</small>}</span></div>
  </div>
}

export function directions(plan, riding, reached=0) {
  return riding
    ? directionsLink({dropoff:plan.dropoff,stops:plan.stops?.slice(reached)})
    : directionsLink({dropoff:plan.pickup})
}
