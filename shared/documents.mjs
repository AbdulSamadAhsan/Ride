import {isSuspended} from './suspension.mjs'
import {audit} from './audit.mjs'
import {documentVehicle,staleVehicle} from './garage.mjs'
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {put,get,del} from '@vercel/blob'

export const documentActions=['driverDocuments','uploadDocument','adminDocuments','viewDocument','reviewDocument']
const kinds=['cnic','licence','vehicle']
const maxBytes=2621440
export const maxDocumentBody=4*Math.ceil(maxBytes/3)+3000
const response=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}})
const fail=(error,status=400)=>response({error},status)
const bytes=(size)=>randomBytes(size).toString('hex')

// Keep originals out of the shared account and ride payloads. Each private
// object has a unique key in its private document or incident record.
export function privateDocuments(io={get,put,del},scope) {
  const prefix=scope==='incidents'?'driver-documents/pk/incidents/':'driver-documents/pk/'
  const path=id=>prefix+id+'.bin'
  return {
    async save(id,data) {
      await io.put(path(id),data,{access:'private',contentType:'application/octet-stream',addRandomSuffix:false,allowOverwrite:false})
    },
    async load(id) {
      const file=await io.get(path(id),{access:'private',useCache:false})
      if(!file?.stream) throw new Error('Document unavailable')
      return Buffer.from(await new Response(file.stream).arrayBuffer())
    },
    async remove(id) {await io.del(path(id))},
  }
}
export function memoryDocuments() {
  const files=new Map()
  return {save:async(id,data)=>files.set(id,data),load:async id=>files.get(id),remove:async id=>files.delete(id)}
}
export function seal(id,parts) {
  const key=randomBytes(32),iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  cipher.setAAD(Buffer.from(id))
  const ciphertext=Buffer.concat([cipher.update(Buffer.concat(parts)),cipher.final()])
  return {key:key.toString('base64'),data:Buffer.concat([iv,cipher.getAuthTag(),ciphertext])}
}
export function open(doc,file) {
  const cipher=createDecipheriv('aes-256-gcm',Buffer.from(doc.key,'base64'),file.subarray(0,12))
  cipher.setAAD(Buffer.from(doc.id))
  cipher.setAuthTag(file.subarray(12,28))
  return Buffer.concat([cipher.update(file.subarray(28)),cipher.final()])
}
function dimensions(w,h) {
  return w>0 && h>0 && w*h<=40000000 && w<=16000 && h<=16000
}
function signature(type,b) {
  if (type==='application/pdf') return /^%PDF-[12]\.\d/.test(b.toString('latin1',0,10)) && /%%EOF\s*$/.test(b.subarray(-128).toString('latin1'))
  if (type==='image/png') return b.length>=57 && b.subarray(0,8).toString('hex')==='89504e470d0a1a0a' &&
    b.toString('ascii',12,16)==='IHDR' && b.toString('ascii',b.length-8,b.length-4)==='IEND' &&
    dimensions(b.readUInt32BE(16),b.readUInt32BE(20))
  if (type!=='image/jpeg'||b.length<14||b.readUInt16BE(0)!==0xffd8||b.readUInt16BE(b.length-2)!==0xffd9) return false
  for(let i=2;i+9<b.length;){
    if (b[i]!==255) return false
    const tag=b[i+1]
    if (tag===255) { i++; continue }
    const length=b.readUInt16BE(i+2)
    if(length<2 || i+2+length>b.length) return false
    if ([0xc0,0xc1,0xc2,0xc3].includes(tag)) return length>=8 && dimensions(b.readUInt16BE(i+7),b.readUInt16BE(i+5))
    i+=length+2
  }
  return false
}
export function parseFiles(files) {
  if (!Array.isArray(files) || files.length<1 || files.length>2) return
  let total=0
  const parts=[],metadata=[]
  for(const item of files) {
    const {type,data}=item??{}
    if(typeof data!=='string'||!data.length || data.length>4*Math.ceil(maxBytes/3)||
      (type==='application/pdf' && files.length!==1))return
    const b=Buffer.from(data,'base64')
    total+=b.length
    if(total>maxBytes || b.toString('base64')!==data || !signature(type,b))return
    parts.push(b)
    metadata.push({type,size:b.length})
  }
  return {parts,metadata}
}
const list=user=>Object.values(user.documents??{})
function project({id,kind,status,createdAt,reviewedAt,reason,files}) {
  return {id,kind,status,createdAt,reviewedAt,reason,files:files.map(({type,size})=>({type,size}))}
}
function driverView(user) {
  const active=Object.entries(user.documents??{}).filter(([key])=>kinds.includes(key))
  return {documents:active.map(([,doc])=>project(doc)),
    ...(user.otherVehicles?.length && {plate:user.driver.plate}),
    verified:kinds.every(k=>user.documents?.[k]?.status==='approved')}
}
export const pendingDocuments=data=>data.users.reduce((count,user)=>count+list(user).filter(d=>d.status==='pending').length,0)
export async function discardDocument(archive,id) {
  if (!id) return
  // Revocation removes the only key even when the blob store is unavailable.
  try {await archive.remove(id)} catch {console.warn('Private document cleanup unavailable')}
}

