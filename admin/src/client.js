import { tabHandle } from './tab-session.js'
import { defaultCatalog } from '../../shared/catalog.mjs'
export class AccessError extends Error {}

async function request(body) {
  let response, data
  try {
    response=await fetch('/api/admin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),keepalive:body.action==='logoutAdmin',
      credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)})
    data=await response.json()
  } catch {
    if (body.action==='changeBusDriverPassword')
      throw new Error('Couldn’t confirm the password change. Refresh the driver list before trying again.')
    if (['adminSecurity','startAdminTotp','confirmAdminTotp','disableAdminTotp','changeAdminPassword'].includes(body.action)) {
      throw new Error('Couldn’t confirm security settings. Check your account before retrying.')
    }
    throw new Error(['adminOverview','adminLiveRides','adminLiveBuses','adminBusTrips','adminAccounts','adminWallet','loginAdmin','resumeAdmin','adminDocuments','viewDocument'].includes(body.action)?'Couldn’t reach Roam. Check your connection and try again.':'Couldn’t confirm the update. Refresh before trying again.')
  }
  if (response.status===403||response.status===401) {
    if (body.action==='loginAdmin') {
      const messages={
        bookingAccess:'Your driver password is correct. Ask the owner to check your linked account in Admin team.',
        busRevoked:'The fleet owner revoked your booking access. Ask them to restore it under Bus drivers.',
        busReview:'An earlier access change needs review. Ask the owner to choose Grant booking access beside your email under Bus drivers.',
        driverSuspended:'Your driver account is suspended. Contact the fleet owner to restore access.',
      }
      if(Object.hasOwn(messages,data?.reason)) {
        const error=new Error(messages[data.reason])
        error.reason=data.reason
        throw error
      }
      throw new Error(body.code ? 'Check your credentials and use a fresh authenticator code.' :
        body.busDriver ? 'Check your driver email and password. Use the same details as the Roam driver app.' :
        'Check your email and password and try again.')
    }
    throw new AccessError('Your session ended. Sign in again.')
  }
  if (!response.ok) {
    const error=new Error(data?.error||'Dispatch unavailable. Try again shortly.')
    error.status=response.status
    throw error
  }
  return data
}

function accountList(result) {
  if(!Array.isArray(result?.accounts)) throw new Error('Couldn’t verify the account list. Refresh before trying again.')
  const clockOffset=Number.isSafeInteger(result.now)?result.now-Date.now():0
  return result.accounts.map(row=>({...row,clockOffset}))
}
export async function adminAccounts(key) {
  return accountList(await request({action:'adminAccounts',key}))
}
export async function adminRegisterDriver(key,{email,password,gender,cnic,driver}) {
  return accountList(await request({action:'adminRegisterDriver',key,email,password,cnic,...(gender&&{gender}),driver}))
}
export async function setSuspension(key,change) {
  return accountList(await request({...change,action:'setSuspension',key}))
}

const fileTypes = {
  'image/jpeg':[255,216,255],
  'image/png':[137,80,78,71,13,10,26,10],
  'application/pdf':[37,80,68,70,45],
}
export async function adminDocuments(key) {
  const data=await request({action:'adminDocuments',key})
  if (!Array.isArray(data?.documents)||!data.documents.every(item=>
    /^[a-f0-9]{32}$/.test(item?.id)&&['pending','approved','rejected'].includes(item.status)&&
    ['cnic','licence','vehicle'].includes(item.kind)&&Array.isArray(item.files)&&[1,2].includes(item.files.length)&&
    item.files.every(f=>Object.hasOwn(fileTypes,f?.type)&&Number.isSafeInteger(f.size)&&f.size>0))) {
    throw new Error('Couldn’t verify the driver documents. Refresh to try again.')
  }
  return data.documents
}
export async function viewDocument(key,id,index,file) {
  const result=await request({action:'viewDocument',key,id,index})
  try {
    if (result?.type!==file.type||typeof result.data!=='string'||!Object.hasOwn(fileTypes,file.type)) throw new Error()
    const binary=atob(result.data)
    if (binary.length!==file.size||!fileTypes[file.type].every((n,i)=>binary.charCodeAt(i)===n)) throw new Error()
    return new Blob([Uint8Array.from(binary,c=>c.charCodeAt(0))],{type:file.type})
  } catch {
    throw new Error('File type or size did not match the submitted document. Refresh before trying again.')
  }
}

