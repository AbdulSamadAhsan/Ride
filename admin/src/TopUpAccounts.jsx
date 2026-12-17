import { useRef, useState } from 'react'
import { Check, Landmark, Pencil, Smartphone } from 'lucide-react'
import { mobileRecipient, bankRecipient } from '../../src/change-recipient.mjs'
import { Dialog } from './Dialog.jsx'
import { labels } from './model.js'
import './top-up-accounts.css'

const methods=['easypaisa','jazzcash','bank']

export function TopUpDestinations({accounts,busy,edit}) {
  const enabled=methods.some(method=>accounts?.[method])
  return <section className="panel top-up-destinations">
    <div className="panel-title">
      <h2>Receiving accounts</h2>
      <button className={enabled?'secondary':'primary'} disabled={busy} onClick={edit}>
        <Pencil size={15}/>{enabled?'Edit accounts':'Set up accounts'}
      </button>
    </div>
    {enabled ? <div className="top-up-methods">
      {methods.map(method=>{
        const account=accounts?.[method]
        const Icon=method==='bank'?Landmark:Smartphone
        return <div key={method}>
          <i><Icon size={18} aria-hidden/></i>
          <div>
            <b>{labels[method]}</b>
            {account?<small><bdi>{account.bank||account.title}</bdi> · •••• {account.number.slice(-4)}</small>:<small>Off</small>}
          </div>
        </div>
      })}
    </div> : <p>Transfers are off. Add a company account for Easypaisa, JazzCash or bank transfers to offer this option to riders.</p>}
  </section>
}

export function TopUpAccountEditor({current,save,close}) {
  const [draft,setDraft]=useState(current)
  const [verified,setVerified]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const saving=useRef(false)
  const enabled=methods.some(method=>draft[method])
  function update(next) {
    setDraft(next)
    setVerified(false)
    setError('')
  }
  async function submit(event) {
    event.preventDefault()
    if(!verified||saving.current) return
    const accounts={revision:current.revision}
    for(const method of methods) {
      const account=draft[method]
      if(!account) continue
      const title=account.title.trim()
      const bank=account.bank?.trim()
      if(!title) return setError('Enter the account title for '+labels[method]+'.')
      if(method==='bank'&&!bank) return setError('Enter the receiving bank’s name.')
      const number=method==='bank'?bankRecipient(account.number):mobileRecipient(account.number)
      if(!number) return setError(method==='bank'
        ? 'Enter a 6–24 digit account number or valid Pakistani IBAN.'
        : 'Enter a Pakistani mobile number for '+labels[method]+' starting with 03 or +92 3.')
      accounts[method]={title,number,...(method==='bank'&&{bank})}
    }
    saving.current=true
    setBusy(true)
    setError('')
    try {await save({action:'saveTopUpAccounts',accounts})}
    catch(e) {setError((e).message)}
    finally {saving.current=false;setBusy(false)}
  }
  return <Dialog title="Receiving accounts" close={close} busy={busy}>
    <div className="review-panel">
      <p>Riders will see the full details of each enabled account. Enter only company accounts that can receive payments in Pakistani rupees.</p>
      <form onSubmit={submit} autoComplete="off" aria-busy={busy}>
        {methods.map(method=>{
          const account=draft[method]
          const bank=method==='bank'
          return <fieldset key={method} disabled={busy} className="top-up-editor" aria-label={labels[method]}>
            <label className="top-up-toggle">
              <input type="checkbox" checked={!!account} onChange={e=>update({...draft,
                [method]:e.target.checked?(current[method]??{title:'',number:''}):undefined})}/>
              {labels[method]}
            </label>
            {account&&<div className="top-up-fields">
              {bank&&<label>Bank name
                <input value={account.bank??''} required maxLength={80} dir="auto"
                  onChange={e=>update({...draft,[method]:{...account,bank:e.target.value}})}/>
              </label>}
              <label>Account title
                <input value={account.title} required maxLength={80} dir="auto"
                  onChange={e=>update({...draft,[method]:{...account,title:e.target.value}})}/>
              </label>
              <label>{bank?'Account number or IBAN':'Mobile number'}
                <input type={bank?'text':'tel'} value={account.number} required dir="ltr" maxLength={48} spellCheck={false}
                  autoCapitalize={bank?'characters':'off'} placeholder={bank?'Account number or PK IBAN':'03xx xxxxxxx'}
                  onChange={e=>update({...draft,[method]:{...account,number:e.target.value}})}/>
              </label>
            </div>}
          </fieldset>
        })}
        <label className="review-check">
          <input type="checkbox" checked={verified} onChange={e=>setVerified(e.target.checked)} required disabled={busy}/>
          <span>{enabled?'I verified the receiving details and want to share them with riders.':'Turn off all wallet transfers for riders.'}</span>
        </label>
        {error&&<div className="form-error" role="alert">{error}</div>}
        <div className="review-actions">
          <button type="button" className="secondary" onClick={close} disabled={busy}>Cancel</button>
          <button type="submit" className="primary" disabled={busy||!verified||(!enabled&&!methods.some(method=>current[method]))}>
            {!busy&&<Check size={16}/>}{busy?'Saving…':'Save accounts'}
          </button>
        </div>
      </form>
    </div>
  </Dialog>
}
