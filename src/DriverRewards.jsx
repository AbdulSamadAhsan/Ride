import { useEffect, useRef, useState } from 'react'
import { ChevronRight, RefreshCw, Trophy, Wallet } from 'lucide-react'
import { parseCashCents } from '../shared/totals.mjs'
import { dispatch } from './dispatch.js'
import { money } from './Earnings.jsx'
import { Modal } from './Shared.jsx'
import { RewardAllocation } from './RewardWithdrawals.jsx'
import { tr } from './language.mjs'
import { dateStamp, pakistanFormat } from './time.js'
import './driver-rewards.css'

const dates=pakistanFormat({day:'numeric',month:'short',year:'numeric'})
const range=week=>dates.formatRange(week.weekStart,week.weekEnd-1)
const ref=id=>'#'+id.slice(0,8).toUpperCase()
const kinds={weekly:'Weekly reward',toll:'Toll',parking:'Parking'}
const statuses={pending:'In review',approved:'Awaiting payment',rejected:'Rejected',paid:'Paid'}
const periodDates=goal=>goal.period==='day'?dates.format(goal.periodStart):dates.formatRange(goal.periodStart,goal.periodEnd-1)
const bonusName=goal=>goal.period==='day'?'Daily bonus':'Weekly bonus'
const paidRides=({count,target})=>count+' of '+target+' paid '+(target===1?'ride':'rides')
const reward=item=>item.kind==='weekly'||item.kind==='category'

function ClaimStatus({item}) {
  if(!item)return <span className="drv-state">Submitted</span>
  const credited=reward(item)&&item.status==='approved'
  return <span className={'drv-state '+(credited?'credited':item.status)}>
    {credited?'In wallet':statuses[item.status]}
  </span>
}

function Challenge({week,items,busy,submit}) {
  const {count,target,amountCents,minRating,avgRating,claimed,eligible}=week
  const claim=claimed&&items.find(item=>item.kind==='weekly'&&item.weekStart===week.weekStart)
  return <section className="drv-goal">
    <div className="drv-between"><b>{range(week)}</b><strong>{money(amountCents)}</strong></div>
    <progress aria-label="Paid rides" value={Math.min(count,target)} max={target}/>
    <div className="drv-between">{paidRides(week)}{claimed&&<ClaimStatus item={claim}/>}</div>
    {minRating>0&&<div>Average rating · {avgRating==null?'No ratings yet':avgRating.toFixed(2)} / 5
      <small>Required average · {minRating.toFixed(1)} or higher from at least one rating.
        {!claimed&&avgRating!=null&&avgRating<minRating&&' Your average is below the target.'}</small>
    </div>}
    {week.startsAt>week.weekStart&&<small>Rides count from {dateStamp(week.startsAt)}.</small>}
    {!claimed&&eligible&&
      <button type="button" disabled={busy} className="primary" onClick={()=>submit(
        {action:'claimWeeklyReward',weekStart:week.weekStart},'Weekly reward submitted for admin review.'
      )}>Claim {money(amountCents)}</button>}
  </section>
}

function CategoryChallenges({goals,items,now,busy,submit}) {
  const ordered=[...goals].sort((a,b)=>Number(b.eligible)-Number(a.eligible)||Number(a.claimed)-Number(b.claimed)||
    Number(a.periodEnd<=now)-Number(b.periodEnd<=now)||b.count/b.target-a.count/a.target||a.periodEnd-b.periodEnd)
  return <section>
    <h3>Category challenges</h3>
    <small>Paid rides count toward all matching targets. Daily goals reset at midnight PKT and weekly goals reset on Monday.</small>
    {ordered.map(goal=>{
      const {vehicle,categoryTitle,period,periodStart,periodEnd,startsAt,amountCents,count,target,claimed,eligible}=goal
      const label=periodEnd<=now?bonusName(goal):period==='day'?'Today':'This week'
      const title=categoryTitle+' · '+label+' · '+periodDates(goal)
      const claim=claimed&&items.find(item=>item.kind==='category'&&item.vehicle===vehicle&&
        item.period===period&&item.periodStart===periodStart)
      return <section key={vehicle+'-'+period+'-'+periodStart} aria-label={title}
        className={'drv-goal drv-category'+(eligible?' ready':'')}>
        <div className="drv-between"><bdi>{categoryTitle}</bdi><strong>{money(amountCents)}</strong></div>
        <small>{label} · {periodDates(goal)}</small>
        <progress aria-label={title+' paid rides'} value={Math.min(count,target)} max={target}/>
        <div className="drv-between">{paidRides(goal)}{claimed&&<ClaimStatus item={claim}/>}</div>
        {startsAt>periodStart&&<small>Rides count from {dateStamp(startsAt)}.</small>}
        {eligible&&!claimed&&<button type="button" disabled={busy} className="primary"
          aria-label={'Claim '+money(amountCents)+' · '+title} onClick={()=>submit(
            {action:'claimCategoryReward',vehicle,period,periodStart,amountCents},
            categoryTitle+' · '+bonusName(goal)+' submitted for admin review.'
          )}>Claim {money(amountCents)}</button>}
      </section>
    })}
  </section>
}

