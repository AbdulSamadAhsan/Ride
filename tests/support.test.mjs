import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeSupport } from '../api/support.mjs'

const apiKey = 'fake-key-for-tests'
const rider = { role: 'rider', question: 'How can I find my available wallet balance?' }
const driver = { role: 'driver', question: 'Where do I check my total earnings?' }
const answer = 'Open My rides, then choose History to see your wallet.'
const gemini = (text = answer, finishReason = 'STOP') =>
  Response.json({ candidates: [{ finishReason, content: { parts: [{ text }] } }] })

function fixture({ env = { GEMINI_API_KEY: apiKey }, respond = () => gemini() } = {}) {
  let time = Date.UTC(2026, 0, 1)
  const calls = []
  const post = makeSupport({
    env,
    now: () => time,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), ...options })
      return respond()
    },
  })

  async function send(input, headers = {}) {
    const response = await post(new Request('https://roam.invalid/api/support', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-vercel-forwarded-for': '192.0.2.1', ...headers },
      body: typeof input === 'string' ? input : JSON.stringify(input),
    }))
    assert.match(response.headers.get('cache-control'), /\bno-store\b/)
    const text = await response.text()
    assert.ok(!text.includes(apiKey))
    return { status: response.status, data: JSON.parse(text) }
  }

  return { calls, send, advance: ms => { time += ms } }
}

test('rating help explains automatic saving and where to see personal averages', async () => {
  const { send } = fixture({ env: {} })
  for (const role of ['rider','driver']) {
    const {data} = await send({role, question:'How do ratings work?'})
    assert.match(data.answer,/saves your rating automatically/)
    assert.match(data.answer,role==='rider' ? /Rider account/ : /driver dashboard/)
    assert.doesNotMatch(data.answer,/Save rating/)
  }
})

test('support sends a single role-specific question to Gemini and keeps the key in the header', async () => {
  const { calls, send } = fixture()
  for (const input of [rider, driver]) {
    assert.deepEqual(await send(input), { status: 200, data: { mode: 'ai', answer } })
    const call = calls.at(-1)
    assert.equal(call.method, 'POST')
    assert.equal(new URL(call.url).origin, 'https://generativelanguage.googleapis.com')
    assert.match(call.url, /\/models\/gemini-[\w.-]+:generateContent/)
    assert.equal(new Headers(call.headers).get('x-goog-api-key'), apiKey)
    assert.ok(!call.url.includes(apiKey) && !call.body.includes(apiKey))
    assert.ok(call.signal instanceof AbortSignal)
    const prompt = JSON.parse(call.body)
    assert.deepEqual(prompt.contents, [{ role: 'user', parts: [{ text: input.question }] }])
    const instructions = prompt.systemInstruction.parts[0].text
    assert.match(instructions, /Roam/)
    assert.match(instructions, /Pakistan.*PKR.*Pakistan Standard Time/)
    assert.ok(instructions.includes('visitor is a ' + input.role))
    assert.ok(!instructions.includes(input.question))
  }
  assert.equal(calls.length, 2)
  assert.ok(!calls[1].body.includes(rider.question))
})

test('support rejects malformed requests and extra fields before contacting Gemini', async () => {
  const { calls, send } = fixture()
  const maximum = 'Can I '.repeat(83) + 'go'
  for (const input of [
    '{', null, [], {}, { role: 'rider' }, { question: rider.question },
    { ...rider, role: 'admin' }, { ...rider, question: 2 }, { ...rider, question: ['hi'] },
    { ...rider, question: '   ' }, { ...driver, question: maximum + '?' },
    { ...rider, token: 'test-token' }, { ...driver, history: [] },
  ]) {
    assert.equal((await send(input)).status, 400, JSON.stringify(input))
  }
  assert.equal(calls.length, 0)
  for (const question of ['?', maximum]) {
    assert.equal((await send({ ...rider, question })).data.mode, 'ai')
  }
  assert.equal(calls.length, 2)
})

