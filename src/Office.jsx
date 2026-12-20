import { usePasswordVisibility } from './PasswordField.jsx'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ArrowRight, Banknote, Check, ChevronRight, ClipboardCheck, Eye, EyeOff, Landmark, LockKeyhole, LogOut, MessageSquareText, RefreshCw, Search, Wallet } from 'lucide-react'
import { dispatch, DispatchError } from './dispatch.js'
import { Logo, Modal } from './Shared.jsx'
import { money } from './Earnings.jsx'
import { dateStamp as stamp } from './time.js'
import './office.css'

const topics = {
  wallet:'Wallet debit',promo:'Missing promo discount',amount:'Fare amount',
  pickup:'Pickup',route:'Route',service:'Ride service',item:'Lost item',
}
const labels = {
  pending:'Pending',confirmed:'Confirmed',rejected:'Rejected',open:'Open',supported:'Supported',
  false:'False claim',inconclusive:'Inconclusive',returned:'Returned',closed:'Closed',
}
const methods = {
  cash:{name:'Cash',icon:Banknote},
  transfer:{name:'Bank transfer',icon:Landmark},
  reward:{name:'Reward wallet',icon:Wallet},
}
const pending = (item) => item.status==='pending' || item.status==='open'
const title = (item) => 'method' in item ? methods[item.method]?.name ?? 'Company payment' : topics[item.topic]
const reference = (item) => 'method' in item ? item.reference : item.rideId.slice(0,8).toUpperCase()
const amount = (item) => money('method' in item ? item.amountCents : item.fareCents)
const updated = (item) => ('method' in item ? item.reviewedAt : item.resolvedAt) ?? item.createdAt

