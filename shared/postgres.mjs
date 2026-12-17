import {Pool} from 'pg'
import {BlobPreconditionFailedError} from '@vercel/blob'

// Isolate dispatch from other applications and from accidental empty databases.
// No connection string options are allowed to override our TLS settings.
export function databasePool(env, migration=false) {
  const name=migration?'ROAM_MIGRATION_URL':'ROAM_DATABASE_URL'
  const raw=env[name]
  if (!raw) throw new Error('Missing PostgreSQL endpoint')
  let url
  try {url=new URL(raw)} catch {throw new Error('Invalid PostgreSQL endpoint')}
  if (!['postgresql:','postgres:'].includes(url.protocol) || url.search || url.hash ||
      !url.hostname || !url.username || !url.password || url.pathname!=='/roam') {
    throw new Error('Expected an authenticated connection to the Roam database without query options')
  }
  const pem=key=>{
    const value=Buffer.from(env['ROAM_DATABASE_'+key]||'','base64').toString()
    if(!value.startsWith('-----BEGIN ')) throw new Error('Missing database TLS material')
    return value
  }
  const pool=new Pool({
    connectionString:raw,
    ssl:{rejectUnauthorized:true, minVersion:'TLSv1.2',ca:pem('CA'),cert:pem('CERT'),key:pem('KEY')},
    max:migration?1:3,connectionTimeoutMillis:6000,idleTimeoutMillis:15000,
    statement_timeout:migration?60000:15000, application_name:migration?'roam-migration':'roam-dispatch',
  })
  pool.on('error',()=>console.warn('PostgreSQL connection unavailable'))
  return pool
}

const active="EXISTS (SELECT 1 FROM roam.control WHERE singleton AND phase='active')"
export function postgresIO(db) {
  async function select(path,body) {
    const result=await db.query('SELECT version AS etag'+(body?', body':'')+
      ' FROM roam.documents WHERE path=$1 AND '+active,[path])
    // Both roots and every referenced archive must have been migrated. Do
    // not let missing state start a new ledger or accept a new registration.
    if(!result.rowCount) throw new Error('Missing or inactive Roam database')
    return result.rows[0]
  }
  return {
    head:path=>select(path,false),
    async get(path) {
      const row=await select(path,true)
      return {stream:new Response(row.body).body}
    },
    async put(path,body,{ifMatch,allowOverwrite}) {
      let result
      if(ifMatch) {
        result=await db.query('UPDATE roam.documents SET body=$2, version=gen_random_uuid(), updated_at=clock_timestamp() WHERE path=$1 AND version=$3 AND '+active,[path,body,ifMatch])
      } else {
        if(allowOverwrite!==false || !path.startsWith('dispatch/pk/archive-v1/')) throw new Error('Refusing unversioned write')
        result=await db.query('INSERT INTO roam.documents(path,body) SELECT $1,$2 WHERE '+active+' ON CONFLICT (path) DO NOTHING',[path,body])
      }
      if(!result.rowCount) throw new BlobPreconditionFailedError()
    },
    async setTtl() {throw new Error('Database records do not expire')},
  }
}

// During the rollout, a shared lock keeps each request on one backend.
// The final transfer takes the matching exclusive lock and switches the flag
// in the same commit as the data. Once active, no automatic switch back.
export const switchKey=1742119463
export async function bridgeRequest(pool, run) {
  const client=await pool.connect()
  let releaseError
  try {
    await client.query('SELECT pg_advisory_lock_shared($1)',[switchKey])
    const phase=(await client.query('SELECT phase FROM roam.control WHERE singleton')).rows[0]?.phase
    if(!['active','staged'].includes(phase)) throw new Error('Uninitialized migration')
    return await run(phase,client)
  } finally {
    try {await client.query('SELECT pg_advisory_unlock_shared($1)',[switchKey])}
    catch(e){releaseError=e}
    client.release(releaseError)
  }
}
