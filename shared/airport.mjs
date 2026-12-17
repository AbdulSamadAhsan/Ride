import centers from './airport-centers.mjs'
import { defaultCatalog } from './catalog.mjs'

// Runway centres can be far from the curb. Include terminal pickup areas too.
const terminals = [
  [24.9011, 67.1679, 720], [24.8987, 67.1566, 430], // KHI
  [31.5216, 74.4105, 650], [31.5292, 74.4004, 450], // LHE
  [33.5564, 72.8344, 900], // ISB
  [33.9899, 71.5190, 450], // PEW
  [30.1961, 71.4238, 490], // MUX
  [35.8818, 71.7983, 300], // CJL
  // Keep legacy terminal pins recognisable in older ride data.
  [37.6152, -122.3899, 900], [37.6213, -122.3790, 500], // SFO
  [37.7124, -122.2121, 750], [37.7213, -122.2207, 500], // OAK
  [37.3637, -121.9289, 640], [37.3712, -121.9232, 520], // SJC
]

function nearTerminal({lat, lon}, name) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false
  const within = ([y,x,radius,code]) => {
    const north = (lat - y) * 111200
    const east = (lon - x) * 111200 * Math.cos(y * Math.PI / 180)
    // A code or terminal label can identify a terminal farther from the runway.
    const range = code && (name.toUpperCase() === code || /\b(?:terminal|arrivals|departures)\b/i.test(name)) ? 3500 : radius
    return north * north + east * east <= range * range
  }
  if (terminals.some(within)) return true
  // Find the first candidate within 0.032 degrees of latitude (about 3.56 km).
  let lo = 0, hi = centers.length
  while (lo < hi) {
    const middle = (lo + hi) >>> 1
    if (centers[middle][0] < lat - 0.032) lo = middle + 1
    else hi = middle
  }
  for (let i = lo; i < centers.length && centers[i][0] <= lat + 0.032; i++) {
    if (within(centers[i])) return true
  }
  return false
}

const airportName = /\b(?:airports?|aerodrome|aeropuerto|aeroporto|aeroport|flughafen|havalimani|luchthaven|hawa+i+ adda)\b|مطار|ایی?ر\s*پورٹ|ہوایی\s*اڈ[اہ]|हवाई अड्डा|机场|機場|空港|공항/i
const nearbyBusiness = /\b(?:hotels?|motel|inn|suites|resort|hostel|marriott|hilton|restaurant|cafe|mall|plaza|apartments?)\b|\bairport (?:road|rd|blvd|boulevard|ave|avenue|street|st|drive|dr|way|parkway|pkwy|expressway|highway|lane|ln|business park|industrial park)\b/i
const airportCode = /^(?:khi|lhe|isb|pew|skt|uet|mux|lyp|kdu|gil|gwd|bhv|skz|hdd|tuk|wns|kdd|ryk|dba|dea|pzh|mfg|cjl|sfo|sjc|oak)(?:$|[ ,\-]+(?:terminal|departures|arrivals|international|domestic|gate)\b)/i
const isNearbyBusiness = name => nearbyBusiness.test(name) || /ہوٹل|ریستوران|ایی?ر\s*پورٹ\s*روڈ/.test(name)

export function isAirport(place) {
  if (!place) return false
  if (place.kind === 'airport') return true
  const normalize = value => typeof value === 'string'
    ? value.normalize('NFKD').replace(/[\u0300-\u036f\u0654]/g,'').replace(/ي/g,'ی').trim() : ''
  const name = normalize(place.name)
  if (nearTerminal(place, name)) return true
  if (isNearbyBusiness(name)) return false
  if (airportName.test(name) || airportCode.test(name)) return true
  return normalize(place.address).split(',').some(part =>
    airportName.test(part) && !isNearbyBusiness(part))
}

export function isAirportTrip({pickup, dropoff, stops}) {
  return isAirport(pickup) || isAirport(dropoff) || (Array.isArray(stops) && stops.some(isAirport))
}

export function canServeAirport(vehicle, category) {
  if (!Number.isInteger(vehicle) || vehicle < 0 || (category && category.id !== vehicle)) return false
  const template = category ? category.template : vehicle
  if (!Number.isInteger(template) || !defaultCatalog.categories[template]) return false
  // Older ride snapshots predate per-category eligibility. Keep their rules.
  return category?.airportEligible === undefined
    ? defaultCatalog.categories[template].airportEligible : category.airportEligible === true
}

export function airportRestricted(plan, category) {
  return !canServeAirport(plan.vehicle, category) && isAirportTrip(plan)
}
