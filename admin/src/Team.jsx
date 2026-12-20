import { PasswordField } from '../../src/PasswordField.jsx'
import { useEffect, useRef, useState } from 'react'
import { LogOut, Plus, RefreshCw } from 'lucide-react'
import { BusDriverPassword } from './BusDriverPassword.jsx'
import { Brand } from './Brand.jsx'
import { Dialog } from './Dialog.jsx'
import { Records } from './Records.jsx'
import { DriverReview } from './DriverReview.jsx'
import { Review } from './Review.jsx'
import { AccessError, adminAccounts, decide, manageTeam, staffQueue } from './client.js'
import './security.css'

const roles={
  busDriver:{name:'Bus driver',scope:'Manage assigned departures, check tickets, sell walk-in seats and cancel unboarded bookings with wallet refunds.'},
  verification:{name:'Verification',pages:['Driver documents'],scope:'Inspect and approve or reject pending driver documents.'},
  support:{name:'Support',pages:['Driver reports'],scope:'Review pending driver reports and reply to riders.'},
  finance:{name:'Finance',pages:['Payments','Wallet top-ups'],scope:'Confirm or reject pending driver payments and rider top-up requests.'},
}

function DriverChoice({access,staff,logout}) {
  const [drivers,setDrivers]=useState()
  const [error,setError]=useState('')
  useEffect(()=>{
    let active=true
    adminAccounts(access).then(accounts=>{
      if(!active)return
      setDrivers(accounts.filter(a=>a.role==='driver'&&!a.suspended&&!staff.some(m=>m.email===a.email))
        .sort((a,b)=>Number(!!b.busOnly)-Number(!!a.busOnly)||a.name.localeCompare(b.name)))
    }).catch(e=>{
      if(!active)return
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    })
    return ()=>{active=false}
  },[access,staff])
  return <>
    <label>Driver account
      <select required name="driverId" defaultValue="">
        <option value="" disabled>{drivers?'Choose a driver':'Loading drivers…'}</option>
        {drivers?.map(d=><option key={d.id} value={d.id}>{d.name} · {d.email}{d.busOnly?' · Bus driver':''}</option>)}
      </select>
    </label>
    {error&&<p role="alert">{error}</p>}
    {drivers?.length===0?<p>No eligible drivers. Register a driver under Bus drivers or check their existing team access.</p>:
      <p>The driver signs in here with their existing driver email and password. They can only manage their own assigned bus trips.</p>}
  </>
}