export function ReviewDialog({entry,working,save,close,error}) {
  const [checked,setChecked]=useState(false)
  const [choice,setChoice]=useState()
  const [decision,setDecision]=useState()
  const [note,setNote]=useState('')
  const payment='method' in entry
  const reward=entry.method==='reward'
  const active=pending(entry)
  const expectedRefundCents=choice==='supported' ? entry.expectedRefundCents??0 : 0
  const heading=payment ? 'Company payment' : 'Dispute details'
  const ready=payment ? decision && checked : choice && note.trim().length>=5
  return <Modal title={heading} close={close}>
    <div className="office-details">
      <div className="office-intro">
        <div><strong>{title(entry)}</strong><span>{entry.plate}</span></div>
        <b>{amount(entry)}<small>{reward ? 'Applied' : payment ? 'Submitted' : 'Ride fare'}</small></b>
      </div>
      <dl>
        <div><dt>{payment ? 'Payment reference' : 'Ride reference'}</dt><dd dir="auto">{reference(entry)}</dd></div>
        {!reward && <div><dt>Submitted</dt><dd>{stamp(entry.createdAt)}</dd></div>}
        {!active && <div><dt>{reward ? 'Applied' : labels[entry.status]}</dt><dd>{stamp(updated(entry))}</dd></div>}
      </dl>
      {reward && <p>Roam deducted this amount from the driver’s rewards to cover outstanding dues when the withdrawal was approved.</p>}
      {!payment && <>
        <div className="office-record"><strong>Rider’s report</strong><p dir="auto">{entry.description}</p></div>
        <div className="office-record">
          <strong>Driver’s reply{entry.driverReply ? ' · '+({agree:'Agrees',disagree:'Disagrees',unsure:'Unsure',found:'Found',not_found:'Not found'})[entry.driverReply.answer] : ''}</strong>
          <p dir="auto">{entry.driverReply?.note || 'No reply yet.'}</p>
        </div>
        <div className="office-record office-assessment">
          <strong>{entry.assessment.source==='ai' ? 'AI assessment' : 'Record check'} · {{
            supported:'Supported',contradicted:'Contradicted',uncertain:'Uncertain',
          }[entry.assessment.verdict]}</strong>
          <p>{entry.assessment.reason}</p>
          {entry.assessment.check && <p>{entry.assessment.check}</p>}
        </div>
        {entry.resolution && <div className="office-record"><strong>Resolution</strong><p dir="auto">{entry.resolution}</p></div>}
        {entry.penalty && <div className="office-record"><strong>Penalty · {money(entry.penalty.totalCents)}</strong>
          <p>{money(entry.penalty.walletPaidCents)} from the wallet · {money(entry.penalty.deferredCents)} carried forward</p></div>}
      </>}
      {!!entry.refundedCents && <p>Wallet refund issued · {money(entry.refundedCents)}</p>}
      {active && <form onSubmit={event=>{
        event.preventDefault()
        if (!ready || working) return
        if (payment && decision) save({action:'reviewPayment',id:entry.id,decision})
        if (!payment && choice) save({action:'reviewCase',id:entry.id,decision:choice,resolution:note.trim(),replyAt:entry.driverReply?.at ?? null,expectedRefundCents})
      }}>
        {payment ? <>
          <p>Check the reference and amount against the company’s {entry.method==='cash' ? 'cash receipt' : 'bank statement'}. Confirmation reduces the driver’s balance due.</p>
          <fieldset disabled={working}>
            <legend>Payment decision</legend>
            {(['confirmed','rejected']).map(value=><label key={value}>
              <input type="radio" name="payment" value={value} checked={decision===value}
                onChange={()=>{setDecision(value);setChecked(false)}}/>
              {value==='confirmed' ? 'Payment received' : 'Reject submission'}
            </label>)}
          </fieldset>
          {decision && <label className="office-ack">
            <input type="checkbox" required checked={checked} disabled={working} onChange={e=>setChecked(e.target.checked)}/>
            <span>{decision==='confirmed'
              ? 'I verified receipt of '+amount(entry)+' for '+entry.plate+'.'
              : 'I checked the records and want to reject this submission.'}</span>
          </label>}
        </> : <>
          <fieldset disabled={working}>
            <legend>Fleet decision</legend>
            {(['supported','inconclusive','false']).map(value=><label key={value}>
              <input type="radio" name="outcome" value={value} checked={choice===value} onChange={()=>setChoice(value)}/>
              {labels[value]}
            </label>)}
          </fieldset>
          <label className="office-resolution">Reason for the decision
            <textarea autoComplete="off" minLength={5} maxLength={300} rows={3} required value={note}
              disabled={working} onChange={event=>setNote(event.target.value)} aria-describedby="office-hint"/>
          </label>
          <p id="office-hint">Use 5–300 characters without personal details or codes. Both parties can see your reason. </p>
          {expectedRefundCents>0 && <p>Approving this dispute credits <strong>{money(expectedRefundCents)}</strong> to the rider’s wallet. Roam funds the refund.</p>}
        </>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={!ready || working}>
          {working ? 'Saving…' : !payment ? expectedRefundCents>0?'Approve & refund':'Save decision' : decision==='rejected' ? 'Reject payment' : 'Confirm receipt'}
          <Check size={18} aria-hidden/>
        </button>
      </form>}
    </div>
  </Modal>
}

export function Office() {
  const key=useRef('')
  const email=useRef(null)
  const password=useRef(null)
  const code=useRef(null)
  const [needsCode,setNeedsCode]=useState(false)
  const sequence=useRef(0)
  const [visible,setVisible]=usePasswordVisibility()
  const [until,setUntil]=useState(0)
  const [data,setData]=useState()
  const [section,setSection]=useState('payments')
  const [history,setHistory]=useState(false)
  const [query,setQuery]=useState('')
  const [selected,setSelected]=useState()
  const [working,setWorking]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')

  function release() {
    if (key.current) void dispatch({action:'logoutAdmin',key:key.current}).catch(()=>{})
    key.current=''
    ++sequence.current
  }
  function signOut() {
    release()
    setUntil(0)
    if (password.current) password.current.value=''
    setNeedsCode(false)
    setVisible(false)
    setWorking(false)
    setSelected(undefined)
    setData(undefined)
    setSection('payments')
    setHistory(false)
    setNotice('')
    setError('')
    setQuery('')
  }

  useEffect(()=>{
    const clear=()=>flushSync(signOut)
    window.addEventListener('pagehide',clear)
    return ()=>{
      release()
      window.removeEventListener('pagehide',clear)
    }
  },[])

  useEffect(()=>{
    if (!until) return
    const limit=20*60_000
    let last=Date.now()
    function check() {
      if (Date.now()<until && Date.now()-last<limit) return true
      signOut()
      setError('Session expired. Sign in again to continue.')
      return false
    }
    const active=()=>{if (check()) last=Date.now()}
    const expiry=window.setTimeout(check,Math.max(0,until-Date.now()))
    const idle=window.setInterval(check,10000)
    window.addEventListener('pointerdown',active,true)
    window.addEventListener('keydown',active,true)
    document.addEventListener('visibilitychange',check)
    return ()=>{
      clearTimeout(expiry)
      clearInterval(idle)
      window.removeEventListener('pointerdown',active,true)
      window.removeEventListener('keydown',active,true)
      document.removeEventListener('visibilitychange',check)
    }
  },[until])

  async function request(review) {
    if (working || (!key.current && (review || !email.current || !password.current))) return
    const version=++sequence.current
    setWorking(true)
    setError('')
    setNotice('')
    try {
      if (!key.current) {
        const start=Date.now()
        const attempt=dispatch({action:'loginAdmin',email:email.current.value.trim(),password:password.current.value,code:code.current?.value})
        if (code.current) code.current.value=''
        setVisible(false)
        const auth=await attempt
        if (auth?.requiresCode) {
          if(version===sequence.current)setNeedsCode(true)
          return
        }
        if(password.current)password.current.value=''
        if (typeof auth?.key!=='string' || !/^as_[a-f0-9]{64}$/.test(auth.key) ||
            !Number.isSafeInteger(auth.now) || !Number.isSafeInteger(auth.expiresAt) || auth.expiresAt<=auth.now) {
          throw new Error('Couldn’t start your session. Sign in again.')
        }
        if (version!==sequence.current) {
          void dispatch({action:'logoutAdmin',key:auth.key}).catch(()=>{})
          return
        }
        key.current=auth.key
        setUntil(start+(auth.expiresAt-auth.now))
      }
      const result=await dispatch(review ? {...review,key:key.current} : {action:'office',key:key.current})
      if (version!==sequence.current) return
      setData(result)
      setSelected(undefined)
      if (review) setNotice(result.credit?.method==='refund' ? money(result.credit.amountCents)+' refunded to the rider’s wallet.' :
        review.action==='reviewCase' ? 'Dispute decision saved.' :
        review.decision==='confirmed' ? 'Receipt confirmed.' : 'Payment rejected.')
      else if (data) setNotice('Review queue refreshed.')
    } catch (reason) {
      if (version!==sequence.current) return
      if (!data || (reason instanceof DispatchError && [401,403].includes(reason.status))) signOut()
      setError(reason instanceof Error ? reason.message : 'Couldn’t load the review queue. Please try again.')
    } finally {
      if (version===sequence.current) setWorking(false)
    }
  }

  const payments=data?.payments ?? []
  const disputes=data?.cases.filter(c=>c.type!=='lost') ?? []
  const term=query.trim().toLowerCase()
  const list=section==='payments' ? payments : disputes
  const shown=list.filter(item=>pending(item)!==history && (!term ||
    [item.plate,reference(item),title(item),labels[item.status]].some(field=>field.toLowerCase().includes(term))))
    .sort((a,b)=>updated(b)-updated(a))
  return <div className="office">
    <header><div className="office-width">
      <Logo/>
      {data && <button type="button" className="office-tool" onClick={signOut}><LogOut size={17} aria-hidden/>Sign out</button>}
    </div></header>
    <main className="office-width">
      {!data ? <form className="office-login" aria-busy={working} onChange={()=>setError('')} onSubmit={event=>{
        event.preventDefault()
        void request()
      }}>
        <span className="office-icon"><LockKeyhole size={24} aria-hidden/></span>
        <h1>Fleet office</h1>
        <p>Sign in to verify driver payments and review rider disputes.</p>
        <label>Email address
          <input name="email" type="email" ref={email} maxLength={254} autoComplete="username" placeholder="Enter your admin email" onChange={()=>setNeedsCode(false)}
            required autoCapitalize="none" spellCheck={false} readOnly={working}/>
        </label>
        <label htmlFor="office-password">Password</label>
        <div className="office-password">
          <input id="office-password" name="password" ref={password} type={visible?'text':'password'} placeholder="Enter your password"
            required minLength={6} maxLength={128} autoComplete="current-password" autoCapitalize="none" spellCheck={false} readOnly={working}/>
          <button type="button" disabled={working} aria-label={visible?'Hide password':'Show password'} onClick={()=>setVisible(!visible)}>
            {visible?<EyeOff size={19}/>:<Eye size={19}/>}
          </button>
        </div>
        {needsCode && <label>Authenticator code
          <input name="code" ref={code} inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code"
            placeholder="6 digits from your app" required readOnly={working} autoFocus/>
        </label>}
        {error && <p role="alert" className="error">{error}</p>}
        <button className="primary" disabled={working}>{working ? 'Signing in…' : 'Sign in'} <ArrowRight size={18} aria-hidden/></button>
      </form> : <>
        <div className="office-title"><h1>Fleet office</h1>
          <button className="office-tool" disabled={working} onClick={()=>request()}>
            <RefreshCw className={working?'spin':''} size={16} aria-hidden/>Refresh
          </button>
        </div>
        <div className="office-tabs" role="group" aria-label="Review queue">
          {(['payments','disputes']).map(which=><button key={which} aria-pressed={section===which}
            onClick={()=>{setSection(which);setHistory(false);setQuery('');setNotice('')}}>
            {which==='payments' ? <Banknote size={20} aria-hidden/> : <MessageSquareText size={19} aria-hidden/>}
            {which==='payments' ? 'Payments' : 'Disputes'}
            <span>{(which==='payments' ? payments : disputes).filter(pending).length}</span>
          </button>)}
        </div>
        <div className="office-list">
          <div className="office-toolbar">
            <div role="group" aria-label="Review status">
              <button aria-pressed={!history} onClick={()=>{setHistory(false);setQuery('')}}>Pending</button>
              <button aria-pressed={history} onClick={()=>{setHistory(true);setQuery('')}}>History</button>
            </div>
            <label><Search size={18} aria-hidden/><input type="search" aria-label="Search by plate or reference"
              autoComplete="off" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Plate or reference"/></label>
          </div>
          {error && !selected && <p role="alert" className="error">{error}</p>}
          {notice && <p role="status" className="office-notice">{notice}</p>}
          {!shown.length && <div className="office-empty">
            <span className="office-icon"><ClipboardCheck size={26} aria-hidden/></span>
            <h2>{term ? 'No matches' : 'No '+(history ? 'reviewed ' : 'pending ')+section}</h2>
            <p>{term ? 'Try a different plate or reference.' : history ? 'Completed reviews will appear here.' :
              'Refresh to check for new '+section+'.'}</p>
          </div>}
          {shown.map(item=>{
            const Icon='method' in item ? methods[item.method]?.icon ?? Banknote : MessageSquareText
            return <button key={item.id} className="office-row" aria-haspopup="dialog" disabled={working}
              onClick={()=>{setSelected(item);setError('');setNotice('')}}>
              <span className="office-icon"><Icon size={20} aria-hidden/></span>
              <span><strong>{item.plate} · {title(item)}</strong><small dir="auto">{reference(item)}</small></span>
              <span className="office-time">{stamp(updated(item))}</span>
              <span className="office-cost"><strong>{amount(item)}</strong>
                <small className={'office-state '+item.status}>{labels[item.status]}</small>
              </span>
              <ChevronRight size={18} aria-hidden/>
            </button>
          })}
        </div>
        {selected && <ReviewDialog entry={selected} working={working} error={error}
          save={request} close={()=>{if(!working){setSelected(undefined);setError('')}}}/>}
      </>}
    </main>
  </div>
}
