import {useEffect, useRef, useState} from 'react'
import {CalendarDays, ChevronRight, RefreshCw, Repeat2} from 'lucide-react'
import {dispatch} from './dispatch.js'
import {money} from './Earnings.jsx'
import {tr} from './language.mjs'
import {riderSession} from './rider-scope.mjs'
import {Modal} from './Shared.jsx'
import {clock, pakistanFormat} from './time.js'
import './repeat-booking.css'

const day=86_400_000
const date=pakistanFormat({weekday:'short',day:'numeric',month:'short',year:'numeric'})
const interval=frequency=>frequency==='weekly'?7*day:day
const choices=[['','Once'],['daily','Daily'],['weekly','Weekly']]

// Count the first ride as well. All pickups use the same wall time in PKT.
function maxRides(when,frequency,now) {
  return Math.min(frequency==='weekly'?5:30,1+Math.floor((now+30*day-when)/interval(frequency)))
}

export function validRepeat(when,value,now=Date.now()) {
  return value===undefined || !!value && Number.isSafeInteger(when) && when>now &&
    ['daily','weekly'].includes(value.frequency) && Number.isInteger(value.count) &&
    value.count>=2 && value.count<=maxRides(when,value.frequency,now)
}

function PickupDate({when}) {
  return <time dateTime={new Date(when).toISOString()}>{date.format(when)}</time>
}

export function RepeatBooking({plan,value,onChange,estimate,fare,disabled,useWallet,forGuest}) {
  const when=plan.when
  if (!when) return null
  if (!riderSession()) return <p className="rs-note">Sign in to repeat this pickup daily or weekly.</p>
  const now=Date.now()
  const frequency=value?.frequency??''
  const count=value?.count??1
  const step=interval(frequency)
  const max=maxRides(when,frequency,now)
  const total=fare.totalCents+estimate.totalCents*(count-1)
  return <section className="repeat-booking" aria-label="Repeat ride">
    <strong className="repeat-heading"><Repeat2 size={18} aria-hidden/>Repeat ride</strong>
    <div className="repeat-choice" role="group" aria-label="Repeat frequency">
      {choices.map(([code,title])=>{
        const limit=maxRides(when,code,now)
        return <button key={code} type="button" aria-pressed={code===frequency}
          disabled={disabled || !!code && limit<2} onClick={()=>onChange(code ?
            {frequency:code,count:Math.min(limit,Math.max(2,count))} : undefined)}>
          {tr(title)}
        </button>
      })}
    </div>
    {maxRides(when,'weekly',now)<2 && <p>Choose an earlier pickup to fit more rides within 30 days.</p>}
    {!!frequency && <>
      <label className="repeat-line">Number of rides
        <select value={count} disabled={disabled} onChange={e=>onChange({...value,count:Number(e.target.value)})}>
          {count>max && <option disabled value={count}>{count}</option>}
          {Array.from({length:max-1},(_,i)=><option key={i} value={i+2}>{i+2}</option>)}
        </select>
      </label>
      {!validRepeat(when,value,now)
        ? <p role="alert" className="error">Choose fewer rides or change your first pickup. All rides must fall within the next 30 days.</p>
        : <>
          <div className="repeat-preview">
            <div aria-live="polite">
              <strong>{count} rides at {clock.format(when)} PKT</strong>
              <span>Last pickup · <PickupDate when={when+step*(count-1)}/></span>
              <div className="repeat-line">First ride <b>{money(fare.totalCents)}</b></div>
              <div className="repeat-line">Later rides <b>{count-1} × {money(estimate.totalCents)}</b></div>
              <div className="repeat-line repeat-total">Total for {count} rides <strong>{money(total)}</strong></div>
            </div>
            <details>
              <summary>Review all dates</summary>
              <ol>
                {Array.from({length:count},(_,i)=><li key={i} className="repeat-line">
                  <PickupDate when={when+i*step}/>
                  <b>{money(i ? estimate.totalCents : fare.totalCents)}</b>
                </li>)}
              </ol>
            </details>
          </div>
          <p>Pay separately for each ride. Promos, tips, referrals and existing fees apply to the first ride only. Waiting and new unpaid fees are extra.</p>
          {forGuest && <p>The same passenger details will go to each assigned driver. Confirm the passenger agrees before scheduling.</p>}
          <p>Later rides start matching 15 minutes before pickup. {useWallet
            ? 'We’ll use your available wallet balance then. Pay any remainder in cash.'
            : forGuest ? 'Your passenger pays the driver. Your wallet stays untouched.'
            : 'Pay the driver directly. If your wallet has less than the fare, we’ll use that credit first.'}</p>
          <p>Manage future dates in <b>My rides</b>. We skip pickups that can’t start matching within 30 minutes of pickup, including when another ride is still active.</p>
        </>}
    </>}
  </section>
}