export function Team({access,close,logout,busesOnly=false,refreshAccounts,driver}) {
  const [passwordTarget,setPasswordTarget]=useState()
  const [data,setData]=useState()
  const initial=busesOnly?'busDriver':'verification'
  const [role,setRole]=useState(initial)
  const members=data?.staff.filter(m=>!busesOnly||m.role==='busDriver')
  const [edit,setEdit]=useState(driver?{driver}:undefined)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [retry,setRetry]=useState(0)
  const submitting=useRef(false)
  useEffect(()=>{
    let active=true
    manageTeam(access).then(result=>{if(active)setData(result)}).catch(e=>{
      if(!active)return
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    })
    return ()=>{active=false}
  },[access,retry])
  function choose(member) {
    setEdit(member)
    setNotice('')
    setError('')
    setRole(initial)
  }
  async function submit(event) {
    event.preventDefault()
    if(submitting.current)return
    const form=event.currentTarget
    const fields=Object.fromEntries(new FormData(form))
    submitting.current=true
    setBusy(true)
    setError('')
    form.querySelectorAll('input[data-password-field],input[name=code]').forEach(field=>{field.value=''})
    try {
      const next=await manageTeam(access,edit.id?'revokeStaff':'createStaff',{...fields,id:edit.id})
      setData(next)
      refreshAccounts?.()
      setNotice(edit.id?'Access revoked. Their admin sessions are closed.':role==='busDriver'?
        'Booking access granted. The driver can now sign in here with their driver credentials.':'Team member added. Share the sign-in details privately.')
      setEdit(undefined)
    } catch(e) {
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    } finally {
      submitting.current=false
      setBusy(false)
    }
  }
  if(passwordTarget)return <BusDriverPassword account={passwordTarget} access={access} logout={logout}
    close={()=>setPasswordTarget(undefined)}
    changed={message=>{
      setNotice(message)
      setPasswordTarget(undefined)
      setData(undefined)
      setRetry(n=>n+1)
      refreshAccounts?.()
    }}/>
  return <Dialog title={!edit?(busesOnly?'Bus driver access':'Admin team'):edit.id?'Revoke access':busesOnly?'Grant booking access':'Add team member'} busy={busy} close={()=>{if(!submitting.current)close()}}>
    <div className="account-security">
      {!data ? error ? <button className="secondary" onClick={()=>{setError('');setRetry(n=>n+1)}}>Retry</button>
        : <p role="status">Loading team…</p>
      : !edit ? <>
        <p>{busesOnly?'Dedicated bus drivers get booking access automatically. Grant access here for a driver under review or to restore access after revocation. Revoking only affects this admin site.':'Choose a role for each team member. Only the owner can manage the team and security settings.'}</p>
        <button className="primary" onClick={()=>choose({})}><Plus size={17}/>{busesOnly?'Grant booking access':'Add team member'}</button>
        {notice&&<p role="status">{notice}</p>}
        {!members.length&&<p>{busesOnly?'No bus drivers have panel access yet.':'No team members yet.'}</p>}
        {members.map(member=><div className="team-row" key={member.id}>
          <div><strong dir="auto">{member.name}</strong><p>{member.email}</p><small>{roles[member.role].name}</small>
            {data.bookingAccess?.[member.id]==='active'&&<p>Booking access active · Use the driver's password.</p>}
            {data.bookingAccess?.[member.id]==='suspended'&&<p>Sign-in paused. Review this account under Bus drivers.</p>}
            {data.bookingAccess?.[member.id]==='unlinked'&&<p>Account link needs review. Revoke this role, then grant it to the current driver account.</p>}
          </div>
          <div className="team-actions">
            {data.busPasswordTargets?.[member.id]&&<button className="secondary" aria-haspopup="dialog"
              aria-label={'Change password for '+member.email} onClick={()=>{
                setError('')
                setPasswordTarget({...data.busPasswordTargets[member.id],name:member.name,email:member.email})
              }}>Change password</button>}
            <button className="secondary" aria-label={'Revoke access for '+member.email} onClick={()=>choose(member)}>Revoke</button>
          </div>
        </div>)}
      </> : <form onSubmit={submit} aria-busy={busy}>
        {edit.id ? <p>End all admin sessions for <strong>{edit.email}</strong> and remove their access?</p> : <>

          <label>Role<select name="role" value={role} onChange={e=>setRole(e.target.value)}>
            {Object.entries(roles).filter(([key])=>!busesOnly||key==='busDriver').map(([key,item])=><option value={key} key={key}>{item.name}</option>)}
          </select></label>
          <p>{roles[role].scope}</p>
          {role==='busDriver'&&edit.driver?<div className="access-summary">
            <strong dir="auto">{edit.driver.name}</strong>
            <p>{edit.driver.email}</p>
            <p>Allow this driver to manage assigned departures in Roam Admin.</p>
            <input type="hidden" name="driverId" value={edit.driver.id}/>
          </div>:role==='busDriver'?<DriverChoice access={access} staff={data.staff} logout={logout}/>:<>
          <label>Full name<input name="name" autoComplete="off" maxLength={40} required/></label>
          <label>Staff email<input name="email" autoComplete="off" type="email" maxLength={254} required/></label>
          <PasswordField label="Staff password" name="newPassword" autoComplete="new-password" minLength={6} maxLength={128}
            placeholder="At least 6 characters" required disabled={busy}/>
          <p>This member signs in with their own email and password. Keep your owner credentials private.</p>
          </>}
        </>}
        <PasswordField label="Your owner password" name="password" required autoComplete="current-password" minLength={6} maxLength={128} disabled={busy}/>
        {data.enabled&&<label>Authenticator code<input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
          autoComplete="one-time-code" required placeholder="Fresh 6-digit code"/></label>}
        <div className="security-buttons">
          <button type="button" disabled={busy} className="secondary" onClick={()=>choose(undefined)}>Back</button>
          <button type="submit" disabled={busy} className="primary">{busy?'Saving…':edit.id?'Revoke access':role==='busDriver'?'Grant access':'Create account'}</button>
        </div>
      </form>}
      {error&&<div role="alert" className="form-error">{error}</div>}
    </div>
  </Dialog>
}

export function StaffDashboard({session,logout}) {
  const {staffRole,key,name}=session
  const role=roles[staffRole]
  const [page,setPage]=useState(role.pages[0])
  const [data,setData]=useState(session.data)
  const [selected,setSelected]=useState()
  const [loading,setLoading]=useState(false)
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  const version=useRef(0)
  async function refresh() {
    const attempt=++version.current
    setLoading(true)
    try {
      const result=await staffQueue(key,staffRole)
      if(attempt!==version.current)return
      setData(result)
      setError('')
    } catch(e) {
      if(attempt!==version.current)return
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    } finally {if(attempt===version.current)setLoading(false)}
  }
  useEffect(()=>{
    if(selected)return
    const update=()=>{if(!document.hidden)void refresh()}
    const timer=setInterval(update,60000)
    document.addEventListener('visibilitychange',update)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',update)}
  },[selected])
  async function save(decision) {
    try {await decide(key,decision)}
    catch(e) {
      if(e instanceof AccessError)logout(e.message)
      else throw e
      return
    }
    setSelected(undefined)
    setMessage('Decision saved.')
    await refresh()
  }
  function close(){setSelected(undefined);void refresh()}
  return <div className="staff-app">
    <header><Brand/><button onClick={()=>logout()}><LogOut size={18}/>Sign out</button></header>
    <main>
      <p dir="auto">{name} · {role.name}</p>
      <div className="staff-title"><h1>{page}</h1>
        <button className="icon" aria-label="Refresh queue" onClick={refresh} disabled={loading}><RefreshCw size={18}/></button>
      </div>
      <p>{role.scope}</p>
      {role.pages.length>1&&<div className="staff-tabs">{role.pages.map(item=>
        <button key={item} aria-pressed={page===item} className={item===page?'primary':'secondary'} onClick={()=>{setMessage('');setPage(item)}}>{item}</button>)}</div>}
      {message&&<div role="status" className="flash">{message}</div>}
      {error&&<div role="alert" className="form-error">{error}</div>}
      <Records key={page} page={page} data={data} documents={data.documents} loading={loading}
        select={selection=>{setMessage('');setSelected(selection)}}/>
    </main>
    {selected&&(selected.kind==='review'?
      <Review entry={selected.item} save={save} close={close}/>:
      <DriverReview selection={selected} access={key} logout={logout} save={save} close={close}/>)}
  </div>
}
