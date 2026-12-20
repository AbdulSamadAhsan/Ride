import { isPakistanResult, photonParams } from '../shared/region.mjs'

import { landmarks as catalog } from '../shared/landmarks.mjs'

function normalize(value) {
  return value.normalize('NFKD').toLowerCase()
    .replace(/[\p{M}'’ـ]/gu, '')
    .replace(/ي/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

const index = catalog.flatMap(([city, aliases, entries], cityIndex) =>
  entries.map(([name, district, lat, lon, keywords = ''], placeIndex) => {
    const airport = name.includes('Airport')
    const address = district + ', ' + city
    return {
      featured: cityIndex < 3 && placeIndex < 2,
      place: {name, address, lat, lon, ...(airport && {kind:'airport'})},
      title: normalize(name),
      keywords: normalize([name, address, aliases, keywords, 'Pakistan پاکستان',
        airport ? 'hawai adda ایئرپورٹ ایئر پورٹ ائرپورٹ ائر پورٹ ہوائی اڈہ اڈا' : '',
        name.includes('International Airport') ? 'intl انٹرنیشنل' : ''].join(' ')),
    }
  }))

export const featuredPlaces = index.filter(item => item.featured).map(item => item.place)

function proximity(place, near) {
  if (!near) return 0
  const km = Math.hypot((place.lat - near.lat) * 111, (place.lon - near.lon) * 96)
  return Math.floor(km / 10)
}

export function searchLocal(query, near) {
  const text = normalize(query)
  if (!text && !near) return featuredPlaces
  const terms = text.split(' ')
  const rank = (title) => title.startsWith(text) ? 0 : title.includes(' ' + text) ? 1 : 2
  return index
    .filter(({place, keywords}) => text
      ? terms.every(term => (' ' + keywords).includes(' ' + term))
      : place.lat !== near?.lat || place.lon !== near?.lon)
    .sort((a,b) => rank(a.title) - rank(b.title) || proximity(a.place, near) - proximity(b.place, near))
    .slice(0, 6)
    .map(({ place }) => place)
}

// Debounce and cancel superseded calls in the UI.
export async function searchRemote(query, signal) {
  const q = query.trim()
  if (q.length < 3) return []
  const url = import.meta.env.DEV || location.hostname === 'localhost' || location.hostname === '127.0.0.1'
    ? 'https://photon.komoot.io/api/?' + photonParams(q)
    : '/api/places?' + new URLSearchParams({ q })
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('Address search is temporarily unavailable.')
  const data = await response.json()
  const results = []
  for (const feature of data.features) {
    if (!isPakistanResult(feature)) continue
    const { properties: p, geometry: { coordinates: [lon, lat] } } = feature
    const street = [p.housenumber, p.street].filter(Boolean).join(' ')
    const name = p.name || street || p.city
    if (!name) continue
    const parts = [street, p.district, p.city, p.state]
    const address = [...new Set(parts.filter(part => part && part !== name))].join(', ') || 'Pakistan'
    if (results.some(place => place.name === name && place.address === address)) continue
    const airport = p.osm_key === 'aeroway' && ['aerodrome','terminal','gate'].includes(p.osm_value ?? '')
    results.push({ name, address, lat, lon, ...(airport && {kind:'airport'}) })
    if (results.length === 6) break
  }
  return results
}

export { estimateTrip } from '../shared/fare.mjs'
