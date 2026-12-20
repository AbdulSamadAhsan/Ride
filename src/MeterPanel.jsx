import {Gauge} from 'lucide-react'
import {money} from './Earnings.jsx'
import {tr} from './language.mjs'
import './meter-panel.css'

export function MeterPanel({ride}) {
  const m=ride.meter
  if(!m)return null
  const stopped=!!m.stoppedAt
  return <section className="rs-meter" aria-label={tr('Trip meter')}>
    <h3><Gauge size={19} aria-hidden/>{tr(stopped?'Meter stopped':'Meter running')}</h3>
    <dl>
      <div><dt>{tr('GPS distance')}</dt><dd dir="ltr">{m.km.toFixed(1)} km</dd></div>
      <div><dt>{tr('Trip time billed')}</dt><dd dir="ltr">{m.minutes} min</dd></div>
      <div><dt>{tr(stopped?'Total fare':'Meter so far')}</dt><dd dir="ltr">{money(ride.quoteCents)}</dd></div>
    </dl>
    {m.gap&&<p className="rs-meter-gap" role="status">{tr('GPS gap flagged for review. Only recorded distance and elapsed time count.')}</p>}
    <p>{tr(stopped
      ? 'Check the fare before sharing your end OTP. Waiting for the code won’t add to the fare.'
      : 'Tell the driver where to stop. Time is billed per started minute. Your end OTP unlocks when the driver stops the meter.')}</p>
  </section>
}
