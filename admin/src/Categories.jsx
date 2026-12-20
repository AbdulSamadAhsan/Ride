import { useId, useRef, useState } from 'react'
import { Armchair, BusFront, CarFront, Check, Motorbike, Pencil, Plus, RefreshCw, Van, Zap } from 'lucide-react'
import { driverOfferSeconds, riderCounterSeconds } from '../../shared/rules.mjs'
import {cityNames,cityPair} from '../../shared/landmarks.mjs'
import { canServeIntercity, defaultCatalog, offerTimerLimits, saveCategory } from '../../shared/catalog.mjs'
import { canServeAirport } from '../../shared/airport.mjs'
import { ProgramButton } from './CategoryPrograms.jsx'
import { Dialog } from './Dialog.jsx'
import { money } from './model.js'
import './categories.css'

const vehicles=[CarFront,Armchair,Van,Zap,Motorbike,BusFront]
const templates=defaultCatalog.categories
const amounts=[
  ['baseCents','Base fare'],['perKmCents','Per km'],['perMinuteCents','Per minute'],['minimumCents','Minimum fare'],
]
const timers=[
  ['riderCounterSeconds','Customer',riderCounterSeconds],
  ['driverOfferSeconds','Driver',driverOfferSeconds],
]
const charges=[
  ['Commission','riderCommissionPercent','driverCommissionPercent'],
  ['GST','riderGstPercent','driverGstPercent'],
  ['Insurance','riderInsurancePercent','driverInsurancePercent'],
  ['Airport','riderAirportPercent','driverAirportPercent'],
]
function Fees({category,edits,change}) {
  function cell(field,label) {
    return <td>{change?<span className="category-percent">
      <input name={field} aria-label={label} type="text" inputMode="decimal" required maxLength={12}
        value={edits?.[field]??category[field]} onChange={e=>change(field,e.target.value)}/>
      <span aria-hidden>%</span>
    </span>:category[field]+'%'}</td>
  }
  return <table className="category-fees" aria-label="Rider charges and driver deductions">
    <thead><tr><th scope="col">Fee</th><th scope="col">Rider</th><th scope="col">Driver</th></tr></thead>
    <tbody>
      {charges.map(([label,rider,driver])=>{
        const inactive=!change&&rider==='riderAirportPercent'&&!canServeAirport(category.id,category)
        return <tr key={rider} className={inactive?'category-fee-off':undefined}>
          <th scope="row">{label}{inactive&&<span>Off</span>}</th>
          {cell(rider,'Rider '+label)}
          {cell(driver,'Driver '+label)}
        </tr>
      })}
    </tbody>
  </table>
}

function cancellation(c) {
  if (c.cancelFlatCents!==undefined) return c.cancelFlatCents?money(c.cancelFlatCents)+' fixed':'Free'
  return c.cancelPercent?c.cancelPercent+'% of fare':'Free'
}

export function Categories({catalog,busy,open,openPrograms}) {
  return <section className="categories" aria-label="Ride categories">
    <div className="category-tools">
      <h2>{catalog.categories.length} categories</h2>
      <button type="button" className="primary" disabled={busy} onClick={()=>open()}><Plus size={18}/>Add category</button>
    </div>
    <div className="category-grid">
      {catalog.categories.map(c=>{
        const Icon=vehicles[c.template]
        return <article key={c.id} className="panel category" aria-label={c.title}>
          <div className="category-heading">
            <span className={'category-icon vehicle-'+c.template}><Icon size={23} aria-hidden/></span>
            <div><h3 dir="auto">{c.title}</h3><small>{c.seats} {c.seats===1?'seat':'seats'} · {canServeAirport(c.id,c)?'Airport eligible':'No airport trips'}</small></div>
            <button className="secondary" type="button" disabled={busy} onClick={()=>open(c)} aria-label={'Edit '+c.title}>
              <Pencil size={15} aria-hidden/>Edit
            </button>
          </div>
          <p dir="auto">{c.description}</p>
          <dl>
            {amounts.map(([field,label])=><div key={field}><dt>{label}</dt><dd>{money(c[field])}</dd></div>)}
            {c.template<4 && <div><dt>City-to-city fares</dt><dd>{canServeIntercity(c)?Object.keys(c.intercityFares??{}).length:'Off'}</dd></div>}
            <div><dt>Free wait</dt><dd>{c.waitFreeMinutes??0} min</dd></div>
            <div><dt>Wait per minute</dt><dd>{c.waitPerMinuteCents ? money(c.waitPerMinuteCents) : 'Off'}</dd></div>
            {timers.map(([key,role,seconds])=><div key={key}>
              <dt>{role} timer</dt>
              <dd className="category-timer">{seconds(c,catalog.rules)}s
                <small className={c[key]!=null?'custom':undefined}>{c[key]!=null?'Custom':'Fleet'}</small>
              </dd>
            </div>)}
            <div><dt>Cancellation fee</dt><dd>{cancellation(c)}</dd></div>
          </dl>
          <Fees category={c}/>
          <ProgramButton catalog={catalog} vehicle={c.id} busy={busy} open={()=>openPrograms(c.id)}/>
        </article>
      })}
    </div>
  </section>
}

