import {useState} from 'react'
import {Armchair,Check,ChevronDown,Clock3} from 'lucide-react'
import {standingOnLeg} from '../shared/bus-standing.mjs'
import {currentLanguage} from './language.mjs'
import './bus-seat-map.css'

const english={title:'Seat map',segment:'Route segment',current:'Current',front:'Front of bus',seat:'Seat',
  free:'Free',reserved:'Reserved',boarded:'On board',used:'Used',unused:'Unused'}
const urdu={title:'نشستوں کا نقشہ',segment:'راستے کا حصہ',current:'موجودہ',front:'بس کا اگلا حصہ',seat:'نشست',
  free:'خالی',reserved:'بک شدہ',boarded:'سوار',used:'استعمال شدہ',unused:'غیر استعمال شدہ'}

// A seat can belong to different tickets on either side of the same stop.
// Past legs show actual occupancy, including passengers who have since left.
export function segmentSeats(trip,index) {
  const past=trip.status==='completed' || (trip.status==='boarding' && index<trip.stopIndex)
  const seats=Array(trip.capacity).fill(past?'unused':'free')
  for(const ticket of trip.tickets) {
    if(index<ticket.from || index>=ticket.to)continue
    let state
    if(past && ticket.paidAt && ['boarded','completed'].includes(ticket.status))state='used'
    else if(!past && ticket.status==='booked')state='reserved'
    else if(!past && ticket.status==='boarded')state='boarded'
    else continue
    for(const number of ticket.seats)seats[number-1]=state
  }
  const counts=past?{unused:0,used:0}:{free:0,reserved:0,boarded:0}
  for(const state of seats)counts[state]++
  return {seats,counts,past}
}

function Mark({state}) {
  if(state==='reserved')return <Clock3 size={12} aria-hidden/>
  if(state==='boarded'||state==='used')return <Check size={13} strokeWidth={3} aria-hidden/>
  return null
}

export function BusSeatMap({trip}) {
  const [selection,select]=useState()
  if(trip.status==='cancelled')return null
  const labels=currentLanguage()==='ur'?urdu:english
  const current=trip.status==='boarding'?trip.stopIndex:0
  // Follow the bus on advancement, but retain a manual choice across polls.
  const index=selection && selection.id===trip.id && selection.current===current && selection.revision===trip.revision
    ? selection.index : current
  const {seats,counts,past}=segmentSeats(trip,index)
  const standing=standingOnLeg(trip,index)
  const badge=past?'used':'free'
  const legs=trip.stops.slice(0,-1)
  return <details className="bd-seat-map">
    <summary>
      <Armchair size={18} aria-hidden/>
      <strong>{labels.title}</strong>
      <span aria-live="polite">{labels[badge]} · {counts[badge]}/{trip.capacity}</span>
      <ChevronDown size={17} aria-hidden/>
    </summary>
    <div className="bd-seats-body">
      <label>{labels.segment}
        <select value={index} onChange={e=>select({id:trip.id,revision:trip.revision,current,index:Number(e.target.value)})}>
          {legs.map((stop,i)=><option key={i} value={i}>
            {i+1}. {stop.name} → {trip.stops[i+1].name}{trip.status==='boarding' && current===i?' · '+labels.current:''}
          </option>)}
        </select>
      </label>
      {(standing>0||!!trip.standingCapacity)&&<span className="bd-standing-count">
        {currentLanguage()==='ur'?'کھڑے مسافر':'Standing passengers'} · {standing}{!past&&' / '+trip.standingCapacity}
      </span>}
      <div className="bd-seat-legend">
        {Object.entries(counts).map(([state,count])=><span key={state}>
          <i data-seat={state}><Mark state={state}/></i>{labels[state]} {count}
        </span>)}
      </div>
      <div className="bd-seat-cabin" dir="ltr">
        <div>{labels.front}</div>
        <ol aria-label={labels.title}>
          {seats.map((state,i)=><li key={i} data-seat={state} aria-label={labels.seat+' '+(i+1)+' · '+labels[state]}>
            {i+1}<Mark state={state}/>
          </li>)}
        </ol>
      </div>
    </div>
  </details>
}
