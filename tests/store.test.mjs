import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { BlobNotFoundError, BlobPreconditionFailedError } from '@vercel/blob'
import { makeDispatch } from './dispatch-fixture.mjs'
import { calculateFare } from '../shared/fare.mjs'
import { makeStore } from '../shared/store.mjs'
import { defaultCatalog, saveCategory } from '../shared/catalog.mjs'

const root = 'dispatch/pk/active-v1.json'
const now = 1_800_000_000_000
const hash = text => createHash('sha256').update(text).digest('hex')
const driver = hash('driver')
const profile = hash('profile')
const otherDriver = hash('other driver')
const otherProfile = hash('other profile')
const old = i => ({
  id:hash('ride' + i).slice(0, 24), owner:hash('rider' + i),
  driverHash:i < 128 ? driver : otherDriver,
  historyOwner:i < 128 ? profile : otherProfile,
  expiresAt:now - 50 * 86400000 + i, status:'completed',
  fare:{totalCents:2500 + i}, earnings:{feeCents:100, netCents:2400 + i},
})
const seed = count => Array.from({length:count}, (_, i) => old(i))

// Test with content-based ETags, conflicting creates, independent read copies,
// and an HTTP ETag that differs from the storage version.
function fixture(rides) {
  const files = new Map()
  const operations = []
  if (rides) files.set(root, {body:JSON.stringify(rides), expiresAt:new Date(now + 10000)})
  const api = {
    async head(path) {
      operations.push(['head', path])
      const file = files.get(path)
      if (!file) throw new BlobNotFoundError()
      return {etag:hash(file.body), expiresAt:file.expiresAt}
    },
    async get(path, options) {
      operations.push(['get', path])
      assert.deepEqual(options, {access:'private', useCache:false, headers:{'Accept-Encoding':'identity'}})
      const file = files.get(path)
      return file ? {stream:new Response(file.body).body, blob:{etag:'different HTTP ETag'}} : null
    },
    async put(path, body, options) {
      operations.push(['put', path])
      assert.equal(options.access, 'private')
      assert.equal(options.addRandomSuffix, false)
      assert.ok(!('ttlDays' in options))
      const file = files.get(path)
      if (options.ifMatch) {
        if (!file || hash(file.body) !== options.ifMatch) throw new BlobPreconditionFailedError()
      } else {
        assert.equal(options.allowOverwrite, false)
        if (file) throw new Error('Blob already exists')
      }
      files.set(path, {body, expiresAt:file?.expiresAt})
    },
    async setTtl(path, options) {
      assert.equal(path, root)
      assert.deepEqual(options, {ttlDays:null})
      delete files.get(path).expiresAt
    },
  }
  const store = makeStore({...api, now:() => now})
  const read = (query = {}) => store.read(true, query)
  const write = (snapshot, rides = snapshot.rides) => store.write(rides, snapshot.version, snapshot)
  const data = (path = root) => JSON.parse(files.get(path).body)
  return {files, operations, api, store, read, write, data}
}

test('a first write is create-only, later writes use storage ETags and stale versions fail', async () => {
  const {read, write, data, operations} = fixture()
  const first = await read()
  const second = await read()
  assert.equal(await write(first, [old(1)]), true)
  assert.equal(await write(second, [old(2)]), false)
  assert.deepEqual(data().rides, [old(1)])
  operations.length = 0
  const before = await read()
  assert.deepEqual(operations, [['head',root], ['get',root]])
  const concurrent = await read()
  concurrent.rides[0].rating = 4
  assert.equal(await write(concurrent), true)
  assert.equal(await write(before), false)
  assert.equal(data().rides[0].rating, 4)
})

test('category edits survive archival, concurrent updates and later office writes', async () => {
  const {read, write, store, data} = fixture(seed(390))
  const edit = await read()
  const concurrent = await read()
  edit.catalog = saveCategory(defaultCatalog, {...defaultCatalog.categories[0], baseCents:12345})
  assert.equal(await write(edit), true)
  assert.equal(await write(concurrent), false)
  const next = await read()
  next.office = {payments:[], cases:[]}
  assert.equal(await write(next), true)
  assert.ok(data().archives.length)
  assert.deepEqual(data().catalog, edit.catalog)
  assert.deepEqual((await store.read(false, {action:'adminOverview'})).catalog, edit.catalog)
  assert.deepEqual((await store.read(false, {action:'list'})).catalog, edit.catalog)
})