function walletMatches(data,accountId) {
  return data?.accountId===accountId &&
    [data.walletBalanceCents,data.walletReservedCents].every(n=>Number.isSafeInteger(n)&&n>=0)
}
export async function adminWallet(key,accountId) {
  const data=await request({action:'adminWallet',key,accountId})
  if (!walletMatches(data,accountId)) throw new Error('Couldn’t verify this rider’s wallet. Refresh the balance.')
  return data
}
export async function adminCreditWallet(key,credit) {
  const data=await request({...credit,action:'adminCreditWallet',key})
  const item=data?.credit
  if (!walletMatches(data,credit.accountId)||data.ok!==true||item?.id!==credit.id||
    item.riderId!==credit.accountId||item.method!=='admin'||item.status!=='confirmed'||
    item.amountCents!==credit.amountCents||typeof item.reference!=='string'||!item.reference) {
    throw new Error('Couldn’t verify this top-up.')
  }
  return data
}

export async function securitySettings(key,action='adminSecurity',fields={}) {
  const result=await request({...fields,key,action})
  if (action==='startAdminTotp') {
    if (typeof result?.secret!=='string'||!/^[A-Z2-7]{32}$/.test(result.secret)) throw new Error('Couldn’t start setup. Try again.')
    return {secret:result.secret}
  }
  if (typeof result?.enabled!=='boolean'||(action!=='adminSecurity'&&result.ok!==true)) {
    throw new Error('Couldn’t verify your settings. Reopen Security and try again.')
  }
  return {enabled:result.enabled}
}

export async function loginAdmin(email,password,code,busDriver=false) {
  const started=Date.now()
  const auth=await request({action:'loginAdmin',email,password,code,tabSession:navigator.cookieEnabled!==false,rememberOwner:!busDriver,...(busDriver&&{busDriver:true})})
  if(auth?.requiresCode===true)return {requiresCode:true}
  return sessionInfo(auth,started)
}

export async function resumeAdmin(key) {
  const started=Date.now()
  const result=await request({action:'resumeAdmin',key})
  return sessionInfo({...result,key},started)
}

function sessionInfo(auth,started) {
  if(typeof auth?.key!=='string'||(!tabHandle(auth.key)&&!/^as_[a-f0-9]{64}$/.test(auth.key))||
     !Number.isSafeInteger(auth.now)||!Number.isSafeInteger(auth.expiresAt)||auth.expiresAt<=auth.now) {
    throw new Error('Couldn’t start your session. Sign in again.')
  }
  if(auth.staffRole!==undefined && !['verification','support','finance','busDriver'].includes(auth.staffRole))throw new Error('Unknown admin role.')
  return {key:auth.key,until:started+(auth.expiresAt-auth.now),
    persistent:auth.persistent===true && !auth.staffRole && tabHandle(auth.key),...(auth.staffRole && {staffRole:auth.staffRole,name:auth.name})}
}

export async function manageTeam(key,action='adminTeam',fields={}) {
  const result=await request({...fields,key,action})
  if(typeof result?.enabled!=='boolean'||!Array.isArray(result.staff)||(action!=='adminTeam'&&result.ok!==true)) {
    throw new Error('Couldn’t verify the team. Reopen Admin team and check the list.')
  }
  return result
}
export async function busDriverRequest(body) {
  try {
    return await request(body)
  } catch(error) {
    if(error instanceof AccessError)error.status=401
    throw error
  }
}

