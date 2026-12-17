import { useMemo, useState } from 'react'
import { ArrowDown, Banknote, Check, ChevronLeft, ChevronRight, Route, Search, Star, Trophy } from 'lucide-react'
import { driverPerformance, leaders, rankDrivers } from './leaderboard.js'
import { matches, money, ref } from './model.js'
import './leaderboard.css'

const metrics=[
  {key:'completed',label:'Completed bookings',Icon:Route,format:n=>n.toLocaleString('en-PK')},
  {key:'rating',label:'Rider rating',Icon:Star,format:n=>n.toFixed(2)},
  {key:'netCents',label:'Net earnings',Icon:Banknote,format:money},
]
const pageSize=12

function Leader({metric,rows,active,choose}) {
  const {key,label,Icon,format}=metric
  const {first,count}=leaders(rows,key)
  return <button className="panel rank-leader" aria-pressed={active} onClick={choose}
    aria-label={'Rank by '+label.toLowerCase()} aria-describedby={'score-'+key+' name-'+key}>
    <span className="rank-icon"><Icon size={18} aria-hidden/></span>
    <span className="rank-label">{label}</span>
    <strong id={'score-'+key}>{first?format(first[key]):'—'}</strong>
    <span className="rank-name" id={'name-'+key}>{count>1?count+' drivers tied':first?<bdi>{first.driver.name}</bdi>:'No scores yet'}</span>
    {active&&<Check size={18} strokeWidth={3} aria-hidden/>}
  </button>
}

function DriverRow({row,metric,open}) {
  const {driver,rank}=row
  return <button className="rank-row" aria-haspopup="dialog" onClick={open}>
    <span className="rank-place" data-place={rank}>
      <span className="rank-caption">{rank?'Rank':'Unranked'}</span>{rank??'—'}
    </span>
    <span className="rank-person"><b dir="auto">{driver.name}</b><small>{driver.plate} · {ref(driver.id)}</small></span>
    {metrics.map(({key,label,format})=><span className={'rank-score'+(key===metric?' chosen':'')} key={key}>
      <span className="rank-caption">{label}</span>
      <b>{row[key]===null?'—':format(row[key])}</b>
      {key==='rating'&&<small>{row.reviews===1?'1 review':row.reviews+' reviews'}</small>}
      {key==='netCents'&&<small>{row.collected} paid</small>}
    </span>)}
    <ChevronRight size={17} aria-hidden/>
  </button>
}

export function Leaderboard({data,drivers,select}) {
  const [period,setPeriod]=useState('all')
  const [category,setCategory]=useState('')
  const [metric,setMetric]=useState('completed')
  const [query,setQuery]=useState('')
  const [offset,setOffset]=useState(0)
  const choose=key=>{setMetric(key);setOffset(0)}
  const rows=useMemo(()=>driverPerformance(data,drivers,period,category),[data,drivers,period,category])
  const ranked=useMemo(()=>rankDrivers(rows,metric),[rows,metric])
  const results=ranked.filter(({driver:d})=>matches(query,d.id,ref(d.id),d.name,d.plate))
  const start=Math.min(offset,Math.max(0,Math.floor((results.length-1)/pageSize)*pageSize))
  const visible=results.slice(start,start+pageSize)

  return <div className="leaderboard">
    <div className="rank-tools">
      <h2><Trophy size={20} aria-hidden/>Fleet leaders</h2>
      <select aria-label="Period" value={period} onChange={e=>{setPeriod(e.target.value);setOffset(0)}}>
        <option value="today">Today</option>
        <option value="week">This week</option>
        <option value="month">This month</option>
        <option value="all">All time</option>
      </select>
      <select aria-label="Ride category" value={category} onChange={e=>{setCategory(e.target.value);setOffset(0)}}>
        <option value="">All categories</option>
        {data.catalog.categories.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}
      </select>
    </div>
    <div className="rank-leaders" role="group" aria-label="Rank drivers by">
      {metrics.map(m=><Leader key={m.key} metric={m} rows={rows} active={metric===m.key}
        choose={()=>choose(m.key)}/>)}
    </div>
    <section className="panel">
      <div className="rank-toolbar">
        <div aria-live="polite">
          <h2>Driver rankings</h2>
          <p>{query.trim()?results.length+' of ':''}{ranked.length===1?'1 driver':ranked.length+' drivers'} · By {metrics.find(m=>m.key===metric).label.toLowerCase()}</p>
        </div>
        <label className="search"><Search size={17} aria-hidden/>
          <input type="search" placeholder="Name, plate or driver ID" aria-label="Search drivers"
            value={query} onChange={e=>{setQuery(e.target.value);setOffset(0)}}/>
        </label>
      </div>
      {!visible.length?<div className="empty" role="status">
        {!rows.length?<>No completed bookings or payments for this selection.
          {(period!=='all'||category!=='')&&<button className="link" onClick={()=>{setPeriod('all');setCategory('');setQuery('');setOffset(0)}}>Clear filters</button>}
        </>:<>No drivers match your search.<button className="link" onClick={()=>setQuery('')}>Clear search</button></>}
      </div>:<>
        <div className="rank-head">
          <span>Rank</span><span>Driver</span>
          {metrics.map(({key,label})=><button key={key} className={metric===key?'chosen':''}
            aria-pressed={metric===key} onClick={()=>choose(key)}>
            {label}{metric===key&&<ArrowDown size={14} aria-hidden/>}
          </button>)}
        </div>
        {visible.map(row=><DriverRow key={row.driver.id} metric={metric} row={row}
          open={()=>select({kind:'driver',item:row.driver})}/>)}
        {results.length>pageSize&&<div className="pagination">
          <span>{start+1}–{start+visible.length} of {results.length}</span>
          <button className="icon" disabled={!start} aria-label="Previous page" onClick={()=>setOffset(start-pageSize)}><ChevronLeft size={17}/></button>
          <button className="icon" disabled={start+pageSize>=results.length} aria-label="Next page" onClick={()=>setOffset(start+pageSize)}><ChevronRight size={17}/></button>
        </div>}
      </>}
    </section>
    <details className="rank-help">
      <summary>How rankings work</summary>
      <p>Select a leader card to rank drivers by that measure. Equal scores share a place. A dash means there’s no score for that measure. Search keeps the original ranks.</p>
      <p>Bookings and rider reviews count on the completion date. Each carpool booking counts separately. Only submitted ratings count, averaged to two decimal places.</p>
      <p>Net earnings count on the payment date, after deductions. All dates use Pakistan time and weeks start on Monday. Open a driver to see their all-time details.</p>
    </details>
  </div>
}
