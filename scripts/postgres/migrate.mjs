// Operator CLI only. Never staged in dist or deployed as a server endpoint.
import {databasePool} from '../../shared/postgres.mjs'
import {capture,saveSnapshot,readSnapshot} from './snapshot.mjs'
import {transfer,verify} from './transfer.mjs'
import {readFile,stat} from 'node:fs/promises'
import {parseEnv} from 'node:util'
import {isAbsolute} from 'node:path'

async function privateFile(path){
  if(!path||!isAbsolute(path)) throw new Error('Required absolute private file path')
  const info=await stat(path)
  if(!info.isFile()||(info.mode & 0o077)!==0) throw new Error('Expected a private file')
  return path
}
async function main(){
  process.umask(0o077)
  const [action,file]=process.argv.slice(2)
  if(!['backup','inspect','stage','verify','activate','status'].includes(action)){
    console.error('Usage: node scripts/postgres/migrate.mjs backup | inspect FILE | stage FILE | verify FILE | status | activate --writers-drained')
    process.exitCode=2
    return
  }
  const key=action==='status'?null:await privateFile(process.env.ROAM_BACKUP_KEY_FILE)
  async function fresh(){
    if(!process.env.BLOB_READ_WRITE_TOKEN||!isAbsolute(process.env.ROAM_BACKUP_DIR||'')) throw new Error('Backup configuration required')
    const snapshot=await capture()
    const saved=await saveSnapshot(snapshot,process.env.ROAM_BACKUP_DIR,key)
    console.log('Encrypted and verified',saved,snapshot.summary)
    return snapshot
  }
  if(action==='backup'){await fresh();return}
  const snapshot=['inspect','stage','verify'].includes(action)?await readSnapshot(await privateFile(file),key):null
  if(action==='inspect'){console.log(snapshot.createdAt,snapshot.summary);return}
  const env=parseEnv(await readFile(await privateFile(process.env.ROAM_MIGRATION_ENV),'utf8'))
  const db=databasePool(env,true)
  try {
    if(action==='status'){
      const result=await db.query("SELECT phase,manifest AS initial_manifest,updated_at FROM roam.control WHERE singleton")
      console.log(result.rows[0]??'Uninitialized')
    }
    if(action==='stage') console.log(await transfer(db,{stage:snapshot}))
    if(action==='verify') console.log(await verify(db,snapshot))
    if(action==='activate'){
      if(file!=='--writers-drained') throw new Error('Verify the bridge and retire all legacy writers first')
      console.log(await transfer(db,{recapture:fresh}))
    }
  } finally {await db.end()}
}
main().catch(e=>{
  // Never log SQL parameters, URLs, response bodies or credentials.
  const safe=e.code&&/^[A-Z0-9_]{1,40}$/.test(e.code)?e.code:e.name
  console.error('Migration command failed ('+safe+'). Check configuration, input integrity and database phase. After a connection failure, check status before retrying.')
  process.exitCode=1
})
