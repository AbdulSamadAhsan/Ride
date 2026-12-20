import {tr} from './language.mjs'
import {ArrowRight, CircleCheck, ListPlus, RefreshCw} from 'lucide-react'
import {useState} from 'react'
import {Modal} from './Shared.jsx'
import './next-ride.css'

// Browsing starts only when the driver opens the panel. In particular,
// an active trip never starts offer timers just by polling its own status.
export function NextRide({account,render}) {
  const {queuedRide,offers,nextOpen,toggleNext,loading,pending,connectionError,act,refresh}=account
  const [confirm,setConfirm]=useState(false)
  const [error,setError]=useState('')
  const next=queuedRide?.plan
  function toggle(open) {
    if(pending)return
    setConfirm(false)
    setError('')
    toggleNext(open)
  }
  async function decide(command,id) {
    setError('')
    const message=await act(command,id)
    if(message)setError(message)
    setConfirm(false)
  }
  return <section className={'next-ride'+(queuedRide?' next-ride-ready':'')} aria-label="Next ride">
    <button type="button" onClick={()=>toggle(true)} disabled={pending} aria-haspopup="dialog">
      {queuedRide?<CircleCheck size={21}/>:<ListPlus size={21}/>}
      <span aria-live="polite"><strong>{queuedRide?'Next ride accepted':'Find next ride'}</strong>
        <small>{next ? next.pickup.name+(next.dropoff?' → '+next.dropoff.name:' · '+tr('Metered ride'))
          : 'Accept one pickup for after this trip. Use while parked.'}</small>
      </span>
      <ArrowRight size={19}/>
    </button>
    {nextOpen&&<Modal title={queuedRide?'Your next ride':'Find next ride'} close={()=>toggle(false)}>
      <div className="next-ride-feed">
        {queuedRide?<p>Finish your current ride first. Roam will then show the exact pickup and let you contact the next rider.</p>:
          <p>While parked, accept one pickup to follow your current ride. The next rider can cancel for free until you finish this trip.</p>}
        {error&&<p className="error" role="alert">{error}</p>}
        {connectionError&&<p className="error" role="alert">{connectionError}</p>}
        {queuedRide?<>{render(queuedRide,'reserved',decide)}
          {confirm===queuedRide.id?<section>
            <p>Release this pickup for other drivers? Your current ride will continue.</p>
            <button type="button" className="primary" disabled={pending} onClick={()=>setConfirm(false)}>Keep next ride</button>
            <button type="button" className="secondary" disabled={pending} onClick={()=>decide('releaseNext',queuedRide.id)}>Confirm release</button>
          </section>:<button type="button" className="secondary" disabled={pending} onClick={()=>setConfirm(queuedRide.id)}>Release next ride</button>}
        </>:<>
          <div className="next-ride-count">
            <strong>{offers.length?'Available requests · '+offers.length:loading?'Checking requests…':'No matching requests yet'}</strong>
            <button type="button" className="circle" aria-label="Refresh next rides" disabled={pending||loading} onClick={refresh}>
              <RefreshCw className={loading?'spin':''} size={16}/>
            </button>
          </div>
          {!offers.length&&!loading&&<p>New requests appear automatically while this window is open.</p>}
          {!connectionError&&offers.map(offer=>render(offer,'offer',decide))}
        </>}
      </div>
    </Modal>}
  </section>
}