export async function staffQueue(key,role) {
  if(role==='busDriver')return // The booking panel loads its own live departure list.
  const result=role==='verification' ? {documents:await adminDocuments(key)} : await request({action:'staffQueue',key})
  if((role==='support'&&!Array.isArray(result?.driverReports))
    ||(role==='finance'&&(!Array.isArray(result?.payments)||!Array.isArray(result?.topUps)))) {
    throw new Error('Couldn’t load your review queue.')
  }
  return {...result,catalog:defaultCatalog}
}

export function logoutAdmin(key) {
  // Always discard the local session, including when leaving while offline.
  void request({action:'logoutAdmin',key}).catch(()=>{})
}

function isCatalog(value) {
  return Number.isSafeInteger(value?.revision)&&value.revision>=0&&Array.isArray(value.categories)&&
    value.categories.length>=defaultCatalog.categories.length&&value.categories.every((c,i)=>c?.id===i&&
      typeof c.title==='string'&&Number.isInteger(c.template)&&!!defaultCatalog.categories[c.template])
}

export async function overview(key) {
  const result=await request({action:'adminOverview',key})
  if (!Number.isSafeInteger(result?.now)||![result.rides,result.drivers,result.payments,result.cases].every(Array.isArray)) {
    throw new Error('Fleet data is unavailable. Refresh to try again.')
  }
  if(result.catalog===undefined) result.catalog=defaultCatalog
  if(!isCatalog(result.catalog)) throw new Error('Ride categories are unavailable. Refresh to try again.')
  return result
}
export async function decide(key,decision) {
  const result=await request({...decision,key})
  if(decision.action==='saveDuesLimit' && result?.ok!==true) {
    throw new Error('Couldn’t confirm the dues limit. Refresh Drivers before trying again.')
  }
  if(decision.action==='publishBulletin' || decision.action==='clearBulletin') {
    const cleared=decision.action==='clearBulletin'
    if(result?.ok!==true || (cleared?result.bulletin!==null:!result.bulletin?.id || result.bulletin.audience!==decision.audience)) {
      throw new Error('Couldn’t verify the broadcast. Refresh before trying again.')
    }
    return {bulletin:result.bulletin}
  }
  if(decision.action==='reviewDriverPass' && result?.ok!==true) {
    throw new Error('Couldn’t verify the driver pass decision. Refresh before trying again.')
  }
  if(decision.action==='reviewPayout' && result?.ok!==true) {
    throw new Error('Couldn’t verify the payout decision. Refresh and check the request before retrying.')
  }
  if(decision.action==='saveRules') {
    if(!isCatalog(result?.catalog)||result.catalog.revision<=decision.revision||!result.catalog.rules)throw new Error('Refresh and check the saved settings.')
    return {catalog:result.catalog}
  }
  if(decision.action==='saveCategoryPrograms') {
    const {catalog}=result??{}
    if(!isCatalog(catalog)||catalog.revision!==decision.revision+1||
        catalog.categories[decision.vehicle]?.id!==decision.vehicle) {
      throw new Error('Refresh the categories to confirm the saved rewards and promos.')
    }
    return {catalog}
  }
  if(decision.action==='saveCategory') {
    const saved=result?.catalog?.categories?.[decision.category.id]
    const fares=decision.category.intercityFares
    const stored=saved?.intercityFares??{}
    if(!isCatalog(result?.catalog)||result.catalog.revision<=decision.revision||!saved||
      (decision.category.intercityEligible!==undefined && decision.category.intercityEligible!==saved.intercityEligible)||
      (fares && (Object.keys(fares).length!==Object.keys(stored).length || Object.keys(fares).some(pair=>stored[pair]!==fares[pair])))||
      ['riderCounterSeconds','driverOfferSeconds'].some(key=>decision.category[key]!==undefined&&
        (saved[key]??null)!==decision.category[key])) {
      throw new Error('Couldn’t confirm the update. Refresh the categories before trying again.')
    }
    return {catalog:result.catalog}
  }
  if(decision.action==='saveTopUpAccounts') {
    if(!Number.isSafeInteger(result?.accounts?.revision)||result.accounts.revision<=decision.accounts.revision) {
      throw new Error('Couldn’t verify the account update. Refresh before trying again.')
    }
    return {accounts:result.accounts}
  }
  if((decision.action==='reviewTopUp'||decision.action==='reviewCashTopUp') && result?.ok!==true) {
    throw new Error('Couldn’t verify the decision. Refresh the top-ups before trying again.')
  }
  if(['reviewDriverReport','reviewPassengerReport','setGuestBlock','reviewDocument'].includes(decision.action) && result?.ok!==true) {
    throw new Error('Couldn’t verify this decision. Refresh before trying again.')
  }
  if(decision.action==='adminRefundRide' || (decision.action==='reviewCase' && decision.expectedRefundCents>0)) {
    const credit=result?.credit
    if (credit?.method!=='refund' || credit.status!=='confirmed' ||
        credit.amountCents!==(decision.amountCents??decision.expectedRefundCents) ||
        (decision.action==='adminRefundRide' && (result.ok!==true || credit.rideId!==decision.id))) {
      throw new Error('Couldn’t confirm the refund. Refresh the ride and check wallet history.')
    }
  }
  if(decision.action==='adminFinish' && (result?.id!==decision.id || result?.status!=='completed')) {
    throw new Error('Couldn’t verify completion. Refresh the rides list before trying again.')
  }
  return {}
}
export async function adminEndOtp(key,id) {
  const started=Date.now()
  const result=await request({action:'adminEndOtp',id,key})
  if(typeof result?.otp!=='string'||!/^\d{6}$/.test(result.otp)||!Number.isSafeInteger(result.now)||
    !Number.isSafeInteger(result.expiresAt)||result.expiresAt<=result.now||result.expiresAt-result.now>300000) {
    throw new Error('Couldn’t get a valid admin OTP. Regenerate the code.')
  }
  return {otp:result.otp,deadline:started+(result.expiresAt-result.now)}
}


