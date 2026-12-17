import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paidTotals } from '../shared/totals.mjs'
import { defaultCatalog } from '../shared/catalog.mjs'
import {
  calculateFare, calculateLegacyFare, earningsFor, estimateTrip, vehicleRates, vehicleSeats,
} from '../shared/fare.mjs'

const pickup = { lat: 24.8745, lon: 67.0404 }
const airport = { lat: 24.9011, lon: 67.1679 }
// Mirror the longitude to compare the same distance with and without the airport surcharge.
const cityDropoff = { lat: airport.lat, lon: 2 * pickup.lon - airport.lon }
const hyderabadAirport = { name:'Hyderabad Airport', lat:25.3181, lon:68.3661 }

test('rider GST and insurance only change collections, never the fare or driver payout', () => {
  for (const vehicle of vehicleRates.keys()) {
    const subtotalCents = 10000
    const earnings = earningsFor(vehicle, subtotalCents)
    for (const [gstCents, insuranceCents] of [[0, 0], [1300, 0], [0, 1200], [1300, 1200]]) {
      const fare = {subtotalCents, gstCents, insuranceCents, totalCents: subtotalCents + gstCents + insuranceCents, paidAt: 123}
      const totals = paidTotals([{status:'completed', fare, earnings}])
      assert.equal(totals.grossCents, fare.totalCents)
      assert.equal(totals.fareCents, subtotalCents)
      assert.equal(totals.riderGstCents, gstCents)
      assert.equal(totals.riderInsuranceCents, insuranceCents)
      assert.equal(totals.driverInsuranceCents, earnings.insuranceCents)
      assert.equal(totals.riderAirportCents, 0)
      assert.equal(totals.driverAirportCents, 0)
      assert.equal(totals.netCents, subtotalCents - earnings.feeCents - earnings.gstCents - earnings.insuranceCents)
      assert.equal(totals.fareCents, totals.netCents + totals.feeCents + totals.driverGstCents + totals.driverInsuranceCents)
      if (vehicle === 0) assert.equal(totals.netCents, 6358)
    }
  }
})

test('paid history sums stored airport charges without adding deductions to old receipts', () => {
  const insured = {
    status: 'completed',
    plan: { pickup, dropoff: airport, vehicle: 0 },
    fare: { subtotalCents: 10000, gstCents: 1300, insuranceCents: 1200, totalCents: 12500, paidAt: 4 },
    earnings: { feeCents: 1500, gstCents: 1275, insuranceCents: 867, netCents: 6358 },
  }
  const airportRide = {
    status: 'completed', plan: insured.plan,
    fare: { ...calculateFare(insured.plan), paidAt: 5 },
    earnings: earningsFor(0, 78250, true),
  }
  const history = [
    { status: 'completed', fare: { totalCents: 1300, paidAt: 1 } },
    { status: 'completed', fare: { totalCents: 2550, paidAt: 2 }, earnings: { feeCents: 383, netCents: 2167 } },
    {
      status: 'completed',
      fare: { subtotalCents: 1000, gstCents: 130, totalCents: 1130, paidAt: 3 },
      earnings: { feeCents: 150, gstCents: 128, netCents: 722 },
    },
    insured,
    airportRide,
    { ...airportRide, status: 'cancelled' },
    { ...airportRide, fare: { ...airportRide.fare, paidAt: undefined } },
  ]
  assert.deepEqual(paidTotals(history), {
    count: 5, fareCents: 93100, grossCents: 123118,
    riderGstCents: 11603, riderInsuranceCents: 10590, riderAirportCents: 7825, feeCents: 13771,
    driverGstCents: 11380, driverInsuranceCents: 7651, driverAirportCents: 2488, netCents: 57810,
  })
})

test('pre-GST bookings retain their original quote, total and receipt shape', () => {
  const pickup = { lat: 37.788, lon: -122.4075 }
  const airport = { lat: 37.6152, lon: -122.3899 }
  const expected = [
    ['$38–$49', 4251],
    ['$49–$61', 5398],
    ['$60–$76', 6673],
    ['$42–$53', 4676],
  ]
  for (const [vehicle, [price, totalCents]] of expected.entries()) {
    const fare = calculateLegacyFare({ pickup, dropoff: airport, vehicle })
    assert.equal(fare.miles, 14.5)
    assert.equal(fare.minutes, 34)
    assert.equal(fare.price, price)
    assert.equal(fare.totalCents, totalCents)
    assert.equal(fare.minimumCents, 0)
    for (const key of ['subtotalCents', 'gstCents', 'gstPercent', 'insuranceCents', 'insurancePercent', 'airportCents', 'airportPercent']) {
      assert.ok(!(key in fare))
    }
  }
})

