import { useEffect, useRef, useState } from 'react'
import { ChevronRight, CircleAlert, Pencil, RefreshCw, Search, SquareCheck, Trophy } from 'lucide-react'
import { parseCashCents } from '../../shared/totals.mjs'
import { AccessError, driverRewards } from './client.js'
import { CategoryEditor, CategoryTargets, categoryTargetTitle } from './CategoryChallenges.jsx'
import { Dialog } from './Dialog.jsx'
import { MinimumEditor, RewardWithdrawals, WithdrawalReview, withdrawalTitle } from './RewardWithdrawals.jsx'
import { matches, money, ref, shortDay, stamp, time } from './model.js'
import './driver-rewards.css'

const types={weekly:'Weekly reward',toll:'Toll',parking:'Parking'}
const statuses={pending:'In review',approved:'Approved',paid:'Paid',rejected:'Rejected'}
const tones={pending:'pending',approved:'accepted',paid:'confirmed',rejected:'rejected'}
const priority={pending:0,approved:1,paid:2,rejected:2}
const driver=item=>item.driverName+' · '+ref(item.driverId)
const challenge=item=>item.kind==='weekly'||item.kind==='category'
const reserved=item=>challenge(item)&&item.status==='approved'&&item.reservedCents>0
const unpaid=item=>challenge(item)&&item.status==='approved'?(item.remainingCents??item.amountCents):item.amountCents
const claimStatus=item=>item.status!=='approved'?statuses[item.status]:challenge(item)?'In wallet':'To pay'
function reviewTitle(item) {
  if(item==='minimum')return 'Minimum withdrawal'
  if(item.withdrawal)return withdrawalTitle(item.withdrawal)
  if(reserved(item))return 'Challenge reward'
  if(item.status==='pending')return challenge(item)?'Review challenge reward':'Review expense'
  return item.status==='approved'?'Record payment':statuses[item.status]+' claim'
}
function title(item) {
  if(item.kind==='category')return item.categoryTitle+(item.period==='day'?' · Daily bonus · ':' · Weekly bonus · Week of ')+shortDay(item.periodStart)
  return types[item.kind]+(item.rideId?' · Ride '+ref(item.rideId):' · Week of '+shortDay(item.weekStart))
}

function Week({label,plan}) {
  return <div>
    <small>{label} · {shortDay(plan.weekStart)} – {shortDay(plan.weekEnd-1)}</small>
    {plan.enabled?<><strong>{money(plan.amountCents)}</strong>
      <p>{plan.target} paid {plan.target===1?'ride':'rides'} · {plan.minRating>0?
        plan.minRating.toFixed(1)+' minimum rating':'Any rating'}</p>
      {plan.startsAt>plan.weekStart&&<small>From {stamp(plan.startsAt)}</small>}
    </>:<strong>Off</strong>}
  </div>
}

function ChallengeEditor({feed,busy,save}) {
  const {current,next,revision}=feed
  const immediate=!current.enabled&&!next.enabled
  const plan=next.enabled?next:current
  const [enabled,setEnabled]=useState(immediate||next.enabled)
  const [rides,setRides]=useState(plan.target||'')
  const [amount,setAmount]=useState(plan.enabled?(plan.amountCents/100).toFixed(2):'')
  const [rating,setRating]=useState(plan.minRating||'')
  const [error,setError]=useState('')
  async function update(e) {
    e.preventDefault()
    const target=Number(rides)
    const minRating=Number(rating)
    const amountCents=parseCashCents(amount)
    if(enabled) {
      if(!Number.isInteger(target)||target<1||target>1000)return setError('Enter a target of 1 to 1,000 paid rides.')
      if(minRating!==0&&(!Number.isInteger(minRating*10)||minRating<1||minRating>5))
        return setError('Enter a rating from 1 to 5 with up to one decimal place.')
      if(!amountCents||amountCents>10000000)return setError('Enter Rs 0.01 to Rs 100,000 with up to two decimal places.')
    }
    setError('')
    await save({action:'saveWeeklyChallenge',weekStart:current.weekStart,revision,enabled,...(enabled&&{target,minRating,amountCents})},
      immediate?'Weekly challenge activated.':'Next week’s challenge updated.')
  }
  return <form className="rewards-form" onSubmit={update} onChange={()=>setError('')}>
    <p>{immediate?'The first challenge starts when you save. Only rides paid from then count.':
      'Changes take effect on '+stamp(next.weekStart)+'. This week’s terms stay the same.'}</p>
    {!immediate&&<label className="rewards-check"><input type="checkbox" checked={enabled} disabled={busy}
      onChange={e=>setEnabled(e.target.checked)}/>Run weekly challenge from next Monday</label>}
    {enabled?<><label>Weekly paid ride target<input required type="number" min="1" max="1000" step="1" inputMode="numeric"
      disabled={busy} value={rides} onChange={e=>setRides(e.target.value)}/></label>
      <label>Minimum average rating (optional)<input type="number" min="0" max="5" step="0.1" inputMode="decimal"
        value={rating} placeholder="Any rating" disabled={busy} onChange={e=>setRating(e.target.value)}/></label>
      <small>Leave blank for any rating. A minimum requires at least one rating that week.</small>
      <label>Reward per driver in PKR<input required maxLength={9} inputMode="decimal" value={amount}
        disabled={busy} onChange={e=>setAmount(e.target.value)}/></label>
      <p>Drivers can claim once per qualifying week. The challenge repeats each Monday until disabled.</p>
    </>:<p>The challenge will be off next week. Drivers can still claim past rewards.</p>}
    {error&&<p className="form-error" role="alert">{error}</p>}
    <button type="submit" className="primary" disabled={busy}>{busy?'Saving…':immediate?'Activate challenge':'Save for next week'}</button>
  </form>
}

