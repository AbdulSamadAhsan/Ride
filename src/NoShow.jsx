import {useEffect,useState} from 'react'
import {UserRoundX} from 'lucide-react'
import {Modal} from './Shared.jsx'
import {money} from './Earnings.jsx'
import {pickupStamp} from './time.js'
import './no-show.css'

export default function NoShow({ride,pending,act}) {
  if (ride.status!=='arrived' || !Number.isSafeInteger(ride.noShowAt) ||
      !Number.isSafeInteger(ride.noShowFeeCents) || !Number.isSafeInteger(ride.serverNow)) return null
  return <Report key={ride.id} ride={ride} pending={pending} act={act}/>
}

function Report({ride,pending,act}) {
  const {noShowAt,noShowFeeCents,serverNow}=ride
  const [fee,setFee]=useState()
  const [seconds,setSeconds]=useState(()=>Math.max(0,Math.ceil((noShowAt-serverNow)/1000)))
  useEffect(()=>{
    // Re-anchor on each dispatch update, including when the driver comes
    // back to this tab. The server rechecks eligibility on submission.
    const end=performance.now()+noShowAt-serverNow
    let timer
    function tick() {
      const left=Math.max(0,Math.ceil((end-performance.now())/1000))
      setSeconds(left)
      if (left) timer=setTimeout(tick,1000)
    }
    tick()
    return ()=>clearTimeout(timer)
  },[noShowAt,serverNow])
  const changed=fee!==noShowFeeCents
  return <>
    <button type="button" className="secondary no-show-button" disabled={pending || seconds>0} onClick={()=>setFee(noShowFeeCents)}>
      <UserRoundX size={18} aria-hidden/>Report passenger no-show
      {seconds>0 && <span role="timer" aria-live="off">{seconds>=3600 ? 'From '+pickupStamp(noShowAt) :
        Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')}</span>}
    </button>
    {fee!==undefined && <Modal title="Report no-show?" close={()=>setFee(undefined)}>
      <p>Confirm that you waited at pickup, tried to reach <strong>{ride.guest?.name || ride.riderName || 'the passenger'}</strong> and nobody from this booking arrived.</p>
      <p className="dr-hint">This ends booking #{ride.id.slice(0,8).toUpperCase()}. No replacement driver will be sent.
        {ride.pool?.matched && ' The other carpool booking stays active.'}</p>
      <p className="dr-note">Cancellation fee · <strong>{money(fee)}</strong>.
        {fee>0 && ' Roam uses the booker’s wallet first and adds any remainder to their next completed ride.'} Do not collect cash.</p>
      {changed && <p className="error" role="alert">The fee changed. Close this window to review the new amount.</p>}
      <button type="button" className="primary" onClick={()=>setFee(undefined)}>Keep ride</button>
      <button type="button" className="secondary" disabled={pending || changed || seconds>0} onClick={()=>{
        setFee(undefined)
        act('reportNoShow',ride.id,fee)
      }}>Confirm no-show</button>
    </Modal>}
  </>
}
