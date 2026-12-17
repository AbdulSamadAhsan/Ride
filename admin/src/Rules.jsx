import { useRef, useState } from 'react'
import { ArrowUp, Check, Plus, SlidersHorizontal, Trash2 } from 'lucide-react'
import { offerTimerLimits } from '../../shared/catalog.mjs'
import { emptyRules, validateRules } from '../../shared/rules.mjs'
import { parseCashCents } from '../../shared/totals.mjs'
import { Dialog } from './Dialog.jsx'
import { money } from './model.js'
import './rules.css'

const timers=[
  ['riderCounterSeconds','Customer response','Time to accept each fare counteroffer from a driver.'],
  ['driverOfferSeconds','Driver response','Time to accept new or repeated requests and exclusive admin offers.'],
]
const amounts=[
  ['loyaltyCents','Rider loyalty reward','Wallet credit per paid ride.'],
  ['driverBonusCents','Driver bonus','Extra driver earnings per paid ride.'],
  ['referralCents','Referral reward','For the referrer after the new rider’s first paid ride.'],
  ['tipLimitCents','Maximum tip','Customers choose a tip before requesting a ride. It is included in the payment total.'],
  ['groupLimitCents','Group allowance limit','Maximum transfer to a family or business group member.'],
]
const passAmounts=['riderPassCents','driverPassCents']
const amountKeys=[...amounts.map(([key])=>key),...passAmounts]
const hours=Array.from({length:24},(_,hour)=>String(hour).padStart(2,'0')+':00')
const change=n=>(n>0?'+':'')+n+'%'
const rupees=cents=>String(cents/100)
const number=value=>String(value).trim()===''?NaN:Number(value)
const schedules={always:'Every day',friday:'Fridays only',august14:'14 August only',paused:'Paused'}
const promoLists=['builtInPromotions','promotions']
const sections=['Offer timers','Refunds, rewards and tips','Monthly passes','Peak hours','Pickup areas','Promo codes']
const promoTiming=p=>schedules[p.schedule??'always']

function toDraft(rules) {
  const draft={...rules}
  for(const key of amountKeys) draft[key]=rupees(rules[key])
  for (const key of promoLists) draft[key]=rules[key].map(p=>({...p,schedule:p.schedule??'always',cap:rupees(p.cap)}))
  return draft
}

function toRules(draft) {
  const rules={...draft}
  for(const [key] of timers) rules[key]=number(draft[key])
  for(const key of amountKeys) rules[key]=parseCashCents(draft[key])
  for(const key of ['driverTipPercent','refundPercent','surgePercent','surgeStart','surgeEnd','riderPassPercent','driverPassPercent']) rules[key]=number(draft[key])
  for (const key of promoLists) rules[key]=draft[key].map(p=>({...p,percent:number(p.percent),cap:parseCashCents(p.cap)}))
  rules.areas=rules.areas.map(a=>({...a,lat:number(a.lat),lon:number(a.lon),radiusKm:number(a.radiusKm),percent:number(a.percent)}))
  return validateRules(rules)
}

