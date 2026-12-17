import { useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import './swap-stops.css'

export function SwapStops({names,destination,swap,reverse,disabled,summary}) {
  const [feedback,setFeedback] = useState({})
  if (!names.length) return null

  const pairs = names.flatMap((_,i)=>names.slice(i+1).map((_,j)=>[i,i+j+1]))
  function exchange(i,j) {
    const error = swap(i,j)
    if (error) return setFeedback({error})
    const label = (n)=>names[n] || 'Empty stop'
    setFeedback({message:j==='destination'
      ? `Stop ${i+1} is now ${destination || 'empty'}. Destination is now ${label(i)}.`
      : `Stop ${i+1} is now ${label(j)}. Stop ${j+1} is now ${label(i)}.`})
  }

  return <div className="swap-stops" role="group" aria-label="Swap stops">
    {pairs.length>0 && <div className="swap-pairs">
      {pairs.length>1 && <span>Swap stops</span>}
      {pairs.map(([i,j])=><button type="button" key={i+'-'+j} disabled={disabled}
        aria-label={`Swap stops ${i+1} and ${j+1}`}
        title={`Swap ${names[i] || 'stop '+(i+1)} with ${names[j] || 'stop '+(j+1)}`}
        onClick={()=>exchange(i,j)}>
        {pairs.length===1 && <span>Swap stops</span>}
        {i+1}<ArrowLeftRight size={16} aria-hidden/>{j+1}
      </button>)}
    </div>}
    <div className="swap-pairs">
      {names.length>1 && <span>Destination</span>}
      {names.map((name,i)=><button type="button" key={i} disabled={disabled}
        className={names.length===1 ? 'swap-single' : undefined}
        aria-label={`Swap stop ${i+1} with destination`}
        title={`Swap ${name || 'stop '+(i+1)} with ${destination || 'destination'}`}
        onClick={()=>exchange(i,'destination')}>
        {names.length===1 ? 'Stop 1' : i+1}<ArrowLeftRight size={16} aria-hidden/>
        {names.length===1 && 'Destination'}
      </button>)}
      {reverse && <button type="button" className={'swap-reverse'+(names.length>1?' full':'')}
        onClick={()=>{setFeedback({});reverse()}}>Reverse route</button>}
    </div>
    {feedback.error && <div className="swap-error" role="alert">{feedback.error} The order is unchanged.</div>}
    <div role="status" aria-atomic="true">
      <span className="swap-announcement">{feedback.message}</span>
      {feedback.message && summary && <span className="swap-summary">{summary}</span>}
    </div>
  </div>
}
