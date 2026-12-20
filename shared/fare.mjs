import { canServeAirport, isAirportTrip } from './airport.mjs'
import { landmarks,cityPair,cityLandmarks } from './landmarks.mjs'
import { canServeIntercity,defaultCatalog } from './catalog.mjs'

function distanceMiles(a, b) {
  const rad = Math.PI / 180
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2
  return 2 * 3958.8 * Math.asin(Math.sqrt(Math.min(h, 1)))
}

export const maxStops = 3
export const maxKm = 483
export const intercityMaxKm = 2500

// A meter sums measured segments without the road-detour estimate used for quotes.
export const segmentMetres = (a,b) => distanceMiles(a,b)*1609.344

// Match Roam landmarks exactly, including outlying airports. For custom
// addresses use the nearest city centre, never a client-supplied city label.
const cities = landmarks.map(([city,,places])=>{
  const {lat,lon}=cityLandmarks[city]
  return {city,lat,lon,places}
})
export function cityFor(point) {
  if (!validPoint(point)) return
  let nearest, distance=30000
  for (const centre of cities) {
    if (centre.places.some(([, ,lat,lon])=>lat===point.lat && lon===point.lon)) return centre.city
    const metres=segmentMetres(centre,point)
    if (metres<distance) {
      nearest=centre.city
      distance=metres
    }
  }
  return nearest
}

export function differentCities({pickup,dropoff}) {
  if (!validPoint(pickup) || !validPoint(dropoff)) return false
  const from=cityFor(pickup), to=cityFor(dropoff)
  return !!from && !!to && from!==to
}

export function intercityFare(plan,category) {
  if (!canServeIntercity(category) || !differentCities(plan)) return
  return category.intercityFares?.[cityPair(cityFor(plan.pickup),cityFor(plan.dropoff))]
}

export function supportsRoute(plan,category) {
  return !plan.intercity || !!intercityFare(plan,category)
}

export function routePoints({pickup,stops = [],dropoff,pickupOnly}) {
  if (pickupOnly===true && dropoff===undefined && stops.length===0) return [pickup]
  return [pickup,...stops,dropoff]
}

