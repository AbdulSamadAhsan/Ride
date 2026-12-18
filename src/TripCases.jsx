import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronRight, Inbox, PackageSearch, ReceiptText, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react'
import { dispatch, historyToken } from './dispatch.js'
import { bookingWalletPaid } from '../shared/totals.mjs'
import { Modal } from './Shared.jsx'
import { money } from './Earnings.jsx'
import { dateStamp as dateLabel } from './time.js'
import './trip-cases.css'

const topics = {
  ride:['pickup','route','service'], fare:['wallet','promo','amount'], lost:['item'],
}
const topicName = {
  pickup:'Pickup issue',route:'Route or drop-off issue',service:'Service issue',
  wallet:'My wallet was debited for this ride',promo:'No promo discount was applied',
  amount:'Other fare issue',item:'Lost item',
}
const answerName = {
  agree:'I agree',disagree:'I disagree',unsure:'I’m unsure',found:'I found an item',not_found:'I didn’t find it',
}
const verdictName = {supported:'Supported',contradicted:'Contradicted',uncertain:'Uncertain'}
const needsReply = (report) => report.status==='open' && !report.driverReply
const failure = (err) => err instanceof Error ? err.message : 'Couldn’t update this report. Please try again.'

function statusLabel(report) {
  if (report.status!=='open') return {
    false:'Dispute denied',supported:'Dispute upheld',inconclusive:'Inconclusive',returned:'Item returned',closed:'Report closed',
  }[report.status]
  if (report.type!=='lost') return 'Under review'
  if (!report.driverReply) return 'Awaiting driver'
  return report.driverReply.answer==='found' ? 'Driver found an item' : 'Driver replied'
}

function CaseDetails({report,driver=false}) {
  const {assessment,driverReply,penalty,status}=report
  return <div className="tc-thread">
    <div className="tc-status">
      <strong className={'tc-pill tc-'+status} role="status">{statusLabel(report)}</strong>
      <span>Ride · {report.rideId.slice(0,8).toUpperCase()}</span>
    </div>
    <section>
      <strong>{topicName[report.topic]}</strong>
      <p dir="auto">{report.description}</p>
      <small>{driver ? 'Rider report' : 'Submitted'} · {dateLabel(report.createdAt)}</small>
    </section>
    {driverReply && <section>
      <strong>{driver?'Your reply':'Driver’s reply'} · {answerName[driverReply.answer]}</strong>
      <p dir="auto">{driverReply.note}</p>
      <small>{dateLabel(driverReply.at)}</small>
    </section>}
    {report.type==='lost' && !driver && status==='open' && <p>
      {!driverReply ? 'Your driver can now check the vehicle and reply. Come back to this receipt for updates.' :
        driverReply.answer==='found' ? 'Compare the driver’s description with your item. Use a safe public location for the handoff.' :
        'If you still need help, contact the fleet with the ride reference.'}
    </p>}
    {(!driver || !needsReply(report)) && (report.type!=='lost' || driverReply) && <div className="tc-review">
      <strong>{assessment.source==='ai' ? <><Sparkles size={17} aria-hidden/>AI review</> :
        <><ShieldCheck size={17} aria-hidden/>Record check</>}
        {report.type!=='lost' && ' · '+verdictName[assessment.verdict]}
      </strong>
      <p>{assessment.reason}</p>
      {assessment.check && assessment.check!==assessment.reason && <small>{assessment.check}</small>}
    </div>}
    {report.resolution && <section>
      <strong>Resolution</strong>
      <p>{report.resolution}</p>
      {report.resolvedAt && <small>{dateLabel(report.resolvedAt)}</small>}
    </section>}
    {!driver && penalty && <dl className="tc-penalty fare-lines">
      <div><dt>False dispute penalty</dt><dd>{money(penalty.totalCents)}</dd></div>
      <div><dt>Paid from wallet</dt><dd>{money(penalty.walletPaidCents)}</dd></div>
      {penalty.deferredCents>0 && <div><dt>Carried to next ride</dt><dd>{money(penalty.deferredCents)}</dd></div>}
    </dl>}
  </div>
}

function Consent({reply,agreed,change}) {
  return <label className="tc-consent">
    <input type="checkbox" required checked={agreed} onChange={e=>change(e.target.checked)}/>
    <span>I agree to share my {reply?'reply with the rider':'report with the driver'} and the fleet. Google Gemini may review selected keywords and ride facts. Leave out contact details, codes and links.</span>
  </label>
}