test('support rejects cross-site requests, non-JSON content and oversized bodies', async () => {
  const { calls, send } = fixture()
  assert.equal((await send(rider, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await send(rider, { 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await send(rider, { 'content-length': '4097' })).status, 413)
  assert.equal((await send(' '.repeat(4097))).status, 413)
  assert.equal(calls.length, 0)
})

test('sensitive questions are kept out of Gemini', async () => {
  const { calls, send } = fixture()
  for (const question of [
    'Carpool code ABCDEFGHJKLM', 'Pay for a share aBBc-dEf2xjkM_no', 'code is zwxjhmvqrsff',
    '123456', 'My code is 123 456', 'Finish with 012-345',
    'My pickup PIN is 1234', 'Email me at rider@example.invalid',
    'Call ۰۳۰۰ ۱۲۳۴۵۶۷', 'OTP ۱۱۲۲', 'نجی کوڈ ۱۲۳۴۵۶', 'رقم ٠٣٠٠١٢٣٤٥٦٧',
    'My history key is ' + 'abcde012'.repeat(8), 'Can you check 1234567890123456?', apiKey,
  ]) {
    const { status, data } = await send({ ...rider, question })
    assert.equal(status, 400)
    assert.ok(!JSON.stringify(data).includes(question))
  }
  assert.equal(calls.length, 0)
  assert.equal((await send({ ...rider, question: 'Where do I find my pickup PIN?' })).data.mode, 'ai')
})

test('emergencies are directed to local services without waiting for Gemini', async () => {
  const { calls, send } = fixture()
  const { status, data } = await send({ ...driver, question: 'What do I do after a crash?' })
  assert.equal(status, 200)
  assert.equal(data.mode, 'guide')
  assert.match(data.answer, /local emergency services/i)
  const sos = await send({ ...rider, question:'Where is SOS?' })
  assert.match(sos.data.answer, /Emergency SOS on the active ride screen/)
  for (const question of ['Rescue 1122', 'Call Police on 15', '1122', 'Ambulance needed. Call 03001234567']) {
    const response = await send({ ...rider, question })
    assert.equal(response.data.mode,'guide')
    assert.match(response.data.answer,/Police 15.*Rescue 1122 where available/)
    assert.doesNotMatch(response.data.answer,/03001234567/)
  }
  const local = await send({ ...driver, question:'ریسکیو ۱۱۲۲' })
  assert.match(local.data.answer,/پولیس.*15.*1122/)
  assert.equal(calls.length, 0)
})

test('the guide explains tipping before request and driver credit on payment',async()=>{
  const {send,calls}=fixture({env:{}})
  for (const [role,question] of [['rider','How can I tip my driver from the wallet?'],['driver','Do tips show up in earnings?']]) {
    const {data}=await send({role,question})
    assert.equal(data.mode,'guide')
    assert.match(data.answer,/Confirm your ride.*Add a tip.*before requesting.*driver sees.*earnings.*cannot be added/)
  }
  assert.equal(calls.length,0)
})

test('the local guide distinguishes driver ride alerts from calls and rider requests', async () => {
  const {send} = fixture({env:{}})
  for (const question of ['How do I enable driver push notifications?', 'New ride requests when Roam is closed?', 'Why are background ride alerts silent?']) {
    const {data} = await send({...driver,question})
    assert.match(data.answer, /Requests → Background ride alerts → Enable.*Add to Home Screen.*Mute ride sounds/)
  }
  assert.match((await send({...driver,question:'Why is my ride call ringing?'})).data.answer,/Enable ringtone/)
  assert.match((await send({...rider,question:'How do I request a ride?'})).data.answer,/See prices/)
})

test('without a key the guide answers rider and driver questions locally', async () => {
  const { send, calls } = fixture({ env: {} })
  for (const [input, topic] of [[rider, /My rides.*wallet balance/i], [driver, /Ride history.*earnings/i]]) {
    const { status, data } = await send(input)
    assert.equal(status, 200)
    assert.equal(data.mode, 'guide')
    assert.match(data.answer, topic)
  }
  assert.match((await send({ ...driver, question:'How do I register as a driver?' })).data.answer, /email.*password.*CNIC/i)
  assert.match((await send({ ...driver, question:'How can I report a passenger?' })).data.answer, /Report passenger.*My passenger reports/)
  assert.match((await send({ ...rider, question:'How do I register as a customer?' })).data.answer,
    /Rider, then Register.*email.*password of 6 to 128 characters.*Create account/i)
  const question = 'How does payment work?'
  assert.match((await send({ role: 'rider', question })).data.answer, /Pay by wallet/i)
  assert.match((await send({ role: 'driver', question })).data.answer, /Collect fare/i)
  assert.match((await send({ ...rider, question:'How do I share my trip?' })).data.answer, /Create trip link/)
  assert.match((await send({ ...rider, question:'Where is my OTP?' })).data.answer, /Show OTP/)
  assert.match((await send({ ...driver, question:'How do I finish a ride?' })).data.answer, /Verify & complete ride/)
  assert.match((await send({ ...driver, question:'How can I pay the company?' })).data.answer, /fleet verifies|company confirmation/i)
  assert.match((await send({ ...driver, question:'Why is my driver wallet negative?' })).data.answer,
    /approved challenge rewards.*pending until admin approval.*external payment.*separate under Company/)
  assert.match((await send({ ...driver, question:'How do I check my wallet?' })).data.answer, /approved challenge rewards/)
  assert.match((await send({ ...driver, question:'Can I withdraw my wallet balance via JazzCash?' })).data.answer,
    /Driver wallet.*Easypaisa.*JazzCash.*Bank transfer.*Only admin approval.*Due to Roam.*Withdrawal history/)
  assert.match((await send({ ...driver, question:'How can I pay commission?' })).data.answer,
    /Due to Roam.*covers commission first.*Pay commission/)
  assert.match((await send({ ...rider, question:'How can I dispute a fare?' })).data.answer, /10% penalty/)
  assert.match((await send({ ...rider, question:'I lost my phone' })).data.answer, /Report lost item/)
  assert.match((await send({ ...rider, question:'Book for someone else' })).data.answer, /Passenger pays.*Use my wallet.*remaining balance in cash/)
  for (const [role,question,expected] of [
    ['rider','Can passengers split a fare?',/Pay a fare share/],
    ['rider','Can I bid for a fare or negotiate?',/80–120%/],
    ['rider','How do I join a carpool?',/20% off/],
    ['rider','Hourly rates?',/booked minutes.*finish early.*end OTP.*wallet credit released/],
    ['rider','How does parcel delivery work?',/Share end OTP/],
    ['driver','Accept next ride?',/Find next ride/],
  ])assert.match((await send({role,question})).data.answer,expected)
  assert.match((await send({ ...rider, question:'Can I top up with JazzCash?' })).data.answer, /Top up wallet.*admin verification.*cash top-up/i)
  assert.match((await send({ ...driver, question:'Waiting charges after arrival' })).data.answer, /started minute.*driver keeps/i)
  assert.match((await send({ ...driver, question:'My account is suspended' })).data.answer, /ends automatically.*admin can restore/i)
  assert.match((await send({ ...rider, question:'Why was my driver replaced?' })).data.answer, /30-second offer.*new start PIN/i)
  assert.match((await send({ ...driver, question:'Who sees my live location?' })).data.answer, /booking rider and fleet owner.*one minute/i)
  assert.match((await send({ ...rider, question:'Save Home and Work' })).data.answer, /Add Work/)
  assert.match((await send({ ...rider, question:'How do I swap stops?' })).data.answer, /Swap stops.*1 ↔ 3.*updated fare/)
  assert.match((await send({ ...rider, question:'Swap destination' })).data.answer, /last stop.*pickup.*Reverse route/i)
  assert.match((await send({ ...driver, question:'How to return change for a guest ride?' })).data.answer, /Return change to passenger.*Easypaisa.*JazzCash.*Bank transfer.*own app/)
  assert.match((await send({ ...driver, question:'How can I hear the ringtone?' })).data.answer, /Enable ringtone/i)
  assert.match((await send({ ...rider, question:'Can I mute the ringback?' })).data.answer, /Silence ringback/i)
  assert.equal(calls.length, 0)
})

test('only the public answer is returned when Gemini supplies internal and public parts', async () => {
  const parts = [{ thought: true, text: 'Private provider reasoning' }, { text: answer }]
  const { send } = fixture({
    respond: () => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts } }] }),
  })
  assert.deepEqual(await send(rider), { status: 200, data: { mode: 'ai', answer } })
})

