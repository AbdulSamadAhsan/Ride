import { createECDH, ECDH } from 'node:crypto'
import { sendNotification } from 'web-push'

// Subscription endpoints come from the client. Only allow the HTTPS delivery
// routes of browser push services. web-push uses https.request without redirects.
function deliveryEndpoint(value) {
  if (typeof value !== 'string' || value.length > 4096) return
  const parts = /^https:\/\/([a-z0-9.-]+)(?::443)?(\/\S+)$/.exec(value)
  if (!parts) return
  const [, host, path] = parts
  if (host === 'fcm.googleapis.com') {
    if (!/^\/(?:fcm\/send|wp)\/[\w:-]+={0,2}$/.test(path)) return
  } else if (host === 'updates.push.services.mozilla.com') {
    if (!/^\/wpush\/v[12]\/[\w-]+={0,2}$/.test(path)) return
  } else if (host === 'web.push.apple.com') {
    if (!/^\/[\w-]+={0,2}$/.test(path)) return
  } else if (/^(?:wns\d?-)?[a-z]{2}\d+p?\.notify\.windows\.com$/.test(host)) {
    if (!/^\/w\/\?token=(?:[\w+/=-]|%[0-9a-fA-F]{2})+$/.test(path)) return
  } else return
  return 'https://' + host + path
}

function decodeKey(value, length) {
  if (typeof value !== 'string' || value.length !== Math.ceil(length * 4 / 3)) return
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.length === length && bytes.toString('base64url') === value) return bytes
}

export function sanitizeSubscription(value) {
  const endpoint = deliveryEndpoint(value?.endpoint)
  const { auth, p256dh } = value?.keys ?? {}
  if (!endpoint || !decodeKey(auth, 16)) return
  const point = decodeKey(p256dh, 65)
  if (point?.[0] !== 4) return
  try {
    ECDH.convertKey(point, 'prime256v1')
    return { endpoint, keys: { auth, p256dh } }
  } catch {
    // A correctly sized byte sequence may still be off the P-256 curve.
    return undefined
  }
}

function deliveryError(status) {
  return status === 404 || status === 410 ? 'gone' : 'failed'
}

export function pushService(env = process.env, send = sendNotification) {
  const privateKey = env?.ROAM_VAPID_PRIVATE_KEY
  const secret = decodeKey(privateKey, 32)
  if (!secret) return
  const pair = createECDH('prime256v1')
  try {
    pair.setPrivateKey(secret)
  } catch {
    return undefined
  }
  const publicKey = pair.getPublicKey().toString('base64url')
  return {
    publicKey,
    async send(subscription, payload) {
      const target = sanitizeSubscription(subscription)
      const { type, role, kind, rideId, notice, expiresAt, muted } = payload ?? {}
      const call = type === 'roam-call' && (role === 'rider' || role === 'driver')
      const ride = type === 'roam-ride' && ['request','offer','assigned'].includes(kind) && typeof muted === 'boolean'
      if (!target || (!call && !ride)
        || typeof rideId !== 'string' || !/^[a-f0-9]{24}$/.test(rideId)
        || typeof notice !== 'string' || !/^[a-f0-9]{32}$/.test(notice)
        || !Number.isSafeInteger(expiresAt)) return 'invalid'
      const remaining = expiresAt - Date.now()
      if (remaining <= 0) return 'expired'
      // Never serialize the full caller, ride, or signaling data.
      const body = JSON.stringify(call ? { type, role, rideId, notice, expiresAt }
        : { type, kind, rideId, notice, expiresAt, muted })
      try {
        const response = await send(target, body, {
          TTL: Math.min(45, Math.ceil(remaining / 1000)),
          urgency: 'high',
          timeout: 3000,
          contentEncoding: 'aes128gcm',
          vapidDetails: { subject: 'https://roam-city-rides.vercel.app', publicKey, privateKey },
        })
        const status = response?.statusCode
        return status >= 200 && status < 300 ? 'sent' : deliveryError(status)
      } catch (error) {
        // web-push errors can contain capability URLs and response bodies.
        return deliveryError(error?.statusCode)
      }
    },
  }
}
