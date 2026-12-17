import {useEffect,useRef,useState} from 'react'
import {Banknote,CircleAlert,Coins,Percent,RefreshCw,Search,SquareCheck,UsersRound,Wallet} from 'lucide-react'
import {AccessError,busPayroll} from './client.js'
import {Dialog} from './Dialog.jsx'
import {busDriverRef,matches,money,stamp,sum,time} from './model.js'
import './bus-payroll.css'

const format=new Intl.DateTimeFormat('en-GB',{month:'long',year:'numeric',timeZone:'UTC'})
const month=period=>format.format(new Date(period+'-01T00:00:00Z'))
const totalDue=row=>row.dueCents+row.priorDueCents
const display=driver=>driver.name+' · '+busDriverRef(driver.driverId)
const numeric=s=>/^\d+(?:\.\d{1,2})?$/.test(s)?Math.round(Number(s)*100):NaN
const titles={edit:'Salary and commission',pay:'Record payment',details:'Monthly statement'}
function MonthlyPay({row}) {
  return <dl className="facts">
    <div><dt>Salary</dt><dd>{money(row.salaryCents)}</dd></div>
    <div><dt>Fares collected</dt><dd>{money(row.collectedCents)}</dd></div>
    <div><dt>Commission earned</dt><dd>{money(row.commissionCents)}</dd></div>
    <div><dt>Gross pay</dt><dd>{money(row.salaryCents+row.commissionCents)}</dd></div>
    <div><dt>Paid</dt><dd>{money(row.paidCents)}</dd></div>
    <div><dt>Still due</dt><dd>{money(row.dueCents)}</dd></div>
  </dl>
}

