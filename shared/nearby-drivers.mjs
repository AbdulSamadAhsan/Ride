import {normalizeCatalog} from './catalog.mjs'
import {isLiveRide} from './customer.mjs'
import {maxStops} from './fare.mjs'
import {canAssign,driverInventory,pendingOffer,refreshPresence,sessionId} from './live-dispatch.mjs'
import {filterAvailability} from './matching.mjs'
import {poolMate} from './pool.mjs'
import {isPakistanPoint} from './region.mjs'
import {served} from './rules.mjs'

const radiusKm=5
const validPoint=p=>isPakistanPoint(p) && (p.name===undefined || typeof p.name==='string' && p.name.length<=200) &&
  (p.address===undefined || typeof p.address==='string' && p.address.length<=300)

// Centers of fixed cells roughly 550–720 metres wide in Pakistan. Never
// filter, sort or place markers by the unrounded dispatch position. Moving
// the pickup or zooming the map must not narrow down a driver's location.
function marker(row,pickup) {
  const lat=(Math.floor(row.lat*200)+0.5)/200
  const lon=(Math.floor(row.lon*1000/7)+0.5)*7/1000
  const east=(lon-pickup.lon)*Math.cos((lat+pickup.lat)*Math.PI/360)
  if(111.2*Math.hypot(lat-pickup.lat,east)<=radiusKm)return {lat,lon,vehicle:row.vehicle}
}

export async function nearbyDrivers({snapshot,body,owner,profile,accounts,now,fail,reply}) {
  const {searchingId,pickup,dropoff,stops=[],riders,vehicle,womenOnly=false}=body
  const catalog=normalizeCatalog(snapshot.catalog)
  const empty=()=>reply({now:now(),radiusKm,drivers:[]})
  let search
  if(searchingId!==undefined) {
    if(typeof searchingId!=='string' || !/^[a-f0-9]{24}$/.test(searchingId))return fail('Check the ride reference.')
    search=snapshot.rides.find(r=>r.id===searchingId && r.status==='searching' &&
      (r.historyOwner ? r.historyOwner===profile : r.owner===owner))
    if(!search)return empty()
    // The carpool leader receives the single shared offer. Eligibility
    // also checks the other rider's blocks and previous assignments.
    if(search.pool?.peer && !search.pool.leader)search=poolMate(snapshot,search)
    if(!search || search.status!=='searching')return empty()
  } else {
    if(!validPoint(pickup) || (dropoff!==undefined && !validPoint(dropoff)) ||
       !Array.isArray(stops) || stops.length>maxStops || !stops.every(validPoint) ||
       !Number.isInteger(riders) || riders<1 || riders>6 || typeof womenOnly!=='boolean' ||
       (vehicle!==undefined && (!Number.isInteger(vehicle) || !catalog.categories[vehicle])))
      return fail('Check your pickup, route, rider count and category.')
    if(!served(pickup,catalog.rules))return empty()
  }
  // Expired GPS entries may stay in storage until a subsequent check-in.
  // Avoid reading the entire driver directory on empty-map refreshes.
  if(!filterAvailability(snapshot.office,now()).some(row=>row.riderMapSession))return empty()
  const directory=await accounts.offerDrivers()
  const time=now()
  if(search && (!isLiveRide(search,time) || pendingOffer(search,time)))return empty()
  // Keep the priority calculation consistent with current dispatch, without
  // persisting a presence change or starting any driver's response timer.
  if(search?.priority==='nearby') {
    snapshot={...snapshot,office:{...snapshot.office,available:snapshot.office.available.map(row=>({...row}))}}
    refreshPresence(snapshot,directory,time)
  }
  const positions=new Map(filterAvailability(snapshot.office,time)
    .filter(row=>row.riderMapSession && Number.isFinite(row.lat) && Number.isFinite(row.lon))
    .map(row=>[row.driverHash,row]))
  const optedIn=[]
  for(const account of directory) {
    const row=positions.get(account.owner)
    if(!row || row.vehicle!==account.driver.vehicle || row.plate!==account.driver.plate)continue
    const sessions=account.sessions.filter(hash=>sessionId(hash)===row.riderMapSession)
    if(sessions.length)optedIn.push({...account,sessions})
  }
  const drivers=[]
  for(const {owner:driverHash,driver,until} of driverInventory(snapshot,optedIn,time)) {
    if(!search && vehicle!==undefined && vehicle!==driver.vehicle)continue
    const category=catalog.categories[driver.vehicle]
    if(!search && (!category || riders>category.seats))continue
    const ride=search??{status:'searching',searchStartedAt:time,historyOwner:profile,owner,womenOnly,category,
      plan:{pickup,dropoff,stops,riders,vehicle:driver.vehicle}}
    if(!canAssign(snapshot,ride,driverHash,driver,time))continue
    const row=positions.get(driverHash)
    const point=marker(row,ride.plan.pickup)
    if(point)drivers.push({...point,expiresAt:Math.min(row.at+90000,until)})
  }
  drivers.sort((a,b)=>a.lat-b.lat || a.lon-b.lon || a.vehicle-b.vehicle)
  return reply({now:time,radiusKm,drivers})
}
