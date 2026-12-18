import { useEffect, useState } from 'react'
import { Check, Star } from 'lucide-react'
import { dispatch, displayRating, historyToken } from './dispatch.js'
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

// Payment polling ends once a fare is collected. Ratings can arrive or
// change later, including while either party still has the receipt open.
// History dialogs already get these two aggregates from their history page.
export function useReceiptScores(ride,driver) {
  const [scores,setScores]=useState()
  const id=ride?.status==='completed' ? ride.id : undefined
  const key=driver?.key
  const token=driver?.token
  const review=key ? ride?.riderRating : ride?.rating
  const paidAt=ride?.fare?.paidAt
  useEffect(()=>{
    if(!id)return
    let closed=false,loading=false,timer
    const opened=Date.now()
    async function refresh() {
      if(closed || loading || document.hidden)return
      loading=true
      clearTimeout(timer)
      try {
        const result=await dispatch({scoresOnly:true,detailsId:id,
          ...(key ? {action:'driverHistory',key,token} : {action:'riderHistory',token:historyToken()})})
        if(!closed)setScores({id,token,review,
          own:displayRating(key ? result.ratingSummary : result.riderRatingSummary),
          other:displayRating(result.counterpartScore)})
      } catch { /* Keep the last successful ratings while reconnecting. */ }
      finally {
        loading=false
        if(!closed)timer=window.setTimeout(refresh,Date.now()-opened<120000 ? 5000 : 60000)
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
  },[id,key,token,review,paidAt])
  // A successful edit supplies a fresh counterpart score immediately.
  // Never overwrite it with a poll that began before that edit.
  if(!id || scores?.id!==id || scores.token!==token)return
  return {own:scores.own,other:scores.review===review ? scores.other : undefined}
}

export function RideRating({ride,onRated,access,driver}) {
  const [selection,setSelection] = useState()
  const [saving,setSaving] = useState(false)
  const [error,setError] = useState('')
  const saved = driver ? ride.riderRating : ride.rating
  const score = selection ?? saved ?? 0

  async function save() {
    if (!selection || saving) return
    setSaving(true)
    setError('')
    try {
      const {ride:updated} = await dispatch({id:ride.id,rating:selection,includeScore:true,
        ...(driver ? {action:'rateRider',key:driver.key,token:driver.token}
          : {action:'rate',token:access ?? historyToken()})})
      onRated(updated,driver ? updated.riderScore : updated.driverScore)
      setSelection(undefined)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Rating could not be saved. Try again.')
    } finally {setSaving(false)}
  }

  if (saved && selection === undefined) return <div className="rating-confirmed" role="status">
    <Star size={18} fill="currentColor"/><span>You rated {driver ? 'your rider' : 'your driver'} <strong>{saved} out of 5</strong></span>
    <button className="text-link" onClick={()=>setSelection(saved)} aria-label="Edit rating">Edit</button>
  </div>
  return <section className="ride-rating" aria-label={driver ? 'Rate your rider' : 'Rate your driver'}>
    <strong>{driver ? 'Rate your rider' : 'Rate your driver'}</strong>
    <div className="rating-stars" role="group" aria-label="Choose a star rating">
      {[1,2,3,4,5].map(n=><button key={n} type="button" disabled={saving} aria-pressed={score===n}
        aria-label={n===1 ? '1 star' : n+' stars'} onClick={()=>{setSelection(n);setError('')}}>
        <Star size={27} strokeWidth={1.7} fill={n<=score ? 'var(--yellow)' : 'none'}/>
      </button>)}
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {!!selection && <div className="rating-actions">
      {saved && <button type="button" disabled={saving} className="text-link" onClick={()=>{setSelection(undefined);setError('')}}>Cancel</button>}
      <button type="button" className="save-rating" disabled={saving || selection===saved} onClick={save}>
        {saving ? 'Saving…' : 'Save rating'}<Check size={15}/>
      </button>
    </div>}
  </section>
}