function RewardReview({item,busy,save}) {
  const [reject,setReject]=useState(false)
  const [note,setNote]=useState('')
  const [receipt,setReceipt]=useState('')
  const {id,status,amountCents}=item
  const reward=challenge(item)
  const due=unpaid(item)
  const offset=item.offsetCents??0
  const paidToDriver=amountCents-offset-(status==='paid'?0:due)
  async function handle(e) {
    e.preventDefault()
    if(status==='pending'){
      const action=reward?'reviewDriverReward':'reviewDriverExpense'
      const message=reward
        ? (reject?'Reward rejected. No wallet credit was issued.':'Credited '+money(amountCents)+' to the driver wallet for '+item.driverName+'.')
        : (reject?'Expense rejected.':'Expense approved for separate payment.')
      await save({action,id,amountCents,decision:reject?'rejected':'approved',note:note.trim()},message)
    }
    if(status==='approved'&&!reserved(item)&&due>0)await save({action:'payDriverReward',id,amountCents:due,reference:receipt.trim()},
      'Recorded payment of '+money(due)+' to '+item.driverName+'.'+(reward?' Reduced the driver wallet by the same amount.':''))
  }
  return <div className="rewards-form">
    <h3>{driver(item)}</h3>
    {item.legacyReview&&status==='pending'&&<div className="reward-warning">
      <CircleAlert size={17} aria-hidden/>
      <span>Earlier claim · Approval required. Check your payment records before crediting the driver wallet.</span>
    </div>}
    <dl className="facts">
      <div><dt>{title(item)}</dt><dd>{money(amountCents)}</dd></div>
      {offset>0&&<div><dt>Applied to Roam</dt><dd>{money(offset)}</dd></div>}
      {paidToDriver>0&&(offset>0||due<amountCents)&&<div><dt>Paid to driver</dt><dd>{money(paidToDriver)}</dd></div>}
      {due<amountCents&&<div><dt>Remaining in wallet</dt><dd>{money(due)}</dd></div>}
      <div><dt>Submitted</dt><dd>{stamp(item.createdAt)}</dd></div>
      {item.plate&&<div><dt>Vehicle</dt><dd>{item.plate}</dd></div>}
      {item.reference&&<div><dt>Receipt</dt><dd>{item.reference}</dd></div>}
      {item.note&&<div><dt>Driver note</dt><dd>{item.note}</dd></div>}
      {reward&&<div><dt>Paid rides at claim</dt><dd>{item.count} of {item.target}</dd></div>}
      {reward&&item.startsAt&&<div><dt>Counting from</dt><dd>{stamp(item.startsAt)}</dd></div>}
      {item.kind==='weekly'&&item.avgRating!=null&&<div><dt>Average rating</dt><dd>{item.ratingDisplay??item.avgRating}
        {item.minRating>0&&' · '+item.minRating.toFixed(1)+' required'}
        {!!item.ratedCount&&<small>{item.ratedCount} rated {item.ratedCount===1?'ride':'rides'}</small>}</dd></div>}
      {item.reviewedAt&&<div><dt>Reviewed</dt><dd>{stamp(item.reviewedAt)}</dd></div>}
      {item.reviewNote&&<div><dt>Review note</dt><dd>{item.reviewNote}</dd></div>}
      {item.paidAt&&<div><dt>Payment recorded</dt><dd>{stamp(item.paidAt)}</dd></div>}
      {item.paymentReference&&<div><dt>Payment reference</dt><dd>{item.paymentReference}</dd></div>}
    </dl>
    {status==='pending'&&<form onSubmit={handle}>
      {reward?<p>{reject?'Rejection closes this claim without adding money to the wallet.':
        'Approval adds '+money(amountCents)+' to the driver wallet. Record payment separately after paying the driver.'}</p>:
        <p>Verify the receipt with the driver. Approval adds the expense to the payment queue.</p>}
      <div className="rewards-choice" role="group" aria-label="Claim decision">
        {['Approve','Reject'].map((text,i)=><button key={text} type="button" aria-pressed={reject===!!i} disabled={busy}
          onClick={()=>setReject(!!i)}>{text}</button>)}
      </div>
      <label>{reject?'Reason for rejection':'Note for driver (optional)'}
        <textarea required={reject} minLength={reject?5:undefined} maxLength={240} disabled={busy}
          rows={3} value={note} onChange={e=>setNote(e.target.value)}/></label>
      <small>{reject&&'Enter at least 5 characters. '}Visible to the driver. Omit contact details and links.</small>
      <button className="primary" type="submit" disabled={busy||(reject&&note.trim().length<5)}>
        {busy?'Saving…':reject?(reward?'Reject reward':'Reject expense'):'Approve '+money(amountCents)}
      </button>
    </form>}
    {reserved(item)&&<div className="reward-warning"><CircleAlert size={17} aria-hidden/>
      <span>{money(item.reservedCents)} is on hold for withdrawal. Direct payment is unavailable until you resolve the request in Reward withdrawals.</span>
    </div>}
    {status==='approved'&&!reserved(item)&&due>0&&<form autoComplete="off" onSubmit={handle}>
      <p>Pay {money(due)} directly to {item.driverName} first. {reward?
        'Recording the payment deducts that amount from the driver wallet and keeps it in payment history.':
        'This records your payment outside Roam.'}</p>
      <label>Payment reference<input required minLength={3} maxLength={48} value={receipt} disabled={busy}
        placeholder="e.g. PAY-3207" onChange={e=>setReceipt(e.target.value)}/></label>
      <small>Use letters, digits, dots, hyphens, underscores or slashes. Omit personal and bank details.</small>
      <button type="submit" className="primary" disabled={busy||receipt.trim().length<3}>
        {busy?'Saving…':'Record payment of '+money(due)}
      </button>
    </form>}
  </div>
}

