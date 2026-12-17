import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {memoryAccounts} from '../shared/accounts.mjs'
import {handleDocuments} from '../shared/documents.mjs'
import {createBundle,restoreLocal,verifyBundle} from '../scripts/backup/bundle.mjs'

const hash=data=>createHash('sha256').update(data).digest('hex')
const pdf=Buffer.from('%PDF-1.7\nSYNTHETIC-DRIVER-CONTENT\n%%EOF')
const accounts='dispatch/pk/accounts-v1.json'
const active='dispatch/pk/active-v1.json'
const archive='dispatch/pk/archive-v1/'+hash('archive')+'.json'

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'roam-test-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const key=join(dir,'test.key')
  const target=join(dir,'bundles')
  await writeFile(key,randomBytes(32),{mode:0o600})
  const storage=memoryAccounts()
  const {data,version}=await storage.read()
  data.users.push({driver:{plate:'Synthetic',car:'Test'},owner:hash('driver'),email:'private@example.test'})
  data.riders.push({profile:hash('rider')})
  await storage.write(data,version)
  const result=await handleDocuments({storage,archive:storage.archive,authenticate:d=>({user:d.users[0]}),now:Date.now,
    body:{action:'uploadDocument',kind:'licence',files:[{type:'application/pdf',data:pdf.toString('base64')}]}})
  assert.equal(result.status,200)
  const saved=(await storage.read()).data
  const doc=saved.users[0].documents.licence
  const path='driver-documents/pk/'+doc.id+'.bin'
  const files=new Map([
    [accounts,Buffer.from(JSON.stringify(saved))],
    [active,Buffer.from(JSON.stringify({rides:[{id:'recent'}],archives:[{path:archive,ids:['past'],drivers:[],riders:[]}],office:{cases:[],payments:[]}}))],
    [archive,Buffer.from(JSON.stringify({rides:[{id:'past'}]}))],
    [path,await storage.archive.load(doc.id)],
    ['driver-documents/pk/'+'0'.repeat(32)+'.bin',randomBytes(52)], // Unlinked ciphertext after a failed cleanup.
  ])
  const io={
    async list({prefix,cursor}) {
      const index=Number(cursor??0)
      const names=[...files.keys()].filter(p=>p.startsWith(prefix))
      const blobs=names.slice(index,index+1).map(pathname=>({pathname,etag:hash(files.get(pathname)),size:files.get(pathname).length}))
      return {blobs,hasMore:index+1<names.length,cursor:String(index+1)}
    },
    async get(p,options) {
      assert.equal(options.access,'private')
      assert.equal(options.useCache,false)
      const file=files.get(p)
      return {stream:new Response(file).body,blob:{etag:hash(file)}}
    },
  }
  return {dir,key,target,io,files,path,doc}
}

test('encrypted dispatch and private object backup verifies and restores exact bytes offline',async t=>{
  const {dir,target,key,io,files,doc,path}=await fixture(t)
  const {directory,...summary}=await createBundle(target,key,io)
  assert.equal(summary.rides,2)
  assert.equal(summary.privateObjects,2)
  assert.equal(summary.unlinkedObjects,1)
  assert.equal(summary.referencedDocuments,1)
  assert.equal(summary.drivers,1)
  assert.equal(summary.riders,1)
  assert.equal((await stat(directory)).mode&0o077,0)
  for(const file of await readdir(directory)) {
    assert.match(file,/^(index|object-\d+)\.enc$/)
    const bytes=await readFile(join(directory,file))
    assert.equal((await stat(join(directory,file))).mode&0o077,0)
    for (const secret of [doc.id,doc.key,pdf,'private@example.test',files.get(path)]) assert.equal(bytes.includes(secret),false)
  }
  assert.deepEqual(await verifyBundle(directory,key),summary)
  const copy=join(dir,'new')
  assert.deepEqual(await restoreLocal(directory,key,copy),summary)
  for(const [name,data] of files) {
    const restored=join(copy,name)
    assert.deepEqual(await readFile(restored),data)
    assert.equal((await stat(restored)).mode&0o077,0)
  }
  await assert.rejects(restoreLocal(directory,key,copy),{code:'EEXIST'})
  assert.deepEqual(await readFile(join(copy,active)),files.get(active))
  // The application's own read path can still recover the uploaded original.
  const storage={read:async()=>({data:JSON.parse(await readFile(join(copy,accounts),'utf8'))})}
  const result=await handleDocuments({storage,archive:{load:()=>readFile(join(copy,path))},authenticate:()=>({}),now:Date.now,
    body:{action:'viewDocument',id:doc.id,index:0}})
  assert.equal((await result.json()).data,pdf.toString('base64'))
})