function PayEditor({driver,nextPeriod,close,save,mode}) {
  const payment=mode==='pay',editing=mode==='edit'
  const options=[driver,...driver.history].filter(item=>!payment||item.dueCents)
  const [selected,setSelected]=useState(payment?options.at(-1):driver)
  const [salary,setSalary]=useState(String((driver.unavailable?0:driver.nextSalaryCents)/100))
  const [commission,setCommission]=useState(String((driver.unavailable?0:driver.commissionBps)/100))
  const [amount,setAmount]=useState(String(selected.dueCents/100))
  const [ref,setRef]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [refresh,setRefresh]=useState(false)
  const {period}=selected
  const salaryStart=driver.salaryCents?nextPeriod:driver.period
  const payments=driver.payments.filter(p=>p.period===period)
  const changed=numeric(salary)!==driver.nextSalaryCents||numeric(commission)!==driver.commissionBps
  async function submit(e) {
    e.preventDefault()
    if(busy||refresh)return
    const request={driverId:driver.driverId,revision:driver.revision,period}
    if(payment) {
      const amountCents=numeric(amount)
      if(!(amountCents>0&&amountCents<=selected.dueCents))
        return setError('Enter a positive payment up to the amount due for this month.')
      Object.assign(request,{action:'recordBusPay',amountCents,reference:ref.trim()})
    } else {
      const salaryCents=numeric(salary),commissionBps=numeric(commission)
      if(!(salaryCents>=0&&salaryCents<=1_000_000_000&&commissionBps>=0&&commissionBps<=10000))
        return setError('Enter a salary up to Rs 10,000,000 and a rate from 0 to 100%, with up to two decimal places.')
      Object.assign(request,{action:'saveBusPay',salaryCents,commissionBps})
    }
    setBusy(true)
    setError('')
    try {await save(request)}
    catch(e) {
      setError(e.message)
      setRefresh(e.status!==400)
      setBusy(false)
    }
  }
  return <Dialog title={titles[mode]} close={()=>close(refresh)} busy={busy}>
    <form className="bp-form" onSubmit={submit}>
      <h3>{display(driver)}</h3>
      {editing?<fieldset disabled={busy||driver.unavailable}>
        {driver.unavailable&&<p className="footnote">This driver is unavailable. You can stop future pay and settle outstanding amounts.</p>}
        <label>Monthly salary (Rs)<input required inputMode="decimal" value={salary} maxLength={11} onChange={e=>setSalary(e.target.value)}/></label>
        <p className="footnote">Starts in {month(salaryStart)}. The full salary repeats every month, even without departures. Enter 0 to stop it.</p>
        {driver.salaryCents>0&&<p className="footnote">The {month(driver.period)} salary stays at {money(driver.salaryCents)}.</p>}
        <label>Commission (%)<input required inputMode="decimal" maxLength={6} value={commission} onChange={e=>setCommission(e.target.value)}/></label>
        <p className="footnote">Applies to fares confirmed at boarding, including wallet payments. Each ticket’s commission rounds to the nearest paisa. Enter 0 to stop it.</p>
      </fieldset>:<>
        <label>Pay month (PKT)
          <select disabled={busy} value={period} onChange={e=>{
            const next=options.find(p=>p.period===e.target.value)
            setSelected(next)
            setAmount(String(next.dueCents/100))
            setRef('')
            setError('')
          }}>
            {options.map(item=><option key={item.period} value={item.period}>{month(item.period)} · {money(item.dueCents)} due</option>)}
          </select>
        </label>
        <MonthlyPay row={selected}/>
        {payments.length>0&&<section className="bp-history"><h3>Payment history</h3>
          {payments.map(p=><div key={p.reference}><div><b>{p.reference}</b><small>{stamp(p.at)}</small></div><b>{money(p.amountCents)}</b></div>)}
        </section>}
        {payment&&<fieldset disabled={busy}>
          <label>Amount paid (Rs)<input required inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
          <label>Payment reference<input required minLength={3} maxLength={60} value={ref} onChange={e=>setRef(e.target.value)} placeholder="Receipt or transaction ID"/></label>
          <p className="footnote">Use a unique reference. Keep bank account details private.</p>
          <label className="bp-check"><input required type="checkbox" key={period+amount+':'+ref}/>I’ve paid this driver outside Roam. Saving only records the payment.</label>
        </fieldset>}
      </>}
      {error&&<p role="alert" className="form-error">{error}</p>}
      <div className="bp-actions">
        <button type="button" className="secondary" onClick={()=>close(refresh)} disabled={busy}>
          {refresh?'Close and refresh':mode==='details'?'Close':'Cancel'}
        </button>
        {mode!=='details'&&!refresh&&<button type="submit" className="primary" disabled={busy||(editing&&!changed)}>
          {busy?'Saving…':editing?'Save pay settings':'Record payment'}
        </button>}
      </div>
    </form>
  </Dialog>
}

