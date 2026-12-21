import {normalizeCNIC} from './cnic.mjs'
import {claimingPlate,protectBusPlate,riderReservation} from './fleet-guard.mjs'
import {accessStatus,isSuspended,suspensionDeadline} from './suspension.mjs'
import {trackingSession} from './bus-tracking.mjs'
import {sanitizeSubscription} from './call-push.mjs'
import {audit} from './audit.mjs'
import {createHash, randomBytes, scrypt, timingSafeEqual} from 'node:crypto'
import {handleDocuments,discardDocument,pendingDocuments,memoryDocuments,privateDocuments} from './documents.mjs'
import {garageActions,parkVehicle,plateId,plateTaken,selectVehicle,staleVehicle,vehicleList} from './garage.mjs'
import {adminAuthenticator,securityActions,staffActions,staffDirectory} from './admin-auth.mjs'
import {referralCode} from './rewards.mjs'
import {promisify} from 'node:util'
import {defaultCatalog} from './catalog.mjs'
import {get, head, put, BlobNotFoundError, BlobPreconditionFailedError} from '@vercel/blob'

const derive = promisify(scrypt)
const minute = 60_000
const hour = 60 * minute
const rememberedLifetime = 400 * 24 * hour
const random = () => randomBytes(32).toString('hex')
const digest = value => createHash('sha256').update(value).digest('hex')
const identifier = s => typeof s==='string' && /^[a-f0-9]{64}$/.test(s)
const samePush = (a,b) => !!a && !!b && a.endpoint===b.endpoint &&
  a.keys?.auth===b.keys?.auth && a.keys?.p256dh===b.keys?.p256dh
const respond = (value,status=200) => Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}})
const fail = (error,status=400) => respond({error},status)
const expired = () => fail('Your session has ended. Sign in again.',401)
const limited = () => fail('Too many attempts. Wait a few minutes before trying again.',429)
const suspendedAccount = () => fail('This account is suspended. Contact Roam support.',403)
const invalid = () => fail('Check your email and password and try again.',401)
const validRecord = s => typeof s==='string' && /^s1:[a-f0-9]{32}:[a-f0-9]{64}$/.test(s)
const dummy = 's1:'+random().slice(0,32)+':'+random()
const validPassword = s => typeof s==='string' && s.length<=128 && s.trim().length>=6

// The version fixes the work factor. Stored strings cannot choose the cost.
const stretch = (password,salt) => derive(password,Buffer.from(salt,'hex'),32,{N:32768,r:8,p:3,maxmem:64*1024*1024})
export async function passwordRecord(password) {
  if (!validPassword(password)) throw new Error('Use a password of 6 to 128 characters.')
  const salt = randomBytes(16).toString('hex')
  return 's1:'+salt+':'+(await stretch(password,salt)).toString('hex')
}
async function verify(password,record) {
  const [,salt,expected] = (validRecord(record) ? record : dummy).split(':')
  const actual = await stretch(password,salt)
  return timingSafeEqual(actual,Buffer.from(expected,'hex')) && validRecord(record)
}

function normalizeEmail(value) {
  if (typeof value!=='string') return ''
  const s=value.trim().toLowerCase()
  if (s.length>254 || /\.\.|^\.|\.@/.test(s)) return ''
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(s) ? s : ''
}
function riderName(value) {
  if (typeof value!=='string' || value.trim().length>40 || /[\x00-\x1f\x7f-\x9f]/.test(value)) return null
  return value.trim()
}
// Gender belongs only to the private account. Driver details are shared on
// trips, and the separate women-driver matching option requires its own consent.
function registrationGender(value) {
  if (value==null || value==='') return undefined
  return ['male','female','other'].includes(value) ? value : null
}
// Dedicated drivers use the bus assigned to each departure. They have
// no private car, matching category or plate claim in the ride fleet.
function busDriverDetails(input) {
  const name=riderName(input.name)
  return name ? {name,busOnly:true,car:'Bus',plate:'',vehicle:null} : null
}
function driverDetails(input,catalog) {
  if(input?.busOnly)return null
  const text=(v,n)=>typeof v==='string' && v.trim().length<=n && !/[\x00-\x1f\x7f-\x9f]/.test(v) ? v.trim() : ''
  const name=text(input?.name,40),car=text(input?.car,60),plate=text(input?.plate,16).toUpperCase()
  const vehicle=input?.vehicle
  if (!name || !car || !plate || plate.length>16 || !/^[\p{L}\p{N}]+$/u.test(plateId(plate))
    || !Number.isInteger(vehicle) || vehicle<0 || !catalog.categories[vehicle]) return null
  return {name,car,plate,vehicle}
}

// Isolate all account data from dispatch records, archived rides and exports.
// An account, its plate, and the claim to an old browser identity commit together.
const path='dispatch/pk/accounts-v1.json'
const empty=()=>({users:[],riders:[],sessions:[],failures:[]})
export function blobAccounts(io={get,head,put}) {
  return {
    async read(writing) {
      let version
      if (writing) {
        try {
          version=(await io.head(path)).etag
          if (!version) throw new Error('Missing accounts version')
        } catch (e) {
          if (!(e instanceof BlobNotFoundError)) throw e
        }
      }
      const result=await io.get(path,{access:'private',useCache:false,headers:{'Accept-Encoding':'identity'}})
      if (!result && !version) return {data:empty(),version}
      if (!result?.stream) throw new Error('Missing accounts')
      const data=await new Response(result.stream).json()
      // Older files contain driver records under users and no rider records.
      if (data.riders===undefined) data.riders=[]
      if (![data.users,data.riders,data.merchants??[],data.sessions,data.failures].every(Array.isArray)) throw new Error('Invalid accounts')
      return {data,version}
    },
    async write(data,version) {
      try {
        await io.put(path,JSON.stringify({...data,revision:random()}),{
          access:'private',contentType:'application/json',addRandomSuffix:false,cacheControlMaxAge:60,
          ...(version?{ifMatch:version}:{allowOverwrite:false}),
        })
        return true
      } catch (e) {
        if (e instanceof BlobPreconditionFailedError || (!version && /already exists/i.test(e?.message))) return false
        throw e
      }
    },
  }
}

export function memoryAccounts() {
  let data=empty(),version=0
  return {
    archive:memoryDocuments(),
    async read(){return {data:structuredClone(data),version}},
    async write(next,expected){
      if (version!==expected) return false
      data=structuredClone(next)
      version++
      return true
    },
  }
}

const roles={
  registerDriver:'driver',loginDriver:'driver',resumeDriver:'driver',updateDriver:'driver',logoutDriver:'driver',
  activateMerchant:'merchant',registerMerchant:'merchant',loginMerchant:'merchant',resumeMerchant:'merchant',logoutMerchant:'merchant',
  registerRider:'rider',loginRider:'rider',resumeRider:'rider',updateRider:'rider',logoutRider:'rider',
  loginAdmin:'admin',resumeAdmin:'admin',logoutAdmin:'admin',
}
export const accountActions=[...Object.keys(roles),...securityActions,...garageActions]
const prefixes={admin:'as_',driver:'ds_',rider:'rs_',merchant:'ms_'}
// Older releases accept digest(key) as a bearer credential. A remembered
// handle must never match that lookup, even if an older release is still live.
const rememberedHash=key=>digest('remembered:'+key)
// The admin gateway holds the dispatch key in an HttpOnly cookie. Bind
// persistent owner sessions to the separate handle kept by that browser.
const ownerBrowserHash=(key,handle)=>typeof handle==='string' && /^ah_[a-f0-9]{32}$/.test(handle)
  ? digest('owner-browser:'+handle+':'+key) : undefined
