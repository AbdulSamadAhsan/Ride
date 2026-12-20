import { tr } from './language.mjs'
import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Banknote, ChartNoAxesCombined, Check, ChevronRight, Landmark, RefreshCw, Wallet } from 'lucide-react'
import { maxCashCents, parseCashCents } from '../shared/totals.mjs'
import { dispatch, newToken } from './dispatch.js'
import { money } from './Earnings.jsx'
import { dateStamp, pakistanFormat } from './time.js'
import { Modal } from './Shared.jsx'
import { DriverPass, currentPass } from './DriverPass.jsx'
import { RewardAllocation, RewardWithdrawals } from './RewardWithdrawals.jsx'
import './driver-funds.css'

const month = pakistanFormat({month:'long',year:'numeric'})
const week = pakistanFormat({month:'short',day:'numeric',year:'numeric'})
const methodName = {cash:'Cash',transfer:'Bank transfer',reward:'Reward wallet'}
const statusName = {confirmed:'Confirmed',pending:'In review',rejected:'Rejected'}
const balanceName = (value)=>value<0 ? 'Roam owes you' : tr('Due to Roam')
const periodLabel = (period,weekly)=>weekly
  ? week.formatRange(period.start,period.start + 6 * 86_400_000) : month.format(period.start)
const minus = (cents)=> (cents ? '−' : '')+money(cents)
const signed = cents => (cents<0?'−':cents>0?'+':'')+money(Math.abs(cents))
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
      {!!period.returnWaitCents && <div><dt>Return wait</dt><dd>+{money(period.returnWaitCents)}</dd></div>}
      {!!period.tipCents && <div><dt>{tr('Tips')}</dt><dd>+{money(period.tipCents)}</dd></div>}
      {!!period.bonusCents && <div><dt>Ride bonuses</dt><dd>+{money(period.bonusCents)}</dd></div>}
      <div><dt>Net earnings</dt><dd>{money(period.netCents)}</dd></div>
    </dl>
    <p>Only paid rides count, by payment date. Choose the current period or an earlier period with payments. Rider taxes and discounts don’t reduce your earnings.</p>
  </>
}

export {Statement as PeriodStatement}