function ExpenseForm({rides,items,busy,submit}) {
  const [rideId,setRideId]=useState('')
  const [kind,setKind]=useState('toll')
  const [amount,setAmount]=useState('')
  const [receipt,setReceipt]=useState('')
  const [note,setNote]=useState('')
  const [error,setError]=useState('')
  const ride=rides.find(r=>r.id===rideId)
  const existing=items.find(i=>i.kind===kind&&i.rideId===rideId&&i.status!=='rejected')
  if(!rides.length)return <p>Complete a ride to request reimbursement for tolls or parking.</p>
  async function send(event) {
    event.preventDefault()
    if(busy||!ride||existing)return
    const amountCents=parseCashCents(amount)
    if(!amountCents||amountCents>10000000)return setError('Enter Rs 0.01 to Rs 100,000 with up to two decimal places.')
    const reference=receipt.trim()
    if(!/^[a-z0-9._/-]{3,48}$/i.test(reference)||reference.replace(/[^a-z0-9]/gi,'').length<3)
      return setError('Use at least three letters or digits. Only dots, underscores, slashes and hyphens are allowed as punctuation.')
    setError('')
    if(await submit({action:'submitDriverExpense',rideId,kind,amountCents,reference,note:note.trim()},
      kinds[kind]+' claim submitted for fleet review.')) {
      setReceipt('')
      setNote('')
      setAmount('')
      setRideId('')
    }
  }
  return <form autoComplete="off" onSubmit={send} onChange={()=>setError('')}>
    <label>Completed ride
      <select required value={rideId} disabled={busy} onChange={e=>setRideId(e.target.value)}>
        <option value="">Select a ride</option>
        {rides.map(r=><option key={r.id} value={r.id}>{ref(r.id)} · {dateStamp(r.createdAt)} · {r.pickup} → {r.dropoff}</option>)}
      </select>
    </label>
    {ride&&<small>{ride.pickup} → {ride.dropoff} · {ride.plate}</small>}
    <div className="drv-charges" role="group" aria-label="Expense type">
      {['toll','parking'].map(type=><button key={type} type="button" aria-pressed={type===kind}
        disabled={busy} onClick={()=>{setKind(type);setError('')}}>{kinds[type]}</button>)}
    </div>
    {existing?<p role="status">{kinds[kind]} already submitted for this ride · {statuses[existing.status]}</p>:<>
      <label>Amount in PKR<input required inputMode="decimal" maxLength={9} disabled={busy}
        value={amount} onChange={e=>setAmount(e.target.value)}/></label>
      <label>Receipt reference<input required minLength={3} maxLength={48} disabled={busy} value={receipt}
        placeholder="e.g. PK-4072" onChange={e=>setReceipt(e.target.value)}/></label>
      <small>Submit one receipt per expense type per ride. Keep your receipt and omit personal or bank details.</small>
      <label>Note (optional)<textarea rows={2} maxLength={240} value={note} disabled={busy}
        placeholder="Toll plaza or parking location" onChange={e=>setNote(e.target.value)}/></label>
      {error&&<div role="alert" className="error">{error}</div>}
      <button className="primary" disabled={busy||!ride}>Submit for review</button>
    </>}
  </form>
}

function History({items}) {
  if(!items.length)return null
  return <section>
    <h3>Claim history</h3>
    {items.map(item=><article className="drv-record" key={item.id}>
      <div className="drv-between"><b>{item.kind==='category'?item.categoryTitle+' · '+bonusName(item):kinds[item.kind]} · {money(item.amountCents)}</b>
        <ClaimStatus item={item}/></div>
      {item.rideId?<small>Ride {ref(item.rideId)} · Receipt {item.reference}</small>:
        item.kind==='category'?<small>{periodDates(item)} · {paidRides(item)}</small>:
        <small>Week of {dates.format(item.weekStart)}</small>}
      <small>Submitted {dateStamp(item.createdAt)}</small>
      {reward(item)&&<RewardAllocation item={item}/>}
      {item.note&&<small>Your note · {item.note}</small>}
      {item.legacyReview&&<small>This earlier claim needs admin approval before it can enter your wallet.</small>}
      {reward(item)&&item.reviewedAt&&item.status!=='rejected'&&<small>Approved {dateStamp(item.reviewedAt)}</small>}
      {item.reviewNote&&<small>{item.status==='rejected'?'Reason':'Fleet note'} · {item.reviewNote}</small>}
      {item.paidAt&&<small>Paid {dateStamp(item.paidAt)}{item.paymentReference&&<> · <bdi>{item.paymentReference}</bdi></>}</small>}
    </article>)}
  </section>
}

