import { useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight, CarFront, CheckCircle2, ChevronRight, MapPin, ShieldCheck, UserRound } from 'lucide-react'
import {tr} from './language.mjs'
import { vehicles } from './rides.js'
import { canServeAirport } from '../shared/airport.mjs'
import { Car, Logo } from './Shared.jsx'

const steps = [
  { Icon: MapPin, title: 'Set your pickup', text: 'Enter your pickup and choose a time. For a regular ride, leave the destination blank to travel by meter.' },
  { Icon: CarFront, title: 'Compare rides', text: 'Check the fare estimate or meter rates. Pick a vehicle with enough room for everyone.' },
  { Icon: CheckCircle2, title: 'Find a driver', text: 'Confirm your ride to send a request. When a driver accepts, check their name, vehicle and number plate.' },
]

export function DashboardLinks({onClick}) {
  return <>
    <a className="dashboard-link merchant-dashboard-link" href="/merchant" target="_blank" rel="noopener noreferrer" onClick={onClick}>
      {tr('Merchant dashboard')}<ArrowUpRight size={16} aria-hidden="true"/>
    </a>
    <a className="dashboard-link admin-panel-link" href="https://roam-fleet-admin.vercel.app/" target="_blank" rel="noopener noreferrer" onClick={onClick}>
      {tr('Admin panel')}<ArrowUpRight size={16} aria-hidden="true"/>
    </a>
  </>
}

export function Explore({ choose, help, safety, airport, browsing }) {
  const strip = useRef(null)
  const [start, setStart] = useState(true)
  const [end, setEnd] = useState(false)
  // Lead with Standard, Bike and Rickshaw, then follow catalog order.
  const first = [0,4,5]
  const order = [...first, ...vehicles.map((_,i)=>i).filter(i=>!first.includes(i))]
    .filter(i=>vehicles[i] && (!airport || canServeAirport(i,vehicles[i])))

  function shift(direction) {
    const row = strip.current
    if (row.children.length < 2) return
    const step = row.children[1].getBoundingClientRect().left - row.children[0].getBoundingClientRect().left
    const atEnd = row.scrollWidth - row.clientWidth - row.scrollLeft < 2
    const atStart = row.scrollLeft < 2
    row.scrollTo({
      left: atEnd && direction > 0 ? 0 : atStart && direction < 0 ? row.scrollWidth : row.scrollLeft + step * direction,
    })
  }

  return <>
    <section className="wrap ways" id="options" aria-labelledby="ways-heading">
      <div className="section-title">
        <h2 id="ways-heading">Ways to ride</h2>
        {order.length>1 && <div className="arrows">
          <button className={'circle' + (start ? ' edge' : '')} aria-label="Previous rides" onClick={() => shift(-1)}><ArrowLeft size={21}/></button>
          <button className={'circle' + (end ? ' edge' : '')} aria-label="Next rides" onClick={() => shift(1)}><ArrowRight size={21}/></button>
        </div>}
      </div>
      {!order.length && <p className="airport-note" role="status">Airport trips are currently unavailable. Please check back later.</p>}
      <div className="ride-strip" ref={strip} onScroll={e => {
        const row = e.currentTarget
        setStart(row.scrollLeft < 2)
        setEnd(row.scrollWidth - row.clientWidth - row.scrollLeft < 2)
      }}>
        {order.map(index => {
          const vehicle = vehicles[index]
          return (
          <button key={vehicle.id} onClick={() => choose(index)} className="ride-card"
            style={{backgroundColor:vehicle.color}}>
            <span className="card-name">{vehicle.title}</span>
            <span className="card-details">{vehicle.description}</span>
            <span className="seats"><UserRound size={15} strokeWidth={2.2}/> {vehicle.seats}</span>
            <Car index={index}/>
            <ArrowUpRight className="card-arrow" size={18}/>
          </button>)
        })}
      </div>
    </section>
    <section id="how" className="wrap how">
      <h2>How it works</h2>
      <div className="steps">
        {steps.map(({ Icon, title, text }, i) =>
          <article key={title}>
            <span><Icon size={24}/></span>
            <h3>{i + 1}. {title}</h3><p>{text}</p>
          </article>)}
      </div>
      <button className="safety-link" id="safety" onClick={safety}>
        <ShieldCheck size={32}/><span>Ride safety &amp; Emergency SOS</span><ChevronRight size={22}/>
      </button>
    </section>
    <footer>
      <div className="wrap">
        <Logo/>
        <span className="credits">Search by <a href="https://photon.komoot.io" target="_blank" rel="noreferrer">Photon</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a></span>
        {!browsing && <a href="#driver" className="driver-link">Driver dashboard</a>}
        <DashboardLinks/>
        <button onClick={help}>Help &amp; privacy</button>
      </div>
    </footer>
  </>
}

export function Safety() {
  return <div className="safety-tips">
    <h3>Choose a safe pickup spot</h3>
    <p>Wait in a well-lit area where a driver can pull over safely. Stay indoors until the car arrives if you can.</p>
    <h3>Check the car and driver</h3>
    <p>Match the number plate, car and driver’s name to your booking. Ask who they’re picking up before you get in.</p>
    <h3>Keep someone in the loop</h3>
    <p>Once a driver accepts, tap Share trip on the ride screen. Send the link only to someone you trust. You can add your live location or stop sharing at any time.</p>
    <h3>In an emergency</h3>
    <p>In Pakistan, call Police 15 or Rescue 1122 where available. Emergency SOS gives you a dialing shortcut and trip details to read out. Roam cannot dispatch help.</p>
  </div>
}
