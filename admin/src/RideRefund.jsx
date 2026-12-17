import {useRef,useState} from 'react'
import {Wallet} from 'lucide-react'
import {parseCashCents} from '../../shared/totals.mjs'
import {Dialog} from './Dialog.jsx'
import {money,ref,stamp} from './model.js'

export function RideRefund({ride,save,close}) {
  const [partial,setPartial]=useState(false)
  const [amount,setAmount]=useState('')
  const [reason,setReason]=useState('')
  const [confirmed,setConfirmed]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const sending=useRef(false)
  const maximum=ride.refundableCents
  const cents=partial ? parseCashCents(amount) : maximum
  const valid=cents>0 && cents<=maximum
  const ready=confirmed && valid && reason.trim().length>=5
  const dismiss=()=>{if (!sending.current) close(!!error)}
  async function submit(event) {
    event.preventDefault()
    if (!ready || sending.current) return
    sending.current=true
    setBusy(true)
    setError('')
    try {
      await save({action:'adminRefundRide',id:ride.id,amountCents:cents,reason:reason.trim()})
    } catch(e) {
      setError(e.message)
      setConfirmed(false)
    } finally {
      sending.current=false
      setBusy(false)
    }
  }
  return <Dialog title={'Refund ride '+ref(ride.id)} close={dismiss} busy={busy}>
    <div className="review-panel">
      <div className="review-summary">
        <span className="review-symbol"><Wallet size={19} aria-hidden/></span>
        <div><strong dir="auto">{ride.rider}</strong><span>Rider {ref(ride.riderId)}</span></div>
        <div className="review-sum"><strong>{money(maximum)}</strong><span>Refundable</span></div>
      </div>
      <dl className="review-facts">
        <div><dt>Paid</dt><dd>{stamp(ride.paidAt)}</dd></div>
        <div><dt>Collected fare</dt><dd>{money(ride.totalCents)}</dd></div>
        {ride.totalCents>maximum && <div><dt>Earlier charges excluded</dt><dd>{money(ride.totalCents-maximum)}</dd></div>}
      </dl>
      <form onSubmit={submit} autoComplete="off" aria-busy={busy}>
        <fieldset disabled={busy}>
          <legend>Refund amount</legend>
          <div className="review-options">
            {[false,true].map(value=><label key={String(value)}>
              <input type="radio" name="amount" checked={partial===value}
                onChange={()=>{setPartial(value);setConfirmed(false)}}/>
              {value?'Partial refund':'Full refund'}
            </label>)}
          </div>
        </fieldset>
        {partial && <div className="access-form">
          <label>Amount in PKR
            <input inputMode="decimal" required value={amount} disabled={busy} placeholder="0.00"
              aria-invalid={!!amount && !valid} onChange={e=>{setAmount(e.target.value);setConfirmed(false)}}/>
          </label>
          <small>Enter Rs 0.01 to {money(maximum)}.</small>
        </div>}
        <div className="review-reason">
          <label htmlFor="refund-reason">Reason for the rider</label><span>{reason.length}/300</span>
          <textarea id="refund-reason" value={reason} dir="auto" required minLength={5} maxLength={300} rows={3}
            disabled={busy} onChange={e=>{setReason(e.target.value);setConfirmed(false)}}/>
          <p>The rider will see this in wallet history. Omit contact details and codes.</p>
        </div>
        <p>Roam funds the refund. Driver earnings stay unchanged. A ride can be refunded only once, even for a partial amount.</p>
        <label className="review-check">
          <input type="checkbox" disabled={busy || !valid || reason.trim().length<5} required checked={confirmed}
            onChange={e=>setConfirmed(e.target.checked)}/>
          <span>Credit {valid?<strong>{money(cents)}</strong>:'this amount'} to the original rider’s wallet now.</span>
        </label>
        {error && <div role="alert" className="form-error">{error}</div>}
        <div className="review-actions">
          <button type="button" className="secondary" disabled={busy} onClick={dismiss}>{error?'Close & refresh':'Cancel'}</button>
          <button type="submit" className="primary" disabled={!ready || busy}>{busy?'Crediting…':'Confirm refund'}</button>
        </div>
      </form>
    </div>
  </Dialog>
}
