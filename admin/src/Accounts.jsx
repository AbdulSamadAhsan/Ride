import { useEffect, useRef, useState } from 'react'
import { BusFront, CarFront, ChevronLeft, ChevronRight, CircleAlert, Inbox, LoaderCircle, Search, SquareCheck, UserRound, UserRoundPlus, Wallet, X } from 'lucide-react'
import { AccessError, adminAccounts, setSuspension } from './client.js'
import { pickupFields, pickupTimestamp } from '../../shared/pakistan-time.mjs'
import { Dialog } from './Dialog.jsx'
import { busDriverRef, matches, money, ref, stamp } from './model.js'
import { WalletCredit } from './WalletCredit.jsx'
import { BusDriverPassword } from './BusDriverPassword.jsx'
import { RegisterDriver } from './RegisterDriver.jsx'
import './accounts.css'

const pageSize=12
const expired='Your session ended. Sign in again.'
const roleName=account=>account.role==='merchant'?'Merchant':account.busOnly?'Bus driver':account.role==='driver'?'Driver':'Rider'
const bookingStates={
  active:'Booking access active',suspended:'Booking access paused',revoked:'Booking access revoked',
  review:'Booking access needs owner review',conflict:'Check the linked account in Admin team',
}
const accountRef=account=>account.busOnly?busDriverRef(account.id):ref(account.id)

function Identity({account}) {
  const Icon=account.busOnly?BusFront:account.role==='driver'?CarFront:UserRound
  return <div className="access-identity">
    <span className={'access-icon '+account.role}><Icon size={19} aria-hidden/></span>
    <div><b dir="auto">{account.name}</b><small dir="ltr">{account.email}</small></div>
  </div>
}

function AccessDialog({account,access,logout,close,updated}) {
  const suspend=!account.suspended
  const [reason,setReason]=useState('')
  const [duration,setDuration]=useState('')
  const [custom,setCustom]=useState('')
  const serverNow=Date.now()+account.clockOffset
  const until=duration==='custom'?pickupTimestamp(...custom.split('T')):undefined
  const past=duration==='custom' && !(until>serverNow)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const sending=useRef(false)
  const note=reason.replace(/[\x00-\x1f\x7f-\x9f]+/g,' ').trim()
  const valid=!suspend||note.length>=3 && !past
  async function submit(event) {
    event.preventDefault()
    if(!valid||sending.current) return
    sending.current=true
    setBusy(true)
    setError('')
    try {
      const next=await setSuspension(access,{role:account.role,accountId:account.id,suspended:suspend,
        expectedChangedAt:account.changedAt??null,
        ...(suspend&&{reason:note}),
        ...(suspend&&duration&&(duration==='custom'?{suspendedUntil:until}:{durationMinutes:Number(duration)}))})
      const target=next.find(item=>item.id===account.id&&item.role===account.role)
      if(target?.suspended!==suspend) throw new Error('Couldn’t verify the change. Refresh accounts before trying again.')
      updated(next)
    } catch(e) {
      if(e instanceof AccessError) logout(expired)
      else setError((e).message)
    } finally {
      sending.current=false
      setBusy(false)
    }
  }
  return <Dialog title={suspend?'Suspend account':'Restore account'} busy={busy} close={()=>close(!!error)}>
    <form className="access-form" onSubmit={submit} aria-busy={busy}>
      <div className="access-summary">
        <Identity account={account}/>
        <small>{roleName(account)} · {accountRef(account)}{account.plate&&' · '+account.plate}</small>
      </div>
      {suspend?<>
        {account.busOnly?<p>Suspension blocks access to bus departures, including boarding in progress. Use Bus routes to manage an affected trip.</p>:
        account.role==='merchant'?<p>This merchant will lose access to business management. Existing listings and orders stay available to the fleet admin.</p>:
          <p>This {roleName(account).toLowerCase()} can still finish an existing trip. Suspension blocks other sign-ins,
          profile changes and {account.role==='driver'?'new ride requests':'new bookings and wallet top-ups'}.</p>}
        <label>Suspension duration
          <select disabled={busy} value={duration} onChange={e=>{setDuration(e.target.value);setError('')}}>
            <option value="">Until manually restored</option>
            <option value="60">1 hour</option>
            <option value="1440">24 hours</option>
            <option value="10080">7 days</option>
            <option value="43200">30 days</option>
            <option value="custom">Custom date and time</option>
          </select>
        </label>
        {duration==='custom'&&<label>Automatically restore at (PKT)
          <input type="datetime-local" required min={pickupFields(serverNow+60000)} max="9999-12-31T23:59"
            value={custom} disabled={busy} aria-describedby="restore-hint"
            onChange={e=>{setCustom(e.target.value);setError('')}}/>
        </label>}
        <small id="restore-hint" aria-live="polite" className={custom&&past?'credit-invalid':''}>
          {!duration?'An admin must restore access.':past?'Choose a future time in Pakistan.':
            duration==='custom'?'Access returns automatically on '+stamp(until)+'.':
            'Starts when saved. Access returns automatically after the selected duration.'}
        </small>
        <label>Suspension reason
          <textarea value={reason} required minLength={3} maxLength={200} disabled={busy} autoComplete="off"
            rows={3} dir="auto" aria-describedby="access-hint" onChange={e=>setReason(e.target.value)}/>
        </label>
        <small id="access-hint">Visible only to admins · 3–200 characters</small>
      </>:<>
        {account.suspendedUntil&&<p>Access will return automatically on {stamp(account.suspendedUntil)}. You can restore it now.</p>}
        {account.reason&&<p><b>Suspension reason</b><br/><bdi>{account.reason}</bdi></p>}
        <p>This {roleName(account).toLowerCase()} can sign in again and {account.role==='merchant'?'manage approved businesses':account.busOnly?'manage assigned departures':account.role==='driver'?'accept new rides':'book new rides'}.</p>
      </>}
      {error&&<p className="form-error" role="alert">{error}</p>}
      <div className="access-actions">
        <button className="secondary" type="button" disabled={busy} onClick={()=>close(!!error)}>{error?'Close & refresh':'Cancel'}</button>
        <button className={'primary'+(suspend?' access-danger':'')} type="submit" disabled={busy||!valid}>
          {busy?'Saving…':suspend?'Suspend account':'Restore account'}
        </button>
      </div>
    </form>
  </Dialog>
}

