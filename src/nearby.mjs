// A map refresh never needs the rest of the booking, profile or payment data.
function point(place) {
  if(!place)return
  const {name,lat,lon,address,kind}=place
  return {name,lat,lon,address,...(kind==='airport' && {kind})}
}
export function nearbyQuery(plan,womenOnly,searchingId) {
  if(!plan?.pickup)return
  if(searchingId)return {searchingId}
  return {pickup:point(plan.pickup),dropoff:point(plan.dropoff),stops:plan.stops?.map(point),
    riders:plan.riders,vehicle:plan.vehicle,womenOnly:!!womenOnly}
}

// Measure freshness from the start of the request. A slow response may
// already contain expired locations, even when the phone clock is wrong.
export function freshMarkers({drivers,now},elapsed) {
  return drivers.filter(d=>d.expiresAt>now+elapsed)
}

// A privacy grid can place several cars at exactly the same point. Combine
// overlapping markers in screen space and keep the pickup pin readable.
export function markerGroups(drivers,project,pins) {
  const groups=[]
  for(const driver of drivers) {
    let [x,y]=project(driver)
    const pin=pins.find(([px,py])=>Math.hypot(px-x,py-y)<32)
    if(pin)y=pin[1]+(y<pin[1] ? -36 : 36)
    const group=groups.find(g=>Math.hypot(x-g.x,y-g.y)<37)
    if(group)group.count++
    else groups.push({x,y,count:1,vehicle:driver.vehicle})
  }
  return groups
}
