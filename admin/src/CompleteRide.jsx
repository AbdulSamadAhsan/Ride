import { useEffect, useRef, useState } from 'react'
import { Flag, RefreshCw, ShieldCheck } from 'lucide-react'
import { Dialog } from './Dialog.jsx'
import { money, ref, stamp } from './model.js'
import './complete.css'

// Use the server clock for this preview. Dispatch settles the fare at the OTP.
function RentalOvertime({rental,clockOffset}) {
  const end=rental.startedAt+rental.hours*3_600_000
  const elapsed=()=>Math.max(0,Math.ceil((Date.now()+clockOffset-end)/60_000))
  const [extra,setExtra]=useState(elapsed)
  useEffect(()=>{
    const tick=()=>setExtra(elapsed())
    tick()
    const timer=window.setInterval(tick,1000)
    document.addEventListener('visibilitychange',tick)
    return ()=>{
      clearInterval(timer)
      document.removeEventListener('visibilitychange',tick)
    }
  },[end,clockOffset])
  return <>
    <div><dt>Reserved until</dt><dd>{stamp(end)}</dd></div>
    {rental.perMinuteCents!=null&&<div><dt>Overtime base rate</dt><dd>{money(rental.perMinuteCents)} per min</dd></div>}
    {extra>0&&<div role="status"><dt>Overtime so far</dt><dd>{extra} min</dd></div>}
  </>
}

