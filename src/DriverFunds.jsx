import { useEffect, useRef, useState } from 'react'
import { Banknote, ChartNoAxesCombined, Check, ChevronRight, Landmark, RefreshCw } from 'lucide-react'
import { maxCashCents, parseCashCents } from '../shared/totals.mjs'
import { dispatch } from './dispatch.js'
import { money } from './Earnings.jsx'
import { dateStamp, pakistanFormat } from './time.js'
import { Modal } from './Shared.jsx'
import './driver-funds.css'

const month = pakistanFormat({month:'long',year:'numeric'})
const week = pakistanFormat({month:'short',day:'numeric',year:'numeric'})
const methodName = {cash:'Cash',transfer:'Bank transfer'}
const statusName = {confirmed:'Confirmed',pending:'In review',rejected:'Rejected'}
const balanceName = (value)=>value<0 ? 'Roam owes you' : 'Due to Roam'
const periodLabel = (period,weekly)=>weekly
  ? week.formatRange(period.start,period.start + 6 * 86_400_000) : month.format(period.start)
const minus = (cents)=> (cents ? '−' : '')+money(cents)
const errorMessage = (err)=>err instanceof Error ? err.message : 'Check your connection and try again.'

function Statement({periods,weekly}) {
  const [start,select] = useState()
  const period = periods.find(p=>p.start===start) ?? periods[0]
  return <>
    <label className="funds-period">
      {weekly ? 'Week starting Monday' : 'Calendar month'} · PKT
      <select value={period.start} onChange={event=>select(Number(event.target.value))}>
        {periods.map(p=><option key={p.start} value={p.start}>{periodLabel(p,weekly)}</option>)}
      </select>
    </label>
    <div className="funds-amount" aria-live="polite">
      <span>Net earnings</span>
      <strong>{money(period.netCents)}</strong>
      <small>{period.count} paid {period.count===1?'ride':'rides'}</small>
    </div>
    <dl className="funds-list">
      <div><dt>Rider totals</dt><dd>{money(period.grossCents)}</dd></div>
      <div><dt>Fare before taxes and fees</dt><dd>{money(period.fareCents)}</dd></div>
      <div><dt>Platform commission</dt><dd>{minus(period.feeCents)}</dd></div>
      <div><dt>Driver GST</dt><dd>{minus(period.driverGstCents)}</dd></div>
      <div><dt>Driver insurance</dt><dd>{minus(period.driverInsuranceCents)}</dd></div>
      <div><dt>Driver airport fees</dt><dd>{minus(period.driverAirportCents)}</dd></div>
      {!!period.waitingCents && <div><dt>Pickup waiting</dt><dd>+{money(period.waitingCents)}</dd></div>}
      <div><dt>Net earnings</dt><dd>{money(period.netCents)}</dd></div>
    </dl>
    <p>Only paid rides count, by payment date. Choose the current period or an earlier period with payments. Rider taxes and discounts don’t reduce your earnings.</p>
  </>
}

function PaymentForm({limit,submit,busy}) {
  const [amount,setAmount] = useState((limit/100).toFixed(2))
  const [method,setMethod] = useState('transfer')
  const [reference,setReference] = useState('')
  const [error,setError] = useState('')
  const cents = parseCashCents(amount)
  const valid = cents!==undefined && cents>0 && cents<=limit
  return <form className="funds-payment" autoComplete="off" onSubmit={async event=>{
    event.preventDefault()
    if (busy || !valid || reference.trim().length<3) return
    setError('')
    try {
      await submit(cents,method,reference.trim())
    } catch (reason) {setError(errorMessage(reason))}
  }}>
    <h3>Pay company</h3>
    <p>Pay your fleet directly, then submit your receipt or transfer reference here. Roam records the payment after the fleet verifies it.</p>
    <div role="group" aria-label="Payment method" className="funds-method">
      {(['transfer','cash']).map(type=>
        <button key={type} type="button" disabled={busy} aria-pressed={method===type} onClick={()=>setMethod(type)}>
          {type==='transfer' ? <Landmark size={17}/> : <Banknote size={18}/>}{methodName[type]}
        </button>)}
    </div>
    <label>Amount in PKR
      <input inputMode="decimal" required disabled={busy} maxLength={10} value={amount}
        aria-invalid={!valid} onChange={event=>setAmount(event.target.value)}/>
    </label>
    {!valid && <p className="error" role="alert">Enter an amount from {money(1)} to {money(limit)} with up to two decimal places.</p>}
    <label>{method==='cash'?'Cash receipt number':'Transfer reference'}
      <input required disabled={busy} value={reference} minLength={3} maxLength={80}
        placeholder={method==='cash'?'Number on your fleet receipt':'Reference on your bank receipt'}
        onChange={event=>setReference(event.target.value)}/>
    </label>
    <small>Use 3 to 80 characters. Keep bank details and access codes private.</small>
    {error && <p role="alert" className="error">{error}</p>}
    <button type="submit" className="primary" disabled={busy || !valid || reference.trim().length<3}>
      {busy ? 'Submitting…' : 'Submit for confirmation'}
    </button>
  </form>
}

