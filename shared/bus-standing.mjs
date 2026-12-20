// Only the driver can sell standing places, starting at the current stop.
// No standing inventory is held at future stops. As the bus moves on,
// the standing count can only decrease until the next driver sale.
export function standingOnLeg(trip,index) {
  return trip.tickets.reduce((n,t)=>n+(
    t.from<=index && index<t.to && (t.status==='boarded'||t.status==='completed')
      ? t.standingCount??0 : 0
  ),0)
}

export function boardingSpace(trip) {
  const index=trip.stopIndex
  const occupied=new Set()
  for(const t of trip.tickets) {
    if(t.from<=index && index<t.to && (t.status==='booked'||t.status==='boarded'))
      for(const seat of t.seats)occupied.add(seat)
  }
  const standing=standingOnLeg(trip,index)
  const freeStanding=Math.max(0,(trip.standingCapacity??0)-standing)
  return {seatsFull:occupied.size>=trip.capacity,standing,freeStanding}
}
