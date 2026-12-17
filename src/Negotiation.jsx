import {useEffect,useState} from 'react'
import {ChevronDown,Clock3,Handshake} from 'lucide-react'
import {riderCounterSeconds} from '../shared/rules.mjs'
import {bidFare,counterEarnings,maxBid,minBid,validBid} from '../shared/bids.mjs'
import {dispatch} from './dispatch.js'
import {money} from './Earnings.jsx'
import './negotiation.css'

function PercentPicker({label,value,onChange,disabled}) {
  return <div className="bid-picker">
    <label>
      <span>{label} <b>{value}%</b></span>
      <input type="range" min={minBid} max={maxBid} step="1" value={value} disabled={disabled}
        aria-label={label} aria-valuetext={value+'% of regular fare'}
        onChange={e=>onChange(Number(e.target.value))}/>
    </label>
    <div className="bid-presets">
      {[minBid,100,maxBid].map(percent=><button key={percent} type="button" disabled={disabled}
        aria-pressed={value===percent} onClick={()=>onChange(percent)}>{percent}%</button>)}
    </div>
  </div>
}

export function BidPicker({value=100,onChange,plan,category,disabled}) {
  const fare=bidFare(plan,category,value)
  return <section className="bid-box" aria-label="Negotiate fare">
    <div className="bid-heading"><Handshake size={19} aria-hidden/>Set your offer</div>
    <p>Drivers can accept your offer or suggest another fare. Negotiated rides have a fixed route.</p>
    <PercentPicker label="Share of regular fare" value={value} onChange={onChange} disabled={disabled}/>
    <div className="bid-price" aria-live="polite">
      <span>Fare before tax</span>
      <div>{value!==100&&<s>{money(fare.subtotalCents-fare.adjustmentCents)}</s>}<b>{money(fare.subtotalCents)}</b></div>
    </div>
    <p>Taxes and fees use this fare. Check the trip total before requesting.</p>
  </section>
}

// Measure elapsed time against the dispatch timestamp, including on
// devices where the system clock differs from the server's.
function useCounterClock(serverNow) {
  const [clock,setClock]=useState()
  useEffect(()=>{
    if(!Number.isFinite(serverNow))return
    const start=performance.now()
    const timer=setInterval(()=>setClock({serverNow,elapsed:performance.now()-start}),500)
    return ()=>clearInterval(timer)
  },[serverNow])
  return serverNow+(clock?.serverNow===serverNow ? clock?.elapsed??0 : 0)
}

const seconds=(offer,now)=>Math.max(0,Math.ceil((offer.expiresAt-now)/1000))
function CounterTime({offer,now}) {
  return <span className="bid-timer" role="timer" aria-live="off"><Clock3 size={15} aria-hidden/>{seconds(offer,now)}s</span>
}

export function DriverCounter({ride,auth,plate,refresh,disabled}) {
  if(!validBid(ride.bidPercent) || ride.manualOfferId || !auth || !plate)return null
  return <DriverProposal ride={ride} auth={auth} plate={plate} refresh={refresh} disabled={disabled}/>
}

