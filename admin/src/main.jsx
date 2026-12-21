import { usePasswordVisibility } from '../../src/PasswordField.jsx'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ArrowRight, ArrowUpRight, BusFront, ChevronDown, Eye, EyeOff, LoaderCircle, LockKeyhole, Mail, MapPin, ShieldCheck } from 'lucide-react'
import { MapArt } from './MapArt.jsx'
import { StaffDashboard } from './Team.jsx'
import { Dashboard } from './Dashboard.jsx'
import { Brand } from './Brand.jsx'
import { clearTab, inactive, ownerKey, readTab, saveTab } from './tab-session.js'
import { AccessError, loginAdmin, logoutAdmin, overview, resumeAdmin, staffQueue } from './client.js'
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
      start(auth)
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
        {!busDriver&&<p className="owner-note">Fleet owners stay signed in on this browser. Sign out before leaving a shared device.</p>}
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
  const [pending,setPending]=useState(readTab)
  const [session,setSession]=useState()
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  const last=useRef(0)
  const current=useRef(pending?.key)
  const expired='Session expired. Sign in again to continue.'

  function start(auth) {
    const last=Date.now()
    current.current=auth.key
    saveTab(auth.key,last,auth.persistent)
    setMessage('')
    setError('')
    setPending({key:auth.key,last,persistent:auth.persistent,auth})
  }
  function logout(reason='',alreadyRevoked=false) {
    const key=session?.key??pending?.key
    if(!key || key!==current.current)return
    current.current=undefined
    clearTab(key)
    setSession(undefined)
    setPending(undefined)
    setError('')
    setMessage(reason)
    if(!alreadyRevoked)logoutAdmin(key)
  }

  useEffect(()=>{
    if(!pending)return
    let cancelled=false
    async function restore() {
      if(!pending.persistent && inactive(pending.last))return logout(expired)
      try {
        const auth=pending.auth??await resumeAdmin(pending.key)
        if(cancelled)return
        const data=auth.staffRole?await staffQueue(auth.key,auth.staffRole):await overview(auth.key)
        if(cancelled)return
        if((!auth.persistent && (!pending.last || inactive(pending.last))) || Date.now()>=auth.until)return logout(expired)
        last.current=pending.last
        setSession({...auth,data})
        setPending(undefined)
      } catch(e) {
        if(cancelled)return
        if(e instanceof AccessError)return logout(e.message)
        setError(e.message)
      }
    }
    void restore()
    return ()=>{cancelled=true}
  },[pending])

  useEffect(()=>{
    // Never cache a visible dashboard in browser history. Returning from
    // that cache needs the same server check as a fresh page load.
    function hide() {
      current.current=undefined
      flushSync(()=>{
        setSession(undefined)
        setPending(undefined)
        setError('')
      })
    }
    function show(event) {
      if(!event.persisted)return
      const saved=readTab()
      current.current=saved?.key
      setPending(saved)
    }
    window.addEventListener('pagehide',hide)
    window.addEventListener('pageshow',show)
    return ()=>{
      window.removeEventListener('pagehide',hide)
      window.removeEventListener('pageshow',show)
    }
  },[])

  useEffect(()=>{
    const saved=session??pending
    if(!saved?.persistent)return
    function changed(event) {
      if(event.storageArea===localStorage && (event.key===ownerKey || event.key===null) &&
        localStorage.getItem(ownerKey)!==saved.key)logout('Signed out in another tab.',true)
    }
    window.addEventListener('storage',changed)
    return ()=>window.removeEventListener('storage',changed)
  },[session,pending])

  useEffect(()=>{
    if(!session)return
    if(session.persistent) {
      // A long-running tab renews the cookie even without navigation.
      // A connection failure is retried and never treated as a logout.
      let stopped=false,busy=false,checked=Date.now()
      async function renew() {
        if(document.hidden || busy || Date.now()-checked<24*60*60_000)return
        busy=true
        try {
          const result=await resumeAdmin(session.key)
          if(stopped)return
          if(!result.persistent)return logout(expired)
          checked=Date.now()
        } catch(e) {
          if(!stopped && e instanceof AccessError)logout(e.message)
        } finally {busy=false}
      }
      const timer=window.setInterval(renew,60*60_000)
      document.addEventListener('visibilitychange',renew)
      window.addEventListener('online',renew)
      return ()=>{
        stopped=true
        clearInterval(timer)
        document.removeEventListener('visibilitychange',renew)
        window.removeEventListener('online',renew)
      }
    }
    const check=()=>{
      if(Date.now()<session.until&&!inactive(last.current))return true
      logout(expired)
      return false
    }
    const active=()=>{
      if(!check())return
      last.current=Date.now()
      saveTab(session.key,last.current)
    }
    const expires=window.setTimeout(check,Math.max(0,session.until-Date.now()))
    const timer=window.setInterval(check,10000)
    window.addEventListener('pointerdown',active,true)
    window.addEventListener('keydown',active,true)
    document.addEventListener('visibilitychange',check)
    return ()=>{
      clearTimeout(expires)
      clearInterval(timer)
      window.removeEventListener('pointerdown',active,true)
      window.removeEventListener('keydown',active,true)
      document.removeEventListener('visibilitychange',check)
    }
  },[session])

  if(pending)return <main className="admin-restore">
    <Brand/>
    {error?<>
      <p role="alert">{error}</p>
      <button className="primary" onClick={()=>{setError('');setPending({...pending})}}>Try again</button>
      <button className="secondary" onClick={()=>logout()}>Sign out</button>
    </>:<p role="status"><LoaderCircle className="spin" size={18}/> Loading your dashboard…</p>}
  </main>
  if (!session) return <SignIn start={start} message={message}/>
  if (session.staffRole==='busDriver') return <Suspense fallback={<p role="status">Loading bus bookings…</p>}>
    <BusWorkspace session={session} logout={logout}/>
  </Suspense>
  if (session.staffRole) return <StaffDashboard session={session} logout={logout}/>
  return <Dashboard access={session.key} initial={session.data} logout={logout}/>
}
createRoot(document.getElementById('root')).render(<App/>)
