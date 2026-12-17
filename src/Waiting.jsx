import { useEffect, useMemo, useReducer, useState } from 'react'
import { Timer } from 'lucide-react'
import { waitingCharge } from '../shared/waiting.mjs'
import { money } from './Earnings.jsx'
import './waiting.css'

const minute = 60_000
const rate = (category) =>
  <><span className="wait-amount">{money(category.waitPerMinuteCents).replace(/\.00$/, '')}</span> per started minute</>

export function WaitingRate({category,driver=false}) {
  if (!category.waitPerMinuteCents) return null
  return <span className="waiting-rate">
    <Timer size={16} aria-hidden/>
    <span>Pickup wait · {category.waitFreeMinutes ? category.waitFreeMinutes+' min free, then ' : ''}{rate(category)}
      {driver && <span className="wait-earnings">You keep the full waiting charge.</span>}
    </span>
  </span>
}

// Only this label ticks each second. Map, chat and payments stay mounted and
// only need a waiting update when the free time or the next minute ends.
function Countdown({deadline}) {
  const remaining = () => Math.max(0,Math.ceil((deadline-performance.now())/1000))
  const [seconds,setSeconds] = useState(remaining)
  useEffect(()=>{
    const tick = () => setSeconds(remaining())
    tick()
    const timer = window.setInterval(tick,1000)
    document.addEventListener('visibilitychange',tick)
    return ()=>{
      clearInterval(timer)
      document.removeEventListener('visibilitychange',tick)
    }
  },[deadline])
  const minutes = Math.floor(seconds/60)
  const pad = (n)=>String(n).padStart(2,'0')
  const hours = Math.floor(minutes/60)
  const label = hours>=24 ? Math.floor(hours/24)+'d '+hours%24+'h '+minutes%60+'m'
    : (hours ? hours+':'+pad(minutes%60) : minutes)+':'+pad(seconds%60)
  return <span role="timer" aria-live="off">{label}</span>
}

// Never send a preview to dispatch. The server determines the final charge
// when the trip starts. Later screens and receipts use that frozen quote.
export function usePickupWaiting(ride,driver=false) {
  const category = ride?.category
  const sample = ride?.status==='arrived' && category?.waitPerMinuteCents ? ride.serverNow : undefined
  const offset = useMemo(()=>sample===undefined ? 0 : sample-performance.now(),[sample,ride?.id])
  const [,refresh] = useReducer((value)=>value+1,0)
  const start = Math.max(ride?.arrivedAt ?? 0,ride?.plan.when ?? 0)
  const now = Math.floor(performance.now()+offset)
  const live = sample!==undefined && ride?.arrivedAt!==undefined && !!category && now<ride.expiresAt
  const {waitingCents,waitingMinutes} = live ? waitingCharge(category,start,now) : {waitingMinutes:0,waitingCents:0}
  const early = now<start
  const end = early ? start : start + ((category?.waitFreeMinutes ?? 0) + waitingMinutes)*minute
  const deadline = live ? Math.min(end,ride.expiresAt)-offset : undefined
  useEffect(()=>{
    if (deadline===undefined) return
    // Scheduled trips can be 30 days away, beyond the browser timer limit.
    let timer
    const check = () => {
      const delay = deadline-performance.now()+1
      if (delay<=0) refresh()
      else timer = window.setTimeout(check,Math.min(Math.ceil(delay),2_147_483_647))
    }
    check()
    document.addEventListener('visibilitychange',refresh)
    return ()=>{
      clearTimeout(timer)
      document.removeEventListener('visibilitychange',refresh)
    }
  },[deadline])

  if (!category?.waitPerMinuteCents || !ride) return {ride}
  if (ride.status==='accepted') return {ride,notice:<div className="waiting-terms">
    <WaitingRate category={category} driver={driver}/>
    <p>{driver ? 'Mark arrival only when you reach the pickup.' : 'Waiting begins when the driver marks arrival.'}
      {ride.plan.when!==null && ' Waiting never starts before the scheduled pickup.'}</p>
  </div>}
  if (!live || deadline===undefined) return {ride}

  const preview = waitingCents ? {
    ...ride, waitingCents, waitingMinutes,
    quoteCents:ride.quoteCents===undefined ? undefined : ride.quoteCents + waitingCents,
    earnings:ride.earnings && {...ride.earnings,waitingCents,netCents:ride.earnings.netCents+waitingCents},
  } : ride
  return {ride:preview,notice:<section aria-label="Pickup waiting" className={'pickup-wait'+(waitingCents?' billing':'')}>
    <div>
      <span><Timer size={17} aria-hidden/>{early ? 'Until scheduled pickup' : waitingCents ? 'Next minute in' : 'Free waiting left'}</span>
      <Countdown deadline={deadline}/>
    </div>
    {waitingCents>0 && <div role="status"><span>Waiting · {waitingMinutes} min</span><strong>+{money(waitingCents)}</strong></div>}
    <p>{early && category.waitFreeMinutes>0 && <>{category.waitFreeMinutes} min free, then </>}{rate(category)} until the ride starts.
      {driver ? ' You keep the full waiting charge.' : ' Pay any waiting charge directly to the driver at drop-off.'}</p>
  </section>}
}
