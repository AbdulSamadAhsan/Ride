import { createRef, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronRight, LockKeyhole, Plus, Route, Timer } from 'lucide-react'
import { estimateTrip, maxStops, routePoints } from '../shared/fare.mjs'
import { dispatch } from './dispatch.js'
import { money } from './Earnings.jsx'
import { Itinerary } from './Itinerary.jsx'
import { tr } from './language.mjs'
import { fieldFor, LocationInput } from './LocationInput.jsx'
import { samePlan } from './rides.js'
import { loadAddresses } from './saved-addresses.js'
import { Modal } from './Shared.jsx'
import { swapStops } from './stop-order.mjs'
import './route-change.css'

const assigned=ride=>!ride?.plan?.intercity && !ride?.plan?.pickupOnly && ['accepted','arrived','riding'].includes(ride?.status)
const revision=ride=>[ride.id,ride.matchRound??0,ride.routeVersion??0,ride.reachedStops??0].join('-')

// Compare the two server quotes. A live pickup wait still runs separately
// until the start action settles it, after which both totals include it.
function RouteReview({ride,proposal,driver}) {
  const current=estimateTrip(routePoints(ride.plan))
  // Compare both routes at the reserved duration, even during overtime.
  const currentTotal=ride.quoteCents-(ride.service?.extraCents??0)
  const oldWallet=ride.walletReservedCents??0
  const newWallet=proposal.walletCents??0
  const rows=[
    ['Distance',current.km+' km',proposal.km+' km'],
    ['Time',current.minutes+' min',proposal.minutes+' min'],
    [driver?'Rider fare':'Total fare',money(currentTotal),money(proposal.totalCents)],
    ['Wallet',money(oldWallet),money(newWallet)],
    ['Cash',money(currentTotal-oldWallet),money(proposal.totalCents-newWallet)],
  ]
  if (driver) rows.push(['You keep',money(ride.earnings.netCents-(ride.service?.extraNetCents??0)),money(proposal.netCents)])
  return <div className="route-review">
    <Itinerary plan={proposal.plan} reached={ride.reachedStops}/>
    <table aria-label="Trip comparison">
      <thead><tr><th scope="col">Trip</th><th scope="col">Current</th><th scope="col">Proposed</th></tr></thead>
      <tbody>{rows.map(([label,from,to])=><tr key={label}>
        <th scope="row">{label}</th><td>{from}</td><td>{to}</td>
      </tr>)}</tbody>
    </table>
    {ride.service?.type==='rental' && <p>Both estimates use the reserved duration. The rental clock stays the same. Finishing early can lower the final fare.{ride.service.overtime && ' Extra minutes are charged separately at the booked rate.'}</p>}
    {ride.status!=='riding' && !!ride.category?.waitPerMinuteCents &&
      <p>Pickup waiting charges are separate until the ride starts.</p>}
    {!!ride.waitingCents && <p>Both fares include {money(ride.waitingCents)} for pickup waiting.</p>}
  </div>
}

