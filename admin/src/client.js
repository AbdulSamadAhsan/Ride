import { defaultCatalog } from '../../shared/catalog.mjs'
export class AccessError extends Error {}

async function request(body) {
  let response, data
  try {
    response=await fetch('/api/admin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),keepalive:body.action==='logoutAdmin',
      credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000)})
    data=await response.json()
  } catch {
    throw new Error(['adminOverview','adminAccounts','adminWallet','loginAdmin'].includes(body.action)?'Couldn’t reach Roam. Check your connection and try again.':'Couldn’t confirm the update. Refresh before trying again.')
  }
  if (response.status===403||response.status===401) {
    if (body.action==='loginAdmin') throw new Error('Check your admin email and password and try again.')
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
  return result.accounts
}
export async function adminAccounts(key) {
  return accountList(await request({action:'adminAccounts',key}))
}
export async function setSuspension(key,change) {
  return accountList(await request({...change,action:'setSuspension',key}))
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

export async function loginAdmin(email,password) {
  const started=Date.now()
  const auth=await request({action:'loginAdmin',email,password})
  if(typeof auth?.key!=='string'||!/^as_[a-f0-9]{64}$/.test(auth.key)||
     !Number.isSafeInteger(auth.now)||!Number.isSafeInteger(auth.expiresAt)||auth.expiresAt<=auth.now) {
    throw new Error('Couldn’t start your session. Sign in again.')
  }
  return {key:auth.key,until:started+(auth.expiresAt-auth.now)}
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
  if(decision.action==='saveCategory') {
    if(!isCatalog(result?.catalog)||result.catalog.revision<=decision.revision||!result.catalog.categories[decision.category.id]) {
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
