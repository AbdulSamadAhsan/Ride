import {tr} from './language.mjs'
import {useEffect, useState} from 'react'
import {dispatch, DispatchError} from './dispatch.js'
import {deviceKey, deviceSession, forgetDevice} from './device-session.mjs'
import {loadDriver, rememberAccount, restoreAccount, signOut} from './profiles.js'
import {endRiderSession, riderSession, startRiderSession} from './rider-scope.mjs'
import {ConnectionNotice,ServiceNotice} from './ServiceNotice.jsx'
import {Logo} from './Shared.jsx'

const day=86_400_000
function hasLogin() {
  return !!(deviceSession('rider') || deviceSession('driver') || riderSession() || restoreAccount())
}

// The device entry stores only an account ID and a handle. Revalidate the matching
// HttpOnly cookie before displaying private data in a new or restored tab.
// Sessions from older versions can be upgraded once while still valid.
async function resume(role,renewOnly) {
  const device=deviceSession(role)
  const rider=role==='rider' ? riderSession() : undefined
  const driver=role==='driver' ? restoreAccount() : null
  if (rider?.persistent && rider.key!==device?.key) endRiderSession(rider.key)
  const previous=rider && !rider.persistent ? {key:rider.key,token:rider.id} :
    driver && !driver.persistent ? {key:driver.key,token:driver.token} : undefined
  const handle=device ?? previous
  if (!handle) return
  // Don't reinstall an old account after logout or a login in another tab.
  const unchanged=()=>deviceSession(role)?.key===device?.key
  const started=Date.now()
  try {
    if (role==='rider') {
      const result=await dispatch({action:'resumeRider',...handle})
      if (!unchanged() || renewOnly) return
      startRiderSession({id:result.token,key:result.key,name:result.name,email:result.email,
        persistent:result.persistent,until:started+(result.expiresAt-result.now)},result.activeToken,false,true)
    } else {
      const result=await dispatch({action:'resumeDriver',...handle})
      if (!unchanged() || renewOnly) return
      const current={...result,expiresAt:started+(result.expiresAt-result.now),
        driver:{...loadDriver(result.token),...result.driver}}
      if (!rememberAccount(current,true) && !restoreAccount()) throw new Error('Allow browser storage to continue.')
    }
  } catch (error) {
    if (!unchanged()) return
    if (!(error instanceof DispatchError) || ![401,403].includes(error.status)) throw error
    forgetDevice(role,handle.key)
    if (role==='rider') endRiderSession(handle.key)
    else {
      signOut(handle.key)
      window.dispatchEvent(new Event('roam-driver-session'))
    }
    if (error.status===403) return role
  }
}

export function RememberedAccounts({children}) {
  const [phase,setPhase]=useState(()=>hasLogin()?'loading':'ready')
  const [attempt,retry]=useState(0)
  const [restricted,setRestricted]=useState('')
  const [checking,setChecking]=useState(false)
  useEffect(()=>{
    let version=0
    let retryTimer
    let busy=false
    let lastCheck=Date.now()
    let failures=0
    const verify=async (renewOnly=false)=>{
      clearTimeout(retryTimer)
      retryTimer=undefined
      busy=true
      const request=++version
      if (!renewOnly) {
        setChecking(true)
        setPhase(p=>p==='retry' || p==='outage' ? p : 'loading')
      }
      try {
        const blocked=await Promise.all([resume('rider',renewOnly),resume('driver',renewOnly)])
        if (request!==version) return
        if (blocked.some(Boolean)) setRestricted(blocked.filter(Boolean).map(role=>role==='driver'?'Driver':'Rider').join(' and ')+' access is suspended. Contact Roam support for a review.')
        failures=0
        lastCheck=Date.now()
        if (!renewOnly) setPhase('ready')
      } catch (error) {
        // A network or storage outage isn't a logout. Preserve both handles.
        if (request!==version) return
        if (!renewOnly) setPhase(error instanceof DispatchError && error.status>=500 ? 'outage' : 'retry')
        retryTimer=window.setTimeout(()=>verify(renewOnly),Math.min(120000,15000*2**failures++))
      } finally {
        if (request===version) {busy=false;setChecking(false)}
      }
    }
    const storage=(event)=>{
      // When the last account signs out in another tab there is no request
      // to wait for. Drop the cached dashboard even if React batches renders.
      if ((event.key===null || event.key===deviceKey('driver')) && !deviceSession('driver')) {
        signOut()
        window.dispatchEvent(new Event('roam-driver-session'))
      }
      if (event.key===null || event.key===deviceKey('rider') || event.key===deviceKey('driver')) void verify()
    }
    const show=(event)=>{if(event.persisted) void verify()}
    const renew=()=>{if (!document.hidden && !busy && !retryTimer && Date.now()-lastCheck>=day) void verify(true)}
    const online=()=>{if (retryTimer!==undefined) void verify()}
    if (hasLogin()) void verify()
    else setPhase('ready')
    const interval=window.setInterval(renew,3600000)
    window.addEventListener('storage',storage)
    window.addEventListener('pageshow',show)
    window.addEventListener('online',online)
    document.addEventListener('visibilitychange',renew)
    return ()=>{
      version++
      clearInterval(interval)
      clearTimeout(retryTimer)
      window.removeEventListener('storage',storage)
      window.removeEventListener('pageshow',show)
      window.removeEventListener('online',online)
      document.removeEventListener('visibilitychange',renew)
    }
  },[attempt])

  if (phase==='ready') return <>
    <ConnectionNotice/>
    {restricted && <div role="alert" className="account-restriction">{restricted}<button onClick={()=>setRestricted('')}>Dismiss</button></div>}
    {children}
  </>
  if (phase==='outage' || phase==='retry') return <ServiceNotice server={phase==='outage'} checking={checking} retry={()=>retry(n=>n+1)}/>
  return <main className="account-restore">
    <Logo/><p role="status">{tr('Restoring your account…')}</p>
  </main>
}