export function CompleteRide({ride,clockOffset=0,generate,save,close}) {
  const [code,setCode]=useState()
  const [entered,setEntered]=useState('')
  const [seconds,setSeconds]=useState(0)
  const [error,setError]=useState('')
  const [pending,setPending]=useState()
  const sending=useRef(false)
  const field=useRef(null)
  const wallet=ride.walletReservedCents??0
  const cash=ride.totalCents-wallet
  const adjustable=ride.rental?.startedAt!=null ||
    (ride.roundTrip?.startedAt!=null && ride.roundTrip.reservedWaitMinutes!=null)
  const overtime=ride.rental?.overtime && ride.rental.startedAt!=null
  const waitingForMeter=ride.pickupOnly&&!ride.meterStopped

  useEffect(()=>{
    if(!code) return
    const tick=()=>{
      const left=Math.max(0,Math.ceil((code.deadline-Date.now())/1000))
      setSeconds(left)
      if(!left) {
        setCode(undefined)
        setEntered('')
        setError('The admin OTP expired. Regenerate it to continue.')
      }
    }
    tick()
    field.current?.focus()
    const timer=window.setInterval(tick,1000)
    document.addEventListener('visibilitychange',tick)
    return ()=>{
      clearInterval(timer)
      document.removeEventListener('visibilitychange',tick)
    }
  },[code])

  async function submit(operation) {
    if(waitingForMeter || sending.current) return
    if(operation==='finish' && (!code || code.deadline<=Date.now() || entered.length!==6)) return
    sending.current=true
    setPending(operation)
    setError('')
    try {
      if(operation==='issue') {
        setEntered('')
        setCode(undefined)
        const fresh=await generate(ride.id)
        setSeconds(Math.ceil((fresh.deadline-Date.now())/1000))
        setCode(fresh)
      } else await save({action:'adminFinish',id:ride.id,otp:entered})
    } catch(e) {
      setError((e).message)
      setEntered('')
    } finally {
      sending.current=false
      setPending(undefined)
    }
  }
  function verify(event) {
    event.preventDefault()
    void submit('finish')
  }
  const busy=!!pending
  if(waitingForMeter)return <Dialog title={'Complete ride '+ref(ride.id)} close={close}>
    <p>{ride.awaitingReading?'Waiting for the rider to confirm the odometer distance.':'The driver must stop the meter at drop-off.'} Then refresh Rides to review the final fare and issue an admin OTP.</p>
  </Dialog>
  return <Dialog title={'Complete ride '+ref(ride.id)} close={close} busy={busy}>
    <div className="review-panel">
      <div className="review-summary">
        <span className="review-symbol"><Flag size={19} aria-hidden/></span>
        <div><strong dir="auto">{ride.pickupOnly?ride.pickup:ride.dropoff}</strong><span>{ride.pickupOnly?'Pickup':'Destination'} · {ride.rider}</span></div>
        <div className="review-sum"><strong>{money(ride.totalCents)}</strong><span>{ride.pickupOnly?'Metered fare':overtime?'Quoted fare':adjustable?'Maximum fare':'Total fare'}</span></div>
      </div>
      {ride.meterGap&&<div className="flash warn">GPS gap · review the recorded distance and fare with the driver and rider before completing the trip.</div>}
      <dl className="review-facts">
        {ride.pickupOnly&&ride.km!=null&&<div><dt>Recorded distance</dt><dd>{ride.km} km</dd></div>}
        {ride.pickupOnly&&ride.minutes!=null&&<div><dt>Time billed</dt><dd>{ride.minutes} min</dd></div>}
        {ride.rental&&<div><dt>Hourly rental reserved</dt><dd>{ride.rental.hours*60} min</dd></div>}
        {overtime&&<RentalOvertime rental={ride.rental} clockOffset={clockOffset}/>}
        {!!ride.waitingCents&&<div><dt>Includes waiting · {ride.waitingMinutes} min</dt><dd>{money(ride.waitingCents)}</dd></div>}
        {ride.returnWaitCents!=null&&<div><dt>Return wait · {ride.returnWaitMinutes} min</dt><dd>{money(ride.returnWaitCents)}</dd></div>}
        <div><dt>{adjustable?'Wallet credit on hold':'Wallet credit to apply'}</dt><dd>{money(wallet)}</dd></div>
        <div><dt>{overtime?'Cash on quoted fare':adjustable?'Maximum cash due':'Cash due to driver'}</dt><dd>{money(cash)}</dd></div>
      </dl>
      <form onSubmit={verify} autoComplete="off" aria-busy={busy}>
        {adjustable&&<p>{overtime
          ? 'The quote excludes overtime. Roam bills each started minute until OTP confirmation at the booked rate. Finishing early can lower the fare, subject to the minimum. Any extra fare is due in cash.'
          : ride.rental
          ? 'Roam charges for the minutes used from trip start to OTP confirmation, rounded up and capped at the reserved time. The minimum fare applies.'
          : 'The return wait covers only the minutes used. If driving took less time than estimated, Roam recalculates the fare at completion.'}
          {wallet>0?' Roam also releases any unused wallet credit.':''}</p>}
        <p>Complete this ride only after the passenger reaches the destination. {cash>0 || overtime
          ?'The driver must confirm any final cash payment separately.'
          :'The wallet covers the full fare. Completing the ride will mark it paid.'}</p>
        {code ? <>
          <div className="office-code">
            <div>
              <span>Admin OTP</span>
              <strong aria-live="polite">{code.otp}</strong>
            </div>
            <div>
              <span role="timer">Expires in {Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</span>
              <button type="button" disabled={busy} onClick={()=>void submit('issue')}><RefreshCw size={14}/> Regenerate OTP</button>
            </div>
          </div>
          <label className="office-verify">Enter the admin OTP above
            <input type="text" autoComplete="off" inputMode="numeric" pattern="[0-9]{6}" ref={field} required
              maxLength={6} placeholder="6 digits" disabled={busy} value={entered}
              onChange={e=>{setEntered(e.target.value.replace(/\D/g,''));setError('')}}/>
          </label>
        </>:<p>Generate a private six-digit code for Fleet Office. The rider’s OTP stays valid until the ride ends.</p>}
        {error&&<div className="form-error" role="alert">{error}</div>}
        <div className="review-actions">
          <button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button>
          {code?<button type="submit" className="primary" disabled={busy||entered.length!==6||!seconds}>
            <ShieldCheck size={18}/>{pending==='finish'?'Completing…':'Verify & complete ride'}
          </button>:<button type="button" className="primary" disabled={busy} onClick={()=>void submit('issue')}>
            <RefreshCw className={pending==='issue'?'spin':''} size={17}/>{pending==='issue'?'Generating…':'Regenerate OTP'}
          </button>}
        </div>
      </form>
    </div>
  </Dialog>
}