function RewardsSheet({auth:{key,token},close,onOpenWallet,onRewardsChange}) {
  const [expenses,showExpenses]=useState(false)
  const [feed,setFeed]=useState()
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  const request=useRef(0)
  const feedback=useRef(null)
  useEffect(()=>{feedback.current?.scrollIntoView({block:'nearest'})},[error,message])
  async function submit(fields={action:'driverRewards'},success='') {
    const id=++request.current
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const next=await dispatch({...fields,key,token})
      if(fields.action==='claimWeeklyReward'||fields.action==='claimCategoryReward')onRewardsChange?.()
      if(id!==request.current)return
      setFeed(next)
      setMessage(success)
      return true
    } catch(e) {
      if(id===request.current)setError(e.message)
    } finally {
      if(id===request.current)setBusy(false)
    }
  }
  useEffect(()=>{
    void submit()
    return ()=>{request.current++}
  },[key,token])
  const goals=feed?.categoryChallenges??[]
  const categoryRewards=goals.length>0||feed?.items.some(item=>item.kind==='category')
  const result=error?<div ref={feedback} role="alert" className="error">{error}</div>:
    message&&<div ref={feedback} role="status" className="drv-ok">{message}</div>
  return <Modal title="Challenges & expenses" close={close}>
    <div className="drv-rewards">
      <div className="drv-tabs" role="group" aria-label="Driver rewards">
        {[categoryRewards?'Ride challenges':'Weekly challenge','Tolls & parking'].map((label,i)=><button key={label} type="button"
          disabled={busy} aria-pressed={!!i===expenses} onClick={()=>{showExpenses(!!i);setMessage('');if(feed)setError('')}}>{label}</button>)}
      </div>
      {feed?<p>{expenses?'Your fleet pays approved expenses separately. Your Roam balance and rider fares stay unchanged.':
        tr('After admin approval, you can withdraw challenge rewards from your driver wallet. Approved withdrawals cover outstanding company dues first.')}</p>:
        busy&&<p role="status">Loading challenges and expenses…</p>}
      {!expenses&&result}
      {feed&&(expenses?<ExpenseForm rides={feed.rides} items={feed.items} busy={busy} submit={submit}/>:<>
        {onOpenWallet&&<button className="drv-wallet-link" type="button" aria-haspopup="dialog" disabled={busy}
          onClick={()=>{close();onOpenWallet()}}>
          <Wallet size={17} aria-hidden/>{tr('View driver wallet')}<ChevronRight size={16} aria-hidden/>
        </button>}
        {goals.length>0&&<CategoryChallenges goals={goals} items={feed.items} now={feed.now} busy={busy} submit={submit}/>}
        {categoryRewards&&(feed.challenges.length>0||feed.next.enabled)&&<h3>Fleet weekly challenge</h3>}
        {!goals.length&&!feed.current.enabled&&<p><b>No active challenge this week.</b></p>}
        {feed.challenges.map(week=><Challenge key={week.weekStart} week={week} items={feed.items} busy={busy} submit={submit}/>)}
        {feed.next.enabled&&<p><b>Next week · {range(feed.next)}</b><br/>
          {feed.next.target} paid {feed.next.target===1?'ride':'rides'}
          {feed.next.minRating>0?' · '+feed.next.minRating.toFixed(1)+' minimum rating':''} · {money(feed.next.amountCents)}</p>}
        <small>{!goals.length&&'Weeks start on Monday in Pakistan. '}Claim each qualifying reward once.</small>
      </>)}
      {expenses&&result}
      <button type="button" className="drv-refresh" disabled={busy} onClick={()=>submit()}>
        <RefreshCw size={15}/>{busy?'Updating…':'Refresh'}
      </button>
      {feed&&<History items={feed.items.filter(item=>expenses===(item.kind==='toll'||item.kind==='parking'))}/>}
    </div>
  </Modal>
}

export default function DriverRewards({auth,onOpenWallet,onRewardsChange}) {
  const [open,setOpen]=useState(false)
  return <>
    <button type="button" className="drv-launch" aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      <Trophy size={18}/><span>Challenges & expenses<small aria-hidden="true">Daily & weekly rewards, tolls & parking</small></span><ChevronRight size={16}/>
    </button>
    {open&&<RewardsSheet key={auth.token} auth={auth} close={()=>setOpen(false)}
      onOpenWallet={onOpenWallet} onRewardsChange={onRewardsChange}/>}
  </>
}
