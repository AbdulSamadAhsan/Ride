import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import * as webpush from 'web-push'
import { pushService, sanitizeSubscription } from '../shared/call-push.mjs'

const vapid = webpush.generateVAPIDKeys()
const env = { ROAM_VAPID_PRIVATE_KEY: vapid.privateKey }
const subscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/client:opaque_token-1',
  keys: { auth: randomBytes(16).toString('base64url'), p256dh: webpush.generateVAPIDKeys().publicKey },
}
const call = () => ({
  type: 'roam-call', role: 'driver', rideId: 'a'.repeat(24), notice: 'b'.repeat(32),
  expiresAt: Date.now() + 15_000,
})

test('push configuration derives the public key and fails closed for invalid private keys', () => {
  for (const key of [undefined, '', vapid.publicKey, vapid.privateKey + '=', Buffer.alloc(32).toString('base64url'),
    Buffer.alloc(32, 255).toString('base64url')]) {
    assert.equal(pushService({ ROAM_VAPID_PRIVATE_KEY: key }), undefined)
  }
  assert.equal(pushService(env).publicKey, vapid.publicKey)
  assert.deepEqual(JSON.parse(JSON.stringify(pushService(env))), { publicKey: vapid.publicKey })
})

test('only supported push provider routes, HTTPS and the default port are allowed', () => {
  for (const endpoint of [
    subscription.endpoint, 'https://fcm.googleapis.com/wp/opaque_token',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAA_opaque==',
    'https://web.push.apple.com/a_9-opaque',
    'https://wns2-by3p.notify.windows.com/w/?token=AA%2Ftest%3D',
  ]) {
    const value = { endpoint, keys: subscription.keys }
    assert.deepEqual(sanitizeSubscription({ ...value, expirationTime: null }), value)
    assert.deepEqual(sanitizeSubscription({ ...value, endpoint: endpoint.replace('.com/', '.com:443/') }), value)
  }
  for (const endpoint of [
    null, 1, 'http://fcm.googleapis.com/fcm/send/token', 'https://127.0.0.1/fcm/send/token',
    'https://web.push.apple.com@localhost/token', 'https://user@web.push.apple.com/token',
    'https://web.push.apple.com.attacker.example/token', 'https://web.push.apple.com:8080/token',
    'https://web.push.apple.com/../token', 'https://web.push.apple.com/%2e%2e',
    'https://updates.push.services.mozilla.com/redirect?url=https://localhost',
    'https://arbitrary.notify.windows.com/w/?token=AA', 'https://fcm.googleapis.com/',
    subscription.endpoint + '#fragment', subscription.endpoint + '\r\n', subscription.endpoint + '?other=1',
    subscription.endpoint + 'x'.repeat(4096),
  ]) assert.equal(sanitizeSubscription({ ...subscription, endpoint }), undefined)
})

test('only canonical keys with a valid uncompressed P-256 point and a 16-byte auth secret survive', () => {
  const keys = subscription.keys
  assert.deepEqual(sanitizeSubscription({ ...subscription, keys: { ...keys, extra: 'drop' } }), subscription)
  for (const bad of [
    null, {}, { ...keys, auth: keys.auth + '=' }, { ...keys, auth: randomBytes(15).toString('base64url') },
    { ...keys, p256dh: Buffer.alloc(65, 4).toString('base64url') },
    { ...keys, p256dh: Buffer.alloc(33, 3).toString('base64url') }, { ...keys, p256dh: [keys.p256dh] },
  ]) assert.equal(sanitizeSubscription({ ...subscription, keys: bad }), undefined)
})

test('both roles get only the generic encrypted call notice with high urgency and short TTL', async () => {
  const messages = []
  const service = pushService(env, async (...args) => {
    messages.push(args)
    return { statusCode: 201 }
  })
  for (const role of ['driver', 'rider']) {
    const notice = { ...call(), role }
    if (role === 'driver') notice.expiresAt += 60_000
    assert.equal(await service.send(subscription, { ...notice, caller: 'private', offer: 'private' }), 'sent')
    const [target, body, options] = messages.pop()
    assert.deepEqual(target, subscription)
    assert.deepEqual(JSON.parse(body), notice)
    assert.equal(options.urgency, 'high')
    assert.ok(options.timeout > 0 && options.timeout <= 5000)
    assert.ok(role === 'driver' ? options.TTL === 45 : options.TTL > 0 && options.TTL <= 15)
    assert.equal(options.vapidDetails.subject, 'https://roam-city-rides.vercel.app')
    // Build a signed, encrypted request locally without opening any sockets.
    const request = webpush.generateRequestDetails(target, body, options)
    assert.equal(request.headers['Content-Encoding'], 'aes128gcm')
    assert.ok(!request.body.includes(notice.rideId))
  }
})

test('invalid or expired calls do not start delivery', async () => {
  let attempts = 0
  const service = pushService(env, async () => { attempts++ })
  assert.equal(await service.send({}, call()), 'invalid')
  for (const bad of [
    { type: 'other' }, { role: 'other' }, { rideId: 'A'.repeat(24) }, { notice: 'bad' },
    { rideId: [call().rideId] }, { expiresAt: 'never' },
  ]) assert.equal(await service.send(subscription, { ...call(), ...bad }), 'invalid')
  assert.equal(await service.send(subscription, { ...call(), expiresAt: Date.now() }), 'expired')
  assert.equal(attempts, 0)
})

test('only 404 and 410 retire a subscription and provider failures never leak response data', async () => {
  for (const statusCode of [301, 400, 401, 403, 404, 410, 429, 500, undefined]) {
    const expected = [404, 410].includes(statusCode) ? 'gone' : 'failed'
    const response = { statusCode, body: 'private', endpoint: subscription.endpoint }
    const service = pushService(env, async () => { throw response })
    assert.equal(await service.send(subscription, call()), expected)
    assert.equal(await pushService(env, async () => response).send(subscription, call()), expected)
  }
})

test('driver request alerts are encrypted, urgent, short-lived and contain no booking details',async()=>{
  const sent=[]
  const service=pushService(env,async(...args)=>{sent.push(args);return {statusCode:201}})
  const base={type:'roam-ride',kind:'request',muted:false,rideId:'a'.repeat(24),
    notice:'c'.repeat(32),expiresAt:Date.now()+90_000}
  for(const kind of ['request','offer','assigned']) {
    const payload={...base,kind,muted:kind==='offer'}
    assert.equal(await service.send(subscription,{...payload,role:'driver',plan:{},phone:'private'}),'sent')
    const [target,body,options]=sent.pop()
    assert.deepEqual(JSON.parse(body),payload)
    assert.equal(options.urgency,'high')
    assert.equal(options.TTL,45)
    const request=webpush.generateRequestDetails(target,body,options)
    assert.equal(request.headers['Content-Encoding'],'aes128gcm')
    assert.ok(!request.body.includes(payload.notice))
  }
  for(const bad of [{kind:'call'},{kind:['offer']},{muted:1},{muted:undefined},{notice:''}])
    assert.equal(await service.send(subscription,{...base,...bad}),'invalid')
  assert.equal(await service.send(subscription,{...base,expiresAt:Date.now()}),'expired')
  assert.deepEqual(sent,[])
})