function Claims({items,select}) {
  const [filter,setFilter]=useState('')
  const [query,setQuery]=useState('')
  const shown=items.filter(item=>(!filter||item.status===filter)&&matches(query,driver(item),item.plate,
    item.paymentReference,item.reference,title(item),item.driverId,item.rideId))
    .sort((a,b)=>priority[a.status]-priority[b.status]||b.createdAt-a.createdAt)
  return <section className="panel">
    <div className="panel-title"><h2>Claims & payments</h2></div>
    <div className="filters">
      <label className="search"><Search size={17}/><input type="search" aria-label="Search claims"
        placeholder="Driver, ride or reference" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <select aria-label="Claim status" value={filter} onChange={e=>setFilter(e.target.value)}>
        <option value="">All statuses</option>
        {Object.entries(statuses).map(([id,name])=><option key={id} value={id}>
          {name} ({items.filter(i=>i.status===id).length})
        </option>)}
      </select>
    </div>
    {!shown.length&&<div className="empty">{items.length?'No matching claims.':'Driver rewards and toll or parking requests will appear here.'}</div>}
    {shown.map(item=><button key={item.id} className="rewards-item" type="button" onClick={()=>select(item)} aria-haspopup="dialog">
      <span><b>{item.driverName}</b><small>{ref(item.driverId)}{item.plate?' · '+item.plate:''}</small></span>
      <span>{title(item)}<small>{stamp(item.createdAt)}</small></span>
      <b>{money(unpaid(item))}
        {unpaid(item)<item.amountCents&&<small>Remaining</small>}
        {item.offsetCents>0&&<small>{money(item.offsetCents)} to Roam</small>}
        {reserved(item)&&<small>{money(item.reservedCents)} on hold</small>}
      </b>
      <span className={'status s-'+tones[item.status]}>{claimStatus(item)}</span>
      <ChevronRight size={17}/>
    </button>)}
  </section>
}