export function Accounts({access,logout,refreshKey,initialRole='',categories,onDriverAdded,onWalletChange,busDirectory=false,onSchedule,onAssignBus,onGrant}) {
  const [accounts,setAccounts]=useState([])
  const [selected,setSelected]=useState()
  const [recipient,setRecipient]=useState()
  const [passwordTarget,setPasswordTarget]=useState()
  const [registering,setRegistering]=useState(false)
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [success,setSuccess]=useState('')
  const [retry,setRetry]=useState(0)
  const [role,setRole]=useState(initialRole)
  const [status,setStatus]=useState('')
  const [query,setQuery]=useState('')
  const [offset,setOffset]=useState(0)
  const refreshId=useRef(0)
  function applyChange(next) {
    // Registration and access changes return the full directory. A refresh
    // started before this change may still be carrying the previous list.
    refreshId.current++
    setAccounts(next)
    setLoading(false)
    setError('')
  }
  useEffect(()=>{
    const id=++refreshId.current
    setLoading(true)
    setError('')
    setSuccess('')
    adminAccounts(access).then(rows=>{
      if(id!==refreshId.current)return
      setAccounts(rows)
      // Dismiss stale restore dialogs when an account expires on this page.
      setSelected(previous=>previous && rows.some(a=>a.role===previous.role && a.id===previous.id &&
        a.suspended===previous.suspended && a.changedAt===previous.changedAt) ? previous : undefined)
    }).catch(e=>{
      if(id!==refreshId.current)return
      if(e instanceof AccessError) logout(expired)
      else setError((e).message)
    }).finally(()=>{if(id===refreshId.current) setLoading(false)})
    return ()=>{refreshId.current++}
  },[access,refreshKey,retry])
  useEffect(()=>{
    if(loading)return
    const deadline=accounts.reduce((first,row)=>row.suspendedUntil?
      Math.min(first,row.suspendedUntil-row.clockOffset):first,Infinity)
    if(!Number.isFinite(deadline))return
    let timer
    // Ask dispatch for authoritative status after the next expiry. Timers
    // can pause on mobile or wrap after about 25 days, so recheck on return.
    const check=()=>{
      clearTimeout(timer)
      if(document.hidden)return
      const delay=deadline-Date.now()
      if(delay<=0) {
        if(error)timer=setTimeout(()=>setRetry(n=>n+1),30000)
        else setRetry(n=>n+1)
      } else timer=setTimeout(check,Math.min(delay+100,2_000_000_000))
    }
    check()
    document.addEventListener('visibilitychange',check)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',check)}
  },[accounts,loading,error])
  useEffect(()=>{
    if(!success) return
    const timeout=setTimeout(()=>setSuccess(''),5500)
    return ()=>clearTimeout(timeout)
  },[success])
  const scope=busDirectory?'bus':role
  const rows=accounts.filter(a=>(!scope||(scope==='bus'?a.role==='driver'&&a.busOnly===true:a.role===scope))&&(!status||a.suspended===(status==='suspended'))&&
    matches(query,a.name,a.email,a.plate,a.id,accountRef(a),roleName(a)))
  const first=Math.max(0,Math.min(offset,Math.floor((rows.length-1)/pageSize)*pageSize))
  const filtered=!!(query||(!busDirectory&&role)||status)
  const visible=rows.slice(first,first+pageSize)
  return <>
    {success&&<div className="flash access-feedback" role="status"><SquareCheck size={17}/>{success}</div>}
    {error&&<div className="flash warn" role="alert"><CircleAlert size={17}/>
      {accounts.length>0&&'Showing the last available accounts. '}{error}
      <button onClick={()=>setRetry(n=>n+1)}>Retry</button>
    </div>}
    {registering&&<RegisterDriver access={access} categories={categories} logout={logout}
      dedicatedBus={busDirectory} inline={busDirectory}
      close={refresh=>{setRegistering(false);if(refresh)setRetry(n=>n+1)}}
      registered={(next,account)=>{
        applyChange(busDirectory?[account,...next.filter(a=>a!==account)]:next)
        setRole(account.busOnly?'bus':'driver')
        setStatus('')
        setQuery('')
        setOffset(0)
        setRegistering(false)
        setSuccess(roleName(account)+' registered. '+account.name+' can sign in with '+account.email+'.')
        window.scrollTo(0,0)
        void onDriverAdded?.()
      }}/>}
    <section className={'panel access-list'+(busDirectory?' bus-directory':'')}
      aria-label={busDirectory?'Registered bus drivers':'Registered accounts'} aria-busy={loading}>
      <div className="filters">
        <label className="search"><Search size={18}/><input aria-label="Search accounts" type="search" value={query}
          placeholder={busDirectory?'Name, email or ID':'Name, email, plate or ID'} onChange={e=>{setQuery(e.target.value);setOffset(0)}}/></label>
        {!busDirectory&&<select aria-label="Account role" value={role} onChange={e=>{setRole(e.target.value);setOffset(0)}}>
          <option value="">All roles</option><option value="rider">Riders</option><option value="merchant">Merchants</option><option value="driver">Drivers</option>
          <option value="bus">Bus drivers</option>
        </select>}
        <select aria-label="Account status" value={status} onChange={e=>{setStatus(e.target.value);setOffset(0)}}>
          <option value="">All statuses</option><option value="active">Active</option><option value="suspended">Suspended</option>
        </select>
        <button type="button" className="primary register-driver" disabled={loading||(busDirectory?registering:!!error)}
          aria-haspopup={busDirectory?undefined:'dialog'} aria-expanded={busDirectory?registering:undefined}
          onClick={()=>setRegistering(true)}><UserRoundPlus size={17} aria-hidden/>{busDirectory?'Add bus driver':'Register driver'}</button>
      </div>
      {loading?<div className="empty" role="status"><LoaderCircle size={23} className="spin"/>Loading accounts…</div>:<>
        {filtered&&<div className="results">{rows.length} {rows.length===1?'result':'results'}
          <button onClick={()=>{setQuery('');setRole('');setStatus('');setOffset(0)}}>Clear filters <X size={13}/></button>
        </div>}
        {!rows.length?<div className="empty"><Inbox size={27}/>{error?'Accounts unavailable.':filtered?'No matching accounts.':
          busDirectory?'No bus drivers registered yet.':'No registered accounts yet.'}</div>:<>
          <div className="access-grid thead" aria-hidden><span>Account</span><span>Role</span><span>Access</span><span/></div>
          {visible.map(a=><article key={a.role+a.id} className="access-grid" aria-label={roleName(a)+' '+a.email}>
            <Identity account={a}/>
            <div className="access-role">{roleName(a)} · {accountRef(a)}{a.plate&&<small>{a.plate}</small>}</div>
            <div className="access-state">
              <span className={'status '+(a.suspended?'s-rejected':'s-confirmed')}>{a.suspended?'Suspended':'Active'}</span>
              <small>{a.changedAt?(a.suspended?'Suspended ':a.autoRestored?'Auto-restored ':'Restored ')+stamp(a.changedAt):'Joined '+stamp(a.createdAt)}</small>
              {a.busOnly&&a.busBookingAccess&&<small className={a.busBookingAccess==='active'?'booking-enabled':'access-until'}>
                {bookingStates[a.busBookingAccess]}
              </small>}
              {a.suspended&&<small className="access-until">{a.suspendedUntil?'Restores '+stamp(a.suspendedUntil):'Until manually restored'}</small>}
            </div>
            <div className="account-buttons">
              {busDirectory && !a.suspended && <>
                <button type="button" className="primary" disabled={!!error}
                  aria-label={'Assign bus to '+a.email} onClick={()=>onAssignBus(a.id)}>Assign bus</button>
                <button type="button" className="secondary" disabled={!!error}
                  aria-label={'New departure for '+a.email} onClick={()=>onSchedule(a.id)}>New departure</button>
              </>}
              {a.busOnly&&!a.suspended&&['review','revoked'].includes(a.busBookingAccess)&&
                <button type="button" className="secondary" disabled={!!error||loading} aria-haspopup="dialog"
                  aria-label={'Grant booking access to '+a.email} onClick={()=>onGrant(a)}>Grant booking access</button>}
              {a.busOnly&&<button className="secondary" type="button" aria-haspopup="dialog" disabled={!!error||loading}
                aria-label={'Change password for '+a.email} onClick={()=>setPasswordTarget(a)}>Change password</button>}
              {a.role==='rider' && !a.suspended && <button type="button" className="primary" disabled={!!error}
                aria-haspopup="dialog" aria-label={'Top up wallet for '+a.email} onClick={()=>setRecipient(a)}>
                <Wallet size={16} aria-hidden/>Top up wallet
              </button>}
              <button type="button" className="secondary" disabled={!!error} aria-haspopup="dialog"
                aria-label={(a.suspended?'Restore ':'Suspend ')+a.email} onClick={()=>setSelected(a)}>
                {a.suspended?'Restore':'Suspend'}
              </button>
            </div>
            {a.suspended&&a.reason&&<p className="access-reason"><b>Reason</b> · <bdi>{a.reason}</bdi></p>}
          </article>)}
          <div className="pagination">
            <span>{first+1}–{first+visible.length} of {rows.length}</span>
            <button className="icon" disabled={!first} aria-label="Previous page" onClick={()=>setOffset(first-pageSize)}><ChevronLeft size={17}/></button>
            <button className="icon" disabled={first+pageSize>=rows.length} aria-label="Next page" onClick={()=>setOffset(first+pageSize)}><ChevronRight size={17}/></button>
          </div>
        </>}
      </>}
    </section>
    {passwordTarget&&<BusDriverPassword account={passwordTarget} access={access} logout={logout}
      close={()=>setPasswordTarget(undefined)}
      changed={message=>{
        applyChange(accounts.map(a=>a.role==='driver' && a.id===passwordTarget.id?
          {...a,passwordRevision:(passwordTarget.passwordRevision??0)+1}:a))
        setSuccess(message)
        setPasswordTarget(undefined)
        window.scrollTo(0,0)
      }}/>}
    {recipient && <WalletCredit account={recipient} access={access} logout={logout}
      close={refresh=>{
        setRecipient(undefined)
        if (refresh) {setRetry(n=>n+1);onWalletChange()}
      }}
      credited={({credit,walletBalanceCents})=>{
        setSuccess('Added '+money(credit.amountCents)+' to '+recipient.email+'. Available balance '+money(walletBalanceCents)+' · '+credit.reference)
        setRecipient(undefined)
        onWalletChange(credit)
        window.scrollTo(0,0)
      }}>
      <Identity account={recipient}/>
      <small>Rider · {ref(recipient.id)}</small>
    </WalletCredit>}
    {selected&&<AccessDialog account={selected} access={access} logout={logout}
      close={refresh=>{setSelected(undefined);if(refresh) setRetry(n=>n+1)}}
      updated={next=>{
        applyChange(next)
        const target=next.find(a=>a.role===selected.role && a.id===selected.id)
        setSuccess(selected.email+(selected.suspended?' restored.':target.suspendedUntil?
          ' suspended until '+stamp(target.suspendedUntil)+'.':' suspended until manually restored.'))
        setSelected(undefined)
        window.scrollTo(0,0)
      }}/>}
  </>
}
