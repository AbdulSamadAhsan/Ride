// The QR transports the same boarding credential as manual entry. The
// server remains authoritative for money, assignments and one-time use.
const payload=/^ROAM:BUS:1:([A-F0-9]{24}):([A-F0-9]{24}):(\d{6})$/
export function boardingQR(ticket) {
  if(ticket?.status!=='booked' || !['scheduled','boarding'].includes(ticket.trip?.status))return
  const {trip,id,code}=ticket
  if(typeof code!=='string' || typeof id!=='string' || typeof trip.id!=='string')return
  const text='ROAM:BUS:1:'+trip.id.toUpperCase()+':'+id.toUpperCase()+':'+code
  if(payload.test(text))return text
}

export function matchBoardingQR(text,trip,selectedId) {
  const match=typeof text==='string' && payload.exec(text)
  if(!match)return {error:'Use the QR on a Roam bus ticket.'}
  const [,departure,id,code]=match
  if(departure.toLowerCase()!==trip.id)return {error:'This ticket is for another departure.'}
  const ticket=trip.tickets.find(t=>t.id===id.toLowerCase())
  if(!ticket)return {error:'Ticket not found. Refresh the passenger list.'}
  if(selectedId && ticket.id!==selectedId)return {error:'This QR belongs to another ticket. Check the seat numbers.'}
  if(ticket.status!=='booked')return {error:'This ticket is already used or no longer active.'}
  if(trip.status!=='boarding' || ticket.from!==trip.stopIndex)return {error:'Check this ticket at its pickup stop.'}
  return {ticketId:ticket.id,code}
}

export async function decodeTicket({data,width,height}) {
  const {default:decode}=await import('jsqr')
  return decode(data,width,height,{inversionAttempts:'dontInvert'})?.data
}
