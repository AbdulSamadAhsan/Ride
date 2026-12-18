import { useEffect, useRef, useState } from 'react'
import { Ban, ShieldCheck } from 'lucide-react'
import { AccessError, adminAccounts, decide, setSuspension } from './client.js'
import { ref, stamp } from './model.js'

// Report decisions are separate from booking restrictions. Always use
// the booking's profile ID, never a display name or a passenger phone.
export function PassengerAccess({item,access,logout,busy,setBusy,editing,setEditing,changed}) {
  const [account,setAccount]=useState()
  const [guestBlocked,setGuestBlocked]=useState(!!item.guestBlocked)
  const [reason,setReason]=useState('')
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [attempt,setAttempt]=useState(0)
  const pending=useRef(false)
  const find=rows=>rows.find(a=>a.role==='rider' && a.id===item.riderId)
  useEffect(()=>{
    let active=true
    adminAccounts(access).then(rows=>{
      if(active)setAccount(find(rows)??null)
    }).catch(e=>{
      if(!active)return
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    })
    return ()=>{active=false}
  },[access,item.riderId,attempt])

  // A guest profile can later be linked to a login. Allow its original
  // restriction to be cleared independently of any account suspension.
  const guest=guestBlocked || account===null
  const blocked=guest ? guestBlocked : account?.suspended
  const label=blocked ? 'Unblock passenger' : 'Block passenger'
  const note=reason.replace(/[\x00-\x1f\x7f-\x9f]+/g,' ').trim()
  const ready=account!==undefined && (blocked || (note.length>=3 && note.length<=200))
  function toggle(edit) {
    setEditing(edit)
    setReason('')
    setError('')
    setNotice('')
  }
  async function submit(e) {
    e.preventDefault()
    if(pending.current||busy||!ready)return
    pending.current=true
    setBusy(true)
    setError('')
    try {
      if(guest) {
        await decide(access,{action:'setGuestBlock',id:item.id,blocked:!blocked,...(!blocked&&{reason:note})})
        setGuestBlocked(!blocked)
      } else {
        const rows=await setSuspension(access,{role:'rider',accountId:account.id,suspended:!blocked,
          expectedChangedAt:account.changedAt??null,...(!blocked&&{reason:note})})
        const next=find(rows)
        if(next?.suspended!==!blocked)throw new Error('Couldn’t verify the change. Reopen the report to check access.')
        setAccount(next)
      }
      changed()
      toggle(false)
      setNotice(blocked ? guest && account?.suspended?'Guest block removed. The account is still suspended.':'Passenger unblocked.'
        :'Passenger blocked until manually restored.')
    } catch(e) {
      if(e instanceof AccessError)logout(e.message)
      else {
        changed()
        setError(e.message)
      }
    } finally {pending.current=false;setBusy(false)}
  }
  return <section className="passenger-access" aria-label="Passenger access">
    <strong>Passenger access</strong>
    {account===undefined ? !error ? <p role="status">Checking booking profile…</p> :
      <button type="button" className="secondary" disabled={busy} onClick={()=>{setError('');setAttempt(n=>n+1)}}>Retry</button>
      : <>
        <p><bdi>{guest ? 'Guest profile' : account.name || 'Rider account'}</bdi> · {ref(item.riderId)} · {blocked?
          !guest && account.suspendedUntil?'Blocked until '+stamp(account.suspendedUntil):'Blocked':'Active'}</p>
        {item.guest && <p className="passenger-warning">Booked for someone else or for a delivery. Check who was involved. A block affects the booking profile, never a passenger’s name or phone.</p>}
        {guest && <p>A guest block applies only to this booking profile. A different browser may have a different profile.</p>}
        {notice && <p className="passenger-notice" role="status">{notice}</p>}
        {!editing ? <button className="secondary" type="button" disabled={busy} onClick={()=>toggle(true)}>
          {blocked?<ShieldCheck size={17}/>:<Ban size={17}/>}{label}
        </button> : <form autoComplete="off" onSubmit={submit}>
          {blocked ? <p>{guest && account?.suspended?'Remove the guest block? The separate account suspension will remain.':'Restore booking access for this profile?'}</p> : <>
            <p>Block new bookings until an admin restores access. Existing trips can still finish. The driver’s report stays open for a separate decision.</p>
            <div className="review-reason">
              <label htmlFor="passenger-reason">Block reason</label><span>{reason.length}/200</span>
              <textarea id="passenger-reason" required autoFocus dir="auto" rows={3} disabled={busy}
                minLength={3} maxLength={200} value={reason} onChange={e=>setReason(e.target.value)} aria-describedby="passenger-privacy"/>
              <p id="passenger-privacy">Admin only. Use at least 3 characters without personal details.</p>
            </div>
          </>}
          <div className="review-actions">
            <button className="secondary" type="button" disabled={busy} onClick={()=>toggle(false)}>Cancel</button>
            <button className={'primary'+(blocked?'':' review-reject')} disabled={!ready || busy}>
              {busy?'Saving…':blocked?'Confirm unblock':'Confirm block'}
            </button>
          </div>
        </form>}
      </>}
    {error && <div className="form-error" role="alert">{error}</div>}
  </section>
}