function validSessionKey(role,key) {
  return Object.hasOwn(prefixes,role) && typeof key==='string' && key.startsWith(prefixes[role]) && identifier(key.slice(3))
}
function records(data,role) {
  return role==='merchant' ? data.merchants??[] : role==='rider' ? data.riders : data.users
}
// A remembered session needs both the app's handle and a separate secret that
// is sent exclusively as an HttpOnly cookie. Each role has its own cookie.
function cookieConfig(role,request) {
  const url=request && new URL(request.url)
  const local=url?.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
  return {name:(local?'':'__Host-')+'roam-'+role, secure:local?'':'; Secure'}
}
function cookieSecret(role,request) {
  const raw=request?.headers.get('cookie')
  if (!raw) return
  const prefix=cookieConfig(role,request).name+'='
  const values=raw.split(';').map(s=>s.trim()).filter(s=>s.startsWith(prefix))
  if (values.length!==1) return
  const secret=values[0].slice(prefix.length)
  if (identifier(secret)) return secret
}
function setCookie(response,role,request,secret) {
  const {name,secure}=cookieConfig(role,request)
  const maxAge=secret ? rememberedLifetime/1000 : 0
  response.headers.set('Set-Cookie',name+'='+secret+'; Path=/; Max-Age='+maxAge+'; HttpOnly; SameSite=Strict'+secure)
  return response
}
export function makeAccounts({storage,adminEmail,adminPassword,now=Date.now,archive=storage.archive??privateDocuments()}) {
  function documents(body,request) {
    const authenticate=(data,role)=>session(data,role,body,now(),request)
    return handleDocuments({storage,archive,authenticate,fleetId,body,now})
  }
  const admin=normalizeEmail(adminEmail)
  // Changing either admin credential invalidates all old office sessions.
  const adminId=digest('admin:'+admin+':'+adminPassword)
  // Legacy sessions use the bootstrap ID. Once security is changed, only
  // logins issued for the current owner identity may access this deployment.
  function ownerSessionId(data) {
    const security=data.adminSecurity
    return security?.scope===adminId ? security.ownerSessionId??adminId : adminId
  }
  const rates=new Map()
  function withinLimit(ip) {
    const time=now()
    for (const [id,rate] of rates) if(rate.until<=time) rates.delete(id)
    const id=digest(ip||'local')
    const count=rates.get(id)??{attempts:0,until:time+minute}
    if (count.attempts>=24 || rates.size>5000) return false
    count.attempts++
    rates.set(id,count)
    return true
  }
  function session(data,role,body,time,request) {
    const {key,token}=body
    if(!validSessionKey(role,key)) return
    const hash=digest(key),persistentHash=role==='admin'?undefined:rememberedHash(key)
    const browserHash=role==='admin' && ownerBrowserHash(key,body.adminHandle)
    const found=data.sessions.find(s=>s.role===role && s.until>time &&
      (s.browserOwner ? browserHash && s.hash===browserHash :
        Object.hasOwn(s,'cookieHash') ? persistentHash && s.hash===persistentHash : s.hash===hash))
    if(!found) return
    if(role==='admin') {
      if(!admin || !validRecord(adminPassword))return
      if(found.id===ownerSessionId(data))return {hash:found.hash,until:found.until,record:found}
      if(found.browserOwner)return
      if(data.adminSecurity?.scope!==adminId)return
      const member=data.adminSecurity.staff?.find(m=>m.id===found.id)
      if(!member || !Object.hasOwn(staffActions,member.role))return
      if(body.action==='logoutAdmin' || body.action==='resumeAdmin' || staffActions[member.role].includes(body.action)) {
        if(member.role==='busDriver' && body.action!=='logoutAdmin') {
          const driver=linkedDriver(data,member,time)
          if(!driver)return
          return {hash,until:found.until,name:member.name,staffRole:member.role,staffId:member.id,busDriver:driver}
        }
        return {hash,until:found.until,name:member.name,staffRole:member.role,staffId:member.id}
      }
      return
    }
    if(found.id!==token) return
    if(Object.hasOwn(found,'cookieHash')) {
      const secret=cookieSecret(role,request)
      if (!secret || !identifier(found.cookieHash) ||
          !timingSafeEqual(Buffer.from(found.cookieHash),Buffer.from(digest(secret)))) return
    }
    const user=records(data,role).find(u=>u.id===found.id)
    if(user) return {hash:found.hash,user,record:found}
  }
  // The dashboard uses the same public IDs as the trip overview. It never
  // needs an account token, cookie, password hash or wallet owner key.
  function fleetId(role,user) {
    const subject=role==='driver' ? user.owner : user.profile
    return digest('roam:admin:'+role+':'+subject).slice(0,16)
  }
  // Internal dispatch lookup only. The owner hash is a server-side matching
  // key, never a field in a dashboard response.
  // Recheck the account when another participant confirms a pending
  // arrangement. Never rely on a vehicle supplied by the booking rider.
  function driverSessions(data,user,time) {
    return data.sessions.filter(s=>s.id===user.id && s.role==='driver' && s.until>time && identifier(s.hash))
      .map(({hash,until})=>({hash,until}))
  }
  // A browser's ride notifications belong to its driver session. Session
  // replacement or logout removes the subscription without touching calls.
  async function rideAlerts(body,request,configured) {
    if(!validSessionKey('driver',body?.key))return expired()
    const binding=Object.hasOwn(body,'subscription')
    const muting=Object.hasOwn(body,'muted')
    const writing=binding || muting
    const remove=binding && body.subscription===null
    const changed=()=>fail('Ride alerts changed. Refresh and try again.',409)
    let original
    const transfers=new Set()
    for(let attempt=0;attempt<6;attempt++) {
      const {data,version}=await storage.read(writing)
      const time=now()
      const auth=session(data,'driver',body,time,request)
      if(!auth)return expired()
      const {record,user}=auth
      if(user.driver.busOnly)return fail('Bus drivers do not receive ride requests.',403)
      const current=record.rideAlerts
      if(!writing)return respond({enabled:!!current,muted:current?.muted===true})
      if(muting && typeof body.muted!=='boolean')return fail('Choose whether to mute ride alerts.')
      let next
      if(!remove) {
        if(isSuspended(user,time))return suspendedAccount()
        if(!configured)return fail('Ride notifications are unavailable.',503)
        if(!binding && !current)return changed()
        const subscription=sanitizeSubscription(binding?body.subscription:current.subscription)
        if(!subscription)return fail('Check your notification permission and try again.')
        const muted=body.muted??current?.muted??false
        next={subscription,muted}
        // A shared browser endpoint can receive requests for one session only.
        if(binding)for(const other of data.sessions) {
          if(other===record || other.role!=='driver' || other.rideAlerts?.subscription?.endpoint!==subscription.endpoint)continue
          if(attempt && !transfers.has(other.hash))return changed()
          transfers.add(other.hash)
          delete other.rideAlerts
        }
      }
      const status={enabled:!!next,muted:next?.muted??false}
      const unchanged=(!current && !next) || (samePush(current?.subscription,next?.subscription) && current.muted===next.muted)
      if(unchanged && !transfers.size)return respond(status)
      // Do not let a delayed retry overwrite a newer choice on this device.
      if(attempt && (original?.muted!==current?.muted ||
        original && !samePush(original.subscription,current?.subscription)))return changed()
      original=current
      if(next)record.rideAlerts=next
      else delete record.rideAlerts
      if(await storage.write(data,version))return respond(status)
    }
    return changed()
  }
  // Server-only delivery records. Never include these capabilities in
  // authorize(), the driver directory or an admin response.
  async function rideRecipients() {
    const {data}=await storage.read(false)
    const time=now()
    const users=new Map(data.users.map(u=>[u.id,u]))
    const recipients=[]
    for(const s of data.sessions) {
      if(s.role!=='driver' || !s.rideAlerts || !(s.until>time) || !identifier(s.hash))continue
      const user=users.get(s.id)
      if(!user?.driver || user.driver.busOnly || isSuspended(user,time))continue
      const subscription=sanitizeSubscription(s.rideAlerts.subscription)
      if(!subscription)continue
      const {name,car,plate,vehicle}=user.driver
      recipients.push({owner:user.owner,driver:{name,car,plate,vehicle},sessionHash:s.hash,
        subscription,muted:s.rideAlerts.muted===true})
    }
    return recipients
  }
  async function retireRideAlerts(recipients) {
    if(!recipients.length)return
    // A provider can report a dead endpoint after the browser rotated keys
    // or moved to another session. Only remove the actual failed binding.
    const gone=new Map(recipients.map(r=>[r.sessionHash,r.subscription]))
    for(let attempt=0;attempt<6;attempt++) {
      const {data,version}=await storage.read(true)
      let dirty=false
      for(const s of data.sessions) {
        if(s.role!=='driver' || !samePush(s.rideAlerts?.subscription,gone.get(s.hash)))continue
        delete s.rideAlerts
        dirty=true
      }
      if(!dirty || await storage.write(data,version))return
    }
  }
  async function activeDriver(owner,checkSessions) {
    const {data}=await storage.read(false)
    const time=now()
    const user=data.users.find(u=>u.owner===owner)
    if(!user || user.driver.busOnly || isSuspended(user,time))return
    const sessions=driverSessions(data,user,time)
    if(!sessions.length || (checkSessions && !checkSessions(sessions,user.driver)))return
    const {name,car,plate,vehicle}=user.driver
    return {name,car,plate,vehicle}
  }
  // Scheduled buses can be assigned before the driver signs in for work.
  // Only the office owner can load or use this assignment directory.
  async function busDrivers(body,request,payroll=false) {
    const {data}=await storage.read(false)
    const time=now()
    const access=session(data,'admin',body,time,request)
    if(!access || access.staffRole)return expired()
    // Payroll still needs the identity for a prior collection, even if
    // salary and commission were never configured for the driver.
    return data.users.filter(u=>!isSuspended(u,time) || (payroll && u.driver.busOnly)).map(u=>({
      id:fleetId('driver',u),owner:u.owner,name:u.driver.name,plate:u.driver.plate,...(u.driver.busOnly && {busOnly:true}),
      ...(isSuspended(u,time) && {unavailable:true}),
    }))
  }
  async function busDriverActive(owner) {
    const {data}=await storage.read(false)
    const user=data.users.find(u=>u.owner===owner)
    return !!user && !isSuspended(user,now())
  }
  // One directory read covers a whole public timetable, including a series.
  // No private driver identifiers are included in public route responses.
  async function activeBusDrivers() {
    const {data}=await storage.read(false)
    const time=now()
    return new Set(data.users.filter(u=>!isSuspended(u,time)).map(u=>u.owner))
  }
  async function ridePlateTaken(plate) {
    const {data}=await storage.read(false)
    return plateTaken(data,plate)
  }
  async function dispatchDrivers(body,request) {
    const {data}=await storage.read(false)
    const time=now()
    const access=session(data,'admin',body,time,request)
    if (!access || access.staffRole) return expired()
    return dispatchDirectory(data,time,true)
  }
  // Internal eligibility check for all outstanding offers in one read.
  // Only the authorised admin endpoint above exposes a driver directory.
  async function offerDrivers() {
    const {data}=await storage.read(false)
    return dispatchDirectory(data,now())
  }
  function dispatchDirectory(data,time,forAdmin=false) {
    const signedIn=new Map()
    for (const s of data.sessions) {
      if (s.role!=='driver' || !(s.until>time) || !identifier(s.hash)) continue
      if (!signedIn.has(s.id)) signedIn.set(s.id,[])
      signedIn.get(s.id).push(s.hash)
    }
    return data.users.filter(user=>!user.driver.busOnly && signedIn.has(user.id) && !isSuspended(user,time))
      .map(user=>({owner:user.owner,driver:user.driver,sessions:signedIn.get(user.id),
        ...(forAdmin && {driverId:fleetId('driver',user)})}))
  }
  // Older versions removed a revoked role and kept only a short staff reference.
  // When the history can't identify a particular driver, require owner review
  // for unlinked accounts that already existed at that point.
  function prepareBusTeam(data) {
    const security=data.adminSecurity?.scope===adminId ? data.adminSecurity : {scope:adminId}
    if(!data.users.some(user=>user.driver?.busOnly))return security
    const staff=security.staff??[]
    const byEmail=new Map(staff.map(m=>[normalizeEmail(m.email),m]))
    const assigned=new Set(staff.map(m=>m.driverAccount))
    let reviewBefore=0
    if(!data.busAccessMigrated) {
      const audit=data.audit??[]
      for(const event of audit) {
        if(event.action!=='revokeStaff')continue
        const prior=audit.find(e=>e.action==='loginAdmin' && e.staffRef && e.staffRef===event.ref && e.at<=event.at)
        if(!prior || prior.role==='busDriver')reviewBefore=Math.max(reviewBefore,event.at)
      }
      data.busAccessMigrated=true
    }
    for(const driver of data.users) {
      if(!driver.driver?.busOnly || driver.busAccessHold || assigned.has(driver.id))continue
      const email=normalizeEmail(driver.email)
      if(!email || email===admin || !validRecord(driver.passwordHash))continue
      if(reviewBefore && (driver.createdAt??0)<=reviewBefore) {
        driver.busAccessHold='review'
        continue
      }
      if(byEmail.has(email))continue
      // Stable between reading the team and an owner action, even on the
      // first visit before a successful conditional write saves the role.
      const member={id:digest('bus-member:'+adminId+':'+driver.id),role:'busDriver',
        driverAccount:driver.id,name:driver.driver.name,email,createdAt:driver.createdAt}
      staff.push(member)
      byEmail.set(email,member)
      assigned.add(driver.id)
      security.staff=staff
      data.adminSecurity=security
    }
    return security
  }
  function directory(data) {
    const time=now()
    const team=prepareBusTeam(data)
    const active=new Map((team.staff??[]).filter(m=>m.role==='busDriver')
      .map(m=>[m.driverAccount,normalizeEmail(m.email)]))
    const accounts=['rider','driver','merchant'].flatMap(role=>records(data,role).map(user=>({
      id:fleetId(role,user),role,name:user.driver?.name ?? user.name ?? '',
      email:user.email,plate:user.driver?.plate,createdAt:user.createdAt,...(user.driver?.busOnly && {busOnly:true}),
      ...(user.driver?.busOnly && {busBookingAccess:isSuspended(user,time)?'suspended':
        user.busAccessHold??(active.get(user.id)===user.email?'active':'conflict')}),
      ...(user.driver?.busOnly && user.passwordRevision && {passwordRevision:user.passwordRevision}),
      ...accessStatus(user,time),
    })))
    return respond({now:time,accounts:accounts.sort((a,b)=>b.createdAt-a.createdAt)})
  }
  // One directory read per dispatch attempt, even if many due riders are
  // temporarily suspended. A retry always gets a fresh access check.
  async function repeatAccessFor(profiles) {
    const {data}=await storage.read(false)
    const requested=new Set(profiles), statuses=new Map(), time=now()
    for(const rider of data.riders) {
      if(!requested.has(rider.profile))continue
      const access=accessStatus(rider,time)
      statuses.set(rider.profile,access.suspendedUntil?'paused':!access.suspended)
      if(statuses.size===requested.size)break
    }
    return profile=>statuses.get(profile)??false
  }
  async function repeatAccess(profile) {
    const access=await repeatAccessFor([profile])
    return access(profile)
  }
  async function registeredRider(profile) {
    return (await storage.read(false)).data.riders.some(rider=>rider.profile===profile)
  }
  async function activeRider(profile) {
    return await repeatAccess(profile)===true
  }
  // Resolve a public directory ID only inside a verified admin session.
  // Never take the wallet owner or a customer login token from the client.
  async function walletRecipient(body,request) {
    const {data}=await storage.read(false)
    const access=session(data,'admin',body,now(),request)
    if (!access || access.staffRole) return expired()
    const {accountId}=body
    if (typeof accountId!=='string' || !/^[a-f0-9]{16}$/.test(accountId)) return fail('Choose a registered rider.')
    const matched=records(data,'rider').filter(user=>fleetId('rider',user)===accountId)
    if (matched.length!==1) return fail('Rider account not found.',404)
    const [user]=matched
    if (isSuspended(user,now())) return fail('This rider is suspended. Restore access before adding wallet credit.',409)
    if (!identifier(user.profile) || !identifier(user.owner)) return fail('Couldn’t verify this wallet.',409)
    return {owner:user.owner,profile:user.profile}
  }
  function plateInUse(data,plate,editing) {
    return claimingPlate(data,plate,now()) || plateTaken(data,plate,editing)
  }
  function driverTaken(data,email,driver,legacyOwner) {
    return email===admin || (!driver.busOnly && plateInUse(data,driver.plate)) ||
      data.users.some(u=>u.email===email || (legacyOwner && u.owner===legacyOwner))
  }
  async function garage(body,request,hasTrip,catalog,busPlateTaken,protect) {
    const {action,expectedPlate,plate}=body
    const writing=action!=='driverVehicles'
    for (let attempt=0;attempt<6;attempt++) {
      const {data,version}=await storage.read(writing)
      const auth=session(data,'driver',body,now(),request)
      if (!auth) return expired()
      const {user}=auth
      if (user.driver.busOnly) return fail('Your bus is assigned on each departure.',403)
      if (!writing) return respond(vehicleList(user))
      if (isSuspended(user,now())) return suspendedAccount()
      if (user.driver.plate!==expectedPlate) return fail(staleVehicle,409)
      if (await hasTrip(user.owner)) return fail('Finish your current ride before changing your vehicles.',409)
      let removed
      if (action==='addVehicle') {
        const next=driverDetails({...body.driver,name:user.driver.name},catalog)
        if (!next) return fail('Check your vehicle, number plate and ride type.')
        if (plateInUse(data,next.plate) || await busPlateTaken?.(next.plate)) return fail('This number plate is already registered.',409)
        parkVehicle(user,next)
      } else {
        const change=selectVehicle(user,plate,action==='removeVehicle')
        if (!change) return fail('Choose one of your inactive vehicles. Refresh to see the current list.',409)
        removed=change.removed
      }
      const save=()=>storage.write(data,version)
      const saved=action==='switchVehicle' && protect ? await protect(user.owner,true,save) : await save()
      if(saved==='unavailable')return fail('Finish or release your current ride or delivery before switching vehicles.',409)
      if (saved) {
        if (removed) await discardDocument(archive,removed)
        return respond(vehicleList(user))
      }
    }
    return fail('Account changed. Refresh your vehicles and try again.',409)
  }
  function addDriver(data,{email,passwordHash,cnicHash,driver,gender,owner=random()},time) {
    const user={id:random(),owner,email,passwordHash,cnicHash,driver,createdAt:time,...(gender && {gender})}
    data.users.push(user)
    return user
  }
  async function manage(body,request,loadCatalog,busPlateTaken,protect) {
    const {action,role,accountId,suspended,reason}=body
    const register=action==='adminRegisterDriver'
    const writing=register || action==='setSuspension'
    if (!writing && action!=='adminAccounts') return fail('Invalid account action.')
    let passwordHash,cnicHash
    for (let attempt=0;attempt<6;attempt++) {
      const {data,version}=await storage.read(writing)
      const access=session(data,'admin',body,now(),request)
      if (!access || access.staffRole) return expired()
      if (!writing) return directory(data)
      prepareBusTeam(data)
      if (register) {
        const email=normalizeEmail(body.email)
        const gender=registrationGender(body.gender)
        if (!email || !validPassword(body.password)) return fail('Enter a valid email and a password of 6 to 128 characters.')
        if (gender===null) return fail('Choose a gender or leave it blank.')
        const driver=body.driver?.busOnly===true ? busDriverDetails(body.driver)
          : driverDetails(body.driver,await loadCatalog?.() ?? defaultCatalog)
        if (!driver && body.driver?.busOnly) return fail('Enter the bus driver’s name (up to 40 characters).')
        if (!driver) return fail('Check the driver’s name, vehicle, plate and ride type.')
        const cnic=normalizeCNIC(body.cnic)
        if (!cnic) return fail('Enter the driver’s 13-digit CNIC number.')
        if (driverTaken(data,email,driver)) return fail('This driver email or number plate is already registered.',409)
        // Never import browser history or issue a driver session from the
        // admin panel. Recheck the owner and uniqueness on every write retry.
        passwordHash??=await passwordRecord(body.password)
        if (!driver.busOnly && await busPlateTaken?.(driver.plate))
          return fail('This driver email or number plate is already registered.',409)
        // Keep the proof separate from login credentials and the public vehicle profile.
        cnicHash??=await passwordRecord('cnic:'+cnic)
        const user=addDriver(data,{email,passwordHash,cnicHash,driver,gender},now())
        if(driver.busOnly) {
          data.busAccessMigrated=true
          prepareBusTeam(data)
        }
        audit(data,{action,accountId:fleetId('driver',user)},user.createdAt)
        if (await storage.write(data,version)) return directory(data)
        continue
      }
      if (!['rider','driver','merchant'].includes(role) || typeof suspended!=='boolean' ||
          typeof accountId!=='string' || !/^[a-f0-9]{16}$/.test(accountId)) return fail('Choose a registered customer, driver or merchant.')
      if (suspended && (typeof reason!=='string' || reason.trim().length<3 || reason.length>200 || /[\x00-\x1f\x7f-\x9f]/.test(reason))) {
        return fail('Enter a suspension reason of 3 to 200 characters.')
      }
      const user=records(data,role).find(u=>fleetId(role,u)===accountId)
      if (!user) return fail('Account not found.',404)
      const time=now()
      const until=suspensionDeadline(body,time)
      if (until===null) return fail('Choose a valid duration or a future date and time in Pakistan.')
      const current=accessStatus(user,time)
      if (current.suspended===suspended ||
          (body.expectedChangedAt!==undefined && body.expectedChangedAt!==(current.changedAt??null))) {
        return fail('The account status changed. Refresh before trying again.',409)
      }
      if(suspended && role==='driver') {
        const linked=data.adminSecurity?.staff?.find(m=>m.role==='busDriver' && m.driverAccount===user.id)
        if(linked)data.sessions=data.sessions.filter(s=>s.role!=='admin'||s.id!==linked.id)
      }
      user.suspended=suspended
      user.suspensionChangedAt=time
      if (until!==undefined) user.suspendedUntil=until
      else delete user.suspendedUntil
      if (suspended) user.suspensionReason=reason.trim()
      else delete user.suspensionReason
      audit(data,body,user.suspensionChangedAt)
      const save=()=>storage.write(data,version)
      const reservation=role==='merchant'?'merchant:'+user.profile:role==='driver'?user.owner:riderReservation(user.profile)
      const saved=suspended && protect ? await protect(reservation,false,save) : await save()
      if(saved==='unavailable')return fail('The account is changing. Refresh and try again.',409)
      if(saved)return directory(data)
    }
    return fail('Account changed. Refresh before trying again.',409)
  }
  function linkedDriver(data,member,time) {
    const driver=data.users.find(u=>u.id===member.driverAccount && normalizeEmail(u.email)===normalizeEmail(member.email))
    if(driver && !driver.busAccessHold && !isSuspended(driver,time))return driver
  }
  function teamView(data,security,time) {
    const bookingAccess={},busPasswordTargets={}
    const users=new Map(data.users.map(u=>[u.id,u]))
    for(const member of security.staff??[]) {
      if(member.role!=='busDriver')continue
      const account=users.get(member.driverAccount)
      const linked=account && !account.busAccessHold && normalizeEmail(account.email)===normalizeEmail(member.email)
      if(linked && account.driver.busOnly) {
        busPasswordTargets[member.id]={id:fleetId('driver',account),passwordRevision:account.passwordRevision??0}
      }
      bookingAccess[member.id]=isSuspended(account,time)?'suspended':
        linked && validRecord(account.passwordHash)?'active':'unlinked'
    }
    return {staff:staffDirectory(security),...(Object.keys(bookingAccess).length && {bookingAccess,busPasswordTargets})}
  }
  // Signing out or losing access hides GPS even before the latest fix expires.
  function busVisibility(data) {
    return (owner,session)=>{
      const driver=data.users.find(u=>u.owner===owner)
      const time=now()
      if(!driver || isSuspended(driver,time))return false
      if(driverSessions(data,driver,time).some(s=>trackingSession(s.hash)===session))return true
      if(data.adminSecurity?.scope!==adminId)return false
      const member=data.adminSecurity.staff?.find(m=>m.role==='busDriver' && m.driverAccount===driver.id && normalizeEmail(m.email)===normalizeEmail(driver.email))
      return !!member && data.sessions.some(s=>s.role==='admin' && s.id===member.id &&
        s.until>time && trackingSession(s.hash)===session)
    }
  }
  async function authorize(role,body,request) {
    if(!validSessionKey(role,body.key)) return expired()
    const {data}=await storage.read(false)
    const auth=session(data,role,body,now(),request)
    if (!auth) return expired()
    if(auth.busDriver)return {staffRole:'busDriver',owner:auth.busDriver.owner,driver:auth.busDriver.driver,sessionHash:auth.hash}
    if(auth.staffRole)return {staffRole:auth.staffRole,staffId:auth.staffId}
    // Look up only business contacts in an owner-authorized request. A
    // pending email is never itself a grant of access to a shop.
    if(role==='admin' && ['adminMerchantApplications','reviewMerchantApplication','saveBusiness','approveMerchant','adminServices','saveMarketItem','manageService'].includes(body.action)) {
      return {merchantCandidate(value) {
        const email=normalizeEmail(value)
        if(!email)return {status:'invalid'}
        if(email===admin)return {status:'reserved'}
        const member=records(data,'merchant').find(u=>u.email===email)
        if(!member)return {status:data.riders.some(r=>r.email===email)?'rider':'waiting'}
        if(isSuspended(member,now()))return {status:'suspended'}
        return {status:'registered',id:fleetId('merchant',member),name:member.name,profile:member.profile}
      }}
    }
    if(role==='admin' && body.action==='adminLiveBuses')return {canTrackBus:busVisibility(data)}
    if(role==='admin' && body.action==='adminOverview')return {pendingDocuments:pendingDocuments(data),accountActivity:data.audit}
    const restriction=isSuspended(auth.user,now()) ? {suspended:true} : {}
    if(role==='merchant')return {...restriction,profile:auth.user.profile,name:auth.user.name,merchantEmail:auth.user.email}
    if(role==='rider') {
      const rider={...restriction,owner:auth.user.owner,profile:auth.user.profile,name:auth.user.name}
      if(body.action==='busTickets' && !rider.suspended)rider.canTrackBus=busVisibility(data)
      if(body.action==='status')rider.offerDrivers=()=>dispatchDirectory(data,now())
      return rider
    }
    return auth.user ? {...restriction,owner:auth.user.owner,driver:auth.user.driver,sessionHash:auth.hash,
      ...(body.action==='list' && {offerDrivers:()=>dispatchDirectory(data,now())}),
      sessions:driverSessions(data,auth.user,now())} : {}
  }
  // A linked guest token no longer authorizes direct access to the account's
  // history. The raw token is never needed after registration.
  async function claimed(historyToken) {
    if (!identifier(historyToken)) return false
    const profile=digest('history:'+historyToken)
    const {data}=await storage.read(false)
    return data.riders.some(u=>u.profile===profile)
  }
  function details(role,user,key,time,record,activeToken) {
    const result={key,now:time,expiresAt:record.until}
    if(role==='admin' && user)return respond({...result,staffRole:user.role,name:user.name})
    if (record.cookieHash || record.browserOwner) result.persistent=true
    if (role==='rider'||role==='merchant') return respond({...result,token:user.id,email:user.email,name:user.name,activeToken})
    return respond({...result,...(user&&{token:user.id,driver:user.driver,email:user.email})})
  }
  function issue(data,role,user,time,activeToken,remember,request,adminHandle) {
    const id=user?.id ?? ownerSessionId(data)
    const key=prefixes[role]+random()
    const persistent=remember && role!=='admin'
    const record={hash:persistent?rememberedHash(key):digest(key),role,id,until:time+(role==='admin'?8:24)*hour}
    const browserHash=role==='admin' && !user && ownerBrowserHash(key,adminHandle)
    let secret
    if(browserHash) {
      record.browserOwner=true
      record.hash=browserHash
      record.until=time+rememberedLifetime
    } else if (persistent) {
      // Replace this browser's previous sign-in only after authenticating the
      // new one. Other devices and the other role keep independent sessions.
      const previous=cookieSecret(role,request)
      if (previous) {
        const oldHash=digest(previous)
        data.sessions=data.sessions.filter(s=>s.role!==role || s.cookieHash!==oldHash)
      }
      secret=random()
      record.cookieHash=digest(secret)
      record.until=time+rememberedLifetime
    } else {
      const old=data.sessions.filter(s=>s.id===id && s.role===role && !s.cookieHash && !s.browserOwner)
      if (old.length>=8) data.sessions=data.sessions.filter(s=>s!==old[0])
    }
    data.sessions.push(record)
    const result=details(role,user,key,time,record,activeToken)
    return secret ? setCookie(result,role,request,secret) : result
  }
  async function adminAccess(body,ip,request) {
    const {action,password,newPassword,code}=body
    const login=action==='loginAdmin'
    const readOnly=action==='adminSecurity'||action==='adminTeam'
    if(!admin || !validRecord(adminPassword)) return fail('Admin sign-in is unavailable.',503)
    if(!readOnly && !withinLimit(ip)) return limited()
    if(login && !validPassword(password)) return invalid()
    const authenticator=adminAuthenticator(adminPassword,adminId)
    let checked,matched,replacement
    for(let attempt=0;attempt<6;attempt++) {
      const {data,version}=await storage.read(!readOnly)
      const time=now()
      const auth=!login && session(data,'admin',body,time,request)
      if(!login && (!auth || auth.staffRole))return expired()
      // Existing deployments have no settings. A deliberate rotation of
      // the environment verifier provisions a new administrator identity.
      const security=prepareBusTeam(data)
      const enabled=!!security.totp
      if(action==='adminTeam')return respond({enabled,...teamView(data,security,time)})
      if(readOnly)return respond({enabled})
      const email=normalizeEmail(body.email)
      const member=login && email && email!==admin ? security.staff?.find(m=>normalizeEmail(m.email)===email) : undefined
      // Verify the same account used by the driver app, including its failed-attempt limit.
      // The booking grant is a separate authorization check after password verification.
      const busLogin=login && body.busDriver===true
      const driver=login && email && email!==admin && (busLogin || !member || member.role==='busDriver')
        ? data.users.find(u=>u.email===email) : undefined
      const driverLogin=busLogin || member?.role==='busDriver' || !!driver
      const subject=driver?.id??member?.id??adminId
      data.sessions=data.sessions.filter(s=>s.until>time)
      data.failures=data.failures.filter(f=>f.until>time)
      const failure=data.failures.find(f=>f.id===subject)
      if(failure?.attempts>=8)return limited()
      let accepted=true
      if(action==='confirmAdminTotp') {
        const pending=security.pending
        if(enabled || !pending || pending.sessionHash!==auth.hash || pending.expiresAt<=time) {
          return fail('Setup expired or changed. Start again in this tab.',409)
        }
        accepted=authenticator.check(pending,code,time)
      } else {
        const record=driverLogin ? driver?.passwordHash : login && email!==admin
          ? member?.passwordHash : security.passwordHash ?? adminPassword
        if(!validPassword(password))return fail('Enter your current password.')
        if(matched===undefined || record!==checked) {
          checked=record
          matched=await verify(password,record)
        }
        if(!record)return invalid()
        if(matched && driverLogin) {
          // Do not reveal account status to anyone without valid credentials.
          if(isSuspended(driver,time))return respond({reason:'driverSuspended',error:'Driver account suspended.'},401)
          if(driver.busAccessHold==='revoked')return respond({reason:'busRevoked',error:'Booking access revoked.'},401)
          if(driver.busAccessHold==='review')return respond({reason:'busReview',error:'Owner review required.'},401)
          if(member?.role!=='busDriver' || linkedDriver(data,member,time)!==driver)
            return respond({reason:'bookingAccess',error:'Bus booking access is required.'},401)
        }
        accepted=matched
        if(accepted && enabled && !member) {
          if(login && code===undefined)return respond({requiresCode:true})
          if(action==='startAdminTotp')return fail('Two-step sign-in is already on.',409)
          accepted=authenticator.check(security.totp,code,time)
        }
      }
      let result
      if(!accepted) {
        if(failure)failure.attempts++
        else data.failures.push({id:subject,attempts:1,until:time+5*minute})
        result=login ? invalid() : fail(action==='confirmAdminTotp' ? 'Use a fresh six-digit code from your authenticator.' :
          enabled ? 'Check the current password and enter a fresh authenticator code.' : 'Check the current password.')
      } else if(login) {
        data.failures=data.failures.filter(f=>f.id!==subject)
        result=issue(data,'admin',member,time,undefined,false,request,body.adminHandle)
      } else if(action==='changeBusDriverPassword') {
        // Only dedicated bus accounts are fleet-managed. A booking grant alone
        // must never let the owner change a self-registered ride driver's login.
        const targets=data.users.filter(u=>u.driver.busOnly && fleetId('driver',u)===body.accountId)
        if(targets.length!==1)return fail('Choose a registered bus driver.',404)
        const target=targets[0]
        if(body.revision!==(target.passwordRevision??0))
          return fail('This password changed. Refresh the driver list before trying again.',409)
        if(!validPassword(newPassword) || newPassword===password)
          return fail('Use a separate driver password of 6 to 128 characters.')
        if(!replacement) {
          if(await verify(newPassword,target.passwordHash))return fail('Choose a different driver password.')
          replacement=await passwordRecord(newPassword)
        }
        target.passwordHash=replacement
        target.passwordRevision=body.revision+1
        const members=new Set((security.staff??[]).filter(m=>m.role==='busDriver' &&
          m.driverAccount===target.id).map(m=>m.id))
        data.sessions=data.sessions.filter(s=>!(s.role==='driver' && s.id===target.id) &&
          !(s.role==='admin' && members.has(s.id)))
        data.failures=data.failures.filter(f=>f.id!==adminId && f.id!==target.id && !members.has(f.id))
        result=respond({ok:true,enabled})
      } else if(action==='createStaff'||action==='revokeStaff') {
        const team=security.staff??=[]
        if(action==='createStaff' && body.role==='busDriver') {
          // Bind an existing driver. The owner never enters or copies their password.
          const matches=data.users.filter(user=>fleetId('driver',user)===body.driverId)
          const driver=matches.length===1 && matches[0]
          if(!driver || isSuspended(driver,time) || !validRecord(driver.passwordHash))
            return fail('Choose an active registered driver.',409)
          if(driver.email===admin || team.some(m=>normalizeEmail(m.email)===driver.email || m.driverAccount===driver.id))
            return fail('This driver already has admin panel access.',409)
          delete driver.busAccessHold
          team.push({id:random(),role:'busDriver',driverAccount:driver.id,
            name:driver.driver.name,email:driver.email,createdAt:time})
        } else if(action==='createStaff') {
          const name=riderName(body.name)
          if(!name || !email || typeof body.role!=='string' || !Object.hasOwn(staffActions,body.role)) {
            return fail('Choose a role and enter a name and email address.')
          }
          if(!validPassword(newPassword) || newPassword===password) {
            return fail('Choose a separate staff password of 6 to 128 characters.')
          }
          if(email===admin || team.some(person=>normalizeEmail(person.email)===email))return fail('This admin email is already in use.',409)
          replacement??=await passwordRecord(newPassword)
          team.push({id:random(),name,email,role:body.role,passwordHash:replacement,createdAt:time})
        } else {
          const index=team.findIndex(person=>person.id===body.id)
          if(index<0)return fail('This team member is no longer active.',409)
          const [removed]=team.splice(index,1)
          if(removed.role==='busDriver') {
            const driver=data.users.find(u=>u.id===removed.driverAccount)
            if(driver?.driver.busOnly)driver.busAccessHold='revoked'
          }
          data.sessions=data.sessions.filter(s=>s.role!=='admin' || s.id!==body.id)
        }
        data.adminSecurity=security
        data.failures=data.failures.filter(f=>f.id!==adminId)
        result=respond({ok:true,enabled,...teamView(data,security,time)})
      } else if(action==='startAdminTotp') {
        const {pending,secret}=authenticator.start(auth.hash,time)
        security.pending=pending
        data.adminSecurity=security
        result=respond({secret,expiresAt:pending.expiresAt})
      } else {
        if(action==='changeAdminPassword') {
          if(!validPassword(newPassword))return fail('Use a new password of 6 to 128 characters.')
          if(newPassword===password)return fail('Choose a different password.')
          replacement??=await passwordRecord(newPassword)
          security.passwordHash=replacement
        } else if(action==='confirmAdminTotp') {
          const {sealed,last}=security.pending
          security.totp={sealed,last}
        } else if(action==='disableAdminTotp' && enabled) {
          delete security.totp
        } else return fail('Security settings have changed. Reopen them and try again.',409)
        delete security.pending
        security.ownerSessionId=random()
        data.adminSecurity=security
        data.failures=data.failures.filter(f=>f.id!==adminId)
        data.sessions=data.sessions.filter(s=>s.role!=='admin')
        result=respond({ok:true,enabled:!!security.totp})
      }
      if(accepted && action!=='startAdminTotp')audit(data,body,time,member&&{staffRole:member.role,staffId:member.id})
      // Session issuance, one-time code consumption and failed attempts
      // commit together. A conflicting update must recheck the new state.
      if(await storage.write(data,version))return result
    }
    return fail('Account changed. Refresh and try again.',409)
  }
  async function handle(body,ip,hasTrip,findRide,request,catalog=defaultCatalog,busPlateTaken,protect,hasMerchantHistory) {
    const {action,password,legacyToken}=body
    if (!accountActions.includes(action)) return fail('Invalid account action.')
    if (action==='loginAdmin'||securityActions.includes(action)) return adminAccess(body,ip,request)
    if (garageActions.includes(action)) return garage(body,request,hasTrip,catalog,busPlateTaken,protect)
    const role=roles[action]
    const activating=action==='activateMerchant'
    const signup=action.startsWith('register'),update=action.startsWith('update')
    const logout=action.startsWith('logout'),resume=action.startsWith('resume')
    const remember=body.remember===true && role!=='admin'
    const email=normalizeEmail(body.email)
    const driver=role==='driver' && (signup||update) ? driverDetails(body.driver,catalog) : null
    const gender=signup ? registrationGender(body.gender) : undefined
    const name=riderName(signup && body.name===undefined ? '' : body.name)
    if (!logout && !update && !resume) {
      if (!withinLimit(ip)) return limited()
      if (!email || !validPassword(password)) return signup ? fail('Enter a valid email and a password of 6 to 128 characters.') : invalid()
    }
    if(activating && (!validPassword(body.newPassword)||body.newPassword===password))
      return fail('Choose a different merchant password of 6 to 128 characters.')
    if (role==='driver' && (signup||update) && !driver) return fail('Check your name, vehicle, plate and ride type.')
    if ((role==='rider'||role==='merchant') && (signup||update) && name===null) return fail('Use a first name of up to 40 characters.')
    if (gender===null) return fail('Choose a gender or leave it blank.')
    if (signup && legacyToken!==undefined && (role==='merchant'||!identifier(legacyToken))) return fail('Invalid previous profile.')
    const legacyOwner=signup && legacyToken ? digest(role+':'+legacyToken) : undefined
    const cnic=signup && role==='driver' ? normalizeCNIC(body.cnic) : undefined
    if (cnic==='') return fail('Enter your 13-digit CNIC number.')
    let passwordHash,cnicHash,checkedRecord,matched
    for (let attempt=0;attempt<6;attempt++) {
      // A frequent resume can use a read-only snapshot. For renewal or
      // upgrade, take a fresh version and recheck access before committing.
      const writable=!resume || attempt>0
      const {data,version}=await storage.read(writable)
      const time=now()
      data.sessions=data.sessions.filter(s=>s.until>time)
      data.failures=data.failures.filter(f=>f.until>time)
      let result,removedDocument,editedDriver
      if(resume||logout||update) {
        const auth=session(data,role,body,time,request)
        if(!auth) return expired()
        if(action==='resumeAdmin') {
          if(!auth.record?.browserOwner)return respond({now:time,expiresAt:auth.until,
            ...(auth.staffRole && {staffRole:auth.staffRole,name:auth.name})})
          // Renew only an already-verified owner. Retry on a concurrent
          // logout or security change instead of restoring an old session.
          if(auth.until<=time+rememberedLifetime-hour) {
            if(!writable)continue
            auth.record.until=time+rememberedLifetime
            if(!await storage.write(data,version))continue
          }
          return respond({now:time,expiresAt:auth.record.until,persistent:true})
        }
        if (update && auth.user.driver?.busOnly) return fail('Your bus is assigned on each departure.',403)
        if (update && isSuspended(auth.user,time)) return suspendedAccount()
        if(resume) {
          const {record,user}=auth
          const fresh=record.cookieHash && record.until>time+rememberedLifetime-hour
          if(!fresh && !writable) continue
          const current=role==='rider' ? await findRide({profile:user.profile,owner:user.owner}) : undefined
          if(isSuspended(user,time) && !current && !(role==='driver' && await hasTrip(user.owner))) return suspendedAccount()
          if(record.cookieHash) {
            if(fresh) return details(role,user,body.key,time,record,current?.accountRequest)
            record.until=time+rememberedLifetime
            result=setCookie(details(role,user,body.key,time,record,current?.accountRequest),role,request,cookieSecret(role,request))
          } else {
            // Upgrade a valid short-lived tab session exactly once.
            data.sessions=data.sessions.filter(s=>s!==record)
            result=issue(data,role,user,time,current?.accountRequest,true,request)
          }
        } else if(logout) {
          data.sessions=data.sessions.filter(s=>s.hash!==auth.hash)
          result=respond({ok:true})
          if(auth.record?.cookieHash) setCookie(result,role,request,'')
        } else if(role==='rider') {
          auth.user.name=name
          result=respond({ok:true})
        } else {
          if(await hasTrip(auth.user.owner)) return fail('Finish your current ride before editing your vehicle.',409)
          const previous=auth.user.driver
          if ((auth.user.otherVehicles?.length || body.expectedPlate!==undefined) &&
              previous.plate!==body.expectedPlate) return fail(staleVehicle,409)
          if (plateInUse(data,driver.plate,auth.user) ||
              (plateId(previous.plate)!==plateId(driver.plate) && await busPlateTaken?.(driver.plate)))
            return fail('This number plate is already registered.',409)
          if(auth.user.documents?.vehicle && (plateId(previous.plate)!==plateId(driver.plate) || previous.car!==driver.car)) {
            removedDocument=auth.user.documents.vehicle.id
            delete auth.user.documents.vehicle
          }
          editedDriver=auth.user.owner
          auth.user.driver=driver
          result=respond({driver})
        }
      } else if(role==='merchant' && (signup||activating)) {
        const merchants=data.merchants??=[]
        if(email===admin || merchants.some(u=>u.email===email))
          return fail('Merchant registration unavailable for this email. Sign in if already registered.',409)
        const rider=data.riders.find(u=>u.email===email)
        // Never claim an existing grant by registering the same email. Only
        // an authenticated legacy manager can retain its internal reference.
        if(rider && signup)return fail('This email belongs to a rider. Use a different email, or choose existing merchant setup if you previously managed a business.',409)
        if(rider&&!hasMerchantHistory)return fail('Unable to check previous merchant access.',503)
        const linked=rider && await hasMerchantHistory(rider.profile)
        if(activating) {
          const blocked=rider && data.failures.find(f=>f.id===rider.id)
          if(blocked?.attempts>=8)return limited()
          const verified=await verify(password,linked?rider.passwordHash:undefined)
          if(!linked||!verified) {
            if(!linked)return invalid()
            if(blocked)blocked.attempts++
            else data.failures.push({id:rider.id,attempts:1,until:time+5*minute})
            if(!await storage.write(data,version))continue
            return invalid()
          }
          if(isSuspended(rider,time))return suspendedAccount()
          data.failures=data.failures.filter(f=>f.id!==rider.id)
        }
        passwordHash??=await passwordRecord(activating?body.newPassword:password)
        const user={id:random(),profile:activating?rider.profile:random(),email,name:activating?rider.name:name,
          passwordHash,createdAt:time}
        merchants.push(user)
        result=issue(data,role,user,time,undefined,remember,request)
      } else if(signup && role==='rider') {
        if(records(data,'merchant').some(u=>u.email===email))
          return fail('This email belongs to a merchant. Use a different email for your rider account.',409)
        // Claim the same history and wallet in place, never copy a balance.
        const profile=legacyToken ? digest('history:'+legacyToken) : random()
        const owner=legacyOwner || random()
        if(email===admin || data.riders.some(u=>u.email===email || u.profile===profile || u.owner===owner)) {
          return fail('This email or guest history is already registered. Sign in to your existing account.',409)
        }
        passwordHash??=await passwordRecord(password)
        if(legacyToken && await findRide({profile,owner})) {
          return fail('Finish or cancel your guest ride before linking its history.',409)
        }
        const user={id:random(),profile,owner,email,name,passwordHash,createdAt:time,...(gender && {gender})}
        data.riders.push(user)
        result=issue(data,role,user,time,undefined,remember,request)
      } else if(signup) {
        if(driverTaken(data,email,driver,legacyOwner)) {
          return fail('This email, plate or driver profile is already registered. Sign in to your existing account.',409)
        }
        passwordHash??=await passwordRecord(password)
        if(await busPlateTaken?.(driver.plate))return fail('This number plate is already registered.',409)
        cnicHash??=await passwordRecord('cnic:'+cnic)
        const user=addDriver(data,{email,passwordHash,cnicHash,driver,gender,owner:legacyOwner},time)
        result=issue(data,role,user,time,undefined,remember,request)
      } else {
        const user=records(data,role).find(u=>u.email===email)
        const record=user?.passwordHash
        const id=user?.id
        const blocked=record && data.failures.find(f=>f.id===id)
        if (blocked?.attempts>=8) return limited()
        if (matched===undefined || record!==checkedRecord) {
          checkedRecord=record
          matched=await verify(password,record)
        }
        if(!matched) {
          if(!record) return invalid()
          if(blocked) blocked.attempts++
          else data.failures.push({id,attempts:1,until:time+5*minute})
          result=invalid()
        } else {
          data.failures=data.failures.filter(f=>f.id!==id)
          const current=role==='rider' ? await findRide({profile:user.profile,owner:user.owner}) : undefined
          if(isSuspended(user,time) && !current && !(role==='driver' && await hasTrip(user.owner))) return suspendedAccount()
          result=issue(data,role,user,time,current?.accountRequest,remember,request)
        }
      }
      const save=()=>storage.write(data,version)
      const saved=editedDriver && protect ? await protect(editedDriver,true,save) : await save()
      if(saved==='unavailable')return fail('Finish or release your current ride or delivery before editing your vehicle.',409)
      if(saved) {
        if(removedDocument) await discardDocument(archive,removedDocument)
        return result
      }
    }
    return fail('Account changed. Try again.',409)
  }
  async function referrer(code) {
    const {data}=await storage.read(false)
    const matches=data.riders.filter(r=>identifier(r.profile) && referralCode(r.profile)===code)
    if (matches.length===1 && !isSuspended(matches[0],now())) return matches[0].profile
  }
  return {protectBusPlate:protectBusPlate(storage,now),handle,authorize,claimed,manage,busDrivers,busDriverActive,activeBusDrivers,ridePlateTaken,dispatchDrivers,activeDriver,activeRider,registeredRider,repeatAccess,repeatAccessFor,walletRecipient,documents,referrer,
    offerDrivers,rideAlerts,rideRecipients,retireRideAlerts}
}
