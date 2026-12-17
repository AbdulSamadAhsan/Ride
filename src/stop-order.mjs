// Keep each place's name, coordinates and other data together.
export function swapStops(stops, first, second) {
  if (![first, second].every(i => Number.isInteger(i) && i >= 0 && i < stops.length)) {
    throw new RangeError('Choose two stops on this route.')
  }
  const next = stops.slice()
  next[first] = stops[second]
  next[second] = stops[first]
  return next
}

// The pickup never participates. Exchange a numbered stop with the final
// destination without moving any other waypoints.
export function swapDestination(stops, dropoff, index) {
  if (!Number.isInteger(index) || index < 0 || index >= stops.length) throw new RangeError('Choose an intermediate stop.')
  const next = stops.slice()
  next[index] = dropoff
  return {stops:next,dropoff:stops[index]}
}