function Details({label,hint,value,change,limit}) {
  const id=useId()
  return <div>
    <label htmlFor={id}>{label}</label>
    <textarea id={id} required autoComplete="off" rows={3} maxLength={limit} placeholder={hint}
      value={value} onChange={e=>change(e.target.value)} aria-describedby={id+'-help'}/>
    <div className="tc-privacy" id={id+'-help'}>
      <span>Leave out names, contact details, addresses, PINs, codes and payment details.</span>
      <span>{value.length}/{limit}</span>
    </div>
  </div>
}

function NewReport({ride,token,section,saved,lock}) {
  const lost=section==='lost'
  const [type,setType]=useState(lost?'lost':'ride')
  const [topic,setTopic]=useState(lost?'item':'')
  const [details,setDetails]=useState('')
  const [agreed,setAgreed]=useState(false)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const description=details.trim()
  const canSend=topic && description.length>=5 && agreed && !busy
  const caution=topic==='wallet' && ride.fare && bookingWalletPaid(ride.fare)===0 ? 'This receipt shows no debit from your wallet.' :
    topic==='promo' && ride.fare?.discountCents ? 'Your receipt shows a '+money(ride.fare.discountCents)+' discount.' : ''
  return <form className="tc-form" onSubmit={async e=>{
    e.preventDefault()
    if (!canSend || !topic) return
    lock(true)
    setBusy(true)
    setError('')
    try {
      const {report}=await dispatch({action:'reportRide',token,id:ride.id,type,topic,description,consent:true})
      saved(report)
    } catch(err) {setError(failure(err))}
    finally {setBusy(false);lock(false)}
  }}>
    {lost ? <p>Ask your driver to check the vehicle. You can see their reply on this receipt.</p> : <>
      <div className="library-tabs" role="group" aria-label="Dispute type">
        {(['ride','fare']).map(value=><button type="button" key={value}
          disabled={busy} aria-pressed={type===value} onClick={()=>{
            if (value!==type) {setType(value);setTopic('');setAgreed(false);setError('')}
          }}>{value==='ride'?'Ride':'Fare'}</button>)}
      </div>
      <label>What happened?
        <select value={topic} required disabled={busy}
          onChange={e=>{setTopic(e.target.value);setAgreed(false);setError('')}}>
          <option value="" disabled>Choose a reason</option>
          {topics[type].map(value=><option key={value} value={value}>{topicName[value]}</option>)}
        </select>
      </label>
      {caution && <p className="tc-caution">{caution} If the issue is different, choose “Other fare issue”.</p>}
    </>}
    <fieldset disabled={busy}>
      <Details label={lost?'Item description':'Dispute details'} hint={lost?'What did you lose? Include colour and where you sat.':'Explain what happened and what needs correcting.'}
        limit={500} value={details} change={setDetails}/>
      {!lost && <p className="tc-caution">You can file one dispute for this ride. {type==='fare'
        ? 'If AI and the paid receipt both disprove your selected claim, Roam charges 10% of the fare excluding earlier fees. Available wallet credit applies first. Any remainder goes on your next ride.'
        : 'The fleet reviews ride issues with the help of AI and any driver reply.'}</p>}
      <Consent reply={false} agreed={agreed} change={setAgreed}/>
    </fieldset>
    {details.length>0 && description.length<5 && <p className="error">Use at least 5 characters.</p>}
    {error && <p role="alert" className="error">{error}</p>}
    <button className="primary" disabled={!canSend}>{busy?'Submitting…':lost?'Send report':'Submit dispute'}</button>
  </form>
}

function ItemResolution({report,token,saved,lock}) {
  const [choice,setChoice]=useState()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  async function confirm() {
    if (!choice || busy) return
    lock(true)
    setBusy(true)
    setError('')
    try {
      const {report:updated}=await dispatch({action:'resolveItem',token,id:report.id,result:choice})
      saved(updated)
    } catch(err) {setError(failure(err))}
    finally {setBusy(false);lock(false)}
  }
  return <div className="tc-resolution">
    {choice ? <>
      <p>{choice==='returned'?'Confirm you received your item.':'Close without receiving the item?' } This report cannot be reopened.</p>
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary" onClick={confirm} disabled={busy}>{busy?'Updating…':choice==='returned'?'Confirm return':'Confirm closure'}</button>
      <button className="secondary" disabled={busy} onClick={()=>setChoice(undefined)}>Keep open</button>
    </> : <>
      <button className="secondary" onClick={()=>setChoice('returned')}><Check size={17} aria-hidden/>Mark returned</button>
      <button className="tc-link" onClick={()=>setChoice('closed')}>Close report</button>
    </>}
  </div>
}

