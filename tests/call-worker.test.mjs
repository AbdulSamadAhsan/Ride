import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const script = readFileSync(new URL('../public/call-worker.js', import.meta.url), 'utf8')
const origin = 'https://roam.example'
const start = 1_800_000_000_000
const call = {
  type:'roam-call', role:'rider', rideId:'a'.repeat(24), notice:'b'.repeat(32), expiresAt:start + 45_000,
}
const ride = {
  type:'roam-ride', kind:'request', rideId:'a'.repeat(24), notice:'b'.repeat(32), expiresAt:start + 30_000, muted:false,
}

function tab(hash, reply) {
  return {
    url:origin + '/' + hash, messages:[], focused:false,
    postMessage(message, ports) {
      this.messages.push(structuredClone(message))
      if (ports && reply !== undefined) ports[0].postMessage(reply)
    },
    async focus() { this.focused = true },
  }
}

function worker(tabs = [], check = () => false) {
  let now = start
  const handlers = {}
  const shown = [], opened = [], requests = []
  const registration = {
    async showNotification(title, options) {
      shown.push({title, ...structuredClone(options), close() { this.closedAt = now }})
    },
    async getNotifications({tag}) {
      return shown.filter(alert => !alert.closedAt && alert.tag === tag)
    },
  }
  const self = {
    addEventListener(name, fn) { handlers[name] = fn },
    location:{origin}, registration,
    clients:{
      matchAll:async () => tabs,
      openWindow:async url => opened.push(url),
    },
  }
  const context = {
    self, URL, MessageChannel, AbortSignal, Date:{now:() => now},
    setTimeout, clearTimeout,
    fetch:async (url, options) => {
      requests.push({url, ...options, body:JSON.parse(options.body)})
      const state = await check()
      return {ok:true, json:async () => typeof state === 'boolean' ? {ringing:state} : state}
    },
  }
  runInNewContext(script, context)
  async function dispatch(name, details) {
    const tasks = []
    handlers[name]({...details, waitUntil:task => tasks.push(task)})
    await Promise.all(tasks)
  }
  return {
    handlers, shown, opened, requests, dispatch,
    async push(data) {
      // Fast-forward the expiry checks. Keep native timers for tab replies.
      context.setTimeout = (fn, delay) => {
        now += delay
        queueMicrotask(fn)
      }
      try { await dispatch('push', {data:{json:() => data}}) }
      finally { context.setTimeout = setTimeout }
    },
    pushRide:data => dispatch('push', {data:{json:() => data}}),
    click:(data, tag=data.type + '-' + data.notice) => dispatch('notificationclick', {
      notification:{data, tag, close() {}},
    }),
    advance:ms => { now += ms },
  }
}

for (const role of ['rider', 'driver']) {
  test('incoming ' + role + ' call notifies, wakes app tabs and closes on hangup', async () => {
    const active = tab(''), shared = tab('#trip=token'), office = tab('#office')
    const app = worker([active, shared, office])
    const data = {...call, role}
    await app.push({...data, caller:'Private', url:'https://example.org', key:'secret'})
    assert.equal(app.handlers.fetch, undefined)
    assert.equal(app.shown.length, 1)
    const alert = app.shown[0]
    assert.equal(alert.title, 'Incoming Roam call')
    assert.doesNotMatch(alert.body, /Private|secret/)
    assert.notEqual(alert.silent, true)
    assert.ok(alert.vibrate.length > 1)
    assert.deepEqual(alert.data, data)
    assert.deepEqual(active.messages, [data])
    assert.deepEqual(shared.messages, [])
    assert.deepEqual(office.messages, [])
    assert.equal(app.requests.length, 1)
    const request = app.requests[0]
    assert.equal(request.url, '/api/dispatch')
    assert.equal(request.method, 'POST')
    assert.equal(request.credentials, 'omit')
    assert.deepEqual(request.body, {action:'alertState', role, id:call.rideId, notice:call.notice})
    assert.equal(alert.closedAt, start)
  })
}