test('all six vehicles charge rider insurance on the subtotal and driver insurance after commission and GST', () => {
  assert.deepEqual(vehicleSeats, [4, 4, 6, 4, 1, 3])
  assert.deepEqual(vehicleRates, [1, 1.27, 1.57, 1.1, 0.55, 0.75])
  const expected = [
    // Subtotal, rider GST, insurance, total, quote, commission %, fee, driver GST %, GST, insurance, net.
    [78250, 10173, 9390, 97813, 'Rs 890–1,106', 15, 11738, 15, 9977, 6784, 49751],
    [99378, 12919, 11925, 124222, 'Rs 1,130–1,404', 25, 24845, 25, 18633, 6708, 49192],
    [122853, 15971, 14742, 153566, 'Rs 1,397–1,736', 30, 36856, 30, 25799, 7224, 52974],
    [86075, 11190, 10329, 107594, 'Rs 979–1,216', 20, 17215, 20, 13772, 6611, 48477],
    [43038, 5595, 5165, 53798, 'Rs 489–608', 5, 2152, 15, 6133, 4170, 30583],
    [58688, 7629, 7043, 73360, 'Rs 667–829', 10, 5869, 15, 7923, 5388, 39508],
  ]
  for (const [vehicle, row] of expected.entries()) {
    const [subtotalCents, tax, insurance, totalCents, price, percent, feeCents, gstPercent, gstCents, insuranceCents, netCents] = row
    const fare = calculateFare({ pickup, dropoff: cityDropoff, vehicle })
    assert.equal(fare.km,16.3)
    assert.equal(fare.minutes,28)
    assert.equal(fare.currency,'PKR')
    assert.ok(!('airportCents' in fare) && !('airportPercent' in fare))
    assert.equal(fare.subtotalCents, subtotalCents)
    assert.equal(fare.gstPercent, 13)
    assert.equal(fare.gstCents, tax)
    assert.equal(fare.insurancePercent, 12)
    assert.equal(fare.insuranceCents, insurance)
    assert.equal(fare.totalCents, totalCents)
    assert.equal(fare.price, price)
    assert.deepEqual(earningsFor(vehicle, fare.subtotalCents), {
      percent, feeCents, gstPercent, gstCents, insurancePercent: 12, insuranceCents, netCents,
    })
  }
})

test('KHI pickup or dropoff adds 10% to the rider subtotal and deducts 5% from the driver after insurance', () => {
  const expected = [
    // Rider airport charge, total, quote, driver airport deduction, net.
    [7825, 105638, 'Rs 961–1,194', 2488, 47263],
    [9938, 134160, 'Rs 1,220–1,517', 2460, 46732],
    [12285, 165851, 'Rs 1,509–1,875', 2649, 50325],
    [8608, 116202, 'Rs 1,057–1,314', 2424, 46053],
  ]
  for (const [vehicle, [riderFee, totalCents, price, driverFee, netCents]] of expected.entries()) {
    const city = calculateFare({ pickup, dropoff: cityDropoff, vehicle })
    const expectedFare = { ...city, airportPercent: 10, airportCents: riderFee, totalCents, price }
    assert.deepEqual(calculateFare({ pickup, dropoff: airport, vehicle }), expectedFare)
    assert.deepEqual(calculateFare({ pickup: airport, dropoff: pickup, vehicle }), expectedFare)
    const earnings = earningsFor(vehicle, city.subtotalCents)
    assert.deepEqual(earningsFor(vehicle, city.subtotalCents, false), earnings)
    assert.deepEqual(earningsFor(vehicle, city.subtotalCents, true), {
      ...earnings, airportPercent: 5, airportCents: driverFee, netCents,
    })
    assert.equal(earnings.netCents, netCents + driverFee)
  }
})

test('an airport-to-airport trip incurs only one charge per side', () => {
  const fare = calculateFare({ pickup: airport, dropoff: hyderabadAirport, vehicle: 0 })
  assert.equal(fare.subtotalCents, 599700)
  assert.equal(fare.airportCents, 59970)
  assert.equal(fare.totalCents, 809595)
  const earnings = earningsFor(0, fare.subtotalCents, true)
  assert.equal(earnings.airportCents, 19064)
  assert.equal(earnings.netCents, 362225)
})

