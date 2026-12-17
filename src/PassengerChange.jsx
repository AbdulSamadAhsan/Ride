import { useId, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { bankRecipient, mobileRecipient } from './change-recipient.mjs'
import { money } from './Earnings.jsx'
import './passenger-change.css'

const methods = ['easypaisa','jazzcash','bank']
export const changeLabel = {easypaisa:'Easypaisa', jazzcash:'JazzCash', bank:'Bank transfer'}

function CopyRecipient({recipient, bank}) {
  const [result,setResult] = useState()
  async function copy() {
    try {
      await navigator.clipboard.writeText(recipient)
      setResult('copied')
    } catch {
      setResult('manual')
    }
  }
  return <div className="change-copy">
    <strong dir="ltr">{recipient}</strong>
    <button type="button" onClick={copy}>
      {result==='copied' ? <Check size={16}/> : <Copy size={16}/>}
      {bank ? 'Copy account' : 'Copy number'}
    </button>
    {result && <small role="status">{result==='copied' ? 'Copied to your clipboard.' : 'Select the number above to copy it manually.'}</small>}
  </div>
}

export function PassengerTransfer({amountCents,disabled,confirmed,onConfirm}) {
  // Only the method and amount can leave this component. Closing the form
  // discards the passenger's account details.
  const [method,setMethod] = useState()
  const [number,setNumber] = useState('')
  const [bankName,setBankName] = useState('')
  const id = useId()
  const bank = method==='bank'
  const recipient = bank ? bankRecipient(number) : mobileRecipient(number)
  const bankValid = !bank || /\p{L}/u.test(bankName)
  const ready = !!recipient && bankValid
  const invalid = !!number && !recipient
  const checked = ready && confirmed?.method===method && confirmed?.amountCents===amountCents

  return <fieldset className="passenger-transfer" disabled={disabled}>
    <legend>Return change via</legend>
    <div className="change-methods" role="group" aria-label="Transfer method">
      {methods.map(option=><button type="button" key={option} aria-pressed={option===method} onClick={()=>{
        if (method===option) return
        onConfirm()
        setMethod(option)
        setNumber('')
        setBankName('')
      }}>{changeLabel[option]}</button>)}
    </div>
    {method && <>
      {bank && <label className="change-field">Bank name
        <input value={bankName} autoComplete="off" spellCheck={false} autoCorrect="off" dir="auto" maxLength={80}
          onChange={e=>{onConfirm();setBankName(e.target.value)}} required aria-invalid={!!bankName && !bankValid}/>
      </label>}
      {bank && bankName && !bankValid && <small className="change-warning">Enter the name of the passenger’s bank.</small>}
      <label className="change-field">{bank ? 'Account number or IBAN' : 'Mobile number'}
        <input type={bank ? 'text' : 'tel'} inputMode={bank ? 'text' : 'tel'}
          value={number} autoComplete="off" autoCorrect="off" autoCapitalize={bank ? 'characters' : 'off'} spellCheck={false}
          dir="ltr" required maxLength={48} placeholder={bank ? 'Account number or PK IBAN' : '03xx xxxxxxx'}
          onChange={e=>{onConfirm();setNumber(e.target.value)}} aria-invalid={invalid} aria-describedby={invalid?id:undefined}/>
      </label>
      {invalid && <small id={id} className="change-warning">{bank
        ? 'Enter a 6–24 digit account number or a valid Pakistani IBAN.'
        : 'Enter a Pakistani mobile number starting with 03 or +92 3.'}</small>}
      {recipient && <CopyRecipient key={recipient} recipient={recipient} bank={bank}/>}
      <p>Check the recipient’s name in your {bank ? 'banking' : changeLabel[method]} app before sending the change. Roam doesn’t save these account details.</p>
      <label className="change-sent">
        <input type="checkbox" checked={checked} disabled={!ready} onChange={e=>{
          onConfirm(e.target.checked && ready ? {method,amountCents} : undefined)
        }}/>
        <span>I checked the recipient and sent <strong>{money(amountCents)}</strong> to the passenger.</span>
      </label>
    </>}
  </fieldset>
}

export function PassengerChangeReceipt({fare}) {
  const change = fare.passengerChange
  if (!fare.paidAt || !change) return null
  return <div className="passenger-return">
    {!!fare.cashReceivedCents && <div>Cash received <strong>{money(fare.cashReceivedCents)}</strong></div>}
    <div>Passenger change <strong>{money(change.amountCents)}</strong></div>
    <small>{changeLabel[change.method]} · Reported by the driver</small>
  </div>
}