test('migration keeps all legacy records, removes TTL, and archives only old closed batches', async () => {
  const legacy = seed(400)
  legacy[1].status = 'cancelled'
  legacy[2].status = 'expired'
  delete legacy[3].fare
  legacy.push({...old(401), status:'riding'}, {...old(402), expiresAt:now - 1000})
  const {read, write, data, files, operations, store} = fixture(legacy)
  const first = await read()
  assert.deepEqual(first.rides, legacy)
  assert.equal(await write(first), true)
  assert.equal(files.get(root).expiresAt, undefined)
  const {rides, archives} = data()
  assert.equal(archives.length, 2)
  assert.deepEqual(rides, legacy.slice(256))
  assert.deepEqual(archives.flatMap(page => data(page.path).rides), legacy.slice(0, 256))
  assert.equal(files.size, 3)
  operations.length = 0
  assert.deepEqual((await store.read(false, {action:'list', id:legacy[0].id})).rides, rides)
  assert.deepEqual(operations, [['get',root]])
  assert.equal(await write(await read()), true)
  assert.deepEqual(data().archives, archives)
  assert.equal(files.size, 3)
})

test('history reads select the right pages, including legacy owners, without mutating the queue', async () => {
  const legacy = seed(400)
  delete legacy[0].historyOwner
  legacy[256].driverHash = driver
  const {read, write, data, operations, store} = fixture(legacy)
  await write(await read())
  const {archives:[a,b], rides:hot} = data()
  operations.length = 0
  const history = await store.read(false, {action:'driverHistory', owner:driver})
  assert.deepEqual(history.rides, [...legacy.slice(0,128), ...hot])
  assert.deepEqual(operations, [['get',root], ['get',a.path]])
  assert.equal(await write(history), false)
  operations.length = 0
  const byProfile = await store.read(false, {action:'riderHistory', owner:hash('new rider'), profile})
  assert.deepEqual(byProfile.rides, [...legacy.slice(1,128), ...hot])
  const original = await store.read(false, {action:'riderHistory', owner:legacy[0].owner})
  assert.deepEqual(original.rides, [legacy[0], ...hot])
  const collision = await store.read(false, {action:'driverHistory', owner:driver.slice(0,8) + '0'.repeat(56)})
  assert.deepEqual(collision.rides, hot)
  assert.ok(!operations.some(([,path]) => path === b.path))
})

test('archived ratings and collections use page CAS, retain both updates, and never touch the root', async () => {
  const {read, write, data, operations, store} = fixture(seed(257))
  await write(await read())
  const queue = data()
  const path = queue.archives[0].path
  const id = old(0).id
  operations.length = 0
  const rating = await read({action:'rate', id})
  assert.deepEqual(operations.slice(-2), [['head',path], ['get',path]])
  const payment = await read({action:'collect', id})
  rating.rides[0].rating = 5
  payment.rides[0].fare.paidAt = now
  assert.equal(await write(rating), true)
  assert.equal(await write(payment), false)
  const retry = await read({action:'collect', id})
  retry.rides[0].fare.paidAt = now
  assert.equal(await write(retry), true)
  const updated = {...old(0), rating:5, fare:{...old(0).fare, paidAt:now}}
  for (const action of ['status', 'cancel', 'create']) {
    const snapshot = await store.read(action !== 'status', {action, id})
    assert.deepEqual(snapshot.rides[0], updated)
  }
  assert.deepEqual(data(path).rides.slice(1), seed(128).slice(1))
  assert.deepEqual(data(), queue)
  assert.equal((await store.read(false, {action:'driverHistory', owner:driver})).rides[0].fare.paidAt, now)
  const stale = await read({action:'rate', id})
  for (const value of [2, 5]) {
    const newer = await read({action:'rate', id})
    newer.rides[0].rating = value
    assert.equal(await write(newer), true)
  }
  assert.equal(await write(stale), false)
  assert.equal(operations.some(([op,key]) => op === 'put' && key === root), false)
})

