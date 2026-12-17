import { useRef, useState } from 'react'
import { ArrowUp, Check, Plus, SlidersHorizontal, Trash2 } from 'lucide-react'
import { emptyRules, validateRules } from '../../shared/rules.mjs'
import { parseCashCents } from '../../shared/totals.mjs'
import { offers } from '../../shared/customer.mjs'
import { Dialog } from './Dialog.jsx'
import { money } from './model.js'
import './rules.css'

const amounts=[
  ['loyaltyCents','Rider loyalty reward','Wallet credit per paid ride.'],
  ['driverBonusCents','Driver bonus','Extra driver earnings per paid ride.'],
  ['referralCents','Referral reward','For the referrer after the new rider’s first paid ride.'],
  ['tipLimitCents','Maximum wallet tip','Per ride, subject to the rider’s available wallet balance.'],
  ['groupLimitCents','Group allowance limit','Maximum transfer to a family or business group member.'],
]
const passAmounts=['riderPassCents','driverPassCents']
const amountKeys=[...amounts.map(([key])=>key),...passAmounts]
const hours=Array.from({length:24},(_,hour)=>String(hour).padStart(2,'0')+':00')
const change=n=>(n>0?'+':'')+n+'%'
const rupees=cents=>String(cents/100)
const number=value=>String(value).trim()===''?NaN:Number(value)
const enabled=r=>[...amountKeys.map(key=>r[key]),r.refundPercent,r.surgePercent,r.areas.length,r.promotions.length].filter(Boolean).length

function toDraft(rules) {
  const draft={...rules}
  for(const key of amountKeys) draft[key]=rupees(rules[key])
  draft.promotions=rules.promotions.map(p=>({...p,cap:rupees(p.cap)}))
  return draft
}

function toRules(draft) {
  const rules={...draft}
  for(const key of amountKeys) rules[key]=parseCashCents(draft[key])
  for(const key of ['refundPercent','surgePercent','surgeStart','surgeEnd','riderPassPercent','driverPassPercent']) rules[key]=number(draft[key])
  rules.promotions=rules.promotions.map(p=>({...p,percent:number(p.percent),cap:parseCashCents(p.cap)}))
  rules.areas=rules.areas.map(a=>({...a,lat:number(a.lat),lon:number(a.lon),radiusKm:number(a.radiusKm),percent:number(a.percent)}))
  return validateRules(rules)
}

function Summary({rules}) {
  return <>
    <p>Review the full policy below. Saving replaces the current rules.</p>
    <dl className="rules-facts">
      <div><dt>Dispute refund</dt><dd>{rules.refundPercent?rules.refundPercent+'%':'Off'}</dd></div>
      {amounts.map(([key,label])=><div key={key}><dt>{label}</dt><dd>{rules[key]?money(rules[key]):'Off'}</dd></div>)}
      <div><dt>Rider pass</dt><dd>{rules.riderPassCents?money(rules.riderPassCents)+'/month · '+rules.riderPassPercent+'% off':'Off'}</dd></div>
      <div><dt>Driver pass</dt><dd>{rules.driverPassCents?money(rules.driverPassCents)+'/month · '+rules.driverPassPercent+'% commission':'Off'}</dd></div>
      <div><dt>Peak pricing</dt><dd>{rules.surgePercent?change(rules.surgePercent)+' · '+hours[rules.surgeStart]+'–'+hours[rules.surgeEnd]+' PKT':'Off'}</dd></div>
      <div><dt>Pickup restrictions</dt><dd>{rules.limitArea?'Listed areas only':'All service areas'}</dd></div>
      <div><dt>Area rates</dt><dd>{rules.areas.length||'Off'}</dd></div>
      {rules.areas.map((a,i)=><div key={i}><dt>{i+1}. <bdi>{a.name}</bdi><small>{a.lat}, {a.lon}</small></dt><dd>{a.radiusKm} km · {change(a.percent)}</dd></div>)}
      <div><dt>Custom promotions</dt><dd>{rules.promotions.length||'Off'}</dd></div>
      {rules.promotions.map(p=><div key={p.code}><dt>{p.code}<small>{p.first?'First ride only':'All eligible rides'}</small></dt><dd>{p.percent}% off · up to {money(p.cap)}</dd></div>)}
    </dl>
    {rules.limitArea&&<p className="rule-warning">Roam will block new pickups outside the listed circles.</p>}
  </>
}