export default function BusPayroll({access,logout,showDrivers}) {
  const [feed,setFeed]=useState()
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const [message,setMessage]=useState('')
  const [query,setQuery]=useState('')
  const [editor,setEditor]=useState()
  const sequence=useRef(0)
  async function load(request) {
    const id=++sequence.current
    setLoading(true)
    setMessage('')
    try {
      const data=await busPayroll(access,request)
      if(id!==sequence.current)return
      if(!Array.isArray(data?.drivers)||!data.period||!data.nextPeriod||
        (request&&!data.drivers.some(d=>d.driverId===request.driverId&&d.revision===request.revision+1)))
        throw new Error('Refresh payroll to check the latest records.')
      setError('')
      setFeed(data)
      if(request) {
        setEditor(undefined)
        setMessage(request.action==='recordBusPay'?'Payment recorded.':'Pay settings saved.')
      }
    } catch(e) {
      if(id!==sequence.current)return
      if(e instanceof AccessError)return logout(e.message)
      if(request)throw e
      setError(e.message)
    } finally {
      if(id===sequence.current)setLoading(false)
    }
  }
  useEffect(()=>{void load();return ()=>{sequence.current++}},[access])
  useEffect(()=>{
    if(!message)return
    const id=setTimeout(()=>setMessage(''),5500)
    return ()=>clearTimeout(id)
  },[message])
  const drivers=feed?.drivers??[]
  const results=drivers.filter(row=>matches(query,row.name,busDriverRef(row.driverId)))
  const metrics=[
    [Banknote,'Salary',sum(drivers,d=>d.salaryCents)],
    [Percent,'Commission',sum(drivers,d=>d.commissionCents)],
    [Coins,'Paid for this month',sum(drivers,d=>d.paidCents)],
    [Wallet,'Due across all months',sum(drivers,totalDue)],
  ]
  return <div className="bp-page">
    <header className="heading">
      <div><h1>Bus payroll</h1><p>Manage monthly pay for dedicated bus drivers{feed?' · '+month(feed.period):''}</p></div>
      <div className="sync">
        {feed&&<span className={error?'stale':''}>Updated {time(feed.now)} PKT</span>}
        <button type="button" className="icon" aria-label="Refresh payroll" disabled={loading} onClick={()=>load()}><RefreshCw size={17} className={loading?'spin':''}/></button>
      </div>
    </header>
    {error&&<div role="alert" className="flash warn"><CircleAlert size={17}/>{error}<button onClick={()=>load()}>Retry</button></div>}
    {message&&<div role="status" className="flash"><SquareCheck size={17}/>{message}</div>}
    {!feed&&!error&&<div className="panel empty" role="status">Loading payroll…</div>}
    {feed&&!!drivers.length&&<div className="metrics">
      {metrics.map(([Icon,label,amount])=><div className="panel metric" key={label}>
        <div className="metric-label"><span><Icon size={17}/></span>{label}</div>
        <strong>{money(amount)}</strong>
      </div>)}
    </div>}
    {feed&&<section className="panel" aria-label="Bus driver pay">
      {!!drivers.length&&<div className="filters">
        <label className="search"><Search size={17}/><input type="search" aria-label="Search payroll" placeholder="Driver name or ID" value={query} onChange={e=>setQuery(e.target.value)}/></label>
        {showDrivers&&<button className="secondary" onClick={showDrivers}><UsersRound size={16}/>Bus drivers</button>}
      </div>}
      {!drivers.length?<div className="empty">
        <UsersRound size={30}/><h2>Set up bus driver pay</h2>
        <p>Add a dedicated bus driver to set a monthly salary, commission on collected fares or both.</p>
        {showDrivers&&<button className="primary" onClick={showDrivers}>Go to Bus drivers</button>}
      </div>:!results.length?<div className="empty">No matching bus drivers.<button className="link" onClick={()=>setQuery('')}>Clear search</button></div>:
        results.map(driver=><article className="bp-row" key={driver.driverId} aria-label={display(driver)}>
          <div><h3>{driver.name}</h3><small>{busDriverRef(driver.driverId)}{driver.unavailable&&' · Unavailable'}</small></div>
          <div><small>Salary</small><b>{money(driver.salaryCents)}</b>
            {driver.salaryCents!==driver.nextSalaryCents&&<small>Next month · {money(driver.nextSalaryCents)}</small>}</div>
          <div><small>Commission · {driver.commissionBps/100}% now</small><b>{money(driver.commissionCents)}</b>
            <small>{money(driver.collectedCents)} collected</small></div>
          <div><small>Total due</small><b>{money(totalDue(driver))}</b>
            {driver.priorDueCents>0&&<small>{money(driver.priorDueCents)} from past months</small>}</div>
          <div className="bp-actions">
            <button type="button" className="link" disabled={loading} onClick={()=>setEditor({driver,mode:'details'})}>Statement</button>
            {(!driver.unavailable||driver.nextSalaryCents>0||driver.commissionBps>0)&&
              <button type="button" className={driver.revision?'secondary':'primary'} disabled={loading} onClick={()=>setEditor({driver,mode:'edit'})}>
                {driver.unavailable?'Stop pay':driver.revision?'Edit pay':'Set pay'}
              </button>}
            {totalDue(driver)>0&&<button type="button" className="primary" disabled={loading} onClick={()=>setEditor({driver,mode:'pay'})}>Record payment</button>}
          </div>
        </article>)}
    </section>}
    {editor&&<PayEditor {...editor} nextPeriod={feed.nextPeriod} close={refresh=>{setEditor(undefined);if(refresh)void load()}} save={load}/>}
  </div>
}