test('Bike and Rickshaw reject both pickup and dropoff at an airport', () => {
  for (const vehicle of [4, 5]) {
    for (const [from, to] of [[pickup, airport], [airport, pickup], [airport, hyderabadAirport]]) {
      assert.throws(() => calculateFare({ pickup: from, dropoff: to, vehicle }), RangeError)
    }
    assert.throws(() => earningsFor(vehicle, 1000, true), RangeError)
    assert.doesNotThrow(() => calculateFare({ pickup, dropoff: cityDropoff, vehicle }))
  }
})

test('airport names and tagged terminals count outside the Bay Area but similarly named streets and hotels do not', () => {
  const pickup = { name: 'Times Square', lat: 40.758, lon: -73.9855 }
  const point = { lat: 40.6413, lon: -73.7781 }
  for (const details of [{ name: 'John F. Kennedy International Airport' }, { name: 'Terminal 4', kind: 'airport' }]) {
    const dropoff = { ...point, ...details }
    assert.equal(calculateFare({ pickup, dropoff, vehicle: 0 }).airportPercent, 10)
    assert.throws(() => calculateFare({ pickup, dropoff, vehicle: 4 }), RangeError)
  }
  for (const name of ['Airport Boulevard', 'Airport Hotel']) {
    const fare = calculateFare({ pickup, dropoff: { name, lat: 40.667, lon: -73.805 }, vehicle: 5 })
    assert.equal(fare.airportCents, undefined)
  }
})

test('airport fees round half paisa up independently', () => {
  const fare = calculateFare({ pickup: { ...pickup, lat: 24.86 }, dropoff: airport, vehicle: 1 })
  assert.equal(fare.subtotalCents, 102045)
  assert.equal(fare.airportCents, 10205)
  assert.equal(earningsFor(0, 801).netCents, 510)
  const earnings = earningsFor(0, 801, true)
  assert.equal(earnings.airportCents, 26)
  assert.equal(earnings.netCents, 484)
})

test('custom airport rates use separate bases, round half paisa up and leave city trips unchanged', () => {
  const category = {
    ...defaultCatalog.categories[0], baseCents:5000, minimumCents:0, perKmCents:0, perMinuteCents:0,
    driverCommissionPercent:20, driverGstPercent:37.5, driverInsurancePercent:50,
  }
  const city = {pickup,dropoff:cityDropoff,vehicle:0}
  const trip = {...city,stops:[airport],dropoff:hyderabadAirport}
  const original = calculateFare(city,category)
  const net = earningsFor(0,5000,false,category)
  assert.equal(net.netCents,1250)
  for(const [riderAirportPercent,driverAirportPercent,riderFee,driverFee] of [
    [1.15,1.16,58,15], [0,100,0,1250], [100,0,5000,0], [0,0,0,0],
  ]) {
    const rates = {...category,riderAirportPercent,driverAirportPercent}
    assert.deepEqual(calculateFare(city,rates),original)
    assert.deepEqual(earningsFor(0,5000,false,rates),net)
    const fare = calculateFare(trip,rates)
    assert.equal(fare.airportPercent,riderAirportPercent)
    assert.equal(fare.airportCents,riderFee)
    assert.equal(fare.totalCents,original.totalCents+riderFee)
    assert.deepEqual(earningsFor(0,5000,true,rates),{
      ...net,airportPercent:driverAirportPercent,airportCents:driverFee,netCents:1250-driverFee,
    })
  }
})

test('minimum fare adjustment tops up a short trip before rider GST and insurance', () => {
  const dropoff = { ...pickup, lat: 24.8746 }
  const minimums = [18000, 22860, 28260, 19800, 9900, 13500]
  const totals = [22500, 28575, 35325, 24750, 12375, 16875]
  for (const [vehicle, minimum] of minimums.entries()) {
    const f = calculateFare({ pickup, dropoff, vehicle })
    assert.equal(f.km, 0.1)
    assert.equal(f.minutes, 2)
    assert.equal(f.subtotalCents, minimum)
    assert.equal(f.totalCents, totals[vehicle])
    assert.ok(f.minimumCents > 0)
    assert.equal(f.minimumCents, minimum - f.baseCents - f.distanceCents - f.timeCents)
  }
})