function Company({funds,busy,submit}) {
  const [submitted,setSubmitted] = useState('')
  const {balanceCents,pendingCents,availableCents,payments} = funds
  return <>
    <div className={'funds-amount'+(balanceCents>0?' due':'')}>
      <span>{balanceName(balanceCents)} · All time</span>
      <strong>{money(Math.abs(balanceCents))}</strong>
      {!!pendingCents && <small>{money(pendingCents)} awaiting confirmation</small>}
    </div>
    <dl className="funds-list">
      <div><dt>Cash and transfers received</dt><dd>{money(funds.heldCents)}</dd></div>
      <div><dt>Your net earnings</dt><dd>{minus(funds.netCents)}</dd></div>
      <div><dt>Paid to Roam</dt><dd>{minus(funds.confirmedCents)}</dd></div>
      <div><dt>{balanceName(balanceCents)}</dt><dd>{money(Math.abs(balanceCents))}</dd></div>
    </dl>
    <p>Collections include change credited to rider wallets and exclude change returned to passengers. Wallet payments go directly toward your balance.</p>
    {submitted && payments.some(p=>p.reference===submitted && p.status==='pending') &&
      <p className="funds-success" role="status"><Check size={18}/>Payment submitted for fleet confirmation.</p>}
    {availableCents>0 ? <>
      {pendingCents>0 && <p className="funds-left">Still to pay <b>{money(availableCents)}</b></p>}
      <PaymentForm key={payments.length} limit={Math.min(maxCashCents,availableCents)} busy={busy}
        submit={async (amount,method,reference)=>{setSubmitted('');await submit(amount,method,reference);setSubmitted(reference)}}/>
    </> : <p className="funds-zero">{pendingCents>0 ? 'Your payment is under review. No further payment is needed now.' :
      balanceCents<0 ? 'Your earnings exceed the amount you hold. Contact your fleet for payout.' : 'You’re all settled. No payment is due.'}</p>}
    {payments.length>0 && <section className="funds-history">
      <h3>Company payments</h3>
      {payments.map(p=><div key={p.id}>
        <div><strong>{money(p.amountCents)}</strong><span className={'funds-status '+p.status}>{statusName[p.status]}</span></div>
        <small>{dateStamp(p.createdAt)} · {methodName[p.method]}</small>
        <div>Reference · {p.reference}</div>
      </div>)}
    </section>}
  </>
}

function Dashboard({auth:{key,token},refreshKey}) {
  const [funds,setFunds] = useState()
  const [view,setView] = useState()
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [refresh,retry] = useState(0)
  const version = useRef(0)
  const opened = !!view
  const pending = !!funds?.pendingCents
  useEffect(()=>{
    if (busy) return
    let loading = false
    async function read() {
      if (document.hidden || loading) return
      const current=++version.current
      loading = true
      try {
        const data = await dispatch({action:'driverFunds',key,token})
        if (version.current===current) {setFunds(data);setError('')}
      } catch (err) {
        if (version.current===current) setError(errorMessage(err))
      } finally {loading=false}
    }
    read()
    document.addEventListener('visibilitychange',read)
    window.addEventListener('online',read)
    const timer = pending ? window.setInterval(read,opened ? 30000 : 90000) : undefined
    return ()=>{
      ++version.current
      clearInterval(timer)
      document.removeEventListener('visibilitychange',read)
      window.removeEventListener('online',read)
    }
  },[key,token,refreshKey,opened,pending,busy,refresh])

  async function pay(amountCents,method,reference) {
    if (busy) return
    ++version.current
    setBusy(true)
    try {
      const result = await dispatch({action:'payCompany',key,token,amountCents,method,reference})
      setFunds(result)
      setError('')
    } finally {setBusy(false)}
  }
  const warning = error && <div role="alert" className="error">{error} <button type="button" className="text-link" onClick={()=>retry(n=>n+1)}>Retry</button></div>
  return <section className="driver-funds" aria-label="Driver earnings and payments">
    {funds ? <>
      <button className="funds-overview" aria-haspopup="dialog" onClick={()=>setView('weeks')}>
        <span><ChartNoAxesCombined size={18}/>Net earnings<ChevronRight size={17}/></span>
        <span className="funds-stats">
          <span>This week<strong>{money(funds.weeks[0].netCents)}</strong></span>
          <span>This month<strong>{money(funds.months[0].netCents)}</strong></span>
        </span>
      </button>
      <button className="funds-company" aria-haspopup="dialog" onClick={()=>setView('company')}>
        <span>{balanceName(funds.balanceCents)}<strong>{money(Math.abs(funds.balanceCents))}</strong></span>
        <b>{funds.availableCents>0 ? 'Pay company' : 'View balance'}</b>
      </button>
    </> : !error && <div role="status">Loading earnings…</div>}
    {!view && warning}
    {view && funds && <Modal title="Earnings & payments" close={()=>{if (!busy) setView(undefined)}}>
      <div className="funds-sheet">
        <div className="funds-switch" role="group" aria-label="Earnings view">
          {(['weeks','months','company']).map(id=><button key={id} aria-pressed={view===id} disabled={busy} onClick={()=>setView(id)}>
            {{weeks:'Weekly',months:'Monthly',company:'Company'}[id]}
          </button>)}
        </div>
        {warning}
        {view==='company' ? <Company funds={funds} busy={busy} submit={pay}/> :
          <Statement key={view} periods={funds[view]} weekly={view==='weeks'}/>}
        <button type="button" className="funds-refresh" disabled={busy} onClick={()=>retry(n=>n+1)}>
          <RefreshCw size={15}/>Refresh amounts
        </button>
      </div>
    </Modal>}
  </section>
}

export function DriverFunds(props) {
  return <Dashboard key={props.auth.token} {...props}/>
}
