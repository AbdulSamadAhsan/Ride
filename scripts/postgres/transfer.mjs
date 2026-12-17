import {switchKey} from '../../shared/postgres.mjs'
import {inspect} from './snapshot.mjs'

async function rows(db){
  return (await db.query('SELECT path,body FROM roam.documents ORDER BY path')).rows
}
function match(documents,expected){
  const actual=inspect(documents)
  if(actual.digest!==expected) throw new Error('Database checksum mismatch')
  return actual
}

export async function verify(db,snapshot){
  return match(await rows(db),snapshot.summary.digest)
}

// Stage a new database exactly once. At activation take a NEW snapshot of
// Blob under the switch lock. A stale file is never the input to activation.
export async function transfer(pool,{stage,recapture}) {
  const activating=typeof recapture==='function'
  if(activating===!!stage) throw new Error('Choose stage or switch')
  const client=await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL lock_timeout='15s'")
    await client.query("SET LOCAL idle_in_transaction_session_timeout='90s'")
    await client.query('SELECT pg_advisory_xact_lock($1)',[switchKey])
    const state=(await client.query('SELECT phase,manifest FROM roam.control WHERE singleton FOR UPDATE')).rows[0]
    const current=await rows(client)
    if(!activating){
      if(state||current.length) throw new Error('Target is not empty')
    } else {
      if(state?.phase!=='staged'||!state.manifest) throw new Error('Only a verified staging database can switch')
      match(current,state.manifest)
    }
    const snapshot=activating?await recapture():stage
    const summary=match(snapshot.docs,snapshot.summary.digest)
    // Refuse to switch if a source root or any previously staged history
    // document disappeared, even if the latest file is otherwise valid.
    const incoming=new Map(snapshot.docs.map(d=>[d.path,d.body]))
    if(current.some(d=>!incoming.has(d.path))) throw new Error('Source document disappeared')
    if(activating) ensureContinuity(current,snapshot.docs)
    for(const {path,body} of snapshot.docs){
      await client.query(`INSERT INTO roam.documents(path,body) VALUES ($1,$2)
        ON CONFLICT (path) DO UPDATE SET body=excluded.body,version=gen_random_uuid(),
          updated_at=clock_timestamp() WHERE roam.documents.body<>excluded.body`,[path,body])
    }
    await verify(client,snapshot)
    const phase=activating?'active':'staged'
    await client.query(`INSERT INTO roam.control(singleton,phase,manifest) VALUES (true,$1,$2)
      ON CONFLICT (singleton) DO UPDATE SET phase=excluded.phase,manifest=excluded.manifest,updated_at=clock_timestamp()`,[phase,summary.digest])
    await client.query('COMMIT')
    return {phase,...summary}
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>{})
    throw error
  } finally {client.release()}
}

function ensureContinuity(before,after){
  function index(docs){
    const data=new Map(docs.map(({path,body})=>[path,JSON.parse(body)]))
    const root=data.get('dispatch/pk/active-v1.json')
    const auth=data.get('dispatch/pk/accounts-v1.json')
    const rides=[...(root.rides??root),...(root.archives??[]).flatMap(page=>data.get(page.path).rides)]
    return new Set([...rides.map(r=>'trip/'+r.id),...auth.users.map(d=>'driver/'+d.id),...(auth.riders??[]).map(r=>'rider/'+r.id)])
  }
  const next=index(after)
  for(const id of index(before)) if(!next.has(id)) throw new Error('An account or ride disappeared')
}
