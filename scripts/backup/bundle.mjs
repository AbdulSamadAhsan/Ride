import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto'
import {lstat,mkdir,mkdtemp,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises'
import {dirname,isAbsolute,join} from 'node:path'
import {list,get} from '@vercel/blob'
import {capture,readSnapshot,saveSnapshot} from '../postgres/snapshot.mjs'

const prefix='driver-documents/pk/'
const validPath=/^driver-documents\/pk\/(?:incidents\/)?[0-9a-f]{32}\.bin$/
const limit=2_621_440+28 // Upload limit plus IV + authentication tag.
const digest=data=>createHash('sha256').update(data).digest('hex')
const filename=index=>'object-'+index+'.enc'
const requireValid=(ok,message)=>{if(!ok) throw new Error(message)}
const exclusive={flag:'wx',mode:0o600}

async function privateKey(path) {
  const stat=await lstat(path)
  requireValid(isAbsolute(path) && stat.isFile() && !(stat.mode&0o077) && stat.size===32,'Expected a private 32-byte backup key')
  return readFile(path)
}

async function inventory(io) {
  const objects=[],paths=new Set(),cursors=new Set()
  let cursor
  do {
    const page=await io.list({prefix,cursor,abortSignal:AbortSignal.timeout(15_000)})
    for(const {pathname:path,etag,size} of page.blobs) {
      requireValid(validPath.test(path) && !paths.has(path) && etag && Number.isSafeInteger(size) && size>28 && size<=limit,'Invalid document inventory')
      paths.add(path)
      objects.push({path,etag,size})
    }
    cursor=page.hasMore?page.cursor:undefined
    requireValid(!page.hasMore || cursor && !cursors.has(cursor),'Invalid document cursor')
    cursors.add(cursor)
  }while(cursor)
  return objects.sort((a,b)=>a.path.localeCompare(b.path))
}

// The existing encrypted dispatch snapshot authenticates this manifest. Store
// each private object under a separate nonce so large sets need one buffer at
// a time. Keep original Blob paths and encryption keys out of filenames.
function wrap(key,path,bytes) {
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  cipher.setAAD(Buffer.from('ROAM-PRIVATE-1:'+path))
  const ciphertext=Buffer.concat([cipher.update(bytes),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),ciphertext])
}
function unwrap(key,aad,bytes) {
  const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
  cipher.setAAD(Buffer.from(aad))
  cipher.setAuthTag(bytes.subarray(12,28))
  return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()])
}

function documentOwners(docs) {
  const account=docs.find(d=>d.path==='dispatch/pk/accounts-v1.json')
  const {users}=JSON.parse(account.body)
  const owners=new Map()
  function add(doc,folder='') {
    const path=prefix+folder+doc.id+'.bin'
    requireValid(typeof doc.id==='string' && /^[0-9a-f]{32}$/.test(doc.id) && validPath.test(path) && !owners.has(path) && Buffer.from(doc.key,'base64').length===32 &&
      Array.isArray(doc.files) && doc.files.length>=1 && doc.files.length<=2 &&
      doc.files.every(f=>Number.isSafeInteger(f.size) && f.size>0),'Invalid private document record')
    owners.set(path,doc)
  }
  for(const user of users) for(const doc of Object.values(user.documents??{})) add(doc)
  const active=docs.find(d=>d.path==='dispatch/pk/active-v1.json')
  for(const report of JSON.parse(active.body).office?.incidents??[]) {
    if(report.evidence)add(report.evidence,'incidents/')
  }
  return owners
}

// Verify the original document envelope using the account key, without
// exporting a decoded identity image or PDF, even during a local restore.
function checkDocument(doc,data) {
  const plaintext=unwrap(Buffer.from(doc.key,'base64'),doc.id,data)
  try {
    requireValid(plaintext.length===doc.files.reduce((n,file)=>n+file.size,0),'Uploaded document size mismatch')
  } finally {plaintext.fill(0)}
}