function PaymentForm({limit,submit,busy,commission=false}) {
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
    <h3>{commission?tr('Commission payment'):'Pay company'}</h3>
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

const rewardStatus={pending:'Pending review',approved:'Available',paid:'Paid',rejected:'Rejected'}

function RewardWallet({wallet,companyDueCents,busy,submit}) {
  const {balanceCents,pendingCents,paidCents,items,availableCents,reservedCents,offsetCents}=wallet
  const canRequest=Number.isSafeInteger(availableCents)
  return <>
    <div className="funds-amount wallet-total" aria-live="polite">
      <span><Wallet size={18} aria-hidden/>{tr('Driver wallet')}</span>
      <strong dir="ltr">{money(balanceCents)}</strong>
      <small>{tr('Approved challenge rewards awaiting payment')}</small>
      <div className="wallet-subtotals">
        {canRequest&&<>
          <span>{tr('Available to withdraw')}<b dir="ltr">{money(availableCents)}</b></span>
          <span>{tr('Reserved')}<b dir="ltr">{money(reservedCents)}</b></span>
        </>}
        <span>{tr('Pending review')}<b dir="ltr">{money(pendingCents)}</b></span>
        <span>{tr('Paid out')}<b dir="ltr">{money(paidCents)}</b></span>
        {!!offsetCents&&<span>{tr('Company dues paid')}<b dir="ltr">{money(offsetCents)}</b></span>}
      </div>
    </div>
    {canRequest&&<RewardWithdrawals wallet={wallet} companyDueCents={companyDueCents} busy={busy} submit={submit}/>}
    {items.length>0&&<section className="funds-history reward-activity">
      <h3>{tr('Reward history')}</h3>
      {items.map(item=>{
        const {id,kind,categoryTitle,period,periodStart,periodEnd,weekStart,status,amountCents}=item
        const start=weekStart??periodStart
        const title=kind==='weekly'?tr('Fleet weekly challenge'):
          categoryTitle+' · '+tr(period==='day'?'Daily':'Weekly')
        const dates=period==='day'?week.format(start):week.formatRange(start,(periodEnd??start+7*86400000)-1)
        return <div key={id}>
          <div><bdi>{title}</bdi><strong dir="ltr">{money(amountCents)}</strong></div>
          <div className="reward-history-line"><small>{dates}</small>
            <span className={'funds-status '+status}>{tr(status==='approved'&&item.reservedCents>0&&item.reservedCents===item.remainingCents?'Reserved':rewardStatus[status])}</span></div>
          <RewardAllocation item={item}/>
          {item.reviewedAt&&<small>{tr('Reviewed')} · {dateStamp(item.reviewedAt)}</small>}
          {item.reviewNote&&<small><bdi>{item.reviewNote}</bdi></small>}
          {item.paidAt&&<small>{tr('Paid')} · {dateStamp(item.paidAt)}{item.paymentReference&&<> · <bdi>{item.paymentReference}</bdi></>}</small>}
        </div>
      })}
    </section>}
  </>
}

function CommissionDetails({commission}) {
  const {balanceCents,chargedCents,settledCents,pendingCents,activity}=commission
  return <details className="company-commission">
    <summary>{tr('Cash ride commission')} · <bdi>{money(Math.abs(balanceCents))}</bdi></summary>
    <dl className="funds-list">
      <div><dt>{tr('Cash ride commission')}</dt><dd dir="ltr">{minus(chargedCents)}</dd></div>
      <div><dt>{tr('Credits and confirmed payments')}</dt><dd dir="ltr">{signed(settledCents)}</dd></div>
      <div><dt>{tr('Unpaid commission on cash rides')}</dt><dd dir="ltr">{money(Math.abs(balanceCents))}</dd></div>
    </dl>
    <p>{tr('This commission is already included in your company balance. Rider wallet credits and confirmed payments cover commission first.')}</p>
    {pendingCents>0&&<p role="status" className="funds-left">
      {tr('Awaiting confirmation')}<b>{money(pendingCents)}</b>
    </p>}
    {activity.length>0&&<section className="funds-history commission-activity">
      <h3>{tr('Commission history')}</h3>
      {activity.map(({at,kind,rideId,feeCents,changeCents,balanceCents:after},index)=><div key={rideId??at+'-'+index}>
        <div><b>{tr(kind==='payment'?'Payment confirmed':feeCents?'Cash ride':'Ride credit')}
          {rideId&&' #'+rideId.slice(0,8).toUpperCase()}</b>
          <strong dir="ltr" className={changeCents<0?'debit':'credit'}>{signed(changeCents)}</strong></div>
        {feeCents>0&&<small>{tr('Commission')} {money(feeCents)}
          {feeCents+changeCents>0&&' · '+tr('Credit applied')+' '+money(feeCents+changeCents)}</small>}
        <small>{dateStamp(at)} · {tr('Balance')} <bdi dir="ltr">{signed(after)}</bdi></small>
      </div>)}
    </section>}
  </details>
}

function PayoutForm({limit,busy,submit}) {
  const [amount,setAmount]=useState((limit/100).toFixed(2))
  const [requestId]=useState(()=>newToken().slice(0,32))
  const [error,setError]=useState('')
  const cents=parseCashCents(amount)
  const valid=cents>0 && cents<=limit
  return <form className="funds-payment" autoComplete="off" onSubmit={async event=>{
    event.preventDefault()
    if (busy || !valid) return
    setError('')
    try {await submit(cents,requestId)}
    catch (e) {setError(errorMessage(e))}
  }}>
    <h3>Request payout</h3>
    <p>Your fleet pays you outside Roam and confirms the transfer here. Arrange the destination privately with your fleet. Only one request can be pending.</p>
    <label>Payout amount in PKR
      <input inputMode="decimal" required maxLength={9} disabled={busy} value={amount}
        aria-invalid={!valid} onChange={e=>setAmount(e.target.value)}/>
    </label>
    {!valid && <p className="error" role="alert">Enter {money(1)} to {money(limit)} with up to two decimal places.</p>}
    {error && <p role="alert" className="error">{error}</p>}
    <button type="submit" className="primary" disabled={busy || !valid}>{busy?'Submitting…':'Request payout'}</button>
  </form>
}

function DuesLimit({status}) {
  if(!status)return null
  return <div className={'funds-limit'+(status.paused?' paused':'')}>
    <div>{tr('Dues limit')} <bdi dir="ltr">{money(status.limitCents)}</bdi></div>
    {status.paused ? <>
      <strong>{tr('New ride requests paused')}</strong>
      <span>{tr('Requests resume when your full balance clears. Payments under review still count as due.')}</span>
    </> : <span>{tr('Going over this limit pauses new ride requests until you clear all dues.')}</span>}
  </div>
}

function Company({funds,busy,submit,payout}) {
  const [submitted,setSubmitted] = useState('')
  const [commissionOnly,setCommissionOnly]=useState(false)
  const {balanceCents,pendingCents,availableCents,payments} = funds
  const commission=funds.commissionWallet
  const payingCommission=commissionOnly && commission?.payableCents>0
  return <>
    <div className={'funds-amount'+(balanceCents>0?' due':'')}>
      <span>{balanceName(balanceCents)} · All time</span>
      <strong>{money(Math.abs(balanceCents))}</strong>
      {!!pendingCents && <small>{money(pendingCents)} awaiting confirmation</small>}
    </div>
    <DuesLimit status={funds.duesStatus}/>
    <dl className="funds-list">
      <div><dt>Cash and transfers received</dt><dd>{money(funds.heldCents)}</dd></div>
      <div><dt>Your net earnings</dt><dd>{minus(funds.netCents)}</dd></div>
      <div><dt>Paid to Roam</dt><dd>{minus(funds.confirmedCents)}</dd></div>
      {!!funds.confirmedPayoutCents && <div><dt>Paid by Roam</dt><dd>+{money(funds.confirmedPayoutCents)}</dd></div>}
      <div><dt>{balanceName(balanceCents)}</dt><dd>{money(Math.abs(balanceCents))}</dd></div>
    </dl>
    <p>Collections include change credited to rider wallets and exclude change returned to passengers. Wallet payments go directly toward your balance.</p>
    {!!commission?.chargedCents&&<CommissionDetails commission={commission}/>}
    {submitted && payments.some(p=>p.reference===submitted && p.status==='pending') &&
      <p className="funds-success" role="status"><Check size={18}/>Payment submitted for fleet confirmation.</p>}
    {availableCents>0 ? <>
      {pendingCents>0 && <p className="funds-left">Still to pay <b>{money(availableCents)}</b></p>}
      {commission?.payableCents>0&&<div className="funds-method" role="group" aria-label="Payment amount">
        <button type="button" disabled={busy} aria-pressed={!commissionOnly} onClick={()=>setCommissionOnly(false)}>{tr('Full balance')}</button>
        <button type="button" disabled={busy} aria-pressed={commissionOnly} onClick={()=>setCommissionOnly(true)}>{tr('Pay commission')}</button>
      </div>}
      <PaymentForm key={payments.length+'-'+payingCommission} commission={payingCommission}
        limit={Math.min(maxCashCents,payingCommission?commission.payableCents:availableCents)} busy={busy}
        submit={async (amount,method,reference)=>{
          setSubmitted('')
          await submit(amount,method,reference,payingCommission)
          setCommissionOnly(false)
          setSubmitted(reference)
        }}/>
    </> : funds.payoutAvailableCents>0 ?
      <PayoutForm key={funds.payoutAvailableCents} limit={Math.min(maxCashCents,funds.payoutAvailableCents)} busy={busy} submit={payout}/> :
      !funds.pendingPayoutCents && <p className="funds-zero">{pendingCents>0 ? 'Your payment is under review. No further payment is needed now.' :
        balanceCents<0 ? 'Contact your fleet for payout.' : 'You’re all settled. No payment is due.'}</p>}
    {!!funds.pendingPayoutCents && <p className="funds-left" role="status">Payout awaiting fleet review <b>{money(funds.pendingPayoutCents)}</b></p>}
    {funds.payouts?.length>0 && <section className="funds-history">
      <h3>Payout history</h3>
      {funds.payouts.map(p=><div key={p.id}>
        <div><strong>{money(p.amountCents)}</strong><span className={'funds-status '+p.status}>{statusName[p.status]}</span></div>
        <small>#{p.id.slice(0,8).toUpperCase()} · {dateStamp(p.createdAt)}</small>
        {p.reference && <div>Transfer reference · {p.reference}</div>}
        {p.reviewedAt && <small>Reviewed {dateStamp(p.reviewedAt)}</small>}
      </div>)}
    </section>}
    {payments.length>0 && <section className="funds-history">
      <h3>Company payments</h3>
      {payments.map(p=><div key={p.id}>
        <div><strong>{money(p.amountCents)}</strong><span className={'funds-status '+p.status}>{statusName[p.status]}</span></div>
        <small>{dateStamp(p.createdAt)} · {tr(methodName[p.method])}</small>
        <div>Reference · {p.reference}</div>
      </div>)}
    </section>}
  </>
}

function Dashboard({auth:{key,token},refreshKey,fundsRef}) {
  const [funds,setFunds] = useState()
  const [view,setView] = useState()
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [refresh,retry] = useState(0)
  const version = useRef(0)
  const opened = !!view
  const pass=currentPass(funds?.driverPass)
  const wallet=funds?.rewardWallet
  const pending = !!(funds?.pendingCents || funds?.pendingPayoutCents || pass?.status==='pending' ||
    wallet?.pendingCents || wallet?.balanceCents)
  useImperativeHandle(fundsRef,()=>({
    openWallet:()=>setView('wallet'),openCompany:()=>setView('company'),refresh:()=>retry(n=>n+1),
  }),[])
  useEffect(()=>{
    if (!pass?.expiresAt) return
    // A month can exceed setTimeout's signed 32-bit maximum delay.
    const timer=setTimeout(()=>retry(n=>n+1),Math.min(2_147_483_647,pass.expiresAt-funds.driverPass.now))
    return ()=>clearTimeout(timer)
  },[pass,funds])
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
    const timer = pending || view==='wallet' ? window.setInterval(read,opened ? 30000 : 90000) : undefined
    return ()=>{
      ++version.current
      clearInterval(timer)
      document.removeEventListener('visibilitychange',read)
      window.removeEventListener('online',read)
    }
  },[key,token,refreshKey,view,pending,busy,refresh])

  async function submit(entry) {
    if (busy) return
    ++version.current
    setBusy(true)
    try {
      const result = await dispatch({...entry,key,token})
      if (entry.action==='requestRewardWithdrawal') {
        // The withdrawal response contains rewards only. Preserve the company and earnings views.
        if (!result?.rewardWallet) throw new Error()
        setFunds(previous=>({...previous,rewardWallet:result.rewardWallet}))
      } else setFunds(result)
      setError('')
    } finally {setBusy(false)}
  }
  const warning = error && <div role="alert" className="error">{error} <button type="button" className="text-link" onClick={()=>retry(n=>n+1)}>Retry</button></div>
  return <section className="driver-funds" aria-label="Driver earnings and payments">
    {funds ? <>
      {wallet&&<button type="button" className="funds-wallet" aria-haspopup="dialog" onClick={()=>setView('wallet')}>
        <Wallet size={20} aria-hidden/>
        <span>{tr('Driver wallet')}<small>{tr('Approved rewards')}</small></span>
        <strong dir="ltr">{money(wallet.balanceCents)}</strong>
        <ChevronRight size={16} aria-hidden/>
      </button>}
      <button className="funds-overview" aria-haspopup="dialog" onClick={()=>setView('weeks')}>
        <span><ChartNoAxesCombined size={18}/>Net earnings<ChevronRight size={17}/></span>
        <span className="funds-stats">
          <span>This week<strong>{money(funds.weeks[0].netCents)}</strong></span>
          <span>This month<strong>{money(funds.months[0].netCents)}</strong></span>
        </span>
      </button>
      <button className="funds-company" aria-haspopup="dialog" onClick={()=>setView('company')}>
        <span>{balanceName(funds.balanceCents)}<strong>{money(Math.abs(funds.balanceCents))}</strong></span>
        <b>{funds.availableCents>0 ? tr('Pay company') : funds.payoutAvailableCents>0 ? 'Request payout' : funds.pendingPayoutCents ? 'View payout' : 'View balance'}</b>
      </button>
      <DuesLimit status={funds.duesStatus}/>
      {funds.driverPass&&<button className="funds-company" aria-haspopup="dialog" onClick={()=>setView('pass')}>
        <span>Driver pass<strong>{pass?.status==='pending'?'In review':pass?'Active · '+pass.percent+'% cap':
          funds.driverPass.plan?money(funds.driverPass.plan.feeCents)+' · 30 days':'Pass history'}</strong></span>
        <b>View pass</b>
      </button>}
    </> : !error && <div role="status">Loading earnings…</div>}
    {(!view || !funds) && warning}
    {view && funds && <Modal title={view==='pass'?'Driver pass':tr('Earnings & payments')} close={()=>{if (!busy) setView(undefined)}}>
      <div className="funds-sheet">
        {view!=='pass'&&<div className="funds-switch" role="group" aria-label="Earnings view">
          {(wallet?['weeks','months','wallet','company']:['weeks','months','company']).map(id=><button key={id} aria-pressed={view===id} disabled={busy} onClick={()=>setView(id)}>
            {tr({weeks:'Weekly',months:'Monthly',wallet:'Wallet',company:'Company'}[id])}
          </button>)}
        </div>}
        {warning}
        {view==='pass'?<DriverPass pass={funds.driverPass} busy={busy} submit={submit}/>:
          view==='wallet' ? (wallet?<RewardWallet wallet={wallet} companyDueCents={funds.availableCents}
            busy={busy} submit={submit}/>:<p>{tr('Checking your wallet…')}</p>):
          view==='company' ? <Company funds={funds} busy={busy}
          submit={(amountCents,method,reference,commissionOnly)=>submit({action:'payCompany',amountCents,method,reference,commissionOnly})}
          payout={(amountCents,requestId)=>submit({action:'requestPayout',amountCents,requestId})}/> :
          <Statement key={view} periods={funds[view]} weekly={view==='weeks'}/>}
        <button type="button" className="funds-refresh" disabled={busy} onClick={()=>retry(n=>n+1)}>
          <RefreshCw size={15}/>{view==='pass'?'Refresh pass':tr('Refresh amounts')}
        </button>
      </div>
    </Modal>}
  </section>
}

export function DriverFunds(props) {
  return <Dashboard key={props.auth.token} {...props}/>
}
