import {useRef,useState} from 'react'
import {Check,ChevronRight,Gift,RotateCcw} from 'lucide-react'
import {configuredOffers} from '../../shared/customer.mjs'
import {rulesForCategory,validatePrograms} from '../../shared/programs.mjs'
import {parseCashCents} from '../../shared/totals.mjs'
import {Dialog} from './Dialog.jsx'
import {money} from './model.js'
import './category-programs.css'

const amounts=[
  ['loyaltyCents','Rider loyalty','For each paid ride'],
  ['referralCents','Referral reward','For the person who invited the rider'],
  ['driverBonusCents','Driver bonus','Added to earnings after payment'],
]
const schedules={always:'Every day',friday:'Fridays only',august14:'14 August only',paused:'Paused fleet-wide'}
const asInput=cents=>cents===undefined?'':String(cents/100)
const amountLabel=cents=>cents?money(cents):'Off'
const promoLabel=p=>p.percent+'% off · max '+money(p.cap)
const sourceLabel=custom=>custom?'Custom':'Fleet'

export function ProgramButton({catalog,vehicle,open,busy}) {
  const rules=rulesForCategory(catalog,vehicle)
  const custom=catalog.categoryPrograms?.[vehicle]
  return <div className="cp-launch">
    <div className="cp-figures">
      {amounts.map(([field,label])=><div key={field}><span>{label}</span>
        <strong>{amountLabel(rules[field])}</strong></div>)}
    </div>
    <button className="secondary" type="button" disabled={busy} aria-haspopup="dialog" onClick={open}>
      <Gift size={17} aria-hidden/>Rewards &amp; promos
      {custom&&<small>Custom</small>}<ChevronRight size={16} aria-hidden/>
    </button>
  </div>
}

function initialDraft(current,codes) {
  return {
    ...Object.fromEntries(amounts.map(([k])=>[k,asInput(current?.[k])])),
    promotions:codes.map(p=>{
      const item=current?.promotions?.find(o=>o.code===p.code)
      return {code:p.code,mode:item?.disabled?'off':item?'custom':'fleet',
        percent:item?.percent?.toString()??'',cap:asInput(item?.cap)}
    })
  }
}

function parseDraft(draft,rules) {
  const result={}
  for (const [field,label] of amounts) {
    if (!draft[field].trim()) continue
    const cents=parseCashCents(draft[field])
    if (cents===undefined) throw Error(label+' must be between Rs 0 and Rs 999,999.99. Use up to two decimal places.')
    result[field]=cents
  }
  result.promotions=draft.promotions.flatMap(({code,mode,percent,cap})=>{
    if (mode==='fleet') return []
    if (mode==='off') return [{code,disabled:true}]
    const override={code}
    if (percent.trim()) {
      if (!/^\d{1,2}$/.test(percent.trim())||!Number(percent)) throw Error('Enter a whole discount from 1 to 99% for '+code+'.')
      override.percent=Number(percent)
    }
    if (cap.trim()) {
      const cents=parseCashCents(cap)
      if (!cents) throw Error('Enter a positive maximum up to Rs 999,999.99 for '+code+'.')
      override.cap=cents
    }
    if (override.cap===undefined && override.percent===undefined) throw Error('Set a discount or maximum for '+code+' or choose Fleet default.')
    return [override]
  })
  return validatePrograms(result,rules)
}

function Review({programs,catalog,vehicle}) {
  const effective=rulesForCategory({...catalog,categoryPrograms:{[vehicle]:programs}},vehicle)
  return <>
    <p>These settings apply to new bookings in this category. Fleet values follow future changes in Operating rules.</p>
    {!Object.keys(programs).length&&<div className="cp-notice">All rewards and promo codes will return to fleet defaults.</div>}
    <dl className="cp-review">
      {amounts.map(([field,label])=><div key={field}><dt>{label}</dt>
        <dd>{amountLabel(effective[field])}<small>{sourceLabel(programs[field]!==undefined)}</small></dd></div>)}
      {configuredOffers(effective).map(p=>{
        const item=programs.promotions?.find(o=>o.code===p.code)
        return <div key={p.code}>
          <dt>{p.code}{!item?.disabled&&<small>{schedules[p.schedule??'always']}{p.first?' · First ride':''}</small>}</dt>
          <dd>{item?.disabled?'Off':promoLabel(p)}
            <small>{item && !item.disabled && item.percent===undefined?'Custom maximum':item && !item.disabled && item.cap===undefined?'Custom discount':sourceLabel(item)}</small>
          </dd>
        </div>
      })}
    </dl>
  </>
}