test('provider errors, timeouts, blocked and empty replies use the same guide without leaking details', async t => {
  const warnings = t.mock.method(console, 'warn', () => {})
  const guide = await fixture({ env: {} }).send(rider)
  for (const respond of [
    () => Response.json({ error: { message: 'Provider details ' + apiKey } }, { status: 503 }),
    () => { throw new DOMException('Provider timeout ' + apiKey, 'TimeoutError') },
    () => new Response('invalid json'),
    () => Response.json({ candidates: [] }),
    () => gemini('   '),
    () => gemini('Blocked response', 'SAFETY'),
    () => gemini('Send me your PIN'),
    () => gemini('Call ۰۳۰۰ ۱۲۳۴۵۶۷'),
    () => gemini('Visit https://example.invalid/'),
    () => gemini('Secret: ' + apiKey),
    () => gemini('a '.repeat(1100)),
  ]) {
    const { calls, send } = fixture({ respond })
    assert.deepEqual(await send(rider), guide)
    assert.equal(calls.length, 1)
  }
  for (const call of warnings.mock.calls) {
    const logged = JSON.stringify(call.arguments)
    assert.ok(!logged.includes(apiKey) && !logged.includes(rider.question))
  }
})

test('one IP shares eight Gemini requests per minute across roles, independently of other IPs', async () => {
  const { calls, send, advance } = fixture()
  for (let i = 0; i < 8; i++) assert.equal((await send(rider)).data.mode, 'ai')
  advance(59_999)
  assert.equal((await send(driver, { 'x-forwarded-for': '192.0.2.2' })).status, 429)
  assert.equal(calls.length, 8)
  assert.equal((await send(driver, { 'x-vercel-forwarded-for': '192.0.2.2' })).data.mode, 'ai')
  advance(1)
  assert.equal((await send(driver)).data.mode, 'ai')
  assert.equal(calls.length, 10)
})

