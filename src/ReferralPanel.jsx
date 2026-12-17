import {useState} from 'react'
import {Copy,Gift} from 'lucide-react'
import {money} from './Earnings.jsx'
import {dateStamp} from './time.js'
import './rewards.css'

export function ReferralPanel({program,credits=[],walletOnly}) {
  const [notice,setNotice]=useState('')
  const [limit,setLimit]=useState(5)
  if (!program?.code && (!walletOnly || !credits.length)) return null
  async function copy() {
    try {
      await navigator.clipboard.writeText(program.code)
      setNotice('Code copied.')
    } catch {
      setNotice('Select the code above to copy it manually.')
    }
  }
  return <section className="ride-rewards" aria-label="Referrals">
    {!!program?.code && <>
      <strong><Gift size={18}/>Invite a friend</strong>
      <p>Earn {program.referralByCategory?.length ? 'up to ' : ''}{money(program.referralCents)} in your wallet when a friend signs in, enters your code on their first personal booking and pays for the ride.</p>
      {!!program.referralByCategory?.length && <details className="reward-rates">
        <summary>Referral rewards by ride category</summary>
        <dl>{program.referralByCategory.map(({title,referralCents})=>
          <div key={title}><dt dir="auto">{title}</dt><dd>{referralCents?money(referralCents):'No reward'}</dd></div>
        )}</dl>
      </details>}
      <div className="reward-code">
        <b dir="ltr">{program.code}</b>
        <button type="button" onClick={copy}><Copy size={15}/>Copy code</button>
      </div>
      {notice && <p role="status">{notice}</p>}
    </>}
    {walletOnly && !!credits.length && <>
      <strong>Referral credits</strong>
      {credits.slice(0,limit).map((credit,i)=><div className="history-credit" key={i}>
        <span>{dateStamp(credit.createdAt)}</span><b>+{money(credit.amountCents)}</b>
      </div>)}
      {credits.length>limit && <button type="button" className="text-link" onClick={()=>setLimit(limit+10)}>More referral credits</button>}
    </>}
  </section>
}
