import { tr } from './language.mjs'
import { paidTotals } from '../shared/totals.mjs'
import { PersonScore } from './Rating.jsx'

const currency = new Intl.NumberFormat('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2})
export const money = (cents) => 'Rs '+currency.format(cents/100)

export function DriverEarnings({amounts, paid=false,subtotalCents,offer=false}) {
  // Older requests without deductions use the original subtotal, as in paidTotals.
  const netCents = amounts?.netCents ?? subtotalCents
  if (netCents === undefined) return null
  return <dl className="driver-earnings">
    {subtotalCents !== undefined && <div><dt>Fare before tax</dt><dd>{money(subtotalCents)}</dd></div>}
    {amounts?.feeCents!==undefined && <div><dt>Platform fee · {amounts.percent}%</dt><dd>−{money(amounts.feeCents)}</dd></div>}
    {amounts?.gstCents !== undefined && <div><dt>Driver GST · {amounts.gstPercent}%</dt><dd>−{money(amounts.gstCents)}</dd></div>}
    {amounts?.insuranceCents !== undefined && <div><dt>Driver insurance · {amounts.insurancePercent}%</dt><dd>−{money(amounts.insuranceCents)}</dd></div>}
    {amounts?.airportCents !== undefined && <div><dt>Driver airport fee · {amounts.airportPercent}%</dt><dd>{amounts.airportCents > 0 && '−'}{money(amounts.airportCents)}</dd></div>}
    {!!amounts?.returnWaitCents && <div><dt>Return wait</dt><dd>+{money(amounts.returnWaitCents)}</dd></div>}
    {!!amounts?.waitingCents && <div><dt>Pickup waiting</dt><dd>+{money(amounts.waitingCents)}</dd></div>}
    {!!amounts?.tipCents && <div><dt>{tr('Driver tip')}{amounts.driverTipPercent && ' · '+amounts.driverTipPercent+'% '+tr('share')}</dt><dd>+{money(amounts.tipCents)}</dd></div>}
    {!!amounts?.bonusCents && <div><dt>Ride bonus</dt><dd>+{money(amounts.bonusCents)}</dd></div>}
    <div className={offer ? 'dr-net' : undefined}>
      <dt>{offer ? <>Net earnings<small>After all deductions</small></> : paid ? 'Net earnings' : 'You keep after payment'}</dt>
      <dd>{money(netCents)}</dd>
    </div>
  </dl>
}

export function EarningsSummary({rides,ratings,totals}) {
  const {count,bonusCents,fareCents,tipCents,feeCents,driverGstCents,driverInsuranceCents,driverAirportCents,waitingCents,returnWaitCents,netCents} = totals ?? paidTotals(rides)
  return <section className="earnings-summary" aria-label="Earnings for rides in this history">
    <div>
      <span>Net earnings</span>
      <PersonScore role="driver" score={ratings}/>
    </div>
    <strong>{money(netCents)}</strong>
    <div><span>Fare before tax</span><b>{money(fareCents)}</b></div>
    <div><span>Platform fees</span><b>{feeCents ? '−' : ''}{money(feeCents)}</b></div>
    {driverGstCents>0 && <div><span>Driver GST</span><b>−{money(driverGstCents)}</b></div>}
    {driverInsuranceCents>0 && <div><span>Driver insurance</span><b>−{money(driverInsuranceCents)}</b></div>}
    {driverAirportCents>0 && <div><span>Driver airport fees</span><b>−{money(driverAirportCents)}</b></div>}
    {!!returnWaitCents && <div><span>Return wait</span><b>+{money(returnWaitCents)}</b></div>}
    {!!waitingCents && <div><span>Pickup waiting</span><b>+{money(waitingCents)}</b></div>}
    {!!tipCents && <div><span>{tr('Tips')}</span><b>+{money(tipCents)}</b></div>}
    {!!bonusCents && <div><span>Ride bonuses</span><b>+{money(bonusCents)}</b></div>}
    <p>{count} paid {count===1 ? 'ride' : 'rides'} · Settle taxes and fees separately.</p>
  </section>
}