function Summary({rules}) {
  return <>
    <p>Offer timers apply to new bookings only. Category settings stay in effect. Deleting a promo code also clears its category discounts.</p>
    <dl className="rules-facts">
      {timers.map(([key,label])=><div key={key}><dt>{label}</dt><dd>{rules[key]} seconds</dd></div>)}
      <div><dt>Dispute refund</dt><dd>{rules.refundPercent?rules.refundPercent+'%':'Off'}</dd></div>
      {amounts.map(([key,label])=><div key={key}><dt>{label}</dt><dd>{rules[key]?money(rules[key]):'Off'}</dd></div>)}
      <div><dt>Driver share of tips</dt><dd>{rules.driverTipPercent}%</dd></div>
      <div><dt>Rider pass</dt><dd>{rules.riderPassCents?money(rules.riderPassCents)+'/month · '+rules.riderPassPercent+'% off':'Off'}</dd></div>
      <div><dt>Driver pass</dt><dd>{rules.driverPassCents?money(rules.driverPassCents)+'/month · '+rules.driverPassPercent+'% commission cap':'Off'}</dd></div>
      <div><dt>Peak pricing</dt><dd>{rules.surgePercent?change(rules.surgePercent)+' · '+hours[rules.surgeStart]+'–'+hours[rules.surgeEnd]+' PKT':'Off'}</dd></div>
      <div><dt>Pickup restrictions</dt><dd>{rules.limitArea?'Listed areas only':'All service areas'}</dd></div>
      <div><dt>Area rates</dt><dd>{rules.areas.length||'Off'}</dd></div>
      {rules.areas.map((a,i)=><div key={i}><dt>{i+1}. <bdi>{a.name}</bdi><small>{a.lat}, {a.lon}{a.excludeAirports?' · Airport pickups exempt':''}</small></dt><dd>{a.radiusKm} km · {change(a.percent)}</dd></div>)}
      <div><dt>Promo codes</dt><dd>Booking time in PKT</dd></div>
      {[...rules.builtInPromotions,...rules.promotions].map(p=><div key={p.code}><dt>{p.code}<small>{promoTiming(p)}{p.first?' · First ride only':''}</small></dt><dd>{p.percent}% off · up to {money(p.cap)}</dd></div>)}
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
        <label>Jump to a setting
          <select value="" onChange={e=>top.current.querySelectorAll('fieldset')[Number(e.target.value)]?.scrollIntoView({block:'start'})}>
            <option disabled value="">Choose a section</option>
            {sections.map((section,i)=><option key={section} value={i}>{section}</option>)}
          </select>
        </label>
        <fieldset>
          <legend>Offer timers</legend>
          <p id="timer-limits">Enter {offerTimerLimits.min}–{offerTimerLimits.max} whole seconds for each fleet timer. Categories with their own timers keep them. Changes apply to new bookings only.</p>
          <div className="rules-grid">
            {timers.map(([key,label,hint])=><div key={key}>
              <label>{label} (seconds)
                <input type="number" inputMode="numeric" min={offerTimerLimits.min} max={offerTimerLimits.max} step="1" required
                  aria-describedby={key+'-hint timer-limits'} value={draft[key]} onChange={e=>update(key,e.target.value)}/>
              </label>
              <p id={key+'-hint'}>{hint}</p>
            </div>)}
          </div>
        </fieldset>
        <p>Enter amounts in PKR up to Rs 999,999.99 and use whole percentages. Existing bookings and paid passes keep their agreed rates.</p>
        <fieldset>
          <legend>Refunds, rewards and tips</legend>
          <p>Enter zero to disable a refund, reward or payment limit.</p>
          <label>Dispute refund (%)
            <input type="number" min="0" max="100" step="1" required value={draft.refundPercent} onChange={e=>update('refundPercent',e.target.value)}/>
          </label>
          <p>When an admin supports a ride or fare dispute, credit this share of the eligible paid fare to the original booking wallet. One refund per ride. Earlier debts and tips are excluded.</p>
          <div className="rules-grid">
            {amounts.map(([key,label,hint])=><div key={key}>
              <label>{label} (PKR)
                <input type="text" inputMode="decimal" required maxLength={9} value={draft[key]} onChange={e=>update(key,e.target.value)}/>
              </label>
              <p>{hint}</p>
            </div>)}
          </div>
          <label>Driver share of tips (%)
            <input type="number" min="1" max="100" step="1" required value={draft.driverTipPercent} onChange={e=>update('driverTipPercent',e.target.value)}/>
          </label>
          <p>At 100% the full tip goes to the driver. If you choose a lower share, the rider sees the amount Roam keeps before confirming.</p>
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
              <label>{i?'Driver commission cap':'Rider discount'} (%)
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
            <label className="rule-checkbox"><input type="checkbox" checked={!!area.excludeAirports}
              onChange={e=>edit('areas',i,'excludeAirports',e.target.checked)}/>Skip this adjustment for airport pickups</label>
            <p>Use −50 to 100%. Airport fees and peak pricing are separate.</p>
          </div>)}
          <button className="secondary" type="button" disabled={draft.areas.length>=12} onClick={()=>update('areas',[...draft.areas,{name:'',lat:'',lon:'',radiusKm:5,percent:0,excludeAirports:true}])}>
            <Plus size={16}/>Add area
          </button>
          <label className="rule-checkbox">
            <input type="checkbox" disabled={!draft.areas.length} checked={draft.limitArea} onChange={e=>update('limitArea',e.target.checked)}/>
            Restrict pickups to listed areas
          </label>
          <p>With restrictions off, riders can book elsewhere in the service area. Removing the last area turns restrictions off.</p>
        </fieldset>
        <fieldset>
          <legend>Promo codes</legend>
          <p>Availability uses the booking date in Pakistan, including for scheduled trips. Only one code applies per booking. Choose Paused to keep a code for later.</p>
          {promoLists.map((list,index)=>{
            const builtIn=index===0
            return <div key={list}>
              <h3>{builtIn?'Built-in codes':'Custom codes'}</h3>
              {!builtIn&&<p>Add up to 12 unique codes using 3–20 letters, numbers, dashes or underscores.</p>}
              {draft[list].map((promo,i)=><div className="rule-item" key={i} role="group" aria-label={promo.code||'New promotion'}>
                <div className="rule-item-head">
                  <b>{builtIn?promo.code:'Promotion '+(i+1)}</b>
                  {builtIn?<small>{promo.first?'First ride only':'All eligible rides'}</small>:
                    <button type="button" className="icon" aria-label={'Remove promotion '+(i+1)} onClick={()=>remove(list,i)}><Trash2 size={16}/></button>}
                </div>
                {!builtIn&&<label>Promo code
                  <input type="text" minLength={3} maxLength={20} required value={promo.code} onChange={e=>edit(list,i,'code',e.target.value.toUpperCase())}/>
                </label>}
                <div className="rules-grid">
                  <label>Discount (%)
                    <input type="number" min="1" max="99" step="1" required value={promo.percent} onChange={e=>edit(list,i,'percent',e.target.value)}/>
                  </label>
                  <label>Maximum (PKR)
                    <input type="text" inputMode="decimal" required maxLength={9} value={promo.cap} onChange={e=>edit(list,i,'cap',e.target.value)}/>
                  </label>
                </div>
                <label className="rule-timing">Availability (PKT)
                  <select value={promo.schedule} onChange={e=>edit(list,i,'schedule',e.target.value)}>
                    {Object.entries(schedules).map(([key,label])=><option key={key} value={key}>{label}</option>)}
                  </select>
                </label>
                {!builtIn&&<label className="rule-checkbox"><input type="checkbox" checked={promo.first} onChange={e=>edit(list,i,'first',e.target.checked)}/>First ride only</label>}
              </div>)}
            </div>
          })}
          <button className="secondary" type="button" disabled={draft.promotions.length>=12} onClick={()=>update('promotions',[...draft.promotions,{code:'',percent:'',cap:'',first:false,schedule:'always'}])}>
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
  const codes=[...rules.builtInPromotions,...rules.promotions]
  const paused=codes.filter(p=>p.schedule==='paused').length
  return <>
    <section className="panel rules-launch">
      <div><h2>Operating rules</h2>
        <p><strong>Fleet offer timers</strong> · Customer {rules.riderCounterSeconds}s · Driver {rules.driverOfferSeconds}s</p>
        <p>Edit a category below to set its own timers. Use Rewards &amp; promos to set category discounts and rewards.</p>
        <p>{rules.surgePercent?'Peak +'+rules.surgePercent+'% · '+hours[rules.surgeStart]+'–'+hours[rules.surgeEnd]+' PKT':'Peak pricing off'} · {codes.length} promo codes{paused?' ('+paused+' paused)':''}</p>
      </div>
      <button type="button" className="secondary" aria-haspopup="dialog" disabled={busy} onClick={()=>setOpen(true)}><SlidersHorizontal size={17}/>Edit rules</button>
    </section>
    {open&&<Editor current={rules} revision={catalog.revision} busy={busy} save={save} close={()=>setOpen(false)}/>}
  </>
}