test('the per-instance limit also caps requests from distinct clients', async () => {
  const { calls, send } = fixture()
  const ask = n => send(rider, { 'x-vercel-forwarded-for': '192.0.2.' + n })
  for (let i = 1; i <= 60; i++) assert.equal((await ask(i)).data.mode, 'ai')
  assert.equal((await ask(61)).status, 429)
  assert.equal(calls.length, 60)
})

test('bus questions cover QR boarding, payments and refunds for the correct role',async()=>{
  const {send}=fixture({env:{}})
  const passenger=await send({...rider,question:'How do I book seats on a bus?'})
  const captain=await send({...driver,question:'How do I verify a bus ticket?'})
  assert.match(passenger.data.answer,/up to six seats.*cash.*My rides → Bus tickets/)
  assert.match(passenger.data.answer,/Use wallet.*QR.*refunded.*miss boarding/)
  assert.match(captain.data.answer,/Bus departures.*Scan ticket QR.*Check ticket.*cash/)
  const scan=await send({...driver,question:'How do I scan a QR ticket?'})
  assert.equal(scan.data.answer,captain.data.answer)
})

test('bus tracking guidance covers pickup estimates and driver consent separately',async()=>{
  const {send}=fixture({env:{}})
  const passenger=await send({...rider,question:'Where can I see the ETA of my bus?'})
  const captain=await send({...driver,question:'How do I share GPS on my bus?'})
  assert.match(passenger.data.answer,/My rides → Bus tickets.*GPS pickup estimate.*scheduled pickup/)
  assert.match(captain.data.answer,/Share bus location.*fleet owner.*Stop bus location/)
})

test('the guide directs drivers to the new dashboard controls and explains rider no-show charges',async()=>{
  const {send}=fixture({env:{}})
  for(const [question,answer] of [
    ['What is my bus salary?',/Bus pay/],['Can I plan shifts?',/My shifts/],
    ['How do I submit parking fees?',/Tolls & parking/],['Weekly challenges?',/paid ride target/],
    ['How do I claim my daily bonus?',/Challenges & expenses.*booked category.*midnight PKT/],
    ['Offline sync for my trip?',/Saved on this device/],['How to report an accident?',/emergency services.*Report accident/],
  ])assert.match((await send({...driver,question})).data.answer,answer)
  assert.match((await send({...rider,question:'Why do I owe a no-show fee?'})).data.answer,/cancellation fee.*wallet/)
})

test('round-trip help distinguishes booking from driving the return',async()=>{
  const {send}=fixture({env:{}})
  const customer=await send({...rider,question:'Can I schedule a return time?'})
  const captain=await send({...driver,question:'How do I finish a round-trip?'})
  assert.match(customer.data.answer,/Round trip.*per-minute rate.*nine hours/)
  assert.match(customer.data.answer,/return early.*reserved minutes.*shorter driving time.*unused wallet credit/)
  assert.match(captain.data.answer,/Start return trip.*end OTP.*final balance/)
})

test('bus drivers and metered riders get the right booking or odometer instructions',async()=>{
  const {send}=fixture({env:{}})
  const ask=async(person,question)=>(await send({...person,question})).data.answer
  assert.match(await ask(driver,'Can I sell walk-in seats?'),/Bookings.*Cancel booking.*Sell walk-in seats/)
  assert.match(await ask(driver,'How do I cancel a bus ticket?'),/returns any wallet payment/)
  assert.match(await ask(driver,'How can I use the odometer?'),/Use odometer instead.*final reading/)
  assert.match(await ask(rider,'How do I check the odometer reading?'),/check both readings.*request a correction/)
})