const title='Upcoming repeat rides'
function Schedule({series,choose,disabled}) {
  const {plan,frequency,categoryTitle,totalCents,dates}=series
  return <section className="repeat-series">
    <strong className="repeat-heading"><Repeat2 size={17} aria-hidden/>
      {frequency==='weekly'?'Weekly':'Daily'} · {clock.format(plan.when)} PKT
    </strong>
    <div className="repeat-route">{[plan.pickup,...(plan.stops??[]),plan.dropoff].map(p=>p.name).join(' → ')}</div>
    <p>{categoryTitle} · {money(totalCents)} per ride</p>
    <ol>
      {dates.map(when=><li key={when} className="repeat-line">
        <PickupDate when={when}/>
        <button type="button" disabled={disabled} aria-label={'Cancel pickup on '+date.format(when)}
          onClick={()=>choose({series,when})}>Cancel date</button>
      </li>)}
    </ol>
    {dates.length>1 && <button type="button" disabled={disabled} className="repeat-cancel-all"
      onClick={()=>choose({series})}>Cancel all {dates.length} remaining rides</button>}
  </section>
}

export function UpcomingRides({token,refresh}) {
  const [open,setOpen]=useState(false)
  const [series,setSeries]=useState()
  const [confirm,setConfirm]=useState()
  const [busy,setBusy]=useState(true)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [version,reload]=useState(0)
  const sending=useRef(false)
  const total=series?.reduce((n,s)=>n+s.dates.length,0)??0

  useEffect(()=>{
    let stopped=false
    setBusy(true)
    setError('')
    dispatch({action:'repeatBookings',token}).then(result=>{
      if (stopped) return
      setSeries(result.series)
      if (result.activeToken) refresh(result.activeToken)
    }).catch(err=>{
      if (!stopped) setError(err.message)
    }).finally(()=>{if(!stopped)setBusy(false)})
    return ()=>{stopped=true}
  },[token,version,refresh])

  async function cancel() {
    if (!confirm || busy || sending.current) return
    sending.current=true
    setBusy(true)
    setError('')
    const {series,when}=confirm
    try {
      const result=await dispatch({action:'cancelRepeat',token,seriesId:series.id,...(when?{when}:{all:true})})
      setSeries(result.series)
      setNotice(when ? 'Pickup cancelled for '+date.format(when)+'.' : 'All remaining dates in this series were cancelled.')
      if (result.activeToken) refresh(result.activeToken)
    } catch (err) {
      setError(err.message+' Refresh to check the remaining dates.')
    } finally {
      sending.current=false
      setBusy(false)
      setConfirm(undefined)
    }
  }
  const choose=next=>{setNotice('');setConfirm(next)}
  const close=()=>{if(!sending.current)setOpen(false)}
  return <>
    <button type="button" className="repeat-open" aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      <CalendarDays size={19} aria-hidden/>{title}
      {total>0 && <b>{total}</b>}<ChevronRight size={17} aria-hidden/>
    </button>
    {open && <Modal title={title} close={close}>
      <div className="repeat-schedules" aria-busy={busy}>
        <div className="repeat-line">
          <strong>{busy ? 'Updating…' : error ? 'Check your schedule' : total+' upcoming'}</strong>
          <button type="button" disabled={busy} onClick={()=>{setNotice('');reload(n=>n+1)}}>
            <RefreshCw size={15} aria-hidden/>{tr('Refresh')}
          </button>
        </div>
        {error && <p role="alert" className="error">{error}</p>}
        {notice && <div role="status" className="repeat-success">{notice}</div>}
        {series && (total ? <>
          <p>Cancel any future date for free. Manage a ride that’s already matching or in progress on its active ride screen.</p>
          {series.map(s=>s.dates.length ? <Schedule key={s.id} series={s} choose={choose} disabled={busy || !!error}/> : null)}
        </> : !error && <p>No future repeats. Schedule a pickup, then choose Daily or Weekly on the confirmation screen.</p>)}
      </div>
      {confirm && <Modal title={confirm.when?'Cancel this date?':'Cancel remaining dates?'} close={()=>{if(!sending.current)setConfirm(undefined)}}>
        <div className="repeat-confirm">
          <strong>{confirm.series.plan.pickup.name} → {confirm.series.plan.dropoff.name}</strong>
          <p>{confirm.when
            ? <>Only the pickup on <PickupDate when={confirm.when}/> at {clock.format(confirm.when)} PKT will be cancelled.</>
            : <>All {confirm.series.dates.length} future pickups in this series will be cancelled.</>} There’s no fee. Your active ride stays unchanged.</p>
          <button type="button" className="primary" disabled={busy} onClick={cancel}>{busy?'Cancelling…':tr('Confirm cancellation')}</button>
          <button type="button" className="secondary" disabled={busy} onClick={()=>setConfirm(undefined)}>Keep schedule</button>
        </div>
      </Modal>}
    </Modal>}
  </>
}