test('each half-paisa tax and commission rounds up before the next operation', () => {
  const fare = calculateFare({ pickup: {...pickup,lat:24.86}, dropoff: cityDropoff, vehicle: 0 })
  assert.equal(fare.subtotalCents, 80350)
  assert.equal(fare.gstCents, 10446)
  assert.equal(fare.insuranceCents, 9642)
  assert.equal(fare.totalCents, 100438)
  assert.deepEqual(earningsFor(0, fare.subtotalCents), {
    percent: 15, feeCents: 12053, gstPercent: 15, gstCents: 10245,
    insurancePercent: 12, insuranceCents: 6966, netCents: 51086,
  })
  // 25% of the 762-cent remainder is 190.5 cents.
  assert.deepEqual(earningsFor(1, 1016), {
    percent: 25, feeCents: 254, gstPercent: 25, gstCents: 191,
    insurancePercent: 12, insuranceCents: 69, netCents: 502,
  })
})

test('all components reconcile and quotes include both GST and insurance', () => {
  for (const [vehicle, rate] of vehicleRates.entries()) {
    for (let i = 1; i <= 3000; i++) {
      const dropoff = { ...pickup, lat: pickup.lat + i / 1000 }
      const plan = { pickup, dropoff, vehicle }
      const { km, minutes, baseCents, distanceCents, timeCents, minimumCents,
        subtotalCents, gstCents, insuranceCents, totalCents, price } = calculateFare(plan)
      const raw = Math.max(180, 100 + km * 35 + minutes * 4) * rate
      assert.ok(Math.abs(raw * 100 - subtotalCents) <= 0.5000001)
      assert.equal(baseCents + distanceCents + timeCents + minimumCents, subtotalCents)
      assert.equal(gstCents, Math.floor((subtotalCents * 13 + 50) / 100))
      assert.equal(insuranceCents, Math.floor((subtotalCents * 12 + 50) / 100))
      assert.equal(totalCents, subtotalCents + gstCents + insuranceCents)
      assert.equal(price, 'Rs ' + Math.floor(totalCents * 91 / 10000).toLocaleString('en-PK') + '–' + Math.ceil(totalCents * 113 / 10000).toLocaleString('en-PK'))
      const pay = earningsFor(vehicle, subtotalCents)
      assert.equal(pay.feeCents + pay.gstCents + pay.insuranceCents + pay.netCents, subtotalCents)
      assert.equal(pay.gstCents, Math.floor(((subtotalCents - pay.feeCents) * pay.gstPercent + 50) / 100))
      assert.equal(pay.insuranceCents, Math.floor(((subtotalCents - pay.feeCents - pay.gstCents) * 12 + 50) / 100))
      assert.ok([baseCents, distanceCents, timeCents, subtotalCents, gstCents, insuranceCents, totalCents,
        pay.feeCents, pay.gstCents, pay.insuranceCents, pay.netCents].every(n => Number.isSafeInteger(n) && n > 0))
      assert.ok(Number.isSafeInteger(minimumCents) && minimumCents >= 0)
      if (vehicle < 4) {
        const legacy = calculateLegacyFare(plan)
        const raw = Math.max(8, 4.5 + legacy.miles * 1.73 + minutes * 0.38) * rate
        assert.equal(legacy.price, '$' + Math.floor(raw * 0.91) + '–$' + Math.ceil(raw * 1.13))
        assert.ok(Math.abs(legacy.totalCents - raw*100) <= 0.5000001)
      }
    }
  }
})

test('the form can detect identical points and invalid fares fail explicitly', () => {
  assert.deepEqual(estimateTrip([pickup, pickup]), { km: 0, minutes: 0 })
  assert.equal(calculateFare({ pickup, dropoff: pickup, vehicle: 0 }).km, 0)
  for (const vehicle of [-1, 6, 0.5, '0', undefined]) {
    assert.throws(() => calculateFare({ pickup, dropoff: airport, vehicle }), RangeError)
    assert.throws(() => earningsFor(vehicle, 1000), RangeError)
  }
  for (const amount of [-1, 1.2, NaN, Infinity, '1500', Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => earningsFor(0, amount), RangeError)
  }
  assert.throws(() => calculateFare({ pickup, dropoff: { lat: NaN, lon: 0 }, vehicle: 1 }), RangeError)
})
