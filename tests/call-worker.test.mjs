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
      const ringing = await check()
      return {ok:true, json:async () => ({ringing})}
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
    click:data => dispatch('notificationclick', {
      notification:{data, tag:'roam-call-' + data.notice, close() {}},
    }),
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
