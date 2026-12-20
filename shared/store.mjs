import { createHash, randomUUID } from 'node:crypto'
import { get, head, put, setTtl, BlobNotFoundError, BlobPreconditionFailedError } from '@vercel/blob'

// Never combine PKR wallet entries or payments with an older regional ledger.
const root = 'dispatch/pk/active-v1.json'
const hour = 3_600_000
const batchSize = 128
const keepRecent = 256
const closed = ride => ['completed', 'cancelled', 'expired'].includes(ride.status)
const ids = rides => rides.map(r => r.id)
const prefix = hash => hash?.slice(0, 8)
const prefixes = hashes => [...new Set(hashes.filter(Boolean).map(prefix))]

function describe(path, rides) {
  return {
    path, ids: ids(rides),
    riders: prefixes(rides.flatMap(r => [r.historyOwner || r.owner,r.rewards?.referrer])),
    drivers: prefixes(rides.flatMap(r => [r.driverHash,...(r.previousDrivers??[]).map(d=>d.driverHash)])),
  }
}

// Membership stays fixed after archiving. Ordinary updates use the page
// version. Collections must also serialize with the fleet's dues policy.
export function makeStore({ get, head, put, setTtl, now = Date.now }) {
  async function load(path, mutating) {
    // Fetch the storage version first. An intervening write invalidates our
    // CAS. HTTP ETags returned with a compressed response may be different.
    let metadata
    if (mutating) {
      try {
        metadata = await head(path)
        if (!metadata.etag) throw new Error('Missing dispatch version')
      } catch (error) {
        if (!(error instanceof BlobNotFoundError) || path !== root) throw error
      }
    }
    const blob = await get(path, {access:'private', useCache:false, headers:{'Accept-Encoding':'identity'}})
    if (!blob && path === root && !metadata) return {rides:[], archives:[], version:null}
    if (!blob?.stream) throw new Error('Missing dispatch data')
    const data = await new Response(blob.stream).json()
    // A legacy queue is a plain array. Migrate only when a write commits.
    const {rides, archives} = Array.isArray(data) ? {rides:data, archives:[]} : data
    if (!Array.isArray(rides) || (path === root && !Array.isArray(archives))) {
      throw new Error('Invalid dispatch data')
    }
    return {rides, archives, ...(data.rootBound && {rootBound:true}),office:data.office, catalog:data.catalog, version:metadata?.etag ?? null, expiresAt:metadata?.expiresAt}
  }

  async function read(mutating, { action, id, owner, profile } = {}) {
    const overview = action === 'adminOverview'
    if (overview && mutating) throw new Error('Admin overview is read-only')
    const queue = await load(root, mutating)
    if (overview || action === 'driverHistory' || action === 'riderHistory') {
      const driver = action === 'driverHistory'
      // Only the authenticated fleet overview reads all archives. History
      // prefixes reduce reads, but exact hashes still determine ownership.
      const pages = overview ? queue.archives : queue.archives.filter(page => driver
        ? page.drivers.includes(prefix(owner))
        : page.riders.includes(prefix(profile)) || page.riders.includes(prefix(owner)))
      const matches = driver
        ? r => r.driverHash === owner || r.previousDrivers?.some(d=>d.driverHash===owner)
        : r => (profile && r.rewards?.referrer===profile) || (r.historyOwner ? r.historyOwner === profile : r.owner === owner)
      const rides = []
      for (let i = 0; i < pages.length; i += 6) {
        const group = await Promise.all(pages.slice(i, i + 6).map(page => load(page.path, false)))
        for (const page of group) rides.push(...(overview ? page.rides : page.rides.filter(matches)))
      }
      return {rides:rides.concat(queue.rides), office:queue.office, catalog:queue.catalog, version:null}
    }
    const page = action !== 'list' && id && queue.archives.find(p => p.ids.includes(id))
    const snapshot = page ? await load(page.path, mutating) : queue
    // After activation, a receipt and its effect on driver access must
    // publish together. Keep the same ordering if the rule is later disabled.
    const duesRoot=page && mutating && (queue.office?.duesPolicy || snapshot.rootBound)
      ? {...queue,path:root,writable:true,ids:ids(queue.rides)} : undefined
    return {...snapshot,...(duesRoot && {duesRoot}),...(page && {archived:true}),...(page && queue.office?.tips?.length && {office:{tips:queue.office.tips}}), path:page?.path ?? root, writable:mutating, ids:ids(snapshot.rides)}
  }

  async function commit(path, body, version) {
    try {
      await put(path, body, {
        access:'private', contentType:'application/json', addRandomSuffix:false, cacheControlMaxAge:60,
        ...(version ? {ifMatch:version} : {allowOverwrite:false}),
      })
      return true
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError || (!version && /already exists/i.test(error?.message))) return false
      throw error
    }
  }

  async function write(rides, version, snapshot) {
    if (!snapshot?.writable || snapshot.version !== version) return false
    // Include a fresh revision even if a rating changes back to its old value.
    // Otherwise a content-based ETag can make a stale snapshot valid again.
    const revision = randomUUID()
    if (snapshot.path !== root) {
      if (!version || JSON.stringify(ids(rides)) !== JSON.stringify(snapshot.ids) || !rides.every(closed)) {
        throw new Error('Cannot change archived ride membership')
      }
      if(snapshot.duesRoot) {
        // Never mutate a page reachable from a different root revision.
        // Publish a replacement, then atomically swap its pointer and the
        // driver pause. A lost root CAS leaves the original receipt intact.
        const queue=snapshot.duesRoot
        const page=queue.archives.findIndex(p=>p.path===snapshot.path)
        if(page<0)throw new Error('Missing archive page')
        const body=JSON.stringify({rides,revision,rootBound:true})
        const path='dispatch/pk/archive-v1/'+createHash('sha256').update(body).digest('hex')+'.json'
        if(!await commit(path,body,null))return false
        queue.archives[page]=describe(path,rides)
        return write(queue.rides,queue.version,queue)
      }
      return commit(snapshot.path, JSON.stringify({rides, revision}), version)
    }

    const present = new Set(ids(rides))
    if (snapshot.ids.some(id => !present.has(id))) throw new Error('Cannot remove rides from dispatch')
    if (snapshot.expiresAt) await setTtl(root, {ttlDays:null})
    const archives = [...snapshot.archives]
    const history = rides.filter(closed)
    const cutoff = now() - hour
    const eligible = history.filter(r => r.expiresAt < cutoff).sort((a,b) => a.expiresAt - b.expiresAt)
    const moved = new Set()
    while (history.length - moved.size > keepRecent && eligible.length - moved.size >= batchSize) {
      const batch = eligible.slice(moved.size, moved.size + batchSize)
      // Publish the batch first. A lost root CAS never makes a ride disappear.
      // A retry can safely reuse an identical page left by a competing writer.
      const body = JSON.stringify({rides:batch})
      const digest = createHash('sha256').update(body).digest('hex')
      const path = 'dispatch/pk/archive-v1/' + digest + '.json'
      if (!await commit(path, body, null)) {
        const existing = await load(path, false)
        if (JSON.stringify({rides:existing.rides}) !== body) return false
      }
      archives.push(describe(path, batch))
      for (const ride of batch) moved.add(ride)
    }
    const hot = rides.filter(r => !moved.has(r))
    return commit(root, JSON.stringify({rides:hot, archives, revision, office:snapshot.office, catalog:snapshot.catalog}), version)
  }
  // Fence older in-place writes before the first balance scan. A competing
  // collection either commits before this CAS (and is counted) or retries
  // against the versioned root. Each marker is idempotent, including if a
  // partial attempt is interrupted. Ride membership and values never change.
  async function bindDues(archives) {
    for(let i=0;i<archives.length;i+=6) {
      const results=await Promise.all(archives.slice(i,i+6).map(async({path})=>{
        const page=await load(path,true)
        if(page.rootBound)return true
        return commit(path,JSON.stringify({rides:page.rides,rootBound:true,revision:randomUUID()}),page.version)
      }))
      if(!results.every(Boolean))return false
    }
    return true
  }
  return {read,write,bindDues}
}

export const store = makeStore({ get, head, put, setTtl })