test('wrong key, damaged manifest and swapped objects fail before local restore',async t=>{
  const {dir,target,key,io}=await fixture(t)
  const {directory}=await createBundle(target,key,io)
  const wrong=join(dir,'other.key')
  await writeFile(wrong,randomBytes(32),{mode:0o600})
  await assert.rejects(verifyBundle(directory,wrong))
  const index=join(directory,'index.enc'),content=await readFile(index)
  await writeFile(index,content.subarray(0,-1))
  await assert.rejects(verifyBundle(directory,key))
  await writeFile(index,content)
  await writeFile(join(directory,'object-0.enc'),await readFile(join(directory,'object-1.enc')))
  const copy=join(dir,'copy')
  await assert.rejects(restoreLocal(directory,key,copy))
  await assert.rejects(stat(copy),{code:'ENOENT'})
})

test('no bundle is published after missing or invalid private documents or changes during the export',async t=>{
  const {files,key,io,path,target}=await fixture(t)
  const original=Buffer.from(files.get(path))
  files.delete(path)
  await assert.rejects(createBundle(target,key,io),/referenced private document/)
  files.set(path,randomBytes(original.length))
  await assert.rejects(createBundle(target,key,io))
  files.set(path,original)
  await assert.rejects(createBundle(target,key,{...io,get:async(p,opts)=>{
    const result=await io.get(p,opts)
    if (p===path) files.delete(path)
    return result
  }}),/inventory changed/)
  files.set('driver-documents/pk/../bad.bin',original)
  await assert.rejects(createBundle(target,key,io),/Invalid document inventory/)
  assert.deepEqual(await readdir(target),[])
})

test('accident photo envelopes are backed up privately with the correct dispatch key and restored byte for byte',async t=>{
  const {handleIncidents}=await import('../shared/incidents.mjs')
  const {privateDocuments}=await import('../shared/documents.mjs')
  const {dir,key,target,io,files}=await fixture(t)
  const snapshot=JSON.parse(files.get(active))
  const read=async()=>structuredClone(snapshot)
  const archive=privateDocuments({async put(path,data,opts){
    assert.equal(opts.access,'private')
    assert.equal(opts.allowOverwrite,false)
    files.set(path,data)
  }},'incidents')
  const photo={type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQAAAABazTCJAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC'}
  const body={action:'reportIncident',id:randomBytes(16).toString('hex'),location:'Test area',description:'Vehicle damage',
    occurredAt:Date.now(),files:[photo]}
  const result=await handleIncidents({identity:{driver:{name:'Alice'},owner:hash('driver')},body,read,archive,now:Date.now,
    write:async(_,__,next)=>{Object.assign(snapshot,next);return true}})
  assert.equal(result.status,200)
  files.set(active,Buffer.from(JSON.stringify(snapshot)))
  const evidence=snapshot.office.incidents[0].evidence
  const path='driver-documents/pk/incidents/'+evidence.id+'.bin'
  const {directory,referencedDocuments}=await createBundle(target,key,io)
  assert.equal(referencedDocuments,2)
  const copy=join(dir,'recovered')
  await restoreLocal(directory,key,copy)
  assert.deepEqual(await readFile(join(copy,path)),files.get(path))
  const view=await handleIncidents({identity:{},archive:{load:()=>readFile(join(copy,path))},now:Date.now,
    body:{action:'viewIncidentPhoto',id:body.id,index:0},read:async()=>JSON.parse(await readFile(join(copy,active)))})
  assert.deepEqual(await view.json(),photo)
  files.set(path,randomBytes(files.get(path).length))
  await assert.rejects(createBundle(target,key,io))
  files.delete(path)
  await assert.rejects(createBundle(target,key,io),/referenced private document/)
})
