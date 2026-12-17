import assert from 'node:assert/strict'
import { test } from 'node:test'
import { featuredPlaces, searchLocal } from '../src/places.js'
import { isPakistanPoint } from '../shared/region.mjs'
import { airportRestricted } from '../shared/airport.mjs'
import { GET } from '../api/places.mjs'

test('offline places cover Pakistan in English and Urdu, including multi-city searches by airport code', () => {
  for (const place of featuredPlaces) assert.ok(isPakistanPoint(place),place.name)
  for (const city of ['Karachi','Lahore','Islamabad','Rawalpindi','Peshawar','Faisalabad','Multan','Quetta',
    'Hyderabad','Sialkot','Sukkur','Bahawalpur','Gujranwala','Gilgit','Skardu','Gwadar','Murree',
    'Muzaffarabad','Abbottabad','Chitral','Rahim Yar Khan','Sargodha','Swat','Nawabshah','Turbat']) {
    const found = searchLocal(city)
    assert.ok(found.length>=2,city)
    for (const place of found) assert.ok(isPakistanPoint(place),place.name)
  }
  for (const [query, name] of [['مزار قائد','Mazar-e-Quaid'],['فیصل مسجد','Faisal Mosque'],
    ['لاہور ہوائی اڈہ','Allama Iqbal International Airport (LHE)'],['کراچی ایئرپورٹ','Jinnah International Airport (KHI)']]) {
    assert.equal(searchLocal(query)[0]?.name,name)
  }
  for (const code of ['KHI','LHE','ISB','PEW','UET','GWD','LYP','SKT','KDU','MUX']) {
    const [place] = searchLocal(code)
    assert.equal(place.kind,'airport',code)
    assert.ok(isPakistanPoint(place))
    assert.ok(airportRestricted({pickup:place,vehicle:4}))
    assert.ok(airportRestricted({stops:[place],vehicle:5}))
    assert.ok(!airportRestricted({dropoff:place,vehicle:0}))
  }
  assert.deepEqual(searchLocal('San Francisco'),[])
})

test('an empty destination search prioritises the pickup area and avoids repeating the pickup', () => {
  const [pickup] = searchLocal('Liberty Market')
  const nearby = searchLocal('',pickup)
  assert.ok(nearby.length)
  for (const place of nearby) {
    assert.notEqual(place.name,pickup.name)
    assert.match(place.address,/Lahore/)
  }
  assert.equal(searchLocal('airport',pickup)[0].name,'Allama Iqbal International Airport (LHE)')
  assert.equal(searchLocal('KHI',pickup)[0].name,'Jinnah International Airport (KHI)')
})

test('the offline service check rejects invalid points and nearby cities outside Pakistan', () => {
  for (const point of [null,{}, {lat:NaN,lon:67},{lat:24,lon:'67'}, {lat:37.78,lon:-122.43},
    {lat:31.634,lon:74.872}, {lat:34.56,lon:69.21}, {lat:28.614,lon:77.03}]) {
    assert.equal(isPakistanPoint(point),false)
  }
})

test('place lookup constrains Photon and drops malformed, foreign and out-of-area suggestions',async t=>{
  const feature = (countrycode, coordinates) => ({properties:{countrycode},geometry:{coordinates}})
  const local = feature('PK',[67.04,24.87])
  const lowerCase = feature('pk',[74.34,31.51])
  const mixed = [null,{},feature('IN',[74.34,31.51]),feature('PK',[-122.41,37.78]),local,lowerCase]
  const lookup=t.mock.method(globalThis,'fetch',async url=>{
    const target = new URL(url)
    assert.equal(target.hostname,'photon.komoot.io')
    assert.equal(target.searchParams.get('countrycode'),'PK')
    assert.equal(target.searchParams.get('q'),'Liberty Market')
    assert.ok(target.searchParams.has('bbox'))
    return Response.json({features:mixed})
  })
  const query = q => GET(new Request('https://roam.test/api/places?q='+encodeURIComponent(q)))
  assert.equal((await query('ab')).status,400)
  assert.equal((await query('x'.repeat(181))).status,400)
  const response=await query('Liberty Market')
  assert.equal(response.status,200)
  assert.equal(lookup.mock.callCount(),1)
  assert.deepEqual((await response.json()).features,[local,lowerCase])
})