// Keep the decimal text while editing, then convert exactly to paisa. The same
// parser also represents hundredths of a percent for charges and cancellations.
function hundredths(text) {
  const value=text.trim()
  if (!/^(?:\d+|\d*\.\d{1,2})$/.test(value)) return NaN
  const [whole,fraction='']=value.split('.')
  return Number(whole)*100+Number(fraction.padEnd(2,'0'))
}

function CategoryTimers({current,rules,busy}) {
  const hint=useId()
  const [values,setValues]=useState(()=>Object.fromEntries(timers.map(([key])=>[key,String(current?.[key]??'')])))
  const change=(key,value)=>setValues(previous=>({...previous,[key]:value}))
  return <fieldset className="category-timers" disabled={busy}>
    <legend>Offer timers</legend>
    <p id={hint}>Customers respond to fare counteroffers. Drivers respond to ride requests and admin offers. Enter {offerTimerLimits.min}–{offerTimerLimits.max} whole seconds or leave either field blank to follow the fleet setting. Changes apply to new bookings only.</p>
    <div className="category-pair">
      {timers.map(([key,role,seconds])=>{
        const fleet=seconds(rules)
        return <div key={key}>
          <label>{role} response (seconds)
            <input name={key} type="number" inputMode="numeric" min={offerTimerLimits.min} max={offerTimerLimits.max} step="1"
              placeholder={String(fleet)} value={values[key]} aria-describedby={hint+' '+hint+key}
              onChange={e=>change(key,e.target.value)}/>
          </label>
          <div className="timer-source" id={hint+key}>
            {values[key]===''?<span>Fleet default · {fleet}s</span>:
              <button type="button" className="link" aria-label={'Use fleet '+role.toLowerCase()+' timer, '+fleet+' seconds'}
                onClick={()=>change(key,'')}>Use fleet default · {fleet}s</button>}
          </div>
        </div>
      })}
    </div>
  </fieldset>
}

function CityFares({enabled,toggle,rows,update,busy}) {
  const change=(i,field,value)=>update(rows.map((row,j)=>i===j?{...row,[field]:value}:row))
  return <fieldset disabled={busy}>
    <legend>City-to-city fares</legend>
    <label className="category-airport">
      <input type="checkbox" checked={enabled} onChange={e=>toggle(e.target.checked)}/>
      <span><b>Allow city-to-city rides</b>
        <span>Each one-way base fare applies in both directions. Only priced pairs are bookable. Taxes, insurance, airport and waiting charges apply separately.</span>
      </span>
    </label>
    {!enabled && <p>Saved fares stay here while city-to-city bookings are off.</p>}
    {rows.map((row,i)=><div key={i} className="city-fare">
      <div className="category-pair">
        {['from','to'].map((key,j)=><label key={key}>{j?'To city':'From city'}
          <select required value={row[key]} onChange={e=>change(i,key,e.target.value)}>
            <option value="">Select city</option>
            {cityNames.map(name=><option key={name} disabled={row[j?'from':'to']===name}>{name}</option>)}
          </select>
        </label>)}
      </div>
      <div className="category-pair">
        <label>Fixed fare (Rs)<input required inputMode="decimal" placeholder="0.00" value={row.amount} onChange={e=>change(i,'amount',e.target.value)}/></label>
        <button type="button" className="secondary" onClick={()=>update(rows.filter((_,j)=>j!==i))}>Remove pair</button>
      </div>
    </div>)}
    <button className="secondary" type="button" onClick={()=>update([...rows,{from:'',to:'',amount:''}])}><Plus size={16}/>Add city pair</button>
    <p>Save the category to apply changes to new rides.</p>
  </fieldset>
}

function fixedFares(rows) {
  const fares={}
  for(const {from,to,amount} of rows) {
    const pair=cityPair(from,to)
    if(Object.hasOwn(fares,pair))throw new Error('Enter a single fare for '+from+' and '+to+' in both directions.')
    fares[pair]=hundredths(amount)
  }
  return fares
}