export function CategoryPrograms({catalog,vehicle,save,close,refresh}) {
  const category=catalog.categories[vehicle]
  const current=catalog.categoryPrograms?.[vehicle]
  const codes=configuredOffers(catalog.rules)
  const [draft,setDraft]=useState(()=>initialDraft(current,codes))
  const [review,setReview]=useState()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [stale,setStale]=useState(false)
  const form=useRef(null)
  const pending=useRef(false)
  function edit(fields) {
    setError('')
    setDraft(d=>({...d,...fields}))
  }
  function editPromo(i,fields) {
    edit({promotions:draft.promotions.map((p,j)=>i===j?{...p,...fields}:p)})
  }
  function step(next) {
    setError('')
    setReview(next)
    form.current.closest('dialog')?.scrollTo(0,0)
  }
  async function submit(event) {
    event.preventDefault()
    if (pending.current||stale) return
    if (!review) {
      try {step(parseDraft(draft,catalog.rules))}
      catch(e) {setError(e.message)}
      return
    }
    pending.current=true
    setBusy(true)
    try {
      await save({action:'saveCategoryPrograms',revision:catalog.revision,vehicle,programs:review})
    } catch(e) {
      setStale(e.status===409)
      setError(e.message)
    } finally {
      pending.current=false
      setBusy(false)
    }
  }
  return <Dialog title={review?'Review changes':'Rewards & promos'} close={close} busy={busy}>
    <form ref={form} className="cp-editor" onSubmit={submit} autoComplete="off">
      <div className="cp-title"><bdi>{category.title}</bdi><span>Only this category</span></div>
      {review?<Review programs={review} catalog={catalog} vehicle={vehicle}/>:<>
        <h3>Rewards and bonuses</h3>
        <p>Leave a field blank to use the fleet amount. Enter 0 to turn off that reward.</p>
        {amounts.map(([field,label,hint])=><label className="cp-amount" key={field}>
          <span>{label}<small>{hint}</small></span>
          <span className="cp-input"><span>Rs</span>
            <input aria-label={label+' (PKR)'} inputMode="decimal" maxLength={9} value={draft[field]}
              placeholder={asInput(catalog.rules?.[field]??0)} onChange={e=>edit({[field]:e.target.value})}/>
            <small>Fleet · {amountLabel(catalog.rules?.[field])}</small>
          </span>
        </label>)}
        <h3>Promo codes</h3>
        <p>Adjust the discount, maximum or both. Fleet schedules and first-ride conditions still apply. Rider passes stay separate.</p>
        {codes.map((p,i)=>{
          const row=draft.promotions[i]
          return <section key={p.code} className="cp-promo" aria-label={p.code}>
            <div className="cp-row">
              <strong>{p.code}</strong>
              <select aria-label={p.code+' setting'} value={row.mode} onChange={e=>editPromo(i,{mode:e.target.value})}>
                <option value="fleet">Fleet default</option>
                <option value="custom">Custom</option>
                <option value="off">Off</option>
              </select>
            </div>
            <small>Fleet · {promoLabel(p)}</small>
            <small>{schedules[p.schedule??'always']}{p.first?' · First ride only':''}</small>
            {row.mode==='custom'&&<div className="cp-fields">
              <label>Discount (%)
                <input aria-label={p.code+' discount (%)'} inputMode="numeric" maxLength={2} placeholder={String(p.percent)}
                  value={row.percent} onChange={e=>editPromo(i,{percent:e.target.value})}/>
              </label>
              <label>Max (PKR)
                <input aria-label={p.code+' maximum (PKR)'} inputMode="decimal" maxLength={9} placeholder={asInput(p.cap)}
                  value={row.cap} onChange={e=>editPromo(i,{cap:e.target.value})}/>
              </label>
              <small>Blank fields follow fleet rates.</small>
            </div>}
          </section>
        })}
        <button type="button" className="cp-reset" onClick={()=>step({})}>
          <RotateCcw size={16} aria-hidden/>Reset to fleet defaults
        </button>
      </>}
      <div className="cp-footer">
        {error&&<div className="form-error" role="alert">{error}</div>}
        <div>
          <button type="button" className="secondary" disabled={busy} onClick={review&&!stale?()=>step():close}>{review&&!stale?'Back':'Cancel'}</button>
          {stale?<button type="button" className="primary" onClick={refresh}>Refresh</button>:
            <button type="submit" className="primary" disabled={busy}>{review&&<Check size={16} aria-hidden/>}
              {busy?'Saving…':review?'Save changes':'Review changes'}</button>}
        </div>
      </div>
    </form>
  </Dialog>
}
