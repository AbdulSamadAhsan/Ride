import {useState} from 'react'
import {Pencil, Wallet} from 'lucide-react'
import {withdrawalCents, withdrawalInput} from '../../shared/change-recipient.mjs'
import {Dialog} from './Dialog.jsx'
import {money} from './model.js'
import './dues-limit.css'

const initial={limitCents:null,revision:0}
const maxLimit=1_000_000_000
const countLabel=n=>n===1?'1 driver':n+' drivers'

export function DuesLimit({policy=initial,drivers,busy,open}) {
  const enabled=policy.limitCents!=null
  const paused=drivers.filter(d=>d.duesPaused).length
  return <section className="panel dues-limit" aria-labelledby="dues-heading">
    <div>
      <h2 id="dues-heading"><Wallet size={20} aria-hidden/>Driver dues limit</h2>
      <strong>{enabled?money(policy.limitCents):'Off'}</strong>
      {enabled&&<span>{countLabel(paused)} paused</span>}
      <p>When a driver owes more than the limit, new rides pause until the full balance is cleared.</p>
    </div>
    <div className="dues-actions">
      {enabled&&<button type="button" className="secondary" aria-haspopup="dialog" disabled={busy}
        onClick={()=>open(true)}>Turn off</button>}
      <button type="button" className="primary" aria-haspopup="dialog" disabled={busy} onClick={()=>open(false)}>
        <Pencil size={16} aria-hidden/>{enabled?'Edit limit':'Set limit'}
      </button>
    </div>
  </section>
}

export function DuesLimitEditor({policy=initial,drivers,busy,disable,save,refresh,close}) {
  const [value,setValue]=useState(()=>policy.limitCents==null?'':withdrawalInput(policy.limitCents))
  const [review,setReview]=useState(disable)
  const [error,setError]=useState()
  const limitCents=disable?null:withdrawalCents(value)
  const invalid=!disable&&!(limitCents>0&&limitCents<=maxLimit)
  const paused=drivers.filter(d=>d.duesPaused).length
  const newlyPaused=drivers.filter(d=>!d.duesPaused&&d.dueCents>limitCents).length
  async function submit(event) {
    event.preventDefault()
    if(busy||invalid||error||limitCents===policy.limitCents)return
    if(!review)return setReview(true)
    try {
      await save({action:'saveDuesLimit',limitCents,revision:policy.revision})
    } catch(reason) {setError(reason.message)}
  }
  return <Dialog title={disable?'Turn off dues limit?':review?'Review dues limit':'Driver dues limit'} close={close} busy={busy}>
    <form className="dues-form" onSubmit={submit}>
      {!review&&<>
        <label>Due to Roam limit (Rs)
          <input required inputMode="decimal" autoComplete="off" placeholder="0.00" value={value}
            aria-describedby="dues-hint" aria-invalid={!!value&&invalid}
            onChange={e=>setValue(e.target.value)}/>
        </label>
        <small id="dues-hint" className={value&&invalid?'form-error':''}>
          Enter Rs 0.01 to {money(maxLimit)} with up to two decimal places.
        </small>
        <p>This limit applies to the full Due to Roam balance of every ride driver. Drivers at the limit can still receive rides.</p>
      </>}
      {review&&<div className="dues-message">
        <strong>{disable?'Remove the fleet limit':'New fleet limit · '+money(limitCents)}</strong>
        {disable?<p>The fleet will no longer restrict new rides for unpaid dues. Amounts owed stay unchanged.</p>:
          <p>Based on current balances, new rides will pause for {countLabel(newlyPaused)}.{paused>0&&' Already paused drivers will still need to clear their dues.'}</p>}
      </div>}
      {!disable&&<>
        <p>Above the limit, all new requests and assignments pause. Drivers can finish assigned trips and pay Roam.</p>
        <p>Only confirmed payments count. Once paused, a driver must clear all dues, even if you raise the limit.</p>
      </>}
      {error&&<p className="form-error" role="alert">{error}</p>}
      <div className="dues-actions">
        <button type="button" className="secondary" disabled={busy}
          onClick={review&&!disable&&!error?()=>setReview(false):close}>{review&&!disable&&!error?'Back':'Cancel'}</button>
        {error?<button type="button" className="primary" onClick={refresh}>Refresh drivers</button>:
          <button type="submit" className="primary" disabled={busy||invalid||limitCents===policy.limitCents}>
            {busy?'Saving…':disable?'Confirm turn off':review?'Save limit':'Review limit'}
          </button>}
      </div>
    </form>
  </Dialog>
}