export default function DriverRewards({access,logout}) {
  const [feed,setFeed]=useState()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [active,setActive]=useState()
  const request=useRef(0)
  const writing=useRef(false)
  async function send(fields={action:'adminRewards'},success='') {
    if(writing.current)return
    if(success)writing.current=true
    const id=++request.current
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const result=await driverRewards(access,fields)
      if(request.current!==id)return
      setFeed(result)
      if(success) {
        window.scrollTo(0,0)
        setActive(undefined)
        setNotice(success)
      }
    } catch(e) {
      if(request.current!==id)return
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    } finally {
      if(request.current===id)setBusy(false)
      if(success)writing.current=false
    }
  }
  useEffect(()=>{
    void send()
    return ()=>{request.current++}
  },[access])
  function select(item) {
    setActive(item)
    setError('')
    setNotice('')
  }
  const editor=active==='editor'
  const pending=feed?.items.filter(i=>challenge(i)&&i.status==='pending')??[]
  return <div className="rewards-office">
    <header className="heading">
      <div><h1>Driver rewards</h1><p>Set targets, approve wallet rewards and manage withdrawals and expenses.</p></div>
      <div className="sync">
        {feed&&<span className={error?'stale':''}>{error?'Last update':'Updated'} {time(feed.now)} PKT</span>}
        <button className="icon" type="button" aria-label="Refresh rewards" disabled={busy} onClick={()=>send()}>
          <RefreshCw size={17} className={busy?'spin':''}/>
        </button>
      </div>
    </header>
    {error&&!active&&<div className="flash warn" role="alert"><CircleAlert size={17}/>{error}<button onClick={()=>send()}>Retry</button></div>}
    {notice&&<div className="flash" role="status"><SquareCheck size={17}/>{notice}</div>}
    {!feed&&!error&&<div className="panel empty" role="status">Loading driver rewards…</div>}
    {feed&&<>
      {pending.length>0&&<button type="button" className="rewards-pending" aria-haspopup="dialog"
        disabled={busy} onClick={()=>select(pending.at(-1))}>
        <Trophy size={18} aria-hidden/>
        <span>{pending.length} challenge {pending.length===1?'reward':'rewards'} awaiting approval</span>
        <b>Review next</b><ChevronRight size={16} aria-hidden/>
      </button>}
      <RewardWithdrawals items={feed.withdrawals} minimum={feed.withdrawalMinimum} busy={busy} select={select}/>
      <section className="panel rewards-week">
        <div className="panel-title">
          <h2><Trophy size={19}/>Weekly challenge</h2>
          <button className="primary" disabled={busy} type="button" aria-haspopup="dialog" onClick={()=>select('editor')}>
            <Pencil size={15}/>{feed.next.enabled||feed.current.enabled?'Edit challenge':'Set challenge'}
          </button>
        </div>
        <div className="rewards-plans">
          <Week label="This week" plan={feed.current}/>
          <Week label="Next week" plan={feed.next}/>
        </div>
      </section>
      <CategoryTargets targets={feed.categoryTargets} busy={busy} select={select}/>
      <Claims items={feed.items} select={select}/>
    </>}
    {active&&<Dialog busy={busy} close={()=>select(undefined)} title={active.plan?categoryTargetTitle(active):editor?'Weekly challenge':reviewTitle(active)}>
      {active==='minimum'?<MinimumEditor setting={feed.withdrawalMinimum} busy={busy} save={send}/>:
        active.withdrawal?<WithdrawalReview item={active.withdrawal} access={access} logout={logout} busy={busy} save={send}/>:
        active.plan?<CategoryEditor feed={feed} selection={active} busy={busy} save={send}/>:
        editor?<ChallengeEditor feed={feed} busy={busy} save={send}/>:<RewardReview item={active} busy={busy} save={send}/>}
      {error&&<p role="alert" className="form-error">{error}</p>}
    </Dialog>}
  </div>
}
