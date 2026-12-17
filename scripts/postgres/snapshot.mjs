import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {list,get} from '@vercel/blob'

const prefix='dispatch/pk/'
const primary=prefix+'active-v1.json', accounts=prefix+'accounts-v1.json'
const archive=/^dispatch\/pk\/archive-v1\/[0-9a-f]{64}\.json$/
const sha=data=>createHash('sha256').update(data).digest('hex')
const check=(condition,message)=>{if(!condition) throw new Error(message)}
export function inspect(documents) {
  const paths=new Map()
  for(const {path,body} of documents){
    check(typeof body==='string'&&typeof path==='string'&&(path===primary||path===accounts||archive.test(path))&&!paths.has(path),'Unexpected or duplicate dispatch document')
    paths.set(path,JSON.parse(body))
  }
  const main=paths.get(primary), auth=paths.get(accounts)
  check(main&&auth&&Array.isArray(auth.users)&&Array.isArray(auth.sessions)&&Array.isArray(auth.failures)&&Array.isArray(auth.riders??[]),'Missing or invalid account or ride data')
  const hot=Array.isArray(main)?main:main.rides
  const pages=Array.isArray(main)?[]:main.archives
  check(Array.isArray(hot)&&Array.isArray(pages),'Invalid ride data')
  const seen=new Set(), referenced=new Set()
  function scan(ride) {
    check(typeof ride.id==='string'&&ride.id.length>0&&!seen.has(ride.id),'Invalid or duplicate ride')
    seen.add(ride.id)
  }
  hot.forEach(scan)
  for(const page of pages){
    const data=paths.get(page.path)
    check(archive.test(page.path)&&!referenced.has(page.path)&&Array.isArray(data?.rides)&&
      JSON.stringify(data.rides.map(r=>r.id))===JSON.stringify(page.ids)&&Array.isArray(page.riders)&&Array.isArray(page.drivers),'Missing or inconsistent history index')
    referenced.add(page.path)
    data.rides.forEach(scan)
  }
  // Unpublished archive pages can be left behind after a competing write.
  // Preserve them as well, without counting their rides twice.
  for(const [path,data] of paths) if(archive.test(path)) check(Array.isArray(data?.rides),'Invalid archive')
  return {documents:paths.size,bytes:documents.reduce((n,d)=>n+Buffer.byteLength(d.body),0),rides:seen.size,
    archives:pages.length,riders:auth.riders?.length??0,drivers:auth.users.length,
    digest:sha(JSON.stringify(documents.map(d=>[d.path,sha(d.body)]).sort(([a],[b])=>a<b?-1:a>b?1:0)))}
}

async function inventory(io){
  const files=[]
  let cursor
  do {
    const page=await io.list({prefix,cursor,abortSignal:AbortSignal.timeout(10000)})
    for(const {pathname:path,etag,size} of page.blobs){
      check(etag&&path.startsWith(prefix)&&Number.isSafeInteger(size),'Incomplete Blob inventory')
      files.push({path,etag,size})
    }
    check(!page.hasMore||page.cursor&&page.cursor!==cursor,'Invalid Blob cursor')
    cursor=page.hasMore?page.cursor:undefined
  }while(cursor)
  return files.sort((a,b)=>a.path.localeCompare(b.path))
}

export async function capture(io={list,get}) {
  for(let attempt=0;attempt<3;attempt++){
    const before=await inventory(io)
    const docs=[]
    for(const file of before){
      const result=await io.get(file.path,{access:'private',useCache:false,headers:{'Accept-Encoding':'identity'},abortSignal:AbortSignal.timeout(10000)})
      check(result?.stream,'Missing private document')
      const bytes=Buffer.from(await new Response(result.stream).arrayBuffer())
      const body=bytes.toString('utf8')
      if(bytes.length!==file.size||!bytes.equals(Buffer.from(body))||result.blob?.etag&&result.blob.etag!==file.etag) break
      docs.push({...file,body})
    }
    if(docs.length===before.length&&JSON.stringify(before)===JSON.stringify(await inventory(io))){
      return {format:1,createdAt:new Date().toISOString(),summary:inspect(docs),docs}
    }
  }
  throw new Error('Snapshot changed while reading. Retry when stable.')
}

const tag=Buffer.from('ROAM-PK-1')
export async function saveSnapshot(snapshot,dir,keyPath){
  check(snapshot.summary.digest===inspect(snapshot.docs).digest,'Bad snapshot')
  const key=await readFile(keyPath)
  check(key.length===32,'Expected 32 random bytes as backup key')
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  cipher.setAAD(tag)
  const data=Buffer.concat([cipher.update(JSON.stringify(snapshot),'utf8'),cipher.final()])
  const name='roam-'+snapshot.createdAt.replace(/[:.]/g,'-')+'-'+randomBytes(4).toString('hex')+'.enc'
  await mkdir(dir,{recursive:true,mode:0o700})
  const target=join(dir,name)
  await writeFile(target,Buffer.concat([tag,iv,cipher.getAuthTag(),data]),{mode:0o600,flag:'wx'})
  const checkCopy=await readSnapshot(target,keyPath)
  check(checkCopy.summary.digest===snapshot.summary.digest,'Backup did not verify')
  return target
}
export async function readSnapshot(filename,keyPath){
  const data=await readFile(filename)
  check(data.subarray(0,tag.length).equals(tag),'Invalid encrypted snapshot')
  const b=tag.length
  const decipher=createDecipheriv('aes-256-gcm',await readFile(keyPath),data.subarray(b,b+12))
  decipher.setAAD(tag)
  decipher.setAuthTag(data.subarray(b+12,b+28))
  const snapshot=JSON.parse(Buffer.concat([decipher.update(data.subarray(b+28)),decipher.final()]))
  check(snapshot.format===1&&snapshot.summary.digest===inspect(snapshot.docs).digest,'Backup contents did not verify')
  return snapshot
}