function Editor({current,revision,busy,save,close}) {
  const [original]=useState(()=>({revision,rules:current}))
  const [draft,setDraft]=useState(()=>toDraft(original.rules))
  const [review,setReview]=useState()
  const [error,setError]=useState('')
  const [working,setWorking]=useState(false)
  const sending=useRef(false)
  const top=useRef(null)
  const stale=original.revision!==revision
  const disabled=working||busy
  const dismiss=()=>{if(!sending.current) close()}
  function changeStep(target) {
    setReview(target)
    setError('')
    top.current?.closest('dialog')?.scrollTo(0,0)
  }
  function update(key,value) {
    setError('')
    setDraft(d=>({...d,[key]:value,...(key==='areas'&&!value.length&&{limitArea:false})}))
  }
  function edit(list,i,key,value) {
    update(list,draft[list].map((item,index)=>i===index?{...item,[key]:value}:item))
  }
  function remove(list,i) {
    update(list,draft[list].filter((_,index)=>index!==i))
  }
  function moveUp(i) {
    const next=draft.areas.slice()
    next.splice(i-1,0,next.splice(i,1)[0])
    update('areas',next)
  }
  async function submit(event) {
    event.preventDefault()
    if (disabled||stale||sending.current) return
    if (!review) {
      try {changeStep(toRules(draft))}
      catch(e) {setError(e.message)}
      return
    }
    sending.current=true
    setWorking(true)
    setError('')
    try {
      await save({action:'saveRules',revision:original.revision,rules:review})
      close()
    } catch(e) {
      setError(e.message)
    } finally {
      sending.current=false
      setWorking(false)
    }
  }
  return <Dialog title={review?'Review operating rules':'Operating rules'} close={dismiss} busy={working}>
    <form ref={top} className="rules-form" onSubmit={submit} autoComplete="off" aria-busy={working}>
      {review?<Summary rules={review}/>:<>
        <p>Optional rules are off by default. Enter amounts in PKR up to Rs 999,999.99 with at most two decimal places. Use whole percentages.</p>
        <fieldset>
          <legend>Refunds, rewards and tips</legend>
          <p>Enter zero to disable a refund, reward or payment limit.</p>
          <label>Dispute refund (%)
            <input type="number" min="0" max="100" step="1" required value={draft.refundPercent} onChange={e=>update('refundPercent',e.target.value)}/>
          </label>
          <p>When an admin supports a ride or fare dispute, credit this share of the eligible paid fare to the original booking wallet. One refund per ride. Earlier debts are excluded.</p>
          <div className="rules-grid">
            {amounts.map(([key,label,hint])=><div key={key}>
              <label>{label} (PKR)
                <input type="text" inputMode="decimal" required maxLength={9} value={draft[key]} onChange={e=>update(key,e.target.value)}/>
              </label>
              <p>{hint}</p>
            </div>)}
          </div>
        </fieldset>
        <fieldset>
          <legend>Monthly passes</legend>
          <p>Set both fields for a pass to zero to turn it off. Riders pay from their wallet for a discount on each eligible ride.</p>
          {passAmounts.map((key,i)=>{
            const percent=i?'driverPassPercent':'riderPassPercent'
            return <div className="rules-grid" key={key}>
              <label>{i?'Driver':'Rider'} pass fee (PKR)
                <input type="text" inputMode="decimal" required maxLength={9} value={draft[key]} onChange={e=>update(key,e.target.value)}/>
              </label>
              <label>{i?'Driver commission':'Rider discount'} (%)
                <input type="number" min="0" max="99" step="1" required value={draft[percent]} onChange={e=>update(percent,e.target.value)}/>
              </label>
            </div>
          })}
          <p>The driver pass lasts 30 days from payment confirmation with no automatic renewal. The rate caps commission. Lower category rates stay lower. A paid pass with a 0% cap waives commission.</p>
        </fieldset>
        <fieldset>
          <legend>Peak hours</legend>
          <label>Peak price increase (%)
            <input type="number" min="0" max="100" step="1" required value={draft.surgePercent} onChange={e=>update('surgePercent',e.target.value)}/>
          </label>
          <div className="rules-grid">
            {['surgeStart','surgeEnd'].map((key,i)=><label key={key}>{i?'End hour':'Start hour'} (PKT)
              <select value={draft[key]} onChange={e=>update(key,e.target.value)}>
                {hours.map((hour,index)=><option key={index} value={index}>{hour}</option>)}
              </select>
            </label>)}
          </div>
          <p>Zero disables peak pricing. Uses the scheduled pickup hour or booking time for immediate rides. The end hour is excluded. An earlier end hour runs overnight.</p>
        </fieldset>
        <fieldset>
          <legend>Pickup areas</legend>
          <p>Enter a centre in Pakistan and a radius of 1–500 km. The first matching area applies. Area and peak adjustments multiply the base fare, minimum, per-km and per-minute rates.</p>
          {draft.areas.map((area,i)=><div className="rule-item" key={i}>
            <div className="rule-item-head">
              <b>Area {i+1}</b>
              {i>0&&<button type="button" className="icon" onClick={()=>moveUp(i)} aria-label={'Move area '+(i+1)+' up'}><ArrowUp size={17}/></button>}
              <button type="button" className="icon" aria-label={'Remove area '+(i+1)} onClick={()=>remove('areas',i)}><Trash2 size={16}/></button>
            </div>
            <label>Area name
              <input type="text" dir="auto" maxLength={45} required value={area.name} onChange={e=>edit('areas',i,'name',e.target.value)}/>
            </label>
            <div className="rules-grid">
              {['lat','lon'].map((key,j)=><label key={key}>{j?'Longitude':'Latitude'}
                <input type="number" inputMode="decimal" step="any" placeholder={j?'67.0404':'24.8745'} required value={area[key]}
                  onChange={e=>edit('areas',i,key,e.target.value)}/>
              </label>)}
              <label>Radius (km)
                <input type="number" min="1" max="500" step="1" required value={area.radiusKm} onChange={e=>edit('areas',i,'radiusKm',e.target.value)}/>
              </label>
              <label>Price change (%)
                <input type="number" min="-50" max="100" step="1" required value={area.percent} onChange={e=>edit('areas',i,'percent',e.target.value)}/>
              </label>
            </div>
            <p>Use −50 to 100%. Zero keeps the regular area price.</p>
          </div>)}
          <button className="secondary" type="button" disabled={draft.areas.length>=12} onClick={()=>update('areas',[...draft.areas,{name:'',lat:'',lon:'',radiusKm:5,percent:0}])}>
            <Plus size={16}/>Add area
          </button>
          <label className="rule-checkbox">
            <input type="checkbox" disabled={!draft.areas.length} checked={draft.limitArea} onChange={e=>update('limitArea',e.target.checked)}/>
            Restrict pickups to listed areas
          </label>
          <p>With restrictions off, riders can book elsewhere in the service area. Removing the last area turns restrictions off.</p>
        </fieldset>
        <fieldset>
          <legend>Custom promo codes</legend>
          <p>Use up to 12 unique codes with 3–20 letters, numbers, dashes or underscores. Built-in codes {offers.map(o=>o.code).join(' and ')} stay available. Only one code applies per ride.</p>
          {draft.promotions.map((promo,i)=><div className="rule-item" key={i}>
            <div className="rule-item-head">
              <b>Promotion {i+1}</b>
              <button type="button" className="icon" aria-label={'Remove promotion '+(i+1)} onClick={()=>remove('promotions',i)}><Trash2 size={16}/></button>
            </div>
            <label>Promo code
              <input type="text" minLength={3} maxLength={20} required value={promo.code} onChange={e=>edit('promotions',i,'code',e.target.value.toUpperCase())}/>
            </label>
            <div className="rules-grid">
              <label>Discount (%)
                <input type="number" min="1" max="99" step="1" required value={promo.percent} onChange={e=>edit('promotions',i,'percent',e.target.value)}/>
              </label>
              <label>Maximum (PKR)
                <input type="text" inputMode="decimal" required maxLength={9} value={promo.cap} onChange={e=>edit('promotions',i,'cap',e.target.value)}/>
              </label>
            </div>
            <label className="rule-checkbox"><input type="checkbox" checked={promo.first} onChange={e=>edit('promotions',i,'first',e.target.checked)}/>First ride only</label>
          </div>)}
          <button className="secondary" type="button" disabled={draft.promotions.length>=12} onClick={()=>update('promotions',[...draft.promotions,{code:'',percent:'',cap:'',first:false}])}>
            <Plus size={16}/>Add promo code
          </button>
        </fieldset>
      </>}
      {(error||stale)&&<div className="form-error" role="alert">{stale?'The rules or categories changed. Close and reopen to review the latest settings.':error}</div>}
      <div className="rules-actions">
        <button type="button" className="secondary" disabled={disabled} onClick={review?()=>changeStep():dismiss}>{review?'Edit':'Cancel'}</button>
        <button type="submit" className="primary" disabled={disabled||stale}>{review&&<Check size={16}/>}{working?'Saving…':review?'Save rules':'Review rules'}</button>
      </div>
    </form>
  </Dialog>
}

export function Rules({catalog,busy,save}) {
  const [open,setOpen]=useState(false)
  const rules={...emptyRules,...catalog.rules}
  const count=enabled(rules)
  return <>
    <section className="panel rules-launch">
      <div><h2>Operating rules</h2>
        <p>{count?count+' of '+(amountKeys.length+4)+' settings active':'All optional rules are off'} · Refunds, rewards, passes, pricing and promotions</p>
      </div>
      <button type="button" className="secondary" aria-haspopup="dialog" disabled={busy} onClick={()=>setOpen(true)}><SlidersHorizontal size={17}/>Edit rules</button>
    </section>
    {open&&<Editor current={rules} revision={catalog.revision} busy={busy} save={save} close={()=>setOpen(false)}/>}
  </>
}