function dispatchClient(store, key, time = now) {
  const dispatch = makeDispatch({...store,keyHash:hash(key),now:()=>time})
  return async function send(body) {
    const response = await dispatch(new Request('https://dispatch.invalid/api/dispatch', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    }))
    const result = await response.json()
    assert.equal(response.status,200,body.action + ' failed with ' + result.error)
    return result
  }
}

test('archived rematches retain each former driver’s own cancellation and one paid trip for the rider', async () => {
  const key='fixture-fleet-key'
  const token=hash('rematched rider')
  const {store,write,read,data}=fixture()
  const send=dispatchClient(store,key,now-60*86400000)
  const plan={
    pickup:{name:'F-7 Markaz',lat:33.7214,lon:73.0558},
    dropoff:{name:'Centaurus Mall',lat:33.70778,lon:73.04964},
    riders:1,vehicle:0,when:null,
  }
  const {ride:{id}}=await send({action:'create',token,plan})
  const assignments=[]
  for(const name of ['Aisha','Bilal','Daniyal']){
    const auth={key,token:hash(name)}
    await send({action:'accept',...auth,id,driver:{name,car:'Blue sedan',plate:'TEST-'+name,vehicle:0}})
    await send({action:'arrive',...auth,id})
    if(name!=='Daniyal'){
      const {ride}=await send({action:'cancelDriver',...auth,id})
      assert.equal(ride.status,'cancelled')
      assert.equal(ride.driver.name,name)
      assert.equal(ride.fare,undefined)
      assignments.push({auth,ride})
    } else {
      await send({action:'start',...auth,id})
      const {otp}=await send({action:'endOtp',token,id})
      await send({action:'finish',...auth,id,otp})
      const {ride}=await send({action:'collect',...auth,id,method:'cash'})
      assert.equal(ride.status,'completed')
      assert.ok(ride.fare.paidAt)
      assignments.push({auth,ride})
    }
  }
  const snapshot=await read()
  assert.equal(snapshot.rides.length,1)
  assert.equal(await write(snapshot,[...snapshot.rides,...seed(390)]),true)
  assert.ok(data().archives.some(page=>page.ids.includes(id)))
  assert.ok(!data().rides.some(ride=>ride.id===id))
  const restored=dispatchClient(store,key)
  for(const {auth,ride} of assignments){
    const history=await restored({action:'driverHistory',...auth})
    assert.deepEqual(history.rides,[ride])
  }
  const rider=await restored({action:'riderHistory',token})
  assert.equal(rider.rides.length,1)
  assert.equal(rider.rides[0].id,id)
  assert.equal(rider.rides[0].driver.name,'Daniyal')
  assert.equal(rider.rides[0].fare.method,'cash')
  assert.doesNotMatch(JSON.stringify(rider),/Aisha|Bilal|previousDrivers|driverHash/)
})

test('cash credits survive archival and retries and belong only to the paying rider', async () => {
  const auth = {key:'fixture-fleet-key',token:hash('wallet driver')}
  const rider = hash('wallet rider')
  const other = hash('another wallet rider')
  const records = seed(400)
  for (const i of [0,128,129,399]) {
    records[i].driverHash = hash('driver:' + auth.token)
    records[i].historyOwner = hash('history:' + (i === 129 ? other : rider))
  }
  records[0].rating = 4
  records[128].riderRating = 3
  const {store,data} = fixture(records)
  const send = dispatchClient(store,auth.key)
  const collect = (i,extra) => send({
    action:'collect',...auth,id:records[i].id,method:'cash',
    cashReceivedCents:records[i].fare.totalCents + extra,
  })
  // The first payment triggers migration. The same request then targets its archive.
  const first = await collect(0,125)
  const queue = data()
  assert.equal(queue.archives.length,2)
  assert.deepEqual(await collect(0,125),first)
  await Promise.all([collect(128,50),collect(129,900),collect(128,50)])
  assert.deepEqual(data(),queue)
  await collect(399,1)
  const restored = dispatchClient(store,auth.key)
  const history = await restored({action:'riderHistory',token:rider})
  assert.equal(history.walletBalanceCents,176)
  assert.equal((await restored({action:'riderHistory',token:other})).walletBalanceCents,900)
  assert.equal((await restored({action:'driverHistory',...auth})).walletBalanceCents,undefined)
  assert.equal(history.rides.length,3)
  for (const [i,extra] of [[0,125],[128,50],[399,1]]) {
    const record = records[i]
    const receipt = history.rides.find(r=>r.id===record.id)
    const expected = {...record.fare,paidAt:now,method:'cash',
      cashReceivedCents:record.fare.totalCents + extra,walletCreditCents:extra}
    assert.deepEqual(receipt.fare,expected)
    const page = data().archives.find(p=>p.ids.includes(record.id))
    const stored = data(page?.path).rides.find(r=>r.id===record.id)
    assert.deepEqual(stored,{...record,fare:expected})
  }
})