function RouteEditor({ride,token,refresh,close}) {
  const [initial]=useState(ride)
  const {plan,reachedStops=0}=initial
  const locked=plan.stops?.slice(0,reachedStops)??[]
  const [addresses]=useState(loadAddresses)
  const [stops,setStops]=useState(()=>(plan.stops??[]).slice(reachedStops).map((p,id)=>({id,field:fieldFor(p),input:createRef()})))
  const next=useRef(stops.length)
  const destination=useRef(null)
  const [dropoff,setDropoff]=useState(()=>fieldFor(plan.dropoff))
  const [quote,setQuote]=useState()
  // Starting the trip settles waiting charges. The fare must be reviewed again.
  const proposal=quote?.status===ride.status ? quote?.proposal : undefined
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const panel=useRef(null)
  const stale=revision(initial)!==revision(ride)
  useLayoutEffect(()=>{
    panel.current.closest('dialog').scrollTop=0
    if (proposal) panel.current.focus({preventScroll:true})
  },[proposal])
  const edit=()=>{setQuote(undefined);setError('')}

  function addStop() {
    const stop={id:next.current++,field:{text:''},input:createRef()}
    setStops([...stops,stop])
    setError('')
    requestAnimationFrame(()=>stop.input.current?.focus())
  }
  function change(i,field) {
    setError('')
    if (i===stops.length) setDropoff(field)
    else setStops(field ? stops.map((s,j)=>i===j?{...s,field}:s) : stops.filter((_,j)=>i!==j))
  }
  function swap(i,j) {
    setError('')
    if (j===stops.length) {
      change(i,dropoff)
      setDropoff(stops[i].field)
    } else setStops(swapStops(stops,i,j))
  }
  async function submit() {
    if (busy || stale) return
    const missing=stops.find(s=>!s.field.place)
    if (missing || !dropoff.place) {
      (missing?.input??destination).current?.focus()
      return setError('Select a place from the suggestions for each stop and the destination.')
    }
    const route={stops:[...locked,...stops.map(s=>s.field.place)],dropoff:dropoff.place}
    if (samePlan(plan,{...plan,...route})) return setError('Change a stop or destination to review the new fare.')
    setError('')
    setBusy(true)
    try {
      const result=await dispatch({action:proposal?'requestRoute':'quoteRoute',id:ride.id,token,
        ...route,routeVersion:ride.routeVersion??0,matchRound:ride.matchRound??0,quoteId:proposal?.id})
      if (!proposal) setQuote({status:ride.status,proposal:result.proposal})
      else {
        refresh(result.ride)
        close()
      }
    } catch (e) {
      if (e.status===409) setQuote(undefined)
      setError(e.message)
    } finally {setBusy(false)}
  }

  return <Modal title={proposal?'Review route change':'Edit route'} close={()=>{if (!busy) close()}}
    back={proposal && !busy && !stale ? edit : undefined}>
    <div ref={panel} className="route-editor" tabIndex={-1} aria-busy={busy}
      onKeyDown={e=>{if (e.key==='Escape' && e.target.getAttribute('aria-expanded')==='true') e.preventDefault()}}>
      {stale ? <p role="alert">Your trip progressed while you were editing. Reopen the editor to use the current route.</p>
        : proposal ? <>
          <RouteReview ride={ride} proposal={proposal}/>
          <p>Your driver needs to accept before the route and fare change. Any extra fare is due in cash.</p>
          {ride.repeat && <p>This changes only this ride. Your later pickups keep their original route.</p>}
        </> : <>
          <div className="route-locked">
            <div><LockKeyhole size={15} aria-hidden/><span>Pickup · {plan.pickup.name}</span></div>
            {locked.map((s,i)=><div key={i}><Check size={16} aria-hidden/><span>Stop {i+1} reached · {s.name}</span></div>)}
          </div>
          <div className="route-edit-head"><strong>Remaining route</strong>
            {locked.length+stops.length<maxStops && <button type="button" className="add-stop" onClick={addStop} disabled={busy}>
              <Plus size={17} aria-hidden/>{tr('Add stop')}
            </button>}
          </div>
          <fieldset className="route-fields" disabled={busy}>
            {stops.map(({field,id,input},i)=><LocationInput key={id} field={field} near={plan.pickup} addresses={addresses} input={input}
              stop={{number:reachedStops+i+1,remove:()=>change(i),up:i?()=>swap(i,i-1):undefined,down:()=>swap(i,i+1)}}
              onChange={f=>change(i,f)} onSelect={p=>change(i,fieldFor(p))}/>)}
            <LocationInput field={dropoff} near={plan.pickup} addresses={addresses} input={destination}
              onChange={f=>change(stops.length,f)} onSelect={p=>change(stops.length,fieldFor(p))}
              swapLabel="Swap destination with last stop" onSwap={stops.length?()=>swap(stops.length-1,stops.length):undefined}/>
          </fieldset>
          <p>We’ll recalculate the full route from pickup at your booked rates. Reached stops count toward the {maxStops}-stop limit.</p>
        </>}
      {quote && !proposal && !stale && <p role="status">Your ride status changed. Review the new fare again.</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {stale ? <button type="button" className="secondary" disabled={busy} onClick={close}>{tr('Close')}</button>
        : <button type="button" className="primary" disabled={busy} onClick={submit}>
          {busy ? (proposal?'Sending…':'Checking fare…') : tr(proposal?'Send to driver':'Review new fare')}
        </button>}
    </div>
  </Modal>
}

function PendingRoute({ride,auth,token,refresh,disabled}) {
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const proposal=ride.routeChange
  async function decide(decision) {
    if (busy || disabled) return
    setBusy(true)
    setError('')
    try {
      const action=auth ? {...auth,action:'decideRoute',decision} : {token,action:'withdrawRoute'}
      const result=await dispatch({...action,id:ride.id,proposalId:proposal.id})
      refresh(result.ride)
    } catch (e) {setError(e.message)}
    finally {setBusy(false)}
  }
  return <section className="route-pending">
    <strong role="status"><Timer size={18} aria-hidden/>{tr(auth?'Route change requested':'Waiting for driver approval')}</strong>
    <RouteReview ride={ride} proposal={proposal} driver={!!auth}/>
    {ride.status!=='riding' ? <p>Starting the ride clears this request.</p> :
      ride.plan.stops?.[ride.reachedStops??0] && <p>Marking the next stop reached clears this request.</p>}
    {error && <p role="alert" className="error">{error}</p>}
    <div className="route-response">
      {auth ? <>
        <button type="button" className="secondary" disabled={disabled||busy} onClick={()=>decide('declined')}>{tr('Decline change')}</button>
        <button type="button" className="primary" disabled={disabled||busy} onClick={()=>decide('accepted')}>{tr('Accept change')}</button>
      </> : <button type="button" className="secondary" disabled={busy} onClick={()=>decide()}>{tr('Withdraw request')}</button>}
    </div>
  </section>
}

function RouteResult({ride,driver}) {
  if (ride.routeDecision!=='accepted' && ride.routeDecision!=='declined') return null
  const accepted=ride.routeDecision==='accepted'
  return <div className={'route-result'+(accepted?' approved':'')} role="status">
    {accepted ? 'Route updated. The new fare applies.' : (driver?'You declined':'Your driver declined')+' the change. The original route and fare still apply.'}
  </div>
}

function RouteButton(props) {
  const [open,setOpen]=useState(false)
  return <>
    <RouteResult ride={props.ride}/>
    <button type="button" className="route-edit" disabled={props.disabled} aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      <Route size={19} aria-hidden/>{tr('Change destination or stops')}<ChevronRight size={18} aria-hidden/>
    </button>
    {open && <RouteEditor {...props} close={()=>setOpen(false)}/>}
  </>
}

export function RiderRouteChange(props) {
  const {ride}=props
  if (!assigned(ride)) return null
  return ride.routeChange ? <PendingRoute key={ride.routeChange.id} {...props}/> : <RouteButton key={ride.id} {...props}/>
}

export function DriverRouteChange(props) {
  const {ride}=props
  if (!assigned(ride)) return null
  return ride.routeChange ? <PendingRoute key={ride.routeChange.id} {...props}/> : <RouteResult ride={ride} driver/>
}