test('no tabs or network needed to show an alert and expire it within 45 seconds', async () => {
  for (const duration of [5300, 45_000, 90_000]) {
    const app = worker([], () => { throw new Error('Offline') })
    await app.push({...call, expiresAt:start + duration})
    assert.equal(app.shown.length, 1)
    assert.equal(app.shown[0].closedAt, start + Math.min(duration, 45_000))
    assert.ok(app.requests.length <= 12)
  }
})

test('dismissal from a page only closes the matching alert and stops polling', async () => {
  let stillOpen
  const app = worker([], async () => {
    await app.dispatch('message', {data:{type:'roam-call-dismiss', notice:'c'.repeat(32)}})
    stillOpen = !app.shown[0].closedAt
    await app.dispatch('message', {data:{type:'roam-call-dismiss', notice:call.notice}})
    return true
  })
  await app.push(call)
  assert.ok(stillOpen)
  assert.equal(app.requests.length, 1)
  assert.equal(app.shown[0].closedAt, start)
})

test('click focuses only a tab that acknowledges the matching role and ride', async () => {
  const wrong = tab('', false), right = tab('#driver', true)
  const app = worker([wrong, right])
  const driverCall = {...call, role:'driver'}
  await app.click(driverCall)
  assert.deepEqual(right.messages, [{...driverCall, type:'roam-call-open'}])
  assert.equal(wrong.focused, false)
  assert.equal(right.focused, true)
  assert.deepEqual(app.opened, [])
})

test('click with no matching or responsive tab opens only a fixed same-origin route', async () => {
  for (const tabs of [[], [tab('', false)], [tab('#driver')]]) {
    const app = worker(tabs)
    await app.click({...call, url:'https://example.org'})
    assert.deepEqual(app.opened, ['/#incoming=rider.' + call.rideId + '.' + call.notice])
  }
})

test('expired and malformed alerts cannot ring, wake clients or navigate', async () => {
  const active = tab('', true)
  const app = worker([active])
  await app.dispatch('push', {data:null})
  for (const change of [
    {type:'other'}, {expiresAt:start}, {expiresAt:Infinity}, {role:'admin'},
    {rideId:'../bad'}, {notice:'../bad'}, {notice:[call.notice]},
  ]) {
    await app.push({...call, ...change})
    await app.click({...call, ...change})
  }
  assert.deepEqual([app.shown, active.messages, app.requests, app.opened], [[], [], [], []])
})

for (const kind of ['request','offer','assigned']) {
  test('closed dashboard gets a private, verified '+kind+' notification with no polling or auto-accept', async () => {
    const app = worker([], () => ({available:true}))
    const payload = {...ride, kind}
    await app.pushRide({...payload, rider:'Private', pickup:'Address', key:'secret', url:'https://example.org'})
    assert.equal(app.shown.length, 1)
    const alert = app.shown[0]
    assert.match(alert.title, /Roam ride/)
    assert.doesNotMatch(alert.title + alert.body, /Private|Address|secret|example.org/)
    assert.equal(alert.tag, 'roam-ride-' + ride.notice)
    assert.deepEqual(alert.data, payload)
    assert.notEqual(alert.silent, true)
    assert.ok(alert.vibrate.length > 1)
    await app.click(alert.data, alert.tag)
    assert.deepEqual(app.opened, ['/#driver'])
    assert.equal(app.requests.length, 1)
    const request = app.requests[0]
    assert.equal(request.url, '/api/dispatch')
    assert.equal(request.method, 'POST')
    assert.equal(request.credentials, 'omit')
    assert.equal(request.cache, 'no-store')
    assert.equal(request.redirect, 'error')
    assert.ok(request.signal instanceof AbortSignal)
    assert.deepEqual(request.body, {action:'rideAlertState', id:ride.rideId, kind, notice:ride.notice})
  })
}

