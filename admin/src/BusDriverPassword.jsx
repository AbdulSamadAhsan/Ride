import { useEffect, useRef, useState } from 'react'
import { BusFront, KeyRound } from 'lucide-react'
import { AccessError, securitySettings } from './client.js'
import { Dialog } from './Dialog.jsx'
import './security.css'

export function BusDriverPassword({account,access,logout,close,changed}) {
  const [enabled,setEnabled]=useState()
  const [retry,setRetry]=useState(0)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const sending=useRef(false)
  useEffect(()=>{
    let active=true
    securitySettings(access).then(result=>{
      if(active)setEnabled(result.enabled)
    }).catch(e=>{
      if(!active)return
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    })
    return ()=>{active=false}
  },[access,retry])
  async function submit(event) {
    event.preventDefault()
    if(sending.current||enabled===undefined)return
    const form=event.currentTarget
    const fields=new FormData(form)
    const newPassword=fields.get('newPassword'),password=fields.get('password')
    if(newPassword.trim().length<6)return setError('Use at least 6 characters, excluding spaces at either end.')
    if(newPassword!==fields.get('confirm'))return setError('The new passwords do not match.')
    if(newPassword===password)return setError('Choose a password different from your owner password.')
    sending.current=true
    setBusy(true)
    setError('')
    form.reset()
    try {
      await securitySettings(access,'changeBusDriverPassword',{
        accountId:account.id,revision:account.passwordRevision??0,
        password,newPassword,...(enabled&&{code:fields.get('code')}),
      })
      changed('Password changed for '+account.email+'. The driver must sign in again.')
    } catch(e) {
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    } finally {
      sending.current=false
      setBusy(false)
    }
  }
  return <Dialog title="Change bus driver password" busy={busy} close={()=>{if(!sending.current)close()}}>
    <div className="account-security">
      <div className="bus-password-driver">
        <BusFront size={22} aria-hidden/>
        <div><strong dir="auto">{account.name}</strong><p dir="ltr">{account.email}</p></div>
      </div>
      <p>This changes the driver’s password on both Roam and Roam Admin. They will be signed out on all devices. Bookings and access permissions stay the same.</p>
      {enabled===undefined ? error?
        <button className="secondary" onClick={()=>{setError('');setRetry(n=>n+1)}}>Retry</button>:
        <p role="status">Checking security settings…</p>:
        <form autoComplete="off" onSubmit={submit} aria-busy={busy} onChange={()=>setError('')}>
          <label>New driver password
            <input type="password" name="newPassword" minLength={6} maxLength={128} required
              readOnly={busy} autoComplete="new-password" placeholder="At least 6 characters"/>
          </label>
          <label>Confirm driver password
            <input type="password" name="confirm" minLength={6} maxLength={128} required
              readOnly={busy} autoComplete="new-password"/>
          </label>
          <label>Your owner password
            <input type="password" name="password" minLength={6} maxLength={128} required
              readOnly={busy} autoComplete="current-password"/>
          </label>
          {enabled&&<label>Authenticator code
            <input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code"
              required readOnly={busy} placeholder="Fresh 6-digit code"/>
          </label>}
          <div className="security-buttons">
            <button className="secondary" type="button" onClick={close} disabled={busy}>Cancel</button>
            <button className="primary" type="submit" disabled={busy}><KeyRound size={16} aria-hidden/>
              {busy?'Updating…':'Change password'}
            </button>
          </div>
        </form>}
      {error&&<div role="alert" className="form-error">{error}</div>}
    </div>
  </Dialog>
}
