import {useEffect,useState} from 'react'
import {ArrowRight,Mail,UserRound} from 'lucide-react'
import {dispatch} from './dispatch.js'
import {deviceKey,deviceSession,forgetDevice,rememberDevice} from './device-session.mjs'
import {PasswordField} from './PasswordField.jsx'

const current=()=>deviceSession('merchant')
const changed='roam-merchant-session'

function clearSession(key) {
  if(current()?.key!==key)return
  forgetDevice('merchant',key)
  window.dispatchEvent(new Event(changed))
}

export async function merchantRequest(account,body) {
  if(current()?.key!==account.key)throw new Error('Merchant account changed. Refresh the page.')
  try {
    return await dispatch({kind:'merchant',...body,merchantId:account.token,merchantKey:account.key})
  } catch(e) {
    if(e.status===401)clearSession(account.key)
    throw e
  }
}

export async function signOutMerchant({token,key}) {
  try {await dispatch({action:'logoutMerchant',token,key})}
  finally {clearSession(key)}
}

// The merchant page only restores its own role. A rider can keep a live
// trip open in another tab while a different person manages the business.
export function useMerchantSession() {
  const [state,setState]=useState(()=>({loading:!!current()}))
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    let version=0
    async function resume(renew=false) {
      const n=++version
      const handle=current()
      if(!handle)return setState({})
      if(!renew)setState({loading:true})
      try {
        const result=await dispatch({action:'resumeMerchant',...handle})
        if(n!==version||current()?.key!==handle.key)return
        setState({account:result})
      } catch(e) {
        if(n!==version||current()?.key!==handle.key)return
        if(e.status===401||e.status===403) {
          forgetDevice('merchant',handle.key)
          setState({error:e.message})
        }else if(!renew)setState({retry:true,error:e.message})
      }
    }
    const reset=event=>{
      if(event.type==='storage'&&event.key!==null&&event.key!==deviceKey('merchant'))return
      resume()
    }
    const restore=event=>{if(event.persisted)resume()}
    window.addEventListener('storage',reset)
    window.addEventListener(changed,reset)
    window.addEventListener('pageshow',restore)
    const timer=setInterval(()=>resume(true),60*60*1000)
    resume()
    return ()=>{
      version++
      clearInterval(timer)
      window.removeEventListener('storage',reset)
      window.removeEventListener(changed,reset)
      window.removeEventListener('pageshow',restore)
    }
  },[attempt])
  return {...state,refresh:()=>retry(n=>n+1)}
}

export function MerchantAccount() {
  const [mode,choose]=useState('login')
  const [busy,setBusy]=useState(false)
  const [error,fail]=useState('')
  const register=mode==='register',activate=mode==='activate'
  function change(next) {
    choose(next)
    fail('')
  }
  async function submit(e) {
    e.preventDefault()
    if(busy)return
    const form=new FormData(e.currentTarget)
    setBusy(true)
    fail('')
    try {
      const result=await dispatch({action:mode+'Merchant',email:form.get('email').trim(),password:form.get('password'),
        ...(register&&{name:form.get('name').trim()}),...(activate&&{newPassword:form.get('newPassword')}),remember:true})
      try {rememberDevice('merchant',result)}
      catch {
        await signOutMerchant(result).catch(()=>{})
        throw new Error('Allow browser storage before signing in.')
      }
      window.dispatchEvent(new Event(changed))
    } catch(e){fail(e.message)}
    finally{setBusy(false)}
  }
  return <>
    <h2>{activate?'Existing merchant setup':register?'Register as merchant':'Merchant sign in'}</h2>
    <p>{activate?'Previously managed a business with a rider login? Confirm it once and set a new merchant password. Your rider password stays the same.':
      register?'Use a different email from your rider account. Your business needs admin approval before opening.':
        'Use your merchant account to manage your business. Rider sign-in is separate.'}</p>
    <div className="ra-modes" role="group" aria-label="Merchant account options">
      <button disabled={busy} aria-pressed={mode==='login'} onClick={()=>change('login')}>Sign in</button>
      <button disabled={busy} aria-pressed={register} onClick={()=>change('register')}>Register</button>
    </div>
    <form className="ra-form" aria-busy={busy} onSubmit={submit} onChange={()=>fail('')}>
      <label>Email address<span className="ra-field"><Mail size={18}/>
        <input type="email" autoComplete="username" autoCapitalize="none" required name="email" maxLength={254} placeholder="you@example.com" readOnly={busy}/>
      </span></label>
      <PasswordField key={mode} busy={busy} label={activate?'Current rider password':'Merchant password'} name="password" required minLength={6} maxLength={128}
        placeholder={register?'At least 6 characters':'Enter your password'} autoComplete={register?'new-password':'current-password'}/>
      {activate&&<PasswordField busy={busy} name="newPassword" label="New merchant password" required minLength={6} maxLength={128} autoComplete="new-password" placeholder="At least 6 characters"/>}
      {register&&<label>First name (optional)<span className="ra-field"><UserRound size={18}/>
        <input name="name" autoComplete="given-name" maxLength={40} placeholder="First name" readOnly={busy}/>
      </span></label>}
      {error&&<p role="alert" className="error">{error}</p>}
      <button className="primary" type="submit" disabled={busy}>{busy?'Please wait…':activate?'Set merchant password':register?'Create merchant account':'Sign in'}<ArrowRight size={18}/></button>
    </form>
    {!activate&&<button className="ra-plain" type="button" disabled={busy} onClick={()=>change('activate')}>Previously used a rider login? Set up access</button>}
  </>
}