test('only one concurrent booking can spend archived credit and archived split fares keep their debit', async () => {
  const auth = {key:'fixture-fleet-key',token:hash('wallet payments driver')}
  const historyToken = hash('wallet payments profile')
  const plan = {
    pickup:{name:'Liberty Market',lat:31.788,lon:74.4075},
    dropoff:{name:'Gaddafi Stadium',lat:31.7955,lon:74.3937},
    riders:1,vehicle:0,when:null,
  }
  const total = calculateFare(plan).totalCents
  const records = seed(400)
  // A legacy credit and a profile credit land on different private archive pages.
  delete records[0].historyOwner
  records[0].owner = hash('rider:' + historyToken)
  records[128].historyOwner = hash('history:' + historyToken)
  for (const [i,extra] of [[0,total-50],[128,51]]) {
    const fare = records[i].fare
    Object.assign(fare,{paidAt:records[i].expiresAt,method:'cash',
      cashReceivedCents:fare.totalCents+extra,walletCreditCents:extra})
  }
  const {store,read,write,data,api} = fixture(records)
  assert.equal(await write(await read()),true)
  assert.equal(data().archives.length,2)
  const send = dispatchClient(store,auth.key)
  const wallet = {action:'wallet',token:historyToken}
  const balances = (walletBalanceCents,walletReservedCents=0) => ({walletBalanceCents,walletReservedCents})
  assert.deepEqual(await send(wallet),balances(total+1))

  // Each request has a different recovery token. Both snapshots see the same funds.
  const dispatch = makeDispatch({...store,keyHash:hash(auth.key),now:()=>now})
  const tokens = [hash('one'),hash('two')]
  const responses = await Promise.all(tokens.map(token=>dispatch(new Request('https://dispatch.invalid/api/dispatch',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'create',historyToken,token,plan,useWallet:true,expectedWalletCents:total}),
  }))))
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409])
  const winner = responses.findIndex(r=>r.ok)
  const {ride:first} = await responses[winner].json()
  assert.equal(first.walletReservedCents,total)
  assert.deepEqual(await send(wallet),balances(1,total))

  async function finish(id,token) {
    const driver = {name:'Alex',car:'Blue sedan',plate:'TEST',vehicle:0}
    await send({action:'accept',...auth,id,driver})
    await send({action:'arrive',...auth,id})
    await send({action:'start',...auth,id})
    const {otp} = await send({action:'endOtp',id,token})
    return (await send({action:'finish',...auth,id,otp})).ride.fare
  }
  const paid = await finish(first.id,tokens[winner])
  assert.equal(paid.walletPaidCents,total)
  assert.equal(paid.method,'wallet')
  assert.equal(paid.paidAt,now)
  assert.deepEqual(await send(wallet),balances(1))
  const {ride:second} = await send({action:'create',historyToken,token:hash('split'),plan,expectedWalletCents:1})
  assert.equal(second.walletReservedCents,1)
  assert.deepEqual(await send(wallet),balances(0,1))
  const split = await finish(second.id,hash('split'))
  assert.equal(split.walletPaidCents,1)
  assert.equal(split.paidAt,undefined)
  assert.deepEqual(await send(wallet),balances(0))

  // Let the completed rides age out of the queue before the cash is collected.
  const later = now + 2*3600_000
  const restored = makeStore({...api,now:()=>later})
  const snapshot = await restored.read(true)
  for (let i=0; i<240; i++) snapshot.rides.push({...old(500+i),expiresAt:now+1+i})
  assert.equal(await restored.write(snapshot.rides,snapshot.version,snapshot),true)
  const queue = data()
  for (const ride of [first,second]) {
    assert.ok(queue.archives.some(page=>page.ids.includes(ride.id)))
  }
  const retry = dispatchClient(restored,auth.key,later)
  assert.deepEqual(await retry(wallet),balances(0))
  const activity = {action:'riderHistory',token:historyToken,walletOnly:true}
  const unpaid = await retry(activity)
  assert.equal(unpaid.rides.length,4)
  assert.deepEqual(unpaid.rides.find(r=>r.id===first.id).fare,paid)
  assert.deepEqual(unpaid.rides.find(r=>r.id===second.id).fare,split)
  const collect = {action:'collect',...auth,id:second.id,method:'cash',cashReceivedCents:total}
  const receipts = await Promise.all([retry(collect),retry(collect)])
  assert.deepEqual(receipts[0],receipts[1])
  const fare = receipts[0].ride.fare
  assert.equal(fare.walletPaidCents,1)
  assert.equal(fare.walletCreditCents,1)
  assert.equal(fare.totalCents,total)
  assert.deepEqual(await retry(wallet),balances(1))
  assert.equal((await retry(activity)).walletBalanceCents,1)
  assert.deepEqual(data(),queue)
})