// Completion is shown before payment and its status updates do not include
// reports. Read them separately with the same identity used by My rides.
export function CompletedRideCases({ride}) {
  const [token]=useState(()=>{try {return historyToken()} catch {return ''}})
  const [reports,setReports]=useState(ride.cases)
  const [refresh,reload]=useState(0)
  const [error,setError]=useState('')
  const retry=()=>reload(n=>n+1)
  useEffect(()=>{
    if (!token) return
    let stopped=false
    dispatch({action:'riderHistory',token}).then(({rides})=>{
      if (stopped) return
      const match=rides.find(r=>r.id===ride.id)
      if (match) setReports(match.cases)
      setError('')
    }).catch(()=>{if(!stopped) setError('Couldn’t refresh reports.')})
    return ()=>{stopped=true}
  },[ride.id,token,refresh])
  if (!token) return <p className="rs-note">To dispute this ride or fare, open My rides on the device you booked with and allow site storage.</p>
  return <>
    <RiderCases ride={{...ride,cases:reports}} token={token} onChange={retry}/>
    {error && <p className="error" role="alert">{error} <button className="text-link" onClick={retry}>Retry</button></p>}
  </>
}

export function RiderCases({ride,token,onChange,disputeOnly}) {
  const [active,setActive]=useState()
  const [pending,setPending]=useState(false)
  // Show the confirmed write immediately, even before the history refresh.
  const [written,setWritten]=useState({})
  function find(key) {
    const live=ride.cases?.find(c=>(key==='lost')===(c.type==='lost'))
    const local=written[key]
    return live && (!local || live.status!=='open' || local.status==='open') ? live : local
  }
  const selected=active && find(active)
  const sections=disputeOnly ? ['dispute'] : ['dispute','lost']
  function saved(report) {
    if (!active) return
    setWritten(prev=>({...prev,[active]:report}))
    onChange(report)
  }
  return <section className="tc-actions" aria-label="Help with this ride">
    {sections.map(key=>{
      const report=find(key)
      const title=key==='lost' ? (report?'View lost item':'Report lost item') : (report?'View dispute':'Dispute ride or fare')
      const Icon=key==='lost'?PackageSearch:ReceiptText
      return <button key={key} type="button" className={'tc-'+key} aria-label={title} aria-haspopup="dialog" onClick={()=>setActive(key)}>
        <Icon size={20} aria-hidden/><span>{title}{report && <small>{statusLabel(report)}
          {report.type!=='lost' && report.status==='open' && report.driverReply && ' · Driver replied'}
          {report.penalty && ' · Penalty '+money(report.penalty.totalCents)}
        </small>}</span>
        <ChevronRight size={18} aria-hidden/>
      </button>
    })}
    {active && <Modal key={selected?.status ?? 'new'} title={active==='lost'?(selected?'Lost item':'Report lost item'):(selected?'Dispute details':'Dispute ride or fare')}
      close={()=>{if(!pending)setActive(undefined)}}>
      <div className="tc-dialog">
        {selected ? <>
          <CaseDetails report={selected}/>
          {selected.status==='open' && <button type="button" className="tc-link" onClick={()=>onChange()}><RefreshCw size={16} aria-hidden/>Refresh status</button>}
          {active==='lost' && selected.status==='open' && <ItemResolution report={selected} token={token} saved={saved} lock={setPending}/>}
        </> : <NewReport section={active} ride={ride} token={token} saved={saved} lock={setPending}/>}
      </div>
    </Modal>}
  </section>
}

function ReplyForm({auth,report,saved,lock}) {
  const lost=report.type==='lost'
  const [answer,setAnswer]=useState('')
  const [details,setDetails]=useState('')
  const [agreed,setAgreed]=useState(false)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const choices=lost ? ['found','not_found','unsure'] : ['agree','disagree','unsure']
  const note=details.trim()
  const canSend=answer && note.length>=3 && agreed && !busy
  return <form className="tc-form tc-reply" onSubmit={async e=>{
    e.preventDefault()
    if (!canSend || !answer) return
    lock(true)
    setBusy(true)
    setError('')
    try {
      const {report:updated}=await dispatch({action:'caseReply',...auth,id:report.id,answer,note,consent:true})
      saved(updated)
    } catch(err) {setError(failure(err))}
    finally {setBusy(false);lock(false)}
  }}>
    <fieldset disabled={busy}>
      <label>{lost?'Did you find the item?':'Do you agree with this report?'}
        <select value={answer} required onChange={e=>{setAnswer(e.target.value);setError('')}}>
          <option value="" disabled>Choose your response</option>
          {choices.map(value=><option key={value} value={value}>{answerName[value]}</option>)}
        </select>
      </label>
      <Details label="Your reply" hint={lost?'Describe what you found, including the type and colour, or where you checked.':'Explain what you observed on this ride.'}
        limit={300} value={details} change={setDetails}/>
      <p>You can reply once.{answer==='found' && ' Suggest a safe public handoff or return it through the fleet.'}</p>
      <Consent reply agreed={agreed} change={setAgreed}/>
    </fieldset>
    {details.length>0 && note.length<3 && <p className="error">Use at least 3 characters.</p>}
    {error && <p role="alert" className="error">{error}</p>}
    <button className="primary" disabled={!canSend}>{busy?'Sending…':'Send reply'}</button>
  </form>
}