export async function handleDocuments({storage,archive,authenticate,fleetId,body,now}) {
  const {action,kind,id,decision,index}=body
  const driver=['driverDocuments','uploadDocument'].includes(action)
  const upload=action==='uploadDocument'
  let staged,vehicle,committing=false
  try {
    for (let tries=0;tries<6;tries++) {
      const {data,version}=await storage.read(upload || action==='reviewDocument')
      const session=authenticate(data,driver?'driver':'admin')
      if (!session) return fail('Your session has ended. Sign in again.',401)
      const time=now()
      if (driver) {
        const user=session.user
        if(!upload) return response(driverView(user))
        if(isSuspended(user,time)) return fail('This account is suspended. Contact Roam support.',403)
        if(!kinds.includes(kind))return fail('Select a document type.')
        if (kind==='vehicle' && user.driver.busOnly)return fail('Your bus is assigned on each departure.',403)
        if (kind==='vehicle' && (user.otherVehicles?.length || body.expectedPlate!==undefined) &&
            body.expectedPlate!==user.driver.plate) return fail(staleVehicle,409)
        const existing=user.documents?.[kind]
        if(existing && existing.status!=='rejected')return fail('This document is already submitted. Refresh your status.',409)
        const current=JSON.stringify([user.owner,user.driver.plate,user.driver.car])
        if(staged && vehicle!==current)return fail('Your vehicle changed. Check your details and try again.',409)
        if (!staged) {
          const parsed=parseFiles(body.files)
          if (!parsed)return fail('Use a PDF or up to two JPG or PNG images totaling at most 2.5 MB.')
          const docId=bytes(16)
          const encrypted=seal(docId,parsed.parts)
          await archive.save(docId,encrypted.data)
          staged={id:docId,kind,files:parsed.metadata,key:encrypted.key,createdAt:time,status:'pending'}
          vehicle=current
        }
        user.documents??={}
        user.documents[kind]=staged
        // An ambiguous network failure on commit must not orphan an accepted
        // receipt by deleting its encrypted file.
        committing=true
        if(await storage.write(data,version)) {
          await discardDocument(archive,existing?.id)
          return response(driverView(user))
        }
        committing=false
        continue
      }
      if (action==='adminDocuments') {
        const documents=data.users.flatMap(user=>Object.entries(user.documents??{})
          .filter(([,doc])=>!session.staffRole || doc.status==='pending')
          .map(([key,doc])=>{
            const {car,plate}=documentVehicle(user,key)
            return {...project(doc),driverId:fleetId('driver',user),name:user.driver.name,plate,car,email:user.email}
          }))
        return response({documents:documents.sort((a,b)=>b.createdAt-a.createdAt)})
      }
      if (typeof id!=='string' || !/^[a-f0-9]{32}$/.test(id))return fail('Select a document.')
      const doc=data.users.flatMap(list).find(d=>d.id===id)
      if (!doc || (session.staffRole && doc.status!=='pending'))return fail('This document is no longer available. Refresh the list.',404)
      if (action==='viewDocument') {
        if(!Number.isSafeInteger(index)||!doc.files[index])return fail('Select a document page.')
        const file=doc.files[index]
        const start=index===0?0:doc.files[0].size
        const contents=open(doc,await archive.load(id))
        return response({type:file.type,data:contents.subarray(start,start+file.size).toString('base64')})
      }
      if (action!=='reviewDocument' || !['approved','rejected'].includes(decision))return fail('Choose a decision.')
      if (doc.status!=='pending')return fail('This document has already been reviewed.',409)
      if (decision==='rejected') {
        const reason=typeof body.reason==='string' ? body.reason.trim() : ''
        if(reason.length<3||reason.length>200||/[\x00-\x1f\x7f-\x9f]/.test(reason))return fail('Explain the rejection in 3–200 characters.')
        doc.reason=reason
      }
      doc.status=decision
      doc.reviewedAt=time
      audit(data,body,time,session)
      if(await storage.write(data,version)) return response({ok:true})
    }
    return fail('Another update was saved. Refresh and try again.',409)
  } finally {
    if(staged&&!committing)await discardDocument(archive,staged.id)
  }
}
