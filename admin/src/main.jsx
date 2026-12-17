import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ArrowRight, ArrowUpRight, ChevronDown, Eye, EyeOff, LoaderCircle, LockKeyhole, Mail, MapPin, ShieldCheck } from 'lucide-react'
import { MapArt } from './MapArt.jsx'
import { Dashboard } from './Dashboard.jsx'
import { Brand } from './Brand.jsx'
import { loginAdmin, logoutAdmin, overview } from './client.js'
import './base.css'
import './dashboard.css'

function SignIn({start,message}) {
  const [busy,setBusy]=useState(false)
  const [visible,setVisible]=useState(false)
  const [error,setError]=useState('')
  const email=useRef(null)
  const password=useRef(null)
  const sequence=useRef(0)
  useEffect(()=>{
    const clear=()=>{
      sequence.current++
      if(password.current) password.current.value=''
      setVisible(false)
      setBusy(false)
    }
    window.addEventListener('pagehide',clear)
    return ()=>{sequence.current++;window.removeEventListener('pagehide',clear)}
  },[])
  async function submit(event) {
    event.preventDefault()
    if(busy) return
    const version=++sequence.current
    setError('')
    setBusy(true)
    setVisible(false)
    const attempt=loginAdmin(email.current.value.trim(),password.current.value)
    password.current.value=''
    let auth
    try {
      auth=await attempt
      if (version!==sequence.current) return logoutAdmin(auth.key)
      const data=await overview(auth.key)
      if (version!==sequence.current) return logoutAdmin(auth.key)
      start({...auth,data})
    } catch(e) {
      if(auth) logoutAdmin(auth.key)
      if(version!==sequence.current) return
      setError((e).message)
      setBusy(false)
      password.current?.focus()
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
        <div className="shield"><ShieldCheck size={30} strokeWidth={1.9}/></div>
        <h1>Admin sign in</h1>
        <p>Access the Roam Pakistan fleet dashboard.</p>
        <form onSubmit={submit} onChange={()=>setError('')} aria-busy={busy}>
          <label htmlFor="email">Email address</label>
          <div className={'login-input'+(error?' invalid':'')}>
            <Mail size={19} aria-hidden/>
            <input type="email" id="email" name="email" ref={email} placeholder="Enter your admin email" required readOnly={busy}
              maxLength={254} autoComplete="username" autoCapitalize="none" spellCheck={false} aria-describedby={error?'signin-error':undefined}/>
          </div>
          <label htmlFor="password">Password</label>
          <div className={'login-input'+(error?' invalid':'')}>
            <LockKeyhole size={19} aria-hidden/>
            <input type={visible?'text':'password'} id="password" name="password" ref={password} placeholder="Enter your password" required readOnly={busy}
              minLength={6} maxLength={128} autoCapitalize="none" autoComplete="current-password" spellCheck={false} aria-describedby={error?'signin-error':undefined}/>
            <button type="button" className="icon" disabled={busy} aria-label={visible?'Hide password':'Show password'}
              onClick={()=>setVisible(!visible)}>{visible?<EyeOff size={19}/>:<Eye size={19}/>}</button>
          </div>
          {error?<p id="signin-error" className="form-error" role="alert">{error}</p>:message&&<p className="timeout" role="status">{message}</p>}
          <button className="primary login-btn" type="submit" disabled={busy}>
            {busy?<><LoaderCircle className="spin" size={19}/> Signing in…</>:<>Sign in <ArrowRight size={20}/></>}
          </button>
        </form>
        <details>
          <summary>Need help signing in? <ChevronDown size={16}/></summary>
          <p>Use the admin email and password provided by your fleet owner. Contact them if you need help restoring access.</p>
        </details>
      </section>
      <footer><LockKeyhole size={14}/>Restricted to authorized fleet staff</footer>
    </div>
  </main>
}
function App() {
  const [session,setSession]=useState()
  const [message,setMessage]=useState('')
  const logout=(reason='')=>{setSession(undefined);setMessage(reason)}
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
      logoutAdmin(session.key)
      clearTimeout(expires)
      clearInterval(timer)
      window.removeEventListener('pointerdown',active,true)
      window.removeEventListener('keydown',active,true)
      document.removeEventListener('visibilitychange',check)
      window.removeEventListener('pagehide',leave)
    }
  },[session])
  if (!session) return <SignIn start={setSession} message={message}/>
  return <Dashboard access={session.key} initial={session.data} logout={logout}/>
}
createRoot(document.getElementById('root')).render(<App/>)
