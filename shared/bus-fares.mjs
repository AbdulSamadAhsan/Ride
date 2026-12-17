// All prices are per seat in integer paisa. A flat ticket covers any one
// journey. With stop pricing the destination itself adds no further leg.
export function seatFare(trip,from,to) {
  return trip.segmentCents
    ? trip.segmentCents.slice(from,to).reduce((sum,amount)=>sum+amount,0)
    : trip.fareCents
}

export function fareRange(trip) {
  return {minCents:trip.segmentCents?Math.min(...trip.segmentCents):trip.fareCents,maxCents:trip.fareCents}
}

export function validSegments({stops,fareCents,segmentCents}) {
  return segmentCents===undefined || (
    Array.isArray(segmentCents) && segmentCents.length===stops.length-1 &&
    segmentCents.every(n=>Number.isSafeInteger(n) && n>=100 && n<=10_000_000) &&
    segmentCents.reduce((sum,n)=>sum+n,0)===fareCents
  )
}
