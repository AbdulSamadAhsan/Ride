import {cityFor} from '../shared/fare.mjs'
import {canServeIntercity} from '../shared/catalog.mjs'
import {cityLandmarks} from '../shared/landmarks.mjs'
import {vehicles} from './rides.js'

export function CityPicker({pickup,dropoff,choose,ready}) {
  const pairs=vehicles.filter(canServeIntercity).flatMap(c=>Object.keys(c.intercityFares??{}).map(pair=>pair.split('|')))
  const cities=[...new Set(pairs.flat())].sort()
  const from=cityFor(pickup), to=cityFor(dropoff)
  const destinations=cities.includes(from) ? cities.filter(city=>city!==from && pairs.some(pair=>pair.includes(from)&&pair.includes(city))) : cities
  const selector=(label,items,city,first)=><label>{label}
    <select value={items.includes(city)?city:''} onChange={e=>choose(first,cityLandmarks[e.target.value])}>
      <option disabled value="">Select city</option>
      {items.map(name=><option key={name}>{name}</option>)}
    </select>
  </label>
  return <section className="city-picker" aria-label="City pair">
    {cities.length ? <>
      <div>{selector('From city',cities,from,true)}{selector('To city',destinations,to,false)}</div>
      <p>Check the pickup and drop-off below. You can change either location within its city. The route is fixed once booked.</p>
    </> : <p>{ready?'No city pairs are available yet. The fleet admin must set a fixed fare before bookings open.':'City pairs will appear when live prices load.'}</p>}
  </section>
}