test('new matches count both sides’ ratings from archived and recent trips once, including edits', async () => {
  const key = 'fixture-fleet-key'
  const auth = {key,token:hash('driver session')}
  const historyToken = hash('rider history')
  const driverHash = hash('driver:' + auth.token)
  const historyOwner = hash('history:' + historyToken)
  const records = seed(400)
  // The pair have ridden together in the first archive and in the recent queue.
  Object.assign(records[0], {driverHash, historyOwner, rating:5, riderRating:2, riderName:'Archive only'})
  Object.assign(records[399], {driverHash, historyOwner, rating:4, riderRating:4})
  // On the second page each was rated by someone else. Only their own scores count.
  Object.assign(records[128], {driverHash, rating:2, riderRating:1})
  Object.assign(records[129], {historyOwner, rating:1, riderRating:3})
  for (const i of [1,130,398]) Object.assign(records[i], {rating:1, riderRating:1})
  const {store,read,write,data} = fixture(records)
  assert.equal(await write(await read()),true)
  const {archives,rides:recent} = data()
  assert.equal(archives.length,2)
  const send = dispatchClient(store,key)
  const plan = {
    pickup:{name:'Liberty Market',lat:31.788,lon:74.4075},
    dropoff:{name:'Gaddafi Stadium',lat:31.7955,lon:74.3937},
    riders:1,vehicle:0,when:null,
  }
  async function match(token,riderAverage,driverAverage) {
    const {ride:{id}} = await send({action:'create',token,historyToken,plan})
    const {rides} = await send({action:'list',...auth,vehicle:0})
    assert.deepEqual(rides.map(r=>r.id),[id])
    assert.deepEqual(rides[0].riderScore,{count:3,average:riderAverage})
    const accepted = await send({action:'accept',...auth,id,driver:{name:'Alex',car:'Blue sedan',plate:'TEST',vehicle:0}})
    const {ride} = await send({action:'status',token})
    assert.deepEqual(ride.driverScore,{count:3,average:driverAverage})
    const output = JSON.stringify([rides,accepted,ride])
    assert.doesNotMatch(output, /Archive only|"(rating|riderRating|driverHash|historyOwner|owner|archives)"\s*:/)
    for (const i of [0,128,129,399]) assert.ok(!output.includes(records[i].id))
    await send({action:'cancelDriver',...auth,id})
  }
  await match(hash('first request'),3,3.7)
  const id = records[0].id
  for (const action of [
    {action:'rate',token:historyToken,id,rating:1},
    {action:'rateRider',...auth,id,rating:5},
  ]) {
    await send(action)
    await send(action)
  }
  assert.deepEqual(data(archives[0].path).rides[0],{...records[0],rating:1,riderRating:5})
  await match(hash('next request'),4,2.3)
  assert.deepEqual(data().archives,archives)
  assert.deepEqual(data().rides.slice(0,recent.length),recent)
})