export async function liveRides(key) {
  const result=await request({action:'adminLiveRides',key})
  if(!Number.isSafeInteger(result?.now) || !Array.isArray(result.rides) || !Array.isArray(result.drivers)) {
    throw new Error('Couldn’t load live rides. Refresh to try again.')
  }
  return result
}
export async function assignDriver(key,{id,driverId,expectedVersion,expectedPlate,mode}) {
  const result=await request({action:'adminAssignDriver',key,id,driverId,expectedVersion,expectedPlate,mode})
  if(result?.ok!==true)throw new Error('Check Live rides to confirm the assignment.')
  return result
}
export async function withdrawDriverOffer(key,{id,expectedVersion}) {
  const result=await request({action:'adminWithdrawOffer',key,id,expectedVersion})
  if(result?.ok!==true)throw new Error('Check Live rides to confirm the withdrawal.')
  return result
}

export async function busTrips(key,change={action:'adminBusTrips'}) {
  const result=await request({...change,key})
  if(!Number.isSafeInteger(result?.now)||!Array.isArray(result.drivers)||!Array.isArray(result.trips)||
    (result.buses!==undefined && !Array.isArray(result.buses))||
    !result.trips.every(t=>Array.isArray(t.stops)&&t.stops.length>=2&&Array.isArray(t.tickets))) {
    throw new Error('Couldn’t verify the bus schedule. Refresh before trying again.')
  }
  return {...result,buses:result.buses??[],receivedAt:performance.now()}
}

export function busPayroll(key,fields={}) {
  return request({action:'adminBusPayroll',...fields,key})
}
export function driverRewards(key,fields={}) {
  return request({action:'adminRewards',...fields,key})
}
export function incidents(key,fields={}) {
  return request({action:'adminIncidents',...fields,key})
}

export async function liveBuses(key) {
  const result=await request({action:'adminLiveBuses',key})
  if(!Number.isSafeInteger(result?.now) || !Array.isArray(result.trips) ||
    !result.trips.every(t=>Array.isArray(t.stops)&&t.stops.length>=2))
    throw new Error('Couldn’t verify bus locations. Refresh the map.')
  return result
}

export const serviceRequest=body=>request(body)
