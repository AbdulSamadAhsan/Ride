import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isAirport, isAirportTrip } from '../shared/airport.mjs'
import centers from '../shared/airport-centers.mjs'

test('the scheduled airport index is sorted and finds unnamed GPS endpoints', () => {
  assert.ok(centers.length > 4000)
  for (const [i, [lat,lon,,code]] of centers.entries()) {
    if (i) assert.ok(centers[i-1][0] <= lat)
    assert.equal(isAirport({lat,lon,name:'Current location'}), true, code)
  }
})

test('airport terminal names support more distant pickup areas without matching arbitrary places nearby', () => {
  const point = {lat: 40.6600, lon: -73.7793}
  assert.equal(isAirportTrip({pickup: {...point, name:'Terminal 4'}}), true)
  assert.equal(isAirportTrip({dropoff: {...point, name:'JFK'}}), true)
  assert.equal(isAirport({...point, name:'Airport Hotel'}), false)
  assert.equal(isAirport({...point, name:'100 Airport Road'}), false)
  assert.equal(isAirport({...point, name:'Current location'}), false)
  assert.equal(isAirport({lat:37.7955,lon:-122.3938,name:'Ferry Terminal'}), false)
})

test('Pakistani terminal pickups are recognised by GPS, IATA abbreviations and Urdu labels', () => {
  for (const [lat,lon] of [[24.9011,67.1679],[31.5216,74.4105],[33.5564,72.8344],[30.1961,71.4238]]) {
    assert.equal(isAirportTrip({stops:[{lat,lon,name:'Current location'}]}),true)
  }
  for (const name of ['KHI','LHE arrivals','ISB Terminal','MUX','PEW','جناح انٹرنیشنل ایئرپورٹ','اسلام آباد ایئر پورٹ','ہوائی اڈہ','Hawai Adda']) {
    assert.equal(isAirport({name}),true,name)
  }
  for (const name of ['Karachi Cantonment Railway Station','Hawai Adda Hotel','ایئرپورٹ روڈ','Airport Road','Airport Hotel']) {
    assert.equal(isAirport({name}),false,name)
  }
})
