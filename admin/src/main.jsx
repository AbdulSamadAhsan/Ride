import { usePasswordVisibility } from '../../src/PasswordField.jsx'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ArrowRight, ArrowUpRight, BusFront, ChevronDown, Eye, EyeOff, LoaderCircle, LockKeyhole, Mail, MapPin, ShieldCheck } from 'lucide-react'
import { MapArt } from './MapArt.jsx'
import { StaffDashboard } from './Team.jsx'
import { Dashboard } from './Dashboard.jsx'
import { Brand } from './Brand.jsx'
import { loginAdmin, logoutAdmin, overview, staffQueue } from './client.js'
import './base.css'
import './dashboard.css'

const BusWorkspace=lazy(()=>import('./BusWorkspace.jsx'))

function SignIn({start,message}) {
  const [busDriver,setBusDriver]=useState(()=>location.hash==='#bus-driver')
  const [denied,setDenied]=useState('')
  const [busy,setBusy]=useState(false)
  const [visible,setVisible]=usePasswordVisibility()
  const [needsCode,setNeedsCode]=useState(false)
  const code=useRef(null)
  const [error,setError]=useState('')
  const email=useRef(null)
  const password=useRef(null)
  const sequence=useRef(0)
  useEffect(()=>{
    const clear=()=>{
      sequence.current++
      if(password.current) password.current.value=''
      setNeedsCode(false)
      setVisible(false)
      setBusy(false)
    }
    window.addEventListener('pagehide',clear)
    return ()=>{sequence.current++;window.removeEventListener('pagehide',clear)}
  },[])
  function switchRole(bus) {
    if(busy || bus===busDriver)return
    setBusDriver(bus)
    setNeedsCode(false)
    setDenied('')
    setError('')
    setVisible(false)
    password.current.value=''
    history.replaceState(null,'',bus?'#bus-driver':location.pathname+location.search)
  }
  async function submit(event) {
    event.preventDefault()
    if(busy) return
    const version=++sequence.current
    setError('')
    setDenied('')
    setBusy(true)
    setVisible(false)
    const attempt=loginAdmin(email.current.value.trim(),password.current.value,code.current?.value,busDriver)
    if(code.current)code.current.value=''
    let auth
    try {
      auth=await attempt
      if(auth.requiresCode) {
        if(version===sequence.current) {
          setNeedsCode(true)
          setBusy(false)
        }
        return
      }
      if(password.current)password.current.value=''
      if (version!==sequence.current) return logoutAdmin(auth.key)
      const data=auth.staffRole?await staffQueue(auth.key,auth.staffRole):await overview(auth.key)
      if (version!==sequence.current) return logoutAdmin(auth.key)
      start({...auth,data})
    } catch(e) {
      if(auth) logoutAdmin(auth.key)
      if(version!==sequence.current) return
      if(password.current)password.current.value=''
      setDenied(e.reason||'')
      setError(e.message)
      setBusy(false)
      if(!e.reason)password.current?.focus()
    }
  }
  return <main className="signin">
    <div className="map-side">
      <MapArt/>
      <Brand/>
      <div className="location"><MapPin size={16}/>Islamabad, Pakistan</div>
    </div>
    <div className="login-pane">
      <a className="roam-link" href="https://roam-city-rides.vercel.app/" target="_blank" rel="noopener noreferrer">Open Roam <ArrowUpRight size={17}/></a>
      <section className="login-box">
        <div className="shield">{busDriver?<BusFront size={30}/>:<ShieldCheck size={30} strokeWidth={1.9}/>}</div>
        <h1>{busDriver?'Bus driver sign in':'Admin sign in'}</h1>
        <div className="login-role" role="group" aria-label="Sign in as">
          <button type="button" disabled={busy} aria-pressed={!busDriver} onClick={()=>switchRole(false)}>Fleet staff</button>
          <button type="button" disabled={busy} aria-pressed={busDriver} onClick={()=>switchRole(true)}>Bus driver</button>
        </div>
        <p>{busDriver?'Use your Roam driver email and password to manage assigned bookings.':'Sign in with your fleet owner or team credentials.'}</p>
        <form onSubmit={submit} onChange={()=>{setError('');setDenied('')}} aria-busy={busy}>
          <label htmlFor="email">Email address</label>
          <div className={'login-input'+(error&&!denied?' invalid':'')}>
            <Mail size={19} aria-hidden/>
            <input type="email" id="email" name="email" ref={email} placeholder="Enter your email address" required readOnly={busy} onChange={()=>setNeedsCode(false)}
              maxLength={254} autoComplete="username" autoCapitalize="none" spellCheck={false} aria-describedby={error?'signin-error':undefined}/>
          </div>
          <label htmlFor="password">Password</label>
          <div className={'login-input'+(error&&!denied?' invalid':'')}>
            <LockKeyhole size={19} aria-hidden/>
            <input type={visible?'text':'password'} id="password" name="password" ref={password} placeholder="Enter your password" required readOnly={busy}
              minLength={6} maxLength={128} autoCapitalize="none" autoComplete="current-password" spellCheck={false} aria-describedby={error?'signin-error':undefined}/>
            <button type="button" className="icon" disabled={busy} aria-label={visible?'Hide password':'Show password'}
              onClick={()=>setVisible(!visible)}>{visible?<EyeOff size={19}/>:<Eye size={19}/>}</button>
          </div>
          {needsCode && <>
            <label htmlFor="admin-code">Authenticator code</label>
            <div className="login-input">
              <ShieldCheck size={19} aria-hidden/>
              <input id="admin-code" name="code" ref={code} inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
                autoComplete="one-time-code" placeholder="6 digits from your app" autoFocus required readOnly={busy}/>
            </div>
          </>}
          {error?<p id="signin-error" className="form-error" role="alert">{error}</p>:message&&<p className="timeout" role="status">{message}</p>}
          {['bookingAccess','busRevoked','busReview'].includes(denied)&&<a className="driver-login-link" href="https://roam-city-rides.vercel.app/#bus-driver">
            Open the regular driver panel <ArrowUpRight size={16}/>
          </a>}
          <button className="primary login-btn" type="submit" disabled={busy}>
            {busy?<><LoaderCircle className="spin" size={19}/> Signing in…</>:<>Sign in <ArrowRight size={20}/></>}
          </button>
        </form>
        <details>
          <summary>Need help signing in? <ChevronDown size={16}/></summary>
          <p>Dedicated bus drivers can sign in with their existing driver email and password. Other staff should use their fleet credentials.</p>
        </details>
      </section>
      <footer><LockKeyhole size={14}/>Restricted to authorized fleet staff</footer>
    </div>
  </main>
}
function App() {
  const [session,setSession]=useState()
  const [message,setMessage]=useState('')
  const revoked=useRef(false)
  const logout=(reason='',alreadyRevoked=false)=>{
    revoked.current=alreadyRevoked
    setSession(undefined)
    setMessage(reason)
  }
  useEffect(()=>{
    if(!session) return
    const limit=20*60_000
    let last=Date.now()
    const check=()=>{
      if(Date.now()<session.until&&Date.now()-last<limit) return true
      logout('Session expired. Sign in again to continue.')
      return false
    }
    const active=()=>{if(check()) last=Date.now()}
    const leave=()=>flushSync(()=>logout())
    const expires=window.setTimeout(check,Math.max(0,session.until-Date.now()))
    const timer=window.setInterval(check,10000)
    window.addEventListener('pointerdown',active,true)
    window.addEventListener('keydown',active,true)
    document.addEventListener('visibilitychange',check)
    window.addEventListener('pagehide',leave)
    return ()=>{
      if(!revoked.current)logoutAdmin(session.key)
      revoked.current=false
      clearTimeout(expires)
      clearInterval(timer)
      window.removeEventListener('pointerdown',active,true)
      window.removeEventListener('keydown',active,true)
      document.removeEventListener('visibilitychange',check)
      window.removeEventListener('pagehide',leave)
    }
  },[session])
  if (!session) return <SignIn start={setSession} message={message}/>
  if (session.staffRole==='busDriver') return <Suspense fallback={<p role="status">Loading bus bookings…</p>}>
    <BusWorkspace session={session} logout={logout}/>
  </Suspense>
  if (session.staffRole) return <StaffDashboard session={session} logout={logout}/>
  return <Dashboard access={session.key} initial={session.data} logout={logout}/>
}
createRoot(document.getElementById('root')).render(<App/>)
