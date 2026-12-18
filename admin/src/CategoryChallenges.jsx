import { useState } from 'react'
import { CircleAlert, Pencil, Plus, Target } from 'lucide-react'
import { parseCashCents } from '../../shared/totals.mjs'
import { money, shortDay, stamp } from './model.js'

const periods={day:'Daily',week:'Weekly'}

function schedule({period,periodStart,periodEnd}) {
  const start=shortDay(periodStart)
  if (period==='day')return 'Today · '+start+'. Resets daily at midnight PKT.'
  return 'This week · '+start+' – '+shortDay(periodEnd-1)+'. Resets every Monday at midnight PKT.'
}

export function CategoryTargets({targets,busy,select}) {
  const [period,setPeriod]=useState('week')
  if (!targets?.length)return null
  return <section className="panel reward-targets" aria-label="Category targets">
    <div className="panel-title">
      <h2><Target size={19} aria-hidden/>Category targets</h2>
      <div className="reward-period" role="group" aria-label="Target period">
        {Object.entries(periods).map(([key,label])=><button type="button" key={key}
          aria-pressed={key===period} onClick={()=>setPeriod(key)}>{label}</button>)}
      </div>
    </div>
    <p>{schedule(targets[0][period])} Drivers can earn daily, weekly and fleet bonuses together.</p>
    {targets.map(({vehicle,title,[period]:plan})=>{
      const action=plan.enabled?'Edit target':'Set target'
      const Icon=plan.enabled?Pencil:Plus
      return <div className="reward-target" key={vehicle}>
        <bdi>{title}</bdi>
        {plan.enabled?<span>{plan.target} paid {plan.target===1?'ride':'rides'} · <b>{money(plan.amountCents)}</b>
          {plan.startsAt>plan.periodStart&&<small>From {stamp(plan.startsAt)}</small>}</span>:
          <span className="reward-off">Off</span>}
        <button type="button" className="secondary" disabled={busy} aria-label={action+' for '+title}
          onClick={()=>select({vehicle,title,plan})} aria-haspopup="dialog">
          <Icon size={15} aria-hidden/>{action}
        </button>
      </div>
    })}
  </section>
}

export const categoryTargetTitle=({title,plan})=>title+' · '+periods[plan.period]

export function CategoryEditor({feed,selection,busy,save}) {
  const {vehicle,title,plan}=selection
  const {period,periodStart}=plan
  const [enabled,setEnabled]=useState(true)
  const [rides,setRides]=useState(plan.enabled?String(plan.target):'')
  const [amount,setAmount]=useState(plan.enabled?(plan.amountCents/100).toFixed(2):'')
  const [error,setError]=useState('')
  const target=Number(rides)
  const amountCents=parseCashCents(amount)
  const unchanged=enabled&&plan.enabled&&target===plan.target&&amountCents===plan.amountCents
  async function update(e) {
    e.preventDefault()
    if (busy||unchanged)return
    if (enabled) {
      if (!Number.isInteger(target)||target<1||target>1000)return setError('Enter a target of 1 to 1,000 paid rides.')
      if (!amountCents||amountCents>10_000_000)return setError('Enter Rs 0.01 to Rs 100,000 with up to two decimal places.')
    }
    setError('')
    await save({action:'saveCategoryChallenge',vehicle,period,periodStart,revision:feed.categoryRevision,
      catalogRevision:feed.catalogRevision,enabled,...(enabled&&{target,amountCents})},
      categoryTargetTitle(selection)+(enabled?' · Target saved.':' · Target turned off.'))
  }
  return <form className="rewards-form" onSubmit={update} onChange={()=>setError('')} autoComplete="off">
    <p>{schedule(plan)}</p>
    {plan.enabled&&<label className="rewards-check"><input type="checkbox" checked={enabled}
      disabled={busy} onChange={e=>setEnabled(e.target.checked)}/>Enable target</label>}
    {enabled?<><label>Paid ride target
      <input type="number" inputMode="numeric" min="1" max="1000" step="1" required value={rides}
        onChange={e=>setRides(e.target.value)} disabled={busy}/></label>
      <label>Bonus per driver in PKR
        <input inputMode="decimal" maxLength={9} required value={amount}
          onChange={e=>setAmount(e.target.value)} disabled={busy}/></label>
      <p>Only <bdi>{title}</bdi> rides paid after you save count. Drivers can claim once per {period==='day'?'day':'week'}.</p>
    </>:<p>Turn off the {periods[period].toLowerCase()} target for <bdi>{title}</bdi> only.</p>}
    {plan.enabled&&<div className="reward-warning"><CircleAlert size={17} aria-hidden/>
      <span>{enabled?'Saving a change restarts':'Turning off this target clears'} unfinished progress for this target only. Drivers keep earned and claimed bonuses.</span>
    </div>}
    {error&&<p className="form-error" role="alert">{error}</p>}
    <button type="submit" className="primary" disabled={busy||unchanged}>{busy?'Saving…':enabled?'Save target':'Turn off target'}</button>
  </form>
}
