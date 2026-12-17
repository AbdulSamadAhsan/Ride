import {useEffect,useReducer} from 'react'
import {Clock3, Radio} from 'lucide-react'
import {freshFix,positionLifetime} from '../shared/arrival.mjs'
import {pickupFields} from '../shared/pakistan-time.mjs'
import {BusMap} from './RideMap.jsx'
import {clock,dateStamp,liveClock} from './time.js'

const minute=60000
function timeLabel(at,now) {
  return pickupFields(at).slice(0,10)===pickupFields(now).slice(0,10)
    ? clock.format(at)+' PKT' : dateStamp(at)
}
function remaining(at,now) {
  const mins=Math.ceil((at-now)/minute)
  if(mins<=0)return 'Awaiting arrival'
  if(mins>=1440)return ''
  if(mins<60)return 'In '+mins+' min'
  return 'In '+Math.floor(mins/60)+' hr'+(mins%60?' '+mins%60+' min':'')
}

export function BusTracking({ticket,offset}) {
  const {trip,status,from,busPosition,pickupEta}=ticket
  const booked=status==='booked'
  const pickup=trip.stops[from]
  const scheduled=trip.departsAt+pickup.minutes*minute
  const now=Date.now()+offset
  const position=freshFix(busPosition,now)?busPosition:undefined
  const arrived=trip.status==='boarding'&&trip.stopIndex===from
  const validEta=Number.isSafeInteger(pickupEta?.at)
  const fixTime=pickupEta?.updatedAt??position?.at
  const gps=validEta&&position&&pickupEta.source==='gps'&&freshFix({at:fixTime},now)
  const estimated=gps||(validEta&&pickupEta.source==='progress')
  const at=estimated?pickupEta.at:scheduled
  const label=gps?'GPS pickup estimate':estimated?'Stop-based estimate':'Scheduled pickup'
  const countdown=remaining(at,now)

  // Expire the last fix even if the browser has lost its connection. An
  // elapsed estimate never marks the bus as having reached a stop.
  const [,tick]=useReducer(n=>n+1,0)
  const expires=position?Math.min(position.at,gps?fixTime:Infinity)+positionLifetime:Infinity
  const nextMinute=at>now?(at-now-1)%minute+1:Infinity
  const wake=Math.min(expires-now,booked&&!arrived?nextMinute:Infinity)
  useEffect(()=>{
    const refresh=()=>tick()
    const timer=Number.isFinite(wake)?setTimeout(refresh,Math.max(1,wake)):undefined
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('pageshow',refresh)
    return ()=>{
      clearTimeout(timer)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('pageshow',refresh)
    }
  },[wake,now])

  return <section className="rb-tracking" aria-label="Bus tracking">
    {booked&&!arrived&&<div className={'rb-pickup'+(gps?' rb-gps':'')}>
      <b><Clock3 size={16} aria-hidden/>{label}</b>
      <strong role="status">{timeLabel(at,now)}{countdown&&' · '+countdown}</strong>
      {estimated&&<span>Scheduled pickup · {timeLabel(scheduled,now)}</span>}
    </div>}
    {position?<div className="rb-track-map">
      <div className="rb-line">
        <b><Radio size={16} aria-hidden/>Live bus location</b>
        <span>Updated {liveClock.format(position.at)} PKT</span>
      </div>
      <BusMap position={position} pickup={booked?pickup:undefined}/>
    </div>:trip.status==='boarding'&&<span>Live location unavailable. Follow the reported stops.</span>}
  </section>
}