test('a foreground driver handles sound while other app tabs wake and only the matching dashboard is focused', async () => {
  const foreground = tab('#driver', true), rider = tab('', false), hidden = tab('#driver', false)
  const shared = tab('#trip=secret', true), office = tab('#office', true), external = tab('#driver', true)
  external.url = 'https://other.example/#driver'
  const app = worker([rider, hidden, foreground, shared, office, external], () => ({available:true}))
  await app.pushRide(ride)
  assert.equal(app.shown[0].silent, true)
  assert.equal(app.shown[0].vibrate, undefined)
  await app.click(ride)
  for (const client of [foreground, rider, hidden]) {
    assert.deepEqual(client.messages, [ride, {...ride, type:'roam-ride-open'}])
    assert.equal(client.focused, client === foreground)
  }
  for (const client of [shared, office, external]) assert.deepEqual(client.messages, [])
  assert.deepEqual(app.opened, [])
})

test('silent and unresponsive tabs cannot prevent a background bell or redirect a rider on click', async () => {
  const rider = tab('', false), sleeping = tab('#driver')
  const app = worker([rider, sleeping], () => ({available:true}))
  await app.pushRide(ride)
  assert.deepEqual(sleeping.messages, [ride])
  assert.notEqual(app.shown[0].silent, true)
  assert.ok(app.shown[0].vibrate.length)
  await app.click({...ride, url:'https://other.example/#trip=secret'})
  assert.deepEqual(app.opened, ['/#driver'])
  assert.equal(rider.focused || sleeping.focused, false)
})

test('either the push or current driver preference can mute sound and vibration without hiding the ride', async () => {
  for (const muted of [true, false]) {
    const hidden = tab('#driver', false)
    const app = worker([hidden], () => ({available:true, muted:!muted}))
    await app.pushRide({...ride, muted})
    assert.equal(app.shown[0].silent, true)
    assert.equal(app.shown[0].vibrate, undefined)
    assert.deepEqual(hidden.messages, [{...ride, muted:true}])
  }
})

test('duplicate ride notices cannot ring twice or resurface after dismissal', async () => {
  const app = worker([], () => ({available:true}))
  await Promise.all([app.pushRide(ride), app.pushRide(ride)])
  app.shown[0].close()
  await app.pushRide(ride)
  assert.equal(app.shown.length, 1)
  assert.equal(app.requests.length, 1)
  await app.pushRide({...ride, notice:'c'.repeat(32)})
  assert.equal(app.shown.length, 2)
})

test('unavailable, unverified and expired offers never ring or wake app tabs', async () => {
  for (const state of [{available:false}, {available:1}, {available:true, muted:'false'}, null, 'offline', 'expired']) {
    const client = tab('#driver', true)
    const app = worker([client], () => {
      if (state === 'offline') throw Error('network')
      if (state === 'expired') {
        app.advance(30_000)
        return {available:true}
      }
      return state
    })
    await app.pushRide({...ride, kind:'offer'})
    assert.deepEqual([app.shown, client.messages], [[], []])
    assert.equal(app.requests.length, 1)
  }
})

test('a late click opens the live driver inbox, without replaying the expired alert', async () => {
  const app = worker([], () => ({available:true}))
  await app.pushRide(ride)
  app.advance(60_000)
  await app.pushRide(ride)
  await app.click(app.shown[0].data, app.shown[0].tag)
  assert.equal(app.shown.length,1)
  assert.equal(app.requests.length,1)
  assert.deepEqual(app.opened,['/#driver'])
})

test('ride notices require well-formed payloads and a matching tag on click', async () => {
  const client = tab('#driver', true)
  const app = worker([client], () => ({available:true}))
  for (const change of [
    {kind:'accept'}, {kind:['request']}, {muted:0}, {muted:undefined}, {rideId:'A'.repeat(24)},
    {notice:'../bad'}, {expiresAt:0}, {expiresAt:Infinity}, {type:'roam-ride-open'},
  ]) {
    await app.pushRide({...ride, ...change})
    await app.click({...ride, ...change})
  }
  await app.click(ride, 'roam-call-' + ride.notice)
  await app.click(call, 'roam-ride-' + ride.notice)
  assert.deepEqual([app.shown, client.messages, app.requests, app.opened], [[], [], [], []])
})