export function CategoryEditor({catalog,current,save,close,refresh}) {
  const [template,setTemplate]=useState(current?.template??0)
  const starter=current??templates[template]
  const [seats,setSeats]=useState(starter.seats)
  const [airportEligible,setAirportEligible]=useState(()=>current?canServeAirport(current.id,current):canServeAirport(template))
  const [intercityEligible,setIntercityEligible]=useState(()=>canServeIntercity(starter))
  const [cityRows,setCityRows]=useState(()=>Object.entries(current?.intercityFares??{}).map(([pair,cents])=>{
    const [from,to]=pair.split('|')
    return {from,to,amount:String(cents/100)}
  }))
  const airportHint=useId()
  const [rates,setRates]=useState({})
  const [fees,setFees]=useState({})
  const [flat,setFlat]=useState(starter.cancelFlatCents!==undefined)
  const [percent,setPercent]=useState(String(starter.cancelPercent))
  const [fixed,setFixed]=useState(starter.cancelFlatCents===undefined?'':String(starter.cancelFlatCents/100))
  const [error,setError]=useState('')
  const [serverError,setServerError]=useState(false)
  const [busy,setBusy]=useState(false)
  const sending=useRef(false)
  const maxSeats=template===4?1:template===5?3:6
  const rate=(field)=>rates[field]??String(starter[field]/100)
  const id=current?.id??catalog.categories.length
  function clearError() {
    setError('')
    setServerError(false)
  }
  async function submit(event) {
    event.preventDefault()
    if (sending.current) return
    const fields=new FormData(event.currentTarget)
    const read=(name)=>String(fields.get(name)??'').trim()
    // Keep explicit resets for the gateway. The normalized category omits
    // inherited fields, which older forms also omit when updating a rate.
    const overrides=Object.fromEntries(timers.map(([key])=>[key,read(key)===''?null:Number(read(key))]))
    const freeMinutes=read('waitFreeMinutes')
    const fee=(name)=>hundredths(read(name))/100
    clearError()
    let category
    try {
      // Use dispatch's validation and normalization before posting. Keep the
      // revision from when the dialog opened, even if a refresh was in flight.
      category=saveCategory(catalog,{
        ...overrides,id,template,seats,airportEligible,...(template<4 && {intercityEligible,intercityFares:fixedFares(cityRows)}),title:read('title'),description:read('description'),story:read('story').replace(/\s*\n\s*/g,' '),
        baseCents:hundredths(rate('baseCents')),perKmCents:hundredths(rate('perKmCents')),
        perMinuteCents:hundredths(rate('perMinuteCents')),minimumCents:hundredths(rate('minimumCents')),
        waitFreeMinutes:/^\d+$/.test(freeMinutes)?Number(freeMinutes):NaN,
        waitPerMinuteCents:hundredths(read('waitPerMinuteCents')),
        riderCommissionPercent:fee('riderCommissionPercent'),driverCommissionPercent:fee('driverCommissionPercent'),
        riderGstPercent:fee('riderGstPercent'),driverGstPercent:fee('driverGstPercent'),
        riderInsurancePercent:fee('riderInsurancePercent'),driverInsurancePercent:fee('driverInsurancePercent'),
        riderAirportPercent:fee('riderAirportPercent'),driverAirportPercent:fee('driverAirportPercent'),
        cancelPercent:flat?0:hundredths(percent)/100,...(flat&&{cancelFlatCents:hundredths(fixed)}),
      }).categories[id]
    } catch(e) {
      setError((e).message)
      return
    }
    sending.current=true
    setBusy(true)
    try {
      await save({action:'saveCategory',revision:catalog.revision,category:{...category,...overrides,...(template<4 && {intercityFares:category.intercityFares??{}})}})
    } catch(e) {
      setError((e).message)
      setServerError(true)
    } finally {
      sending.current=false
      setBusy(false)
    }
  }

  return <Dialog title={current?'Edit category':'Add category'} close={close} busy={busy}>
    <form className="category-editor" onSubmit={submit} onChange={clearError} autoComplete="off" aria-busy={busy}>
      <fieldset disabled={busy}>
        <legend>Ride details</legend>
        <div className="category-pair">
          <label>Vehicle template
            <select name="template" value={template} disabled={!!current} onChange={e=>{
              const next=Number(e.target.value)
              setTemplate(next)
              setSeats(templates[next].seats)
              setAirportEligible(canServeAirport(next))
              setIntercityEligible(next<4)
            }}>
              {templates.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
          </label>
          <label>Passenger seats
            <select name="seats" value={seats} onChange={e=>setSeats(Number(e.target.value))}>
              {Array.from({length:maxSeats},(_,i)=><option key={i} value={i+1}>{i+1}</option>)}
            </select>
          </label>
        </div>
        <p>{current?'This template is locked.':'The template sets the vehicle image and starting rates.'}</p>
        <label className="category-airport">
          <input type="checkbox" name="airportEligible" checked={airportEligible} aria-describedby={airportHint}
            aria-labelledby={airportHint+'-label'} onChange={e=>setAirportEligible(e.target.checked)}/>
          <span>
            <b id={airportHint+'-label'}>Allow airport trips</b>
            <span id={airportHint}>Applies to new rides with an airport pickup, stop or drop-off.{' '}
              {airportEligible?'Set airport rates under Charges and deductions.':'Riders won’t see this category for these trips.'}
            </span>
          </span>
        </label>
        <label>Category name
          <input name="title" maxLength={30} required defaultValue={current?.title} placeholder="e.g. City Plus" dir="auto"/>
        </label>
        <label>Short description
          <input name="description" maxLength={70} required defaultValue={current?.description} placeholder={starter.description} dir="auto"/>
        </label>
        <label>Ride details for customers
          <textarea name="story" maxLength={260} required defaultValue={current?.story} rows={3} placeholder={starter.story} dir="auto"/>
        </label>
      </fieldset>

      <CategoryTimers current={current} rules={catalog.rules} busy={busy}/>

      {template<4 && <CityFares enabled={intercityEligible} toggle={setIntercityEligible} rows={cityRows} update={setCityRows} busy={busy}/>}
      <fieldset disabled={busy}>
        <legend>Fare rates</legend>
        <div className="category-pair">
          {amounts.map(([field,label])=><label key={field}>{label}
            <span className="category-value">
              <span aria-hidden>Rs</span>
              <input name={field} type="text" inputMode="decimal" required maxLength={12} value={rate(field)}
                onChange={e=>setRates({...rates,[field]:e.target.value})}/>
            </span>
          </label>)}
        </div>
        <p>Enter amounts in Pakistani rupees before fees and taxes.</p>
      </fieldset>

      <fieldset disabled={busy}>
        <legend>Pickup waiting charges</legend>
        <div className="category-pair">
          <label>Free minutes
            <input name="waitFreeMinutes" type="text" inputMode="numeric" required maxLength={12}
              defaultValue={starter.waitFreeMinutes??0}/>
          </label>
          <label>Wait per minute
            <span className="category-value">
              <span aria-hidden>Rs</span>
              <input name="waitPerMinuteCents" type="text" inputMode="decimal" required maxLength={12}
                defaultValue={(starter.waitPerMinuteCents??0)/100}/>
            </span>
          </label>
        </div>
        <div className="category-basis">
          <p>Set 0–360 free minutes from driver arrival or scheduled pickup, whichever is later. Each minute or part of a minute after that is charged until the ride starts.</p>
          <p>The driver keeps the full waiting fee. Cancelled rides have no waiting fee. Set the rate to Rs 0 to turn it off. Changes apply to new bookings.</p>
        </div>
      </fieldset>

      <fieldset disabled={busy}>
        <legend>Charges and deductions</legend>
        <p>Enter 0% to 100% with up to two decimal places. Use 0 to waive a fee.</p>
        <Fees category={starter} edits={fees} change={(field,value)=>setFees({...fees,[field]:value})}/>
        <div className="category-basis">
          <p><b>Rider charges</b> each use the original fare before tax.</p>
          <p><b>Driver deductions</b> apply to the earnings left after each step. Roam deducts commission, then GST, insurance and any airport fee.</p>
          <p><b>Airport rates</b> {airportEligible?'apply only to rides with an airport pickup, stop or drop-off.':'stay saved but won’t apply until you allow airport trips.'}</p>
        </div>
      </fieldset>

      <fieldset disabled={busy}>
        <legend>Cancellation fee</legend>
        <div className="category-pair">
          <label>Fee type
            <select name="cancelType" value={flat?'fixed':'percent'} onChange={e=>setFlat(e.target.value==='fixed')}>
              <option value="percent">Percentage</option>
              <option value="fixed">Fixed amount</option>
            </select>
          </label>
          <label>{flat?'Fee amount':'Percentage of fare'}
            <span className="category-value">
              <span aria-hidden>{flat?'Rs':'%'}</span>
              <input name="cancelFee" type="text" inputMode="decimal" required maxLength={12} value={flat?fixed:percent}
                onChange={e=>flat?setFixed(e.target.value):setPercent(e.target.value)}/>
            </span>
          </label>
        </div>
        <p>This fee applies when the driver marks arrival or 2 minutes after acceptance, whichever comes first. Customers can cancel until the ride starts. Roam uses their wallet first and adds any unpaid amount to the next completed ride. Enter 0 for free cancellation.</p>
      </fieldset>
      <div className="category-controls">
        {error&&<p className="form-error" role="alert">{error}</p>}
        <div>
          {serverError?<button type="button" className="secondary" disabled={busy} onClick={refresh}>
            <RefreshCw size={15}/>Close &amp; refresh
          </button>:<button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button>}
          <button type="submit" className="primary" disabled={busy}>
            {!busy&&<Check size={17}/>}{busy?'Saving…':current?'Save changes':'Create category'}
          </button>
        </div>
      </div>
    </form>
  </Dialog>
}