test('reviews of archived and recent rides refresh both live scores without reading archives on polls',async()=>{
  const key='rating-fixture'
  const auth={key,token:hash('driver for existing trip')}
  const historyToken=hash('rider history for existing trip')
  const driverHash=hash('driver:'+auth.token),historyOwner=hash('history:'+historyToken)
  const records=seed(257)
  Object.assign(records[0],{driverHash,historyOwner,rating:2,riderRating:3})
  Object.assign(records[256],{driverHash,historyOwner})
  const {store,read,write,operations}=fixture(records)
  assert.equal(await write(await read()),true)
  const send=dispatchClient(store,key)
  const token=hash('current trip')
  const plan={pickup:{name:'Liberty Market',lat:31.788,lon:74.4075},
    dropoff:{name:'Gaddafi Stadium',lat:31.7955,lon:74.3937},riders:1,vehicle:0,when:null}
  const {ride:{id}}=await send({action:'create',token,historyToken,plan})
  await send({action:'accept',...auth,id,driver:{name:'Alex',car:'Blue sedan',plate:'TEST',vehicle:0}})
  async function check(riderScore,driverScore) {
    operations.length=0
    const {ride:active}=await send({action:'list',...auth,vehicle:0,includeScore:true})
    const {ride:status}=await send({action:'status',token,includeScore:true})
    assert.deepEqual(active.riderScore,riderScore)
    assert.deepEqual(status.driverScore,driverScore)
    assert.ok(operations.every(([,path])=>path===root))
  }
  await check({count:1,average:3},{count:1,average:2})
  for(const [index,rating,riderRating,riderScore,driverScore] of [
    [256,4,5,{count:2,average:4},{count:2,average:3}],
    [0,5,2,{count:2,average:3.5},{count:2,average:4.5}],
  ]) {
    const receipt=records[index].id
    const [{ride:customer},{ride:driver}]=await Promise.all([
      send({action:'rate',token:historyToken,id:receipt,rating,includeScore:true}),
      send({action:'rateRider',...auth,id:receipt,rating:riderRating,includeScore:true}),
    ])
    assert.deepEqual(customer.driverScore,driverScore)
    assert.deepEqual(driver.riderScore,riderScore)
    await check(riderScore,driverScore)
  }
})

test('competing archives reuse a page but only one root change commits', async () => {
  const {read, write, files, data} = fixture(seed(257))
  const a = await read()
  const b = await read()
  a.rides.push(old(500))
  b.rides.push(old(501))
  assert.equal(await write(a), true)
  assert.equal(await write(b), false)
  assert.equal(files.size, 2)
  assert.equal(data().rides.at(-1).id, old(500).id)
  const retry = await read()
  retry.rides.push(old(501))
  assert.equal(await write(retry), true)
  assert.deepEqual(data().rides.slice(-2), [old(500), old(501)])
  assert.deepEqual(data(data().archives[0].path).rides, seed(128))
})

test('failed publication leaves rides in the root and retries safely reuse the unpublished page', async () => {
  const records = seed(257)
  const {api, read, write, files, data} = fixture(records)
  const broken = makeStore({...api, now:() => now, async put(path,...args) {
    if (path === root) throw new Error('Storage unavailable')
    return api.put(path,...args)
  }})
  const snapshot = await broken.read(true)
  await assert.rejects(broken.write(snapshot.rides, snapshot.version, snapshot), /Storage unavailable/)
  assert.deepEqual(data(), records)
  assert.equal(files.size, 2)
  assert.equal(await write(await read()), true)
  assert.equal(files.size, 2)
  assert.equal(data().archives.length, 1)
  files.delete(data().archives[0].path)
  await assert.rejects(read({action:'collect', id:records[0].id}), BlobNotFoundError)
})

test('Pakistan writes never mix a pre-switch receipt, office record or wallet with PKR', async () => {
  const {files,read,write,operations} = fixture()
  const previous = 'dispatch/active-v1.json'
  const body = JSON.stringify({rides:[old(1)], archives:[], office:{payments:[{amountCents:500}],cases:[]}})
  files.set(previous,{body})
  const empty = await read()
  assert.deepEqual(empty.rides,[])
  assert.equal(empty.office,undefined)
  assert.equal(await write(empty,seed(400)),true)
  assert.ok(operations.every(([,path])=>path.startsWith('dispatch/pk/')))
  assert.equal(files.get(previous).body,body)
  assert.ok([...files.keys()].some(path=>path.startsWith('dispatch/pk/archive-v1/')))
})
