import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Copy, KeyRound, ShieldCheck } from 'lucide-react'
import { AccessError, securitySettings } from './client.js'
import { Dialog } from './Dialog.jsx'
import './security.css'

const titles={
  menu:'Account security',password:'Change password',start:'Set up authenticator',
  confirm:'Verify authenticator',disable:'Turn off two-step sign-in',
}
const operations={password:'changeAdminPassword',start:'startAdminTotp',confirm:'confirmAdminTotp',disable:'disableAdminTotp'}
const buttons={password:'Save password',start:'Show setup key',confirm:'Turn on two-step sign-in',disable:'Turn off two-step sign-in'}

export function Security({access,logout,close}) {
  const [enabled,setEnabled]=useState()
  const [mode,setMode]=useState('menu')
  const [secret,setSecret]=useState('')
  const [copy,setCopy]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [retry,setRetry]=useState(0)
  const working=useRef(false)
  useEffect(()=>{
    let active=true
    securitySettings(access).then(result=>{if(active)setEnabled(result.enabled)}).catch(e=>{
      if(!active)return
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    })
    return ()=>{active=false}
  },[access,retry])
  useEffect(()=>{
    if(!secret)return
    const timer=setTimeout(()=>{
      setSecret('')
      setMode('start')
      setError('Setup timed out. Enter your password to get a new key.')
    },10*60_000)
    return ()=>clearTimeout(timer)
  },[secret])
  function open(section) {
    setMode(section)
    setSecret('')
    setError('')
    setCopy('')
  }
  async function submit(event) {
    event.preventDefault()
    if(working.current)return
    const form=event.currentTarget
    const {password,newPassword,repeat,code}=Object.fromEntries(new FormData(form))
    if(mode==='password' && (newPassword.trim().length<6 || newPassword!==repeat)) {
      setError(newPassword!==repeat?'The new passwords don’t match.':'Use at least six characters excluding leading and trailing spaces.')
      return
    }
    form.reset()
    setError('')
    working.current=true
    setBusy(true)
    try {
      const result=await securitySettings(access,operations[mode],{password,newPassword,code})
      if(mode==='start') {
        setSecret(result.secret)
        setMode('confirm')
        return
      }
      setSecret('')
      const message=mode==='password'?'Password updated.':result.enabled?'Two-step sign-in is on.':'Two-step sign-in is off.'
      logout(message+(result.enabled?' Sign in again with a new code from your authenticator.':' Sign in again to continue.'),true)
    } catch(e) {
      if(e instanceof AccessError) logout(e.message)
      else setError(e.message)
    } finally {
      working.current=false
      setBusy(false)
    }
  }
  async function copyKey() {
    try {
      await navigator.clipboard.writeText(secret)
      setCopy('Key copied. Clear your clipboard after setup.')
    } catch {setCopy('Select the key and copy it manually.')}
  }
  return <Dialog title={titles[mode]} busy={busy} close={()=>{if(!working.current)close()}}>
    <div className="account-security">
      {mode==='menu' ? <>
        {enabled===undefined ? error ? <button className="secondary" onClick={()=>{setError('');setRetry(n=>n+1)}}>Retry</button>
          : <p role="status">Loading security settings…</p>
        : <>
          <button className="security-option" onClick={()=>open('password')}>
            <KeyRound size={21}/><span>Change password<small>Verify your current password to update it.</small></span><ChevronRight size={18}/>
          </button>
          <button className="security-option" onClick={()=>open(enabled?'disable':'start')}>
            <ShieldCheck size={21}/><span>Two-step sign-in <b className={enabled?'enabled':''}>{enabled?'On':'Off'}</b>
              <small>{enabled?'Turn off authenticator codes.':'Set up an authenticator app for sign-in.'}</small>
            </span><ChevronRight size={18}/>
          </button>
        </>}
      </> : <form key={mode} onSubmit={submit} onChange={()=>setError('')} aria-busy={busy}>
        {mode==='start'&&<p>Enter your password to generate a private setup key. Two-step sign-in starts only after you verify a code.</p>}
        {mode==='disable'&&<p>After this change, your email and password alone will let you sign in.</p>}
        {mode==='confirm' ? <>
          <p>Add a time-based account called <strong>Roam Admin</strong> in your authenticator app. Enter this key manually and use the six-digit code shown in the app.</p>
          <div className="security-key">
            <code>{secret}</code>
            <button type="button" className="secondary" onClick={copyKey} disabled={busy}><Copy size={15}/>Copy setup key</button>
            {copy&&<p role="status">{copy}</p>}
          </div>
          <p>Finish within 10 minutes. Keep a private backup of the key to restore access if you lose your device.</p>
        </> : <label>Current password
          <input type="password" name="password" autoComplete="current-password" minLength={6} maxLength={128} required disabled={busy}/>
        </label>}
        {mode==='password'&&<>
          <label>New password
            <input type="password" name="newPassword" autoComplete="new-password" minLength={6} maxLength={128} placeholder="At least 6 characters" required disabled={busy}/>
          </label>
          <label>Confirm new password
            <input type="password" name="repeat" autoComplete="new-password" minLength={6} maxLength={128} required disabled={busy}/>
          </label>
        </>}
        {(mode==='confirm'||enabled)&&<label>Authenticator code
          <input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" placeholder="Enter a fresh 6-digit code" required disabled={busy}/>
        </label>}
        {mode!=='start'&&<p>Saving signs you out of all admin sessions.</p>}
        <div className="security-buttons">
          <button type="button" className="secondary" disabled={busy} onClick={()=>open('menu')}>Back</button>
          <button type="submit" className="primary" disabled={busy}>{busy?'Checking…':buttons[mode]}</button>
        </div>
      </form>}
      {error&&<div className="form-error" role="alert">{error}</div>}
    </div>
  </Dialog>
}
