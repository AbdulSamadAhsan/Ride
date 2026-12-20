import {useState} from 'react'
import {Gauge} from 'lucide-react'
import {money} from './Earnings.jsx'
import {tr} from './language.mjs'
import {dispatch} from './dispatch.js'
import './meter-panel.css'

function ReviewReading({ride,token,refresh,disabled}) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const proposal=ride.meter.proposal
  async function decide(decision) {
    if(busy||disabled)return
    setError('')
    setBusy(true)
    try {
      await dispatch({action:'decideMeter',token,id:ride.id,proposalId:proposal.id,decision})
    } catch(e) {
      setError(tr(e.message))
      setBusy(false)
    } finally {
      refresh()
    }
  }
  return <div className="rs-meter-review">
    <strong>{tr('Review the odometer fare')}</strong>
    <p>{tr(proposal.airportDropoff?'Airport drop-off':'No airport drop-off')}</p>
    <p>{tr('Check the readings, distance and fare before approving. Waiting for approval adds no time charges.')}</p>
    {error && <p role="alert" className="error">{error}</p>}
    <button className="primary" type="button" disabled={disabled||busy} onClick={()=>decide('accepted')}>
      {tr(busy?'Updating…':'Approve distance and fare')}
    </button>
    <button className="secondary" type="button" disabled={disabled||busy} onClick={()=>decide('declined')}>
      {tr('Request correction')}
    </button>
  </div>
}

export function MeterPanel({ride,token,refresh,disabled}) {
  const m=ride.meter
  if(!m)return null
  const stopped=!!m.stoppedAt
  const manual=m.mode==='odometer'
  const pending=manual&&!m.confirmed
  const proposal=m.proposal
  const fareLabel=proposal?'Proposed fare':pending?'Before distance':stopped?'Total fare':'Meter so far'
  return <section className="rs-meter" aria-label={tr('Trip meter')}>
    <h3><Gauge size={19} aria-hidden/>{tr(stopped?'Meter stopped':'Meter running')}{manual && ' · '+tr('Odometer')}</h3>
    <dl>
      {manual && <div><dt>{tr('Start reading')}</dt><dd dir="ltr">{(m.odometerStart/10).toFixed(1)} km</dd></div>}
      {manual && (proposal || m.confirmed) && <div><dt>{tr('End reading')}</dt><dd dir="ltr">{((proposal?.odometerEnd??m.odometerEnd)/10).toFixed(1)} km</dd></div>}
      {(!pending || proposal) &&
        <div><dt>{tr(manual?'Odometer distance':'GPS distance')}</dt><dd dir="ltr">{(proposal?.km??m.km).toFixed(1)} km</dd></div>}
      <div><dt>{tr('Trip time billed')}</dt><dd dir="ltr">{m.minutes} min</dd></div>
      <div><dt>{tr(fareLabel)}</dt><dd dir="ltr">{money(proposal?.totalCents??ride.quoteCents)}</dd></div>
    </dl>
    {m.gap&&<p className="rs-meter-gap" role="status">{tr('GPS gap flagged for review. Only recorded distance and elapsed time count.')}</p>}
    {proposal ? <ReviewReading key={proposal.id} ride={ride} token={token} refresh={refresh} disabled={disabled}/> :
      pending ? <p role="status">{tr(m.declined
        ? 'Correction requested. Wait for the driver to send a new reading. Time charges have stopped.'
        : 'Check the starting reading with the driver. At drop-off, review the distance and fare to unlock your end OTP.')}</p> :
        <p>{tr(stopped
          ? 'Check the fare before sharing your end OTP. Waiting for the code won’t add to the fare.'
          : 'Tell the driver where to stop. Time is billed per started minute. Your end OTP unlocks when the driver stops the meter.')}</p>}
  </section>
}