function CaseInbox({auth}) {
  const {key,token}=auth
  const [open,setOpen]=useState(false)
  const [choice,setChoice]=useState('')
  const [pending,setPending]=useState(false)
  const [cases,setCases]=useState()
  const [error,setError]=useState('')
  const [refresh,setRefresh]=useState(0)
  const sequence=useRef(0)
  const selected=cases?.find(c=>c.id===choice)
  const count=cases?.filter(needsReply).length ?? 0
  const reload=()=>setRefresh(n=>n+1)

  useEffect(()=>{
    if (pending) return
    const version=++sequence.current
    let loading=false
    async function load() {
      if (document.hidden || loading) return
      loading=true
      try {
        const result=await dispatch({action:'driverCases',key,token})
        if (version!==sequence.current) return
        setCases(result.cases.sort((a,b)=>Number(needsReply(b))-Number(needsReply(a)) || b.createdAt-a.createdAt))
        setError('')
      } catch(err) {if (version===sequence.current) setError(failure(err))}
      finally {loading=false}
    }
    load()
    const timer=window.setInterval(load,open?12000:45000)
    document.addEventListener('visibilitychange',load)
    window.addEventListener('online',load)
    return ()=>{
      ++sequence.current
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange',load)
      window.removeEventListener('online',load)
    }
  },[open,pending,refresh,key,token])

  return <>
    <button type="button" className="tc-inbox" aria-haspopup="dialog" aria-label="Rider reports" onClick={()=>setOpen(true)}>
      <Inbox size={18} aria-hidden/>Rider reports
      {count>0 && <b title={count+' awaiting a reply'}>{count}</b>}
      <ChevronRight size={17} aria-hidden/>
    </button>
    {open && <Modal title={selected ? (selected.type==='lost'?'Lost item':'Dispute details') : 'Rider reports'}
      key={choice+'-'+!!selected?.driverReply}
      close={()=>{if (!pending) {setChoice('');setOpen(false)}}}
      back={selected?()=>{if (!pending) setChoice('')}:undefined}>
      <div className="tc-dialog">
        {error && <p className="error" role="alert">{error} <button className="text-link" onClick={reload}>Retry</button></p>}
        {selected ? <>
          <CaseDetails report={selected} driver/>
          {needsReply(selected) && <ReplyForm auth={auth} report={selected} lock={setPending}
            saved={updated=>setCases(previous=>previous?.map(c=>c.id===updated.id ? updated : c))}/>}
        </> : <>
          <div className="tc-summary">
            <span role="status">{cases ? count+' awaiting a reply' : error ? 'Reports unavailable' : 'Loading reports…'}</span>
            <button className="tc-link" onClick={reload}><RefreshCw size={16} aria-hidden/>Refresh</button>
          </div>
          {cases?.length===0 && <p className="tc-empty">Lost items and disputes from your completed rides will appear here.</p>}
          {cases?.map(report=><button className="tc-row" key={report.id} onClick={()=>setChoice(report.id)}>
            <span>{report.type==='lost'?'Lost item':report.type==='fare'?'Fare dispute':'Ride dispute'}</span>
            <span className={'tc-pill tc-'+(needsReply(report)?'open':'read')}>{needsReply(report)?'Reply needed':statusLabel(report)}</span>
            <small>Ride · {report.rideId.slice(0,8).toUpperCase()} · {dateLabel(report.createdAt)}</small>
            <span dir="auto">{report.description}</span>
          </button>)}
        </>}
      </div>
    </Modal>}
  </>
}

export function DriverCases({auth}) {
  return <CaseInbox key={auth.token} auth={auth}/>
}
