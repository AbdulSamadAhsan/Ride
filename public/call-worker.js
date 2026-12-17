// Call and driver notifications only. Leave page loads and caching to the browser.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

function validNotice(value) {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
}

function readAlert(value, opening = false) {
  const {type, role, kind, rideId, notice, expiresAt, muted} = value ?? {}
  if (typeof rideId !== 'string' || !/^[a-f0-9]{24}$/.test(rideId) || !validNotice(notice)) return
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) return
  // A late tap can still open the current inbox. Never ring a stale
  // request or use an expired notice to open an incoming call.
  if (expiresAt <= Date.now() && !(opening && type === 'roam-ride')) return
  if (type === 'roam-call' && (role === 'driver' || role === 'rider')) {
    return {type, role, rideId, notice, expiresAt}
  }
  if (type === 'roam-ride' && ['request','offer','assigned'].includes(kind) && typeof muted === 'boolean') {
    return {type, kind, rideId, notice, expiresAt, muted}
  }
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

const rideTitles = {request:'New Roam ride request', offer:'New Roam ride offer', assigned:'Roam ride assigned'}
const rideTag = notice => 'roam-ride-' + notice
const recentRides = new Map()

// Check once before waking the app. A ride may have been declined, withdrawn
// or picked up by another driver while the push was waiting for connectivity.
async function showRide(ride) {
  const {kind, rideId, notice, expiresAt} = ride
  const tag = rideTag(notice)
  for (const [key, until] of recentRides) if (until <= Date.now()) recentRides.delete(key)
  if (recentRides.has(notice)) return
  recentRides.set(notice, expiresAt)
  try {
    const alerts = await self.registration.getNotifications({tag})
    if (alerts.some(alert => alert.tag === tag) || expiresAt <= Date.now()) return
    const response = await fetch('/api/dispatch', {
      method:'POST', credentials:'omit', cache:'no-store', redirect:'error',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'rideAlertState', id:rideId, kind, notice}),
      signal:AbortSignal.timeout(Math.max(1, Math.min(6000, expiresAt - Date.now()))),
    })
    if (!response.ok) return
    const state = await response.json()
    if (state?.available !== true || expiresAt <= Date.now()) return
    if (state.muted !== undefined && typeof state.muted !== 'boolean') return
    ride.muted = ride.muted || state.muted === true
  } catch {
    recentRides.delete(notice)
    return
  }

  // A visible dashboard can ring in-page. Background and closed windows
  // rely on the device's notification settings for sound and vibration.
  const foreground = await askTabs(ride)
  if (expiresAt <= Date.now()) return
  await self.registration.showNotification(rideTitles[kind], {
    body:'Open your driver dashboard to review the ride.',
    icon:'/roam-192.png', badge:'/roam-badge.png', tag, data:ride,
    ...(ride.muted || foreground ? {silent:true} : {vibrate:[300, 150, 300]}),
  })
}

self.addEventListener('push', event => {
  let alert
  try { alert = readAlert(event.data.json()) } catch { return }
  if (alert?.type === 'roam-call') event.waitUntil(Promise.allSettled([showCall(alert), wakeTabs(alert)]))
  if (alert?.type === 'roam-ride') event.waitUntil(showRide(alert))
})

// Ask each tab to verify its own signed-in role and current ride. A hidden
// or suspended tab may not reply, so keep the click's user activation brief.
function matchingTab(client, message) {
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
    try { client.postMessage(message, [port2]) }
    catch { finish(false) }
  })
}

async function askTabs(message) {
  try {
    return await Promise.any((await windows()).map(tab => matchingTab(tab, message)))
  } catch { /* No matching live tab. */ }
}

async function openAlert(alert) {
  const client = await askTabs({...alert, type:alert.type + '-open'})
  if (client) {
    try { await client.focus(); return } catch { /* The matching tab closed. */ }
  }
  if (alert.type === 'roam-ride' || alert.expiresAt > Date.now()) {
    const route = alert.type === 'roam-ride' ? '/#driver'
      : '/#incoming=' + alert.role + '.' + alert.rideId + '.' + alert.notice
    await self.clients.openWindow(route)
  }
}

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const alert = readAlert(event.notification.data, true)
  if (!alert) return
  const tag = alert.type === 'roam-ride' ? rideTag(alert.notice) : tagFor(alert.notice)
  if (event.notification.tag === tag) event.waitUntil(openAlert(alert))
})
