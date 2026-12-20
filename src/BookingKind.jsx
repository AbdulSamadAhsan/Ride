import {ArrowLeftRight,BusFront,CarFront,Clock3,Handshake,MapPinned,Package,UsersRound} from 'lucide-react'
import './booking-kind.css'

const choices=[
  ['ride','Ride','Regular ride',CarFront],
  ['bid','Bid fare','Negotiate fare',Handshake],
  ['pool','Carpool','Shared ride',UsersRound],
  ['rental','Hourly','Hourly rental',Clock3],
  ['parcel','Parcel','Parcel delivery',Package],
  ['bus','Bus','Bus',BusFront],
]

export function BookingKind({value,onChange,disabled}) {
  return <div className="booking-kind" role="group" aria-label="Booking type">
    {choices.map(([id,title,label,Icon])=>
      <button key={id} type="button" aria-label={label} title={label} aria-pressed={id==='bus'?undefined:value===id} aria-haspopup={id==='bus'?'dialog':undefined}
        disabled={disabled} onClick={()=>onChange(id)}>
        <Icon size={20} aria-hidden/><span>{title}</span>
      </button>)}
    <div className="journey-kinds">
      <button className="round-kind" type="button" aria-pressed={value==='intercity'} disabled={disabled}
        onClick={()=>onChange('intercity')}>
        <MapPinned size={18} aria-hidden/> City to city
      </button>
      <button className="round-kind" type="button" aria-pressed={value==='roundTrip'} disabled={disabled}
        onClick={()=>onChange('roundTrip')} aria-label="Round trip">
        <ArrowLeftRight size={18} aria-hidden/> Round trip
      </button>
    </div>
  </div>
}

export const bookingHint={
  ride:'Book a ride in Pakistan now or schedule ahead.',
  intercity:'Book a direct car between cities, now or up to 30 days ahead.',
  roundTrip:'Enter your outward route. Choose your return time at checkout.',
  bid:'Offer 80–120% of the fare and review driver counteroffers.',
  pool:'Share a pickup and destination. Both bookings save 20%.',
  rental:'Choose a route, then book a vehicle for 1–9 hours.',
  parcel:'Send a parcel and share the delivery OTP with the recipient.',
}
