// Calls only. Leave page loads, ride requests and caching to the browser.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

function validNotice(value) {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
}

function readCall(value) {
  if (value?.type !== 'roam-call') return
  const {type, role, rideId, notice, expiresAt} = value
  if (role !== 'driver' && role !== 'rider') return
  if (typeof rideId !== 'string' || !/^[a-f0-9]{24}$/.test(rideId) || !validNotice(notice)) return
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return
  return {type, role, rideId, notice, expiresAt}
}

async function windows() {
  const clients = await self.clients.matchAll({type:'window', includeUncontrolled:true})
  return clients.filter(client => {
    const url = new URL(client.url)
    return url.origin === self.location.origin && url.hash !== '#office' && !url.hash.startsWith('#trip=')
  })
}

async function wakeTabs(call) {
  for (const client of await windows()) {
    try { client.postMessage(call) } catch { /* Tab closed. */ }
  }
}

function tagFor(notice) {
  return 'roam-call-' + notice
}

async function notifications(notice) {
  const tag = tagFor(notice)
  const alerts = await self.registration.getNotifications({tag})
  return alerts.filter(alert => alert.tag === tag)
}

async function dismiss(notice) {
  for (const alert of await notifications(notice)) alert.close()
}

self.addEventListener('message', event => {
  const data = event.data
  if (data?.type === 'roam-call-dismiss' && validNotice(data.notice)) {
    event.waitUntil(dismiss(data.notice))
  }
})

// Best effort while the OS keeps the worker running. The server can confirm
// an early hangup without receiving session credentials or returning ride data.
async function watchCall(call) {
  const until = Math.min(call.expiresAt, Date.now() + 45_000)
  while (Date.now() < until) {
    if (!(await notifications(call.notice)).length) return
    try {
      const response = await fetch('/api/dispatch', {
        method:'POST', credentials:'omit', cache:'no-store', redirect:'error',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'alertState', id:call.rideId, role:call.role, notice:call.notice}),
        signal:AbortSignal.timeout(Math.max(1, Math.min(2500, until - Date.now()))),
      })
      if (response.ok && (await response.json()).ringing === false) break
    } catch { /* Offline. Still close on expiry. */ }
    await new Promise(resolve => setTimeout(resolve, Math.min(4000, until - Date.now())))
  }
  await dismiss(call.notice)
}

async function showCall(call) {
  // The OS controls notification sounds. Web Audio lives in the open app.
  await self.registration.showNotification('Incoming Roam call', {
    body:'Tap to answer or decline in Roam.',
    icon:'/roam-192.png',
    badge:'/roam-badge.png',
    tag:tagFor(call.notice),
    data:call,
    requireInteraction:true,
    vibrate:[400, 180, 400, 1000, 400, 180, 400],
  })
  await watchCall(call)
}

self.addEventListener('push', event => {
  let call
  try { call = readCall(event.data.json()) } catch { return }
  if (call) event.waitUntil(Promise.allSettled([showCall(call), wakeTabs(call)]))
})

// Ask each tab to verify its own signed-in role and current ride. A hidden
// or suspended tab may not reply, so keep the click's user activation brief.
function matchingTab(client, call) {
  return new Promise((resolve, reject) => {
    const {port1, port2} = new MessageChannel()
    function finish(matches) {
      clearTimeout(timer)
      port1.close()
      if (matches) resolve(client)
      else reject()
    }
    const timer = setTimeout(() => finish(false), 350)
    port1.onmessage = event => finish(event.data === true)
    try { client.postMessage({...call, type:'roam-call-open'}, [port2]) }
    catch { finish(false) }
  })
}

async function openCall(call) {
  try {
    const client = await Promise.any((await windows()).map(tab => matchingTab(tab, call)))
    await client.focus()
    return
  } catch { /* No matching live tab. Open the app with a routing hint only. */ }
  if (call.expiresAt > Date.now()) {
    await self.clients.openWindow('/#incoming=' + call.role + '.' + call.rideId + '.' + call.notice)
  }
}

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const call = readCall(event.notification.data)
  if (call && event.notification.tag === tagFor(call.notice)) event.waitUntil(openCall(call))
})