function validPoint(p) {
  return Number.isFinite(p?.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180
}

// Return trips are fine. Each successive leg must cover a real distance.
export function validRoute(plan) {
  if (!plan || (plan.stops !== undefined && (!Array.isArray(plan.stops) || plan.stops.length > maxStops))) return false
  if (plan.intercity===true && (plan.pickupOnly || plan.stops?.length || !differentCities(plan))) return false
  if (plan.pickupOnly===true) return !plan.stops?.length && plan.dropoff===undefined && validPoint(plan.pickup)
  const points = routePoints(plan)
  return points.every(validPoint) && points.every((p,i)=> i === 0 || distanceMiles(points[i-1],p) > 0)
    && estimatePlan(plan).km <= (plan.intercity===true ? intercityMaxKm : maxKm)
}

// Approximate road detours and slower city driving per leg. No live traffic.
function travel(points, intercity=false) {
  let miles = 0
  let minutes = 0
  for (let i = 1; i < points.length; i++) {
    const straight = distanceMiles(points[i - 1], points[i])
    if (intercity) {
      // Estimate a 22% road detour. Allow 10 urban km per leg at 30 km/h,
      // with the rest at a 75 km/h average including highway stops.
      const roadKm = straight * 1.609344 * 1.22
      const urbanKm = Math.min(10,roadKm)
      miles += roadKm / 1.609344
      minutes += urbanKm * 2 + (roadKm - urbanKm) * 0.8
      continue
    }
    const road = straight * 1.16 + Math.min(4, straight) * 0.16
    const city = Math.min(5, road)
    miles += road
    minutes += city * 4 + (road - city) * 1.5
  }
  return {
    miles,
    minutes: minutes ? Math.max(2, Math.round(minutes)) : 0,
  }
}

// The old model estimates travel time in miles. Convert the full itinerary
// before rounding once, so separately rounded legs never inflate a fare.
function tenths(distance) {
  return distance ? Math.max(0.1, Math.round(distance * 10) / 10) : 0
}

export function estimatePlan(plan) {
  return estimateTrip(routePoints(plan),plan.intercity===true)
}

export function estimateTrip(points,intercity=false) {
  const { miles, minutes } = travel(points,intercity)
  return { km: tenths(miles * 1.609344), minutes }
}

// The historical fare model used these template multipliers.
export const vehicleRates = Object.freeze([1, 1.27, 1.57, 1.1, 0.55, 0.75])
export const vehicleSeats = Object.freeze(defaultCatalog.categories.map(c => c.seats))
// Legacy exports describe the original defaults. Quotes use the booked category.
export const RIDER_AIRPORT = defaultCatalog.categories[0].riderAirportPercent
export const DRIVER_AIRPORT = defaultCatalog.categories[0].driverAirportPercent

// Work in integer basis points so fractional rates round half a paisa up.
function charge(paisa, percent) {
  const product = paisa * Math.round(percent * 100)
  if (!Number.isSafeInteger(product)) throw new RangeError('Invalid charge.')
  return Math.round(product / 10_000)
}

// Values are integer paisa. Keep the persisted *Cents field names for clients.
const rupees = new Intl.NumberFormat('en-PK')

function categoryFor(vehicle, category = defaultCatalog.categories[vehicle]) {
  if (!Number.isSafeInteger(vehicle) || vehicle < 0 || category?.id !== vehicle ||
      !Number.isInteger(category.template) || !defaultCatalog.categories[category.template]) {
    throw new RangeError('Invalid vehicle class.')
  }
  // Category snapshots created before percentage editing use their template's defaults.
  return {...defaultCatalog.categories[category.template], ...category}
}

function fareComponents(plan, legacy, rates, bookedMinutes, measuredTenths) {
  const points = routePoints(plan)
  if (!points.every(validPoint)) throw new RangeError('Invalid route coordinates.')
  if (!legacy && plan.intercity) {
    const fixed=intercityFare(plan,rates)
    if (!fixed || !validRoute(plan) || bookedMinutes!==undefined) throw new RangeError('No city-to-city fare for this route.')
    return {currency:'PKR',...estimatePlan(plan),intercity:true,baseCents:fixed,distanceCents:0,timeCents:0,minimumCents:0,subtotalCents:fixed}
  }
  const trip = travel(points,!legacy && plan.intercity===true)
  // A rental reserves the entire window, even on a short itinerary.
  const minutes = bookedMinutes ?? trip.minutes
  const distance = measuredTenths===undefined ? tenths(legacy ? trip.miles : trip.miles * 1.609344) : measuredTenths/10
  const { base, perKm, perMinute, minimum } = legacy
    ? { base:450, perKm:173, perMinute:38, minimum:800 }
    : { base:rates.baseCents, perKm:rates.perKmCents, perMinute:rates.perMinuteCents, minimum:rates.minimumCents }

  // Use integer tenths of a minor unit until cumulative subtotals are rounded.
  const percent = legacy ? Math.round(vehicleRates[plan.vehicle] * 100) : 100
  const cents = tenths => Math.round(tenths * percent / 1000)
  const throughDistance = base * 10 + Math.round(distance * 10) * perKm
  const throughTime = throughDistance + minutes * perMinute * 10
  const baseCents = cents(base * 10)
  const distanceCents = cents(throughDistance) - baseCents
  const timeCents = cents(throughTime) - cents(throughDistance)
  const subtotalCents = cents(Math.max(minimum * 10, throughTime))
  const minimumCents = subtotalCents - cents(throughTime)
  return { ...(legacy ? {miles:distance} : {currency:'PKR',km:distance}), minutes, baseCents, distanceCents, timeCents, minimumCents, subtotalCents }
}

// An in-progress ride that predates stored fares keeps the original untaxed quote.
export function calculateLegacyFare(plan) {
  const { subtotalCents: totalCents, ...components } = fareComponents(plan, true, categoryFor(plan.vehicle))
  const { miles, minutes } = components
  const rate = vehicleRates[plan.vehicle]
  const fare = Math.max(8, 4.5 + miles * 1.73 + minutes * 0.38) * rate
  const price = '$' + Math.floor(fare * 0.91) + '–$' + Math.ceil(fare * 1.13)
  return { ...components, totalCents, price }
}

export function calculateFare(plan, category, {bookedMinutes,farePercent,measuredTenths,meterAirport}={}) {
  const rates = categoryFor(plan.vehicle, category)
  if (bookedMinutes!==undefined && (!Number.isSafeInteger(bookedMinutes) || bookedMinutes<=0)) {
    throw new RangeError('Choose a valid rental duration.')
  }
  if (measuredTenths!==undefined && (!plan.pickupOnly || !Number.isSafeInteger(measuredTenths) || measuredTenths<0 ||
      !bookedMinutes || farePercent!==undefined)) throw new RangeError('Invalid meter reading.')
  const components = fareComponents(plan, false, rates, bookedMinutes, measuredTenths)
  // Apply an agreed price to the quoted subtotal once. All tax, insurance,
  // airport and driver calculations then use that same agreed amount.
  if (farePercent!==undefined) {
    if (!Number.isInteger(farePercent) || farePercent<80 || farePercent>120 || bookedMinutes!==undefined) {
      throw new RangeError('Choose a valid fare offer.')
    }
    const subtotal=charge(components.subtotalCents,farePercent)
    components.bidPercent=farePercent
    components.adjustmentCents=subtotal-components.subtotalCents
    components.subtotalCents=subtotal
  }
  const {riderCommissionPercent: commissionPercent, riderGstPercent: gstPercent,
    riderInsurancePercent: insurancePercent, riderAirportPercent: airportPercent} = rates
  const airport = isAirportTrip(plan) || (measuredTenths!==undefined && meterAirport===true)
  if (airport && !canServeAirport(plan.vehicle, category)) throw new RangeError('This category is unavailable for airport trips.')
  const commissionCents = charge(components.subtotalCents, commissionPercent)
  const gstCents = charge(components.subtotalCents, gstPercent)
  const insuranceCents = charge(components.subtotalCents, insurancePercent)
  const airportCents = airport ? charge(components.subtotalCents, airportPercent) : 0
  const totalCents = components.subtotalCents + commissionCents + gstCents + insuranceCents + airportCents
  // Each rider charge is independently rounded on the original fare.
  const price = plan.intercity ? 'Rs '+rupees.format(totalCents/100) : 'Rs ' + rupees.format(Math.floor(totalCents * 91 / 10000)) + '–' + rupees.format(Math.ceil(totalCents * 113 / 10000))
  return { ...components, ...(commissionPercent > 0 && { commissionPercent, commissionCents }),
    gstPercent, gstCents, insurancePercent, insuranceCents,
    ...(airport && { airportPercent, airportCents }), totalCents, price }
}

export function earningsFor(vehicle, subtotalCents, airportTrip = false, category) {
  const {driverCommissionPercent: percent, driverGstPercent: gstPercent,
    driverInsurancePercent: insurancePercent, driverAirportPercent: airportPercent} = categoryFor(vehicle, category)
  if (airportTrip && !canServeAirport(vehicle, category)) throw new RangeError('This category is unavailable for airport trips.')
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents < 0 || !Number.isSafeInteger(subtotalCents * 100)) {
    throw new RangeError('Invalid fare subtotal.')
  }
  // Rider charges stay separate. Round each driver deduction before computing the next.
  const feeCents = charge(subtotalCents, percent)
  const afterCommission = subtotalCents - feeCents
  const gstCents = charge(afterCommission, gstPercent)
  const afterGst = afterCommission - gstCents
  const insuranceCents = charge(afterGst, insurancePercent)
  const afterInsurance = afterGst - insuranceCents
  const airportCents = airportTrip ? charge(afterInsurance, airportPercent) : 0
  return { percent, feeCents, gstPercent, gstCents, insurancePercent, insuranceCents,
    ...(airportTrip && { airportPercent, airportCents }), netCents: afterInsurance - airportCents }
}
