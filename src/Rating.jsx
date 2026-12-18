import { useEffect, useState } from 'react'
import { Star } from 'lucide-react'
import { dispatch, displayRating, historyToken } from './dispatch.js'
import { reviewFields } from './receipt-updates.mjs'
import { tr } from './language.mjs'

export function PersonScore({score,role}) {
  const {average,count} = displayRating(score)
  const reviews = count + (count === 1 ? ' rating' : ' ratings')
  const label = role+' rating '+average+' out of 5, '+reviews
  return <span className={'person-score '+role+'-rating'} role="img" aria-label={label}
    title={count ? label : 'Starting rating until the first review'}>
    <Star size={14} fill="currentColor" aria-hidden/>{average.toFixed(1)} <span>({reviews})</span>
  </span>
}

export function MyRating({driver,score}) {
  return <div className="history-rating" aria-live="polite">
    {tr(driver ? 'Your driver rating' : 'Your rider rating')}
    <PersonScore role={driver ? 'driver' : 'rider'} score={score}/>
  </div>
}

// Each role reads only its own authenticated aggregate. Receipts also request
// the other person's score for that trip, never their individual reviews.
async function readScores(key,token,id) {
  const result=await dispatch({scoresOnly:true,detailsId:id,
    ...(key ? {action:'driverHistory',key,token} : {action:'riderHistory',token:token ?? historyToken()})})
  return {own:displayRating(key ? result.ratingSummary : result.riderRatingSummary),submittedRating:result.submittedRating,
    other:id ? displayRating(result.counterpartScore) : undefined}
}

// Reviews can arrive even after payment polling stops. Keep visible scores
// fresh, then slow down on long-lived dashboards and receipts.
function useVisibleScores({id,driver,riderId,profile=false,paused,review,paidAt,attempt}) {
  const [scores,setScores]=useState()
  const key=driver?.key
  const token=driver?.token ?? riderId
  useEffect(()=>{
    if(paused || (profile ? !token : !id))return
    let closed=false,loading=false,timer
    const opened=Date.now()
    async function refresh() {
      if(closed || loading || document.hidden)return
      loading=true
      clearTimeout(timer)
      try {
        const result=await readScores(key,token,id)
        if(!closed)setScores({id,token,review,attempt,...result})
      } catch {
        // Keep a previous rating on connection errors. Offer a retry when
        // there is no initial score instead of showing a fictitious 5.0.
        if(!closed && profile)setScores(previous=>previous?.token===token ? previous : {token})
      } finally {
        loading=false
        const interval=profile ? 15000 : 5000
        if(!closed)timer=window.setTimeout(refresh,Date.now()-opened<120000 ? interval : 60000)
      }
    }
    refresh()
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('focus',refresh)
    window.addEventListener('online',refresh)
    return ()=>{
      closed=true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('focus',refresh)
      window.removeEventListener('online',refresh)
    }
  },[id,key,token,profile,paused,review,paidAt,attempt])
  // A successful edit supplies a fresh counterpart score immediately.
  // Never overwrite it with a poll that began before that edit.
  if(!scores || scores.id!==id || scores.token!==token)return
  const current=scores.review===review && scores.attempt===attempt
  return {own:scores.own,other:current ? scores.other : undefined,
    submittedRating:current ? scores.submittedRating : undefined}
}

export function AccountRating({driver,riderId,paused=false}) {
  const [attempt,retry]=useState(0)
  const result=useVisibleScores({profile:true,driver,riderId,paused,attempt})
  if(!result)return null
  if(!result.own)return <button type="button" className="text-link" onClick={()=>retry(n=>n+1)}>{tr('Retry loading rating')}</button>
  return <MyRating score={result.own} driver={driver}/>
}

// History dialogs already get these two aggregates from their history page.
export function useReceiptScores(ride,driver) {
  const [attempt,refresh]=useState(0)
  const scores=useVisibleScores({attempt,driver,id:ride?.status==='completed' ? ride.id : undefined,
    review:driver?.key ? ride?.riderRating : ride?.rating,paidAt:ride?.fare?.paidAt})
  return {...scores,onReviewed:()=>refresh(n=>n+1)}
}

export function RideRating({ride,onRated,access,driver,scores}) {
  const [editing,setEditing] = useState(false)
  const [pending,setPending] = useState()
  const [error,setError] = useState('')
  const saved = scores?.submittedRating ?? (driver ? ride.riderRating : ride.rating)
  const score = pending ?? saved ?? 0
  const title = tr(driver ? 'Rate your rider' : 'Rate your driver')

  async function rate(value) {
    if (pending) return
    setError('')
    // Another device may have edited the review since the last poll.
    // The server handles repeat submissions idempotently.
    setPending(value)
    try {
      const {ride:updated} = await dispatch({id:ride.id,rating:value,includeScore:true,
        ...(driver ? {action:'rateRider',key:driver.key,token:driver.token}
          : {action:'rate',token:access ?? historyToken()})})
      onRated(reviewFields(updated,driver),driver ? updated.riderScore : updated.driverScore,'review')
      scores?.onReviewed?.()
      setEditing(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : tr('Couldn’t save your rating. Tap a star to try again.'))
    } finally {setPending(undefined)}
  }

  if (saved && !editing && !pending && !error) return <div className="rating-confirmed" role="status">
    <Star size={18} fill="currentColor"/><span>{tr(driver ? 'You rated your rider' : 'You rated your driver')} <strong>{saved} {tr('out of 5')}</strong></span>
    <button type="button" className="text-link" onClick={()=>setEditing(true)} aria-label={tr('Edit rating')}>{tr('Edit')}</button>
  </div>
  return <section className="ride-rating" aria-label={title} aria-busy={!!pending}>
    <strong>{title}</strong>
    <div className="rating-stars" role="group" aria-label={tr('Choose a star rating')}>
      {[1,2,3,4,5].map(n=><button key={n} type="button" disabled={!!pending} aria-pressed={score===n}
        aria-label={n+' '+tr(n===1 ? 'star' : 'stars')} onClick={()=>rate(n)}>
        <Star size={27} strokeWidth={1.7} fill={n<=score ? 'var(--yellow)' : 'none'}/>
      </button>)}
    </div>
    {error ? <p role="alert" className="error">{error}</p> :
      <div className="rating-hint" role="status">{tr(pending ? 'Saving rating…' : 'Tap a star to save your rating.')}</div>}
    {saved && !pending && <button type="button" className="text-link"
      onClick={()=>{setEditing(false);setError('')}}>{tr('Cancel')}</button>}
  </section>
}
