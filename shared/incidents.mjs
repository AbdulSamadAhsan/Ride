import {createHash,randomBytes} from 'node:crypto'
import {discardDocument,open,parseFiles,privateDocuments,seal} from './documents.mjs'
import {fleetDriverId,label} from './driver-safety.mjs'

export const driverIncidentActions=['driverIncidents','reportIncident']
export const adminIncidentActions=['adminIncidents','viewIncidentPhoto','reviewIncident']
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}})
const fail=(error,status=400)=>reply({error},status)
const text=(value,min,max)=>typeof value==='string' && value.trim().length>=min && value.length<=max &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(value)
const validId=id=>typeof id==='string' && /^[a-f0-9]{32}$/.test(id)

// Drivers see status and replies for their own reports. Photos are requested
// individually by the fleet owner and never included in either list.
function summary({id,driverHash,driver,plate,trip,occurredAt,location,description,createdAt,status,evidence,reviewedAt,note},admin) {
  return {id,plate,trip,occurredAt,location,description,createdAt,status,reviewedAt,note,
    photoCount:evidence?.files.length??0,...(admin && {driver,driverId:fleetDriverId(driverHash)})}
}
function linkedTrip(record,bus=false) {
  return {kind:bus?'bus':'ride',id:record.id,plate:label(bus?record.plate:record.driver?.plate,''),
    at:bus?record.departsAt:record.acceptedAt??record.createdAt,
    active:bus?record.status==='boarding':['accepted','arrived','riding'].includes(record.status)}
}
function recentTrips({rides,office},owner) {
  const own=item=>item.driverHash===owner && item.status!=='draft'
  return [...rides.filter(own).map(r=>linkedTrip(r)),
    ...(office?.busTrips??[]).filter(own).map(t=>linkedTrip(t,true))]
    .sort((a,b)=>Number(b.active)-Number(a.active)||b.at-a.at).slice(0,30)
}

// Never write history pages when linking an accident to an archived ride.
async function findTrip(snapshot,ref,owner,read) {
  const {id,kind}=ref
  const bus=kind==='bus'
  let source=bus?snapshot.office?.busTrips:snapshot.rides
  if(!bus && snapshot.archives?.some(page=>page.ids.includes(id))) {
    source=(await read(false,{action:'incidentTrip',id})).rides
  }
  const item=source?.find(t=>t.id===id && t.driverHash===owner && t.status!=='draft')
  if(item) return linkedTrip(item,bus)
}

export async function handleIncidents({body,identity,read,write,now,archive=privateDocuments(undefined,'incidents')}) {
  const {action,id,index}=body
  const admin=adminIncidentActions.includes(action)
  const driverAccess=driverIncidentActions.includes(action)&&identity?.owner&&identity.driver
  if(!identity || identity.staffRole || (admin?identity.owner:!driverAccess))
    return fail('Sign in with the correct account.',403)
  const {owner,driver}=identity
  let evidence,committing=false
  try {
    if(action==='adminIncidents'||action==='driverIncidents') {
      const snapshot=await read(false,admin?{action:'list'}:{action:'driverHistory',owner})
      const reports=(snapshot.office?.incidents??[]).filter(r=>admin||r.driverHash===owner)
        .map(r=>summary(r,admin))
      return reply({now:now(),reports,...(!admin&&{trips:recentTrips(snapshot,owner)})})
    }
    if(!validId(id))return fail('Check the report reference.')
    if(action==='viewIncidentPhoto') {
      const snapshot=await read(false,{action:'list'})
      const doc=snapshot.office?.incidents?.find(r=>r.id===id)?.evidence
      if(!doc || !Number.isSafeInteger(index) || !doc.files[index])return fail('Photo unavailable.',404)
      if(!validId(doc.id))throw new Error()
      const data=open(doc,await archive.load(doc.id))
      const start=index===0?0:doc.files[0].size
      const file=doc.files[index]
      if(!['image/jpeg','image/png'].includes(file.type)||start+file.size>data.length)throw new Error()
      return reply({type:file.type,data:data.subarray(start,start+file.size).toString('base64')})
    }
    const {occurredAt,location,description,trip,files=[],decision,note}=body
    let parsed,fingerprint
    if(admin) {
      if(decision!=='resolved'||!text(note,3,300))return fail('Enter a response of 3–300 characters for the driver.')
    } else {
      if(!Number.isSafeInteger(occurredAt)||occurredAt<=0||occurredAt>now())return fail('Enter the accident time in Pakistan time.')
      if(!text(location,3,120)||!text(description,10,600))return fail('Enter a location and describe what happened in 10–600 characters.')
      if(trip!==undefined && (!['ride','bus'].includes(trip?.kind)||typeof trip.id!=='string'||!/^[a-f0-9]{24}$/.test(trip.id)))
        return fail('Check the selected trip.')
      if(!Array.isArray(files)||files.length>2||files.some(file=>!['image/png','image/jpeg'].includes(file?.type))||
        (files.length && !(parsed=parseFiles(files))))return fail('Choose up to two JPG or PNG photos totalling at most 2.5 MiB.')
      // A retried upload (for example, after a timeout) is safe even when
      // the first submission committed and the response was lost.
      fingerprint=createHash('sha256').update(JSON.stringify([occurredAt,location,description,trip?.kind,trip?.id,
        parsed?.metadata])).update(Buffer.concat(parsed?.parts??[])).digest('hex')
    }
    for(let attempt=0;attempt<6;attempt++) {
      const snapshot=await read(true,{action:'list'})
      const office=snapshot.office??={cases:[],payments:[]}
      const reports=office.incidents??=[]
      let report=reports.find(r=>r.id===id)
      if(admin) {
        if(!report)return fail('Report unavailable.',404)
        if(report.status!=='pending')return fail('Already reviewed. Refresh the reports.',409)
        Object.assign(report,{status:'resolved',reviewedAt:now(),note:note.trim()})
      } else {
        if(report) {
          if(report.driverHash===owner && report.fingerprint===fingerprint)return reply({report:summary(report,false)})
          return fail('A report already uses this reference. Check your reports before trying again.',409)
        }
        const source=trip && await findTrip(snapshot,trip,owner,read)
        if(trip&&!source)return fail('This trip is no longer available. Check your selection.',409)
        if(parsed&&!evidence) {
          const photoId=randomBytes(16).toString('hex')
          const encrypted=seal(photoId,parsed.parts)
          await archive.save(photoId,encrypted.data)
          evidence={id:photoId,key:encrypted.key,files:parsed.metadata}
        }
        report={id,driverHash:owner,driver:label(driver.name,'Driver'),plate:source?.plate??label(driver.plate,''),
          trip:source,occurredAt,location:location.trim(),description:description.trim(),createdAt:now(),
          status:'pending',fingerprint,...(evidence&&{evidence})}
        reports.unshift(report)
      }
      // Never delete a photo on an ambiguous write (it may have committed).
      committing=true
      if(await write(snapshot.rides,snapshot.version,snapshot))return reply({report:summary(report,admin)})
      committing=false
    }
    return fail('The reports changed. Check the latest status and retry.',409)
  } catch {
    return fail('Accident reports are temporarily unavailable. Check the latest status before retrying.',503)
  } finally {
    if(evidence&&!committing)await discardDocument(archive,evidence.id)
  }
}
