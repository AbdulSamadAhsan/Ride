import { usePasswordVisibility } from './PasswordField.jsx'
import {tr} from './language.mjs'
import { useState } from 'react'
import { ArrowRight, Eye, EyeOff, LockKeyhole, LogOut, Mail, Pencil, UserRound } from 'lucide-react'
import { AccountRating } from './Rating.jsx'
import { Avatar } from './Avatar.jsx'
import { GenderSelect } from './GenderSelect.jsx'
import { Modal } from './Shared.jsx'
import { currentRider, hasGuestHistory, registerRider, signInRider, signOutRider } from './rider-session.js'

export function RiderAccount({merchant=false,inline=false,initialMode,profile,active,close,edit,viewRide}) {
  const account=currentRider()
  const [register,setRegister]=useState(initialMode==='register')
  const [hasHistory]=useState(()=>!account && hasGuestHistory())
  const [link,setLink]=useState(false)
  const [name,setName]=useState()
  const [visible,setVisible]=usePasswordVisibility()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const displayName=name ?? (link?profile.name:'')

  function mode(next) {
    if (busy || next===register) return
    setRegister(next)
    setVisible(false)
    setError('')
  }

  async function submit(event) {
    event.preventDefault()
    if (busy || active || account) return
    const form=new FormData(event.currentTarget)
    const email=String(form.get('email')??'').trim()
    const password=String(form.get('password')??'')
    if (password.trim().length<6 || password.length>128) return setError('Use 6 to 128 characters. Spaces at the beginning and end don’t count toward the minimum.')
    setError('')
    setVisible(false)
    setBusy(true)
    try {
      if (register) await registerRider(email,password,displayName.trim(),link,form.get('gender'))
      else await signInRider(email,password)
    } catch(reason) {
      setError(reason instanceof Error ? reason.message : 'Couldn’t connect. Please try again.')
    } finally {setBusy(false)}
  }

  async function signOut() {
    if (busy) return
    setError('')
    setBusy(true)
    try {await signOutRider()}
    catch (reason) {setError(reason instanceof Error ? reason.message : 'Couldn’t sign out. Please try again.')}
    finally {setBusy(false)}
  }

  const content=<>
    {account ? <div className="ra-details">
      <div className="ra-identity">
        <Avatar name={profile.name} photo={profile.photo} size={48}/>
        <div><strong dir="auto">{profile.name || 'Rider'}</strong><span>{account.email}</span></div>
      </div>
      <AccountRating riderId={account.id}/>
      {active && <p>Your ride will continue if you sign out. Sign back in with this account to return to it.</p>}
      <button className="secondary" disabled={busy} onClick={edit}><Pencil size={17}/>{tr('Edit profile')}</button>
      <button className="ra-plain" disabled={busy} onClick={signOut}><LogOut size={17}/>{tr(busy?'Signing out…':'Sign out')}</button>
      {error && <p role="alert" className="error">{error}</p>}
    </div> : active ? <div className="ra-details">
      <p>You have an active guest ride. Once it ends, you can sign in or register and link your guest history.</p>
      <button className="primary" onClick={viewRide}>View active ride <ArrowRight size={18}/></button>
      {!inline&&<button className="ra-plain" onClick={edit}>Edit guest profile</button>}
    </div> : <>
      <div className="ra-modes" role="group" aria-label={merchant?"Merchant account options":"Rider account options"}>
        <button type="button" aria-pressed={!register} aria-label="Sign in with an existing account" disabled={busy} onClick={()=>mode(false)}>{tr('Sign in')}</button>
        <button type="button" aria-pressed={register} disabled={busy} onClick={()=>mode(true)}>{tr('Register')}</button>
      </div>
      <form className="ra-form" aria-busy={busy} onSubmit={submit} onChange={()=>setError('')}>
        {merchant&&!inline&&<p>Use the email on file with the fleet admin. The same Roam account works for rides and merchant access.</p>}
        <p>{tr('You’ll stay signed in on this browser. Sign out if you’re using a shared device.')}</p>
        <label>{tr('Email address')}
          <span className="ra-field"><Mail size={18} aria-hidden/>
            <input name="email" type="email" required readOnly={busy} maxLength={254} autoComplete="username"
              placeholder="you@example.com" autoCapitalize="none" spellCheck={false}/>
          </span>
        </label>
        <div className="ra-password">
          <label htmlFor="rider-password">{tr('Password')}</label>
          <div className="ra-field"><LockKeyhole size={18} aria-hidden/>
            <input id="rider-password" name="password" key={register?'new':'current'} type={visible?'text':'password'}
              placeholder={tr(register?'At least 6 characters':'Enter your password')} required readOnly={busy} minLength={6} maxLength={128}
              autoComplete={register?'new-password':'current-password'} autoCapitalize="none" spellCheck={false}/>
            <button type="button" aria-label={visible?'Hide password':'Show password'} disabled={busy} onClick={()=>setVisible(!visible)}>
              {visible?<EyeOff size={18}/>:<Eye size={18}/>}
            </button>
          </div>
        </div>
        {register && <>
          <label>{tr('First name')} <span className="ra-optional">{tr('(optional)')}</span>
            <span className="ra-field"><UserRound size={18} aria-hidden/>
              <input name="name" autoComplete="given-name" value={displayName} onChange={e=>setName(e.target.value)}
                readOnly={busy} maxLength={40} placeholder={tr('First name')}/>
            </span>
          </label>
          <GenderSelect disabled={busy}/>
          {hasHistory && <label className="ra-link">
            <input type="checkbox" checked={link} disabled={busy} onChange={e=>setLink(e.target.checked)}/>
            <span>Link my guest rides and wallet
              <small>Only link this browser’s history if it’s yours. Saved places and plans stay on this device.</small>
            </span>
          </label>}
        </>}
        {error && <p role="alert" className="error">{tr(error)}</p>}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? register?'Creating account…':'Signing in…' : tr(register?'Create account':'Sign in')}
          {!busy && <ArrowRight size={18} aria-hidden/>}
        </button>
      </form>
      {!inline&&<button type="button" className="ra-plain" disabled={busy} onClick={close}>Continue as guest</button>}
    </>}
  </>
  return inline?content:<Modal title={merchant?(register?'Merchant registration':'Merchant sign in'):'Rider account'} close={()=>{if (!busy) close()}}>{content}</Modal>
}