function DriverProposal({ride,auth,plate,refresh,disabled}) {
  const [expanded,setExpanded]=useState(false)
  const [bidPercent,setBid]=useState(()=>ride.bidPercent===maxBid?maxBid-5:Math.min(ride.bidPercent+5,maxBid))
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [sent,setSent]=useState(false)
  const {myCounter}=ride
  const now=useCounterClock(myCounter&&ride.counterNow)
  const active=myCounter&&seconds(myCounter,now)>0
  const {subtotalCents,netCents}=counterEarnings(ride,bidPercent)
  useEffect(()=>{if(myCounter)setSent(false)},[myCounter])

  async function submit() {
    if(disabled || busy || bidPercent===ride.bidPercent)return
    setBusy(true)
    setError('')
    try {
      await dispatch({action:'counterFare',...auth,id:ride.id,expectedPlate:plate,expectedNetCents:netCents,
        matchRound:ride.matchRound??0,offerRound:ride.offerRound??0,bidPercent})
      setSent(true)
      setExpanded(false)
      refresh()
    } catch (e) {
      setError(e.message)
      if(e.status===409)refresh()
    } finally {setBusy(false)}
  }
  return <section className="bid-box" aria-label="Fare negotiation">
    <div className="bid-heading"><Handshake size={19} aria-hidden/>Rider offered {ride.bidPercent}% of regular fare</div>
    {active?<div>
      <div className="bid-price" role="status">
        <b>{myCounter.declined?'Counteroffer declined':'Counteroffer sent'} · {myCounter.bidPercent}%</b>
        <CounterTime offer={myCounter} now={now}/>
      </div>
      <p>{myCounter.declined?'You can still accept the original offer.':<>If the rider accepts, you’ll keep {money(myCounter.netCents)}. Stay online.</>}</p>
    </div>:<>
      {sent&&<p role="status">Counteroffer sent. Keep this dashboard open.</p>}
      <button className="bid-expand" type="button" aria-expanded={expanded} disabled={busy||disabled}
        onClick={()=>{setError('');setExpanded(!expanded)}}>Make a counteroffer<ChevronDown size={17} aria-hidden/></button>
      {expanded&&<>
        <PercentPicker label="Your counteroffer" value={bidPercent} onChange={setBid} disabled={busy||disabled}/>
        <div className="bid-price">Fare before tax <b>{money(subtotalCents)}</b></div>
        <div className="bid-price" aria-live="polite">You keep <b>{money(netCents)}</b></div>
        <p>{bidPercent===ride.bidPercent?'Choose another price or accept the original offer below.':
          <>The rider has up to {riderCounterSeconds(ride)} seconds to accept. Stay online to receive the trip.</>}</p>
        <button className="primary" type="button" onClick={submit} disabled={busy||disabled||bidPercent===ride.bidPercent}>
          {busy?'Sending…':'Send counteroffer'}
        </button>
      </>}
    </>}
    {error&&<p className="error" role="alert">{error}</p>}
  </section>
}

export function CounterOffers({ride,token,refresh,disabled}) {
  if(!validBid(ride.bidPercent) || ride.status!=='searching')return null
  return <RiderOffers ride={ride} token={token} refresh={refresh} disabled={disabled}/>
}

function RiderOffers({ride,token,refresh,disabled}) {
  const [busy,setBusy]=useState('')
  const [error,setError]=useState('')
  const now=useCounterClock(ride.counterOffers?.length ? ride.counterNow : undefined)
  const counters=ride.counterOffers?.filter(c=>seconds(c,now)>0)??[]

  async function decide(counter,accept) {
    if(busy || disabled || !seconds(counter,now))return
    setBusy(counter.id)
    setError('')
    try {
      await dispatch({action:accept?'takeCounter':'declineCounter',token,id:ride.id,counterId:counter.id,
        expectedTotalCents:counter.totalCents,matchRound:ride.matchRound??0})
    } catch(e) {setError(e.message)}
    finally {setBusy('');refresh()}
  }
  return <section className="bid-box" aria-label="Driver counteroffers">
    <div className="bid-heading"><Handshake size={19} aria-hidden/>Your offer · {money(ride.quoteCents)}</div>
    <p role="status">{counters.length?'Accept a counteroffer to confirm the ride at its new total.':<>You have up to {riderCounterSeconds(ride)} seconds to review each driver’s counteroffer.</>}</p>
    {counters.map(counter=><article key={counter.id} className="bid-counter">
      <div className="bid-price"><b><bdi>{counter.name}</bdi> · {counter.bidPercent}%</b><CounterTime offer={counter} now={now}/></div>
      <div className="bid-price">New total <b>{money(counter.totalCents)}</b></div>
      <p>Wallet {money(counter.walletCents)} · Cash {money(counter.totalCents-counter.walletCents)}</p>
      <div className="bid-decision">
        <button type="button" disabled={disabled||!!busy} className="secondary" onClick={()=>decide(counter,false)}>Decline</button>
        <button type="button" disabled={disabled||!!busy} className="primary" onClick={()=>decide(counter,true)}>
          {busy===counter.id?'Updating…':'Accept '+money(counter.totalCents)}
        </button>
      </div>
    </article>)}
    {error&&<p className="error" role="alert">{error}</p>}
  </section>
}