export async function createBundle(directory,keyFile,io={list,get}) {
  const key=await privateKey(keyFile)
  requireValid(isAbsolute(directory),'Use an absolute backup directory')
  await mkdir(directory,{recursive:true,mode:0o700})
  const stat=await lstat(directory)
  requireValid(stat.isDirectory() && !(stat.mode&0o077),'Use a private backup directory')
  const temporary=await mkdtemp(join(directory,'.staging-'))
  try {
    // Bracket the dispatch snapshot with two matching private inventories.
    // An upload or revocation during the snapshot aborts publication.
    const before=await inventory(io)
    const snapshot=await capture(io)
    const entries=[]
    for(const {path,size,etag} of before) {
      const result=await io.get(path,{access:'private',useCache:false,headers:{'Accept-Encoding':'identity'},abortSignal:AbortSignal.timeout(15_000)})
      requireValid(result?.stream && (!result.blob?.etag || etag===result.blob.etag),'Private document changed')
      const bytes=Buffer.from(await new Response(result.stream).arrayBuffer())
      requireValid(bytes.length===size,'Incomplete private document')
      await writeFile(join(temporary,filename(entries.length)),wrap(key,path,bytes),exclusive)
      entries.push({path,size,digest:digest(bytes)})
    }
    requireValid(JSON.stringify(await inventory(io))===JSON.stringify(before),'Private inventory changed during backup')
    const index=await saveSnapshot({...snapshot,privateObjects:{version:1,entries}},temporary,keyFile)
    await rename(index,join(temporary,'index.enc'))
    const summary=await verifyBundle(temporary,keyFile)
    const target=join(directory,'roam-'+snapshot.createdAt.replace(/[:.]/g,'-')+'-'+randomBytes(6).toString('hex'))
    await rename(temporary,target)
    return {directory:target,...summary}
  } catch(error) {
    await rm(temporary,{recursive:true,force:true})
    throw error
  }
}

async function verify(directory,keyFile,emit) {
  const key=await privateKey(keyFile)
  const snapshot=await readSnapshot(join(directory,'index.enc'),keyFile)
  const {privateObjects,docs}=snapshot
  requireValid(privateObjects?.version===1 && Array.isArray(privateObjects.entries),'Missing private object manifest')
  const objects=privateObjects.entries
  const files=await readdir(directory,{withFileTypes:true})
  requireValid(files.length===objects.length+1 && files.every(f=>f.isFile()),'Unexpected bundle contents')
  const owners=documentOwners(docs)
  const seen=new Set()
  let bytes=0
  for(const [i,{path,size,digest:expected}] of objects.entries()) {
    requireValid(validPath.test(path) && !seen.has(path) && size>28 && size<=limit,'Invalid private object manifest')
    seen.add(path)
    const data=unwrap(key,'ROAM-PRIVATE-1:'+path,await readFile(join(directory,filename(i))))
    requireValid(data.length===size && digest(data)===expected,'Private object integrity check failed')
    const doc=owners.get(path)
    if (doc) checkDocument(doc,data)
    bytes+=size
    if (emit) await emit(path,data)
  }
  for(const path of owners.keys()) requireValid(seen.has(path),'A referenced private document is missing')
  // readSnapshot also checks archive membership, duplicate IDs and the
  // allowlisted paths and aggregate digest of all dispatch JSON documents.
  if (emit) for(const doc of docs) await emit(doc.path,Buffer.from(doc.body))
  return {createdAt:snapshot.createdAt,...snapshot.summary,privateObjects:objects.length,
    privateBytes:bytes,referencedDocuments:owners.size,unlinkedObjects:objects.length-owners.size}
}

export const verifyBundle=(directory,keyFile)=>verify(directory,keyFile)

export async function restoreLocal(directory,keyFile,target) {
  requireValid(isAbsolute(target),'Use an absolute restore directory')
  await verifyBundle(directory,keyFile)
  // Never merge a restore with an existing tree. Fail closed on collisions.
  await mkdir(target,{mode:0o700})
  try {
    return await verify(directory,keyFile,async(path,bytes)=>{
      const output=join(target,path)
      await mkdir(dirname(output),{recursive:true,mode:0o700})
      await writeFile(output,bytes,exclusive)
      requireValid((await readFile(output)).equals(bytes),'Restore read-back mismatch')
    })
  } catch (error) {
    await rm(target,{recursive:true,force:true})
    throw error
  }
}
