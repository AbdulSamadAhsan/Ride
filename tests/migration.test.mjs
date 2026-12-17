import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {Pool} from 'pg'
import {capture,inspect,readSnapshot,saveSnapshot} from '../scripts/postgres/snapshot.mjs'
import {transfer,verify} from '../scripts/postgres/transfer.mjs'
import {bridgeRequest,databasePool,postgresIO} from '../shared/postgres.mjs'
import {productionDispatch} from '../api/dispatch.mjs'

const root='dispatch/pk/active-v1.json'
const archive='dispatch/pk/archive-v1/'+'f'.repeat(64)+'.json'
const auth='dispatch/pk/accounts-v1.json'
const document=(path,body)=>({path,body:JSON.stringify(body)})
function sample(extra=[]) {
  const docs=[
    document(auth,{riders:[{id:'α'}],users:[],sessions:[],failures:[]}),
    document(root,{rides:[{id:'1'}].concat(extra),office:{balance:900},archives:[{path:archive,ids:['2'],riders:[],drivers:[]}]}),
    document(archive,{rides:[{id:'2',status:'completed'}]})
  ]
  return {format:1,createdAt:new Date().toISOString(),summary:inspect(docs),docs}
}
test('encrypted snapshots resist corruption, wrong keys and missing history',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.snapshot-test-'))
  t.after(()=>rm(dir,{force:true,recursive:true}))
  const key=join(dir,'backup.key')
  await writeFile(key,randomBytes(32),{mode:0o600})
  const snapshot=sample()
  const target=await saveSnapshot(snapshot,dir,key)
  assert.deepEqual(await readSnapshot(target,key),snapshot)
  const bytes=await readFile(target)
  assert.equal(bytes.includes('dispatch/pk/'),false)
  bytes[bytes.length-5]^=1
  await writeFile(target,bytes)
  await assert.rejects(readSnapshot(target,key))
  const copy=await saveSnapshot(snapshot,dir,key)
  await writeFile(key,randomBytes(32))
  await assert.rejects(readSnapshot(copy,key))
  assert.throws(()=>inspect(snapshot.docs.slice(0,2)))
  assert.throws(()=>inspect(snapshot.docs.slice(1)))
  assert.throws(()=>sample([{id:'2'}]))
  assert.throws(()=>inspect([...snapshot.docs,...snapshot.docs]))
})

test('multiple inventory pages, version drift and file size mismatch',async()=>{
  const one=sample(),two=sample([{id:'3'}])
  let pages=0
  const io={
    async list({cursor}){
      pages++
      const tag=pages<3?'a':'b'
      const docs=tag==='a'?one.docs:two.docs
      return {blobs:docs.slice(cursor?1:0,cursor?3:1).map(({path,body})=>({pathname:path,etag:tag,size:Buffer.byteLength(body)})),hasMore:!cursor,cursor:cursor?null:'next'}
    },
    async get(path){
      const snapshot=pages<3?one:two
      return {stream:new Response(snapshot.docs.find(d=>d.path===path).body).body}
    },
  }
  const latest=await capture(io)
  assert.equal(latest.summary.digest,two.summary.digest)
  assert.equal(pages,8)
  await assert.rejects(capture({...io,get:async()=>({stream:new Response('x').body})}),/changed/)
})

const catalog=()=>new Request('https://example.com/api/dispatch',{method:'POST',headers:{'content-type':'application/json'},body:'{"action":"catalog"}'})
test('database outages and invalid configuration never fall back to a different store',async()=>{
  for(const config of [{ROAM_STORAGE:'postgres'},{ROAM_STORAGE:'bridge'},{ROAM_STORAGE:'unknown'},{ROAM_DATABASE_URL:'invalid'}]){
    const result=await productionDispatch(config)(catalog())
    assert.equal(result.status,503)
  }
  assert.throws(()=>databasePool({ROAM_DATABASE_URL:'postgresql://user:pass@host/roam?sslmode=disable'}),/query options/)
  assert.throws(()=>databasePool({ROAM_DATABASE_URL:'postgresql://user:pass@host/roam'}),/TLS/)
})

const target=process.env.ROAM_SWITCH_TEST_URL
test('real PostgreSQL switch drains requests, rechecks source, rejects replay and never splits traffic',{skip:!target},async t=>{
  const url=new URL(target)
  assert.equal(url.hostname,'127.0.0.1')
  assert.equal(url.pathname,'/cutover_test')
  assert.ok(!url.search&&!url.hash)
  const pool=new Pool({connectionString:target,max:5})
  let owns=false
  t.after(async()=>{
    try{if(owns) await pool.query('TRUNCATE roam.documents,roam.control')}
    finally{await pool.end()}
  })
  const count=await pool.query("SELECT current_database() AS db,host(inet_server_addr()) AS addr,(SELECT count(*) FROM roam.control)+(SELECT count(*) FROM roam.documents) AS rows")
  assert.deepEqual(count.rows[0],{db:'cutover_test',addr:'127.0.0.1',rows:'0'})
  const stage=sample()
  await transfer(pool,{stage})
  owns=true
  const direct=productionDispatch({ROAM_STORAGE:'postgres'},()=>pool)
  assert.equal((await direct(catalog())).status,503)
  await assert.rejects(transfer(pool,{stage}),/not empty/)
  const corrupt=sample()
  corrupt.docs[0]=document(auth,{users:[],sessions:[],failures:[]})
  corrupt.summary=inspect(corrupt.docs)
  await assert.rejects(transfer(pool,{recapture:async()=>corrupt}),/disappeared/)
  await assert.rejects(transfer(pool,{recapture:async()=>{throw new Error('failed backup')}}),/backup/)
  await verify(pool,stage)
  const newer=sample([{id:'4'}])
  const operations=[]
  let switchPromise
  await bridgeRequest(pool,async phase=>{
    assert.equal(phase,'staged')
    switchPromise=transfer(pool,{recapture:async()=>{operations.push('snapshot');return newer}})
    await new Promise(r=>setTimeout(r,70))
    operations.push('finished write')
  })
  assert.equal((await switchPromise).phase,'active')
  assert.deepEqual(operations,['finished write','snapshot'])
  await verify(pool,newer)
  assert.equal((await direct(catalog())).status,200)
  const bridged=productionDispatch({ROAM_STORAGE:'bridge'},()=>pool)
  assert.equal((await bridged(catalog())).status,200)
  const io=postgresIO(pool)
  const {etag}=await io.head(root)
  await io.put(root,sample([{id:'5'}]).docs[1].body,{ifMatch:etag})
  await assert.rejects(transfer(pool,{recapture:async()=>stage}),/verified staging/)
  await assert.rejects(verify(pool,newer),/checksum/)
})
