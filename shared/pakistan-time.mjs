// Roam stores UTC timestamps. Pakistan currently observes UTC+05 year-round.
// Shift once to work with local calendar fields without consulting the host's zone.
export const pakistanOffset = 5 * 60 * 60 * 1000

export function pickupFields(timestamp) {
  return new Date(timestamp + pakistanOffset).toISOString().slice(0,16)
}

export function pickupTimestamp(date,time) {
  const fields = date + 'T' + time
  const stamp = Date.parse(fields + 'Z') - pakistanOffset
  // Date.parse normalises some invalid inputs, such as 31 April.
  return Number.isFinite(stamp) && pickupFields(stamp) === fields ? stamp : NaN
}
