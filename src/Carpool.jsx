import {useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {ArrowRight,ChevronRight,Copy,LockKeyhole,RefreshCw,Share2,UsersRound} from 'lucide-react'
import {dispatch} from './dispatch.js'
import {money} from './Earnings.jsx'
import {riderSession} from './rider-scope.mjs'
import {countLabel,vehicles} from './rides.js'
import {Modal} from './Shared.jsx'
import './carpool.css'

const validCode=code=>/^[A-HJ-NP-Z2-9]{12}$/.test(code)
const joining=value=>value?.mode==='private' && value.code!==undefined
const codeHint='Enter the 12 letters and numbers from your invitation.'

export function poolError(value,plan) {
  if(!value)return
  if(!riderSession())return 'Sign in to share a ride.'
  if(plan.when || plan.stops?.length)return 'For a carpool, choose Pickup now and remove extra stops.'
  if(!(vehicles[plan.vehicle]?.seats>plan.riders))return 'Choose a vehicle with at least one spare seat for the other booking.'
  if(joining(value)&&!validCode(value.code))return codeHint
}

function InviteInput({code,change,disabled}) {
  return <label className="pool-code">Carpool invite code
    <input type="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} dir="ltr"
      placeholder="12 characters" maxLength={32} value={code} disabled={disabled}
      onChange={e=>change(e.target.value.toUpperCase().replace(/[\s-]/g,''))}
      aria-invalid={!!code&&!validCode(code)}/>
  </label>
}

export function PoolChoice({value,onChange,plan,disabled}) {
  const error=poolError(value,plan)
  const join=joining(value)
  const invite=value?.mode==='private'&&!join
  return <section className="pool-box" aria-label="Carpool options">
    <div className="pool-heading"><UsersRound size={19} aria-hidden/>Shared ride <span>20% off</span></div>
    <div className="pool-switch" role="group" aria-label="Who can join?">
      <button type="button" disabled={disabled} aria-pressed={!invite&&!join}
        onClick={()=>onChange({mode:'public'})}>Public</button>
      <button type="button" disabled={disabled} aria-pressed={invite}
        onClick={()=>onChange({mode:'private'})}>Invite</button>
      <button type="button" disabled={disabled} aria-pressed={join}
        onClick={()=>!join&&onChange({mode:'private',code:''})}>Use code</button>
    </div>
    {join && <InviteInput code={value.code} disabled={disabled} change={code=>onChange({mode:'private',code})}/>}
    <p>{join?'Choose the same pickup, destination, vehicle category and driver preference as your host.':
      invite?'Confirm to get a private invite code. Anyone with the code can see the route and join.':
      'Signed-in riders can see your pickup and destination on the map. Choose public meeting points.'}</p>
    <p>We’ll look for a driver once two bookings match. Each booking gets 20% off the ride fare and pays separately.</p>
    {error&&<p role="status" className="pool-alert">{error}</p>}
  </section>
}

function Invitation({code}) {
  const [feedback,setFeedback]=useState('')
  const field=useRef(null)
  const copy=async()=>{
    try {
      await navigator.clipboard.writeText(code)
      setFeedback('Invite code copied.')
    } catch {
      field.current?.select()
      setFeedback('Select and copy the code above.')
    }
  }
  async function share() {
    setFeedback('')
    try {
      await navigator.share({title:'Join my Roam carpool',text:'In Roam, choose Carpool → Join a carpool → Invite code. Enter '+code+' to review the route and your fare.',url:location.origin})
    } catch(e) {
      if(e.name!=='AbortError')setFeedback('Couldn’t open sharing. Copy the code instead.')
    }
  }
  return <div className="pool-invite">
    <label className="pool-code">Your private invite code
      <input ref={field} dir="ltr" value={code} readOnly onFocus={e=>e.currentTarget.select()}/>
    </label>
    <div className="pool-actions">
      <button type="button" onClick={copy}><Copy size={16} aria-hidden/>Copy code</button>
      {typeof navigator.share==='function' && <button type="button" onClick={share}><Share2 size={16} aria-hidden/>Share invite</button>}
    </div>
    {feedback&&<p role="status">{feedback}</p>}
  </div>
}

export function PoolStatus({ride,driver=false}) {
  const pool=ride?.pool
  if(!pool)return null
  const searching=ride.status==='searching'
  const waiting=searching&&!pool.matched&&!pool.solo
  const closed=['completed','cancelled','expired'].includes(ride.status)
  const privateRide=pool.mode==='private'
  const total=pool.seats
  const net=ride.earnings?.netCents
  return <section className="pool-box" aria-label="Carpool status">
    <div className="pool-heading" role="status">
      {privateRide?<LockKeyhole size={17} aria-hidden/>:<UsersRound size={19} aria-hidden/>}
      {waiting ? privateRide?'Invite a co-rider':'Public carpool' :
        pool.solo?'Your co-rider cancelled':searching&&!driver?'Carpool matched':privateRide?'Private carpool':'Shared ride'}
      {!!total&&!waiting&&!closed&&<span>{countLabel(total)} total</span>}
    </div>
    {waiting&&!driver&&<>
      <p>{privateRide?'Send the code privately. Your guest can choose Carpool → Join a carpool → Invite code.':
        'We’ll match a second booking with the same route and vehicle category.'} The driver search starts when you pair up. You can cancel for free.</p>
      {pool.code&&<Invitation key={pool.code} code={pool.code}/>}
    </>}
    {!closed&&!waiting&&(!driver||searching||pool.solo)&&(pool.solo?<p>Only this booking remains. Your agreed fare stays the same.</p>:
      driver?<p>{searching?'Accept both bookings together. ':''}Both groups share the pickup and destination. Use separate end OTPs and payments.</p>:
      <p>Each group pays separately. Give the driver your own end OTP at the destination.</p>)}
    {driver&&searching&&Number.isSafeInteger(pool.partnerQuoteCents)&&Number.isSafeInteger(pool.partnerNetCents)&&<>
      <p>Second booking · {countLabel(pool.partnerRiders)} · {money(pool.partnerQuoteCents)} fare · {money(pool.partnerNetCents)} net</p>
      {Number.isSafeInteger(net)&&<strong>Combined net earnings · {money(net+pool.partnerNetCents)}</strong>}
    </>}
  </section>
}

function PoolListing({item,code,choose,disabled}) {
  const {plan,womenOnly,availableSeats}=item
  const [count,setCount]=useState(1)
  const riders=Math.min(count,availableSeats)
  const category=vehicles[plan.vehicle]
  const place=p=>({...p,address:p.address??''})
  const review=()=>choose({
    pickup:place(plan.pickup),dropoff:place(plan.dropoff),riders,vehicle:plan.vehicle,when:null,
  },code?{mode:'private',code}:{mode:'public'},!!womenOnly)
  return <li className="pool-listing">
    <strong><bdi>{plan.pickup.name}</bdi> <ArrowRight size={15} aria-label="to"/> <bdi>{plan.dropoff.name}</bdi></strong>
    <p>{category?.title??'Unavailable category'} · {availableSeats} {availableSeats===1?'seat':'seats'} left{womenOnly?' · Women drivers only':''}</p>
    <div className="pool-actions">
      {availableSeats>1&&<select aria-label="Seats to book" disabled={disabled} value={riders} onChange={e=>setCount(Number(e.target.value))}>
        {Array.from({length:availableSeats},(_,i)=><option key={i} value={i+1}>{countLabel(i+1)}</option>)}
      </select>}
      <button type="button" disabled={disabled||!category} onClick={review}>Review fare <ChevronRight size={16} aria-hidden/></button>
    </div>
  </li>
}

function Directory({token,onJoin,disabled}) {
  const [mode,setMode]=useState('public')
  const [code,setCode]=useState('')
  const [search,setSearch]=useState({code:''})
  const [result,setResult]=useState()
  const invite=mode==='private'
  const load=()=>setSearch({code:invite?code:''})
  const ready=result?.search===search
  useEffect(()=>{
    if(!search)return
    let active=true
    dispatch({action:'findPools',token,...(search.code&&{code:search.code})}).then(({pools})=>{
      if(active)setResult({search,pools:Array.isArray(pools)?pools:[]})
    }).catch(e=>{if(active)setResult({search,error:e.message})})
    return ()=>{active=false}
  },[token,search])
  return <div className="pool-directory">
    <div className="pool-switch" role="group" aria-label="Find a carpool">
      <button type="button" aria-pressed={!invite} onClick={()=>{setMode('public');setCode('');setSearch({code:''})}}>Public rides</button>
      <button type="button" aria-pressed={invite} onClick={()=>{setMode('private');setSearch(null)}}>Invite code</button>
    </div>
    {invite&&<form onSubmit={e=>{e.preventDefault();e.stopPropagation();if(validCode(code)&&!disabled&&(!search||ready))load()}}>
      <InviteInput code={code} change={text=>{setCode(text);setSearch(null)}}/>
      {code&&!validCode(code)&&<p className="pool-alert">{codeHint}</p>}
      <button className="primary" disabled={disabled||!validCode(code)||!!search&&!ready}>Find private ride</button>
    </form>}
    {!invite&&<div className="pool-caption"><b>Open carpools</b>
      <button type="button" disabled={!ready} onClick={load}><RefreshCw size={15} aria-hidden/>Refresh</button>
    </div>}
    {search&&(!ready?<p role="status">Looking for rides…</p>:result.error?
      <p role="alert" className="pool-alert">{result.error}</p>:!result.pools.length?
      <p role="status">{invite?'No open carpool with this code. Check the invitation and try again.':'No public carpools are available right now.'}</p>:
      <ul>{result.pools.map((item,i)=><PoolListing key={i} item={item} code={search.code} choose={onJoin} disabled={disabled}/>)}</ul>)}
    <p className="note">To start your own carpool, choose Carpool, enter a route and select a vehicle.</p>
  </div>
}

export function PoolJoin({onJoin,disabled,signIn}) {
  const [show,setShow]=useState(false)
  const session=riderSession()
  const close=()=>setShow(false)
  return <>
    <button type="button" className="pool-join" disabled={disabled} aria-haspopup="dialog" onClick={()=>setShow(true)}>
      <UsersRound size={18} aria-hidden/>Join a carpool <span>20% off</span><ChevronRight size={17} aria-hidden/>
    </button>
    {show&&createPortal(<Modal title="Join a carpool" close={close}>
      {session?<Directory key={session.id} token={session.id} disabled={disabled}
        onJoin={(...args)=>{close();onJoin(...args)}}/>:
        <><p>Sign in to find public rides or enter a private invite code. Each booking saves 20% and pays its own fare.</p>
          {signIn&&<button type="button" className="primary" onClick={()=>{close();signIn()}}>Sign in</button>}</>}
    </Modal>,document.body)}
  </>
}
