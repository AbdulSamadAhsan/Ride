import { useMemo, useState } from 'react'
import { ArrowUpRight, Banknote, ChartNoAxesCombined, CircleDollarSign, Download, FileSpreadsheet, Printer, Wallet } from 'lucide-react'
import { insights, percentage } from './insights.js'
import { FleetMap } from './FleetMap.jsx'
import { exportReport, hourBands, profitNote } from './insights-export.js'
import { labels, matches, money, ref, shortDay, stamp, time } from './model.js'
import './insights.css'

const share=(n,count)=>count?percentage(n,count)+'%':'—'
const bookings=n=>n===1?'1 booking':n+' bookings'

function Finance({finance,costs,value,edit}) {
  const profit=finance.revenue-finance.discounts-costs
  return <>
    <div className="metrics">
      {[
        [Banknote,'Fares collected',money(finance.fares),finance.count===1?'1 paid ride':finance.count+' paid rides'],
        [CircleDollarSign,'Revenue',money(finance.revenue),'Combined commission'],
        [Wallet,'Driver earnings',money(finance.driverNet),'After deductions'],
        [ChartNoAxesCombined,'Estimated profit',costs===null?'—':money(profit),costs===null?'Check operating costs':costs?'After entered costs':'Before operating costs'],
      ].map(([Icon,label,amount,description])=><div className="panel metric" key={label}>
        <div className="metric-label"><span><Icon size={18}/></span>{label}</div>
        <strong>{amount}</strong>
        <small>{description}</small>
      </div>)}
    </div>
    <section className="panel insight-panel">
      <h2>Revenue and costs</h2>
      <p>Based on payment dates. Commission excludes GST, insurance and airport charges.</p>
      <div className="insight-costs">
        <dl className="insight-facts">
          <div><dt>Driver commission</dt><dd>{money(finance.driverFees)}</dd></div>
          <div><dt>Rider commission</dt><dd>{money(finance.riderFees)}</dd></div>
          <div><dt>Roam promotions</dt><dd>− {money(finance.discounts)}</dd></div>
          <div><dt>Operating costs</dt><dd>{costs===null?'—':'− '+money(costs)}</dd></div>
        </dl>
        <div>
          <label className="insight-interactive">Operating costs for this period (PKR)
            <input inputMode="decimal" type="text" placeholder="0.00" value={value} onChange={e=>edit(e.target.value)}
              aria-invalid={costs===null} aria-describedby="cost-note"/>
            <small id="cost-note">{costs===null?'Enter up to 10 digits and 2 decimal places.':'Optional estimate. Cleared when you change periods or leave this page.'}</small>
          </label>
          <p>{profitNote}</p>
        </div>
      </div>
    </section>
  </>
}

function Forecast({forecast}) {
  const {next,expected,samples,trend}=forecast
  return <section className="panel insight-panel insight-forecast">
    <h2>Demand forecast</h2>
    <p>{shortDay(next)} · {time(next)} to {time(next+3600000)} PKT</p>
    {expected===null?<strong>More history needed</strong>:<>
      <strong>{expected.toFixed(1)} requests</strong>
      <p>Historical average across {samples.length} comparable hours. Observed range {Math.min(...samples)}–{Math.max(...samples)}.</p>
      {trend && <>
        <strong>Trend estimate · {trend.expected.toFixed(1)}</strong>
        <p>Over the last three weekly checks, the local linear model missed by {trend.meanError.toFixed(1)} requests on average. The historical average missed by {trend.baselineError.toFixed(1)}.</p>
      </>}
    </>}
    <p>Uses the same weekday and hour over 2–8 previous weeks, regardless of the selected period. A trend appears only after six weeks if it improves on the average in recent checks. Empty hours count as zero. Events, weather and gaps in records can affect accuracy.</p>
  </section>
}

function Heatmap({heatmap}) {
  return <section className="panel insight-panel insight-heat">
    <h2>Demand heatmap</h2>
    <p>Requests by pickup area and four-hour period in PKT. Darker cells indicate more requests.</p>
    {heatmap.rows.length?<div className="heat-scroll" tabIndex={0} role="region" aria-label="Pickup demand by time of day">
      <table>
        <thead><tr><th>Area</th>{hourBands.map(label=><th key={label}>{label}</th>)}<th>Total</th></tr></thead>
        <tbody>{heatmap.rows.map(row=><tr key={row.area}>
          <th scope="row">{row.area}</th>
          {row.counts.map((n,i)=><td key={i} data-level={Math.ceil(4*n/heatmap.peak)}>{n}</td>)}
          <td><b>{row.total}</b></td>
        </tr>)}</tbody>
      </table>
    </div>:<div className="empty">No requests in this period.</div>}
    <p>Approximate cities from pickup names and local landmarks. Other areas include unrecognised names, cities with fewer than three requests and those outside the six busiest cities.</p>
  </section>
}

function DriverActivity({report,drivers}) {
  const {rows,assigned,accepted,cancellations}=report.drivers
  const [query,setQuery]=useState('')
  const [limit,setLimit]=useState(8)
  const visible=rows.filter(row=>{
    const driver=drivers.get(row.id)
    return matches(query,row.id,ref(row.id),driver?.name,driver?.plate)
  })
  return <section className="panel insight-panel">
    <h2>Driver activity</h2>
    <div className="insight-totals">
      <span>Bookings accepted<strong>{share(assigned,report.requests)}</strong><small>{assigned} of {bookings(report.requests)}</small></span>
      <span>Driver cancellations<strong>{share(cancellations,accepted)}</strong><small>{cancellations} of {accepted} assignments</small></span>
      <span>Cancelled bookings<strong>{report.cancelled}</strong><small>{bookings(report.requests)} requested</small></span>
    </div>
    <p>Bookings count once by request date. A replacement driver adds another accepted assignment. Driver cancellations count recorded returns to the search queue. Roam does not retain every offer, so individual acceptance rates per offer are unavailable.</p>
    {rows.length>0&&<div className="insight-private">
      <label className="insight-driver-search">Find a driver
        <input type="search" placeholder="Name, plate or driver ID" value={query} onChange={e=>{setQuery(e.target.value);setLimit(8)}}/>
      </label>
      <div className="insight-driver-row insight-driver-head"><span>Driver</span><span>Accepted</span><span>Cancelled</span><span>Cancel rate</span></div>
      {visible.slice(0,limit).map(row=>{
        const driver=drivers.get(row.id)
        return <div className="insight-driver-row" key={row.id}>
          <span><b dir="auto">{driver?.name||'Driver'}</b><small>{driver?.plate||ref(row.id)}</small></span>
          <span>{row.accepted}</span><span>{row.cancelled}</span><span>{share(row.cancelled,row.accepted)}</span>
        </div>
      })}
      {!visible.length&&<p>No drivers match your search.</p>}
      {visible.length>limit&&<button className="link" onClick={()=>setLimit(n=>n+12)}>Show more drivers</button>}
    </div>}
  </section>
}

function Signals({flags,drivers,navigate,select}) {
  return <section className="panel insight-panel">
    <h2>Patterns to review</h2>
    <p>Check the original records for legitimate explanations. These signals never trigger penalties or account changes.</p>
    <div className="insight-signals">
      <details>
        <summary>Riders with 3+ cancelled bookings <b>{flags.riders.length}</b></summary>
        {flags.riders.length?flags.riders.map(([id,count])=><button key={id} onClick={()=>navigate('Rides','cancelled',undefined,id)}>
          Rider {ref(id)} · {count} cancelled <ArrowUpRight size={16}/>
        </button>):<p>No repeated rider cancellations in this period.</p>}
      </details>
      <details>
        <summary>Drivers with 3+ cancellations <b>{flags.drivers.length}</b></summary>
        {flags.drivers.length?flags.drivers.map(d=>{
          const driver=drivers.get(d.id)
          const text=<><bdi>{driver?.name||'Driver'}</bdi> · {driver?.plate||ref(d.id)} · {d.cancelled} cancelled</>
          return driver?<button key={d.id} onClick={()=>select({kind:'driver',item:driver})}>{text}<ArrowUpRight size={16}/></button>:<p key={d.id}>{text}</p>
        }):<p>No repeated driver cancellations in this period.</p>}
      </details>
      <details>
        <summary>Repeated payment references <b>{flags.duplicates.length}</b></summary>
        <p>Matches by payment method, ignoring case and spaces. Rejected submissions, direct credits and cash top-ups are excluded.</p>
        {flags.duplicates.map((group,i)=><div key={i}>
          <strong>Match {i+1} · {group.length} submissions</strong>
          {group.map(item=><button key={item.id} onClick={()=>select({kind:'review',item})}>
            {labels[item.method]} · {money(item.amountCents)} · {shortDay(item.createdAt)}<ArrowUpRight size={16}/>
          </button>)}
        </div>)}
        {!flags.duplicates.length&&<p>No repeated references in this period.</p>}
      </details>
    </div>
  </section>
}

export function Insights({data,receivedAt,drivers,navigate,select}) {
  const [period,setPeriod]=useState(30)
  const [value,setValue]=useState('')
  const report=useMemo(()=>insights(data,period),[data,period])
  const costs=value===''?0:/^\d{1,10}(?:\.\d{0,2})?$/.test(value)?Math.round(Number(value)*100):null
  return <div className="insights">
    <div className="insight-tools">
      <select aria-label="Reporting period" value={period} onChange={e=>{setPeriod(+e.target.value);setValue('')}}>
        {[1,7,30,90].map(n=><option value={n} key={n}>{n===1?'Today':'Last '+n+' days'}</option>)}
      </select>
      <button className="secondary" disabled={costs===null} onClick={()=>exportReport(report,costs,false)}><Download size={16}/>CSV</button>
      <button className="secondary" disabled={costs===null} onClick={()=>exportReport(report,costs,true)}><FileSpreadsheet size={16}/>Excel XML</button>
      <button className="secondary" disabled={costs===null} onClick={()=>window.print()}><Printer size={16}/>Print / PDF</button>
    </div>
    <p className="insight-caption">{shortDay(report.start)} to {stamp(report.now)} · Exports include aggregate figures only.</p>
    <Finance finance={report.finance} costs={costs} value={value} edit={setValue}/>
    <FleetMap data={data} receivedAt={receivedAt}/>
    <div className="insight-pair">
      <Heatmap heatmap={report.heatmap}/>
      <Forecast forecast={report.forecast}/>
    </div>
    <div className="insight-pair">
      <DriverActivity report={report} drivers={drivers}/>
      <Signals flags={report.flags} drivers={drivers} navigate={navigate} select={select}/>
    </div>
    <ActivityLog events={data.activity}/>
  </div>
}

const eventNames={
  loginAdmin:'Signed in',createStaff:'Added staff member',revokeStaff:'Revoked staff access',adminRegisterDriver:'Registered driver',
  changeBusDriverPassword:'Changed bus driver password',changeAdminPassword:'Changed admin password',confirmAdminTotp:'Enabled two-step sign-in',disableAdminTotp:'Disabled two-step sign-in',
  reviewDocument:'Reviewed document',reviewDriverReport:'Reviewed driver report',reviewPassengerReport:'Reviewed passenger report',setGuestBlock:'Changed guest access',setSuspension:'Changed account access',
  adminCreditWallet:'Credited rider wallet',adminRefundRide:'Refunded ride',adminEndOtp:'Regenerated end OTP',
  saveBusPay:'Changed bus pay',recordBusPay:'Recorded bus payment',reviewIncident:'Reviewed accident report',
  saveWeeklyChallenge:'Changed weekly challenge',saveCategoryChallenge:'Changed a category bonus target',
  saveWithdrawalMinimum:'Changed the driver wallet withdrawal minimum',
  saveDuesLimit:'Changed the driver dues limit',
  reviewDriverExpense:'Reviewed driver expense',reviewDriverReward:'Reviewed challenge reward',payDriverReward:'Recorded driver payment',
  rewardWithdrawalDetails:'Viewed reward withdrawal details',reviewRewardWithdrawal:'Reviewed reward withdrawal',
  payRewardWithdrawal:'Recorded reward withdrawal payment',
  deleteBus:'Deleted bus',deleteBusTrip:'Deleted route departure',
  saveBus:'Saved bus details or driver',saveBusTrip:'Saved bus departure',cancelBusTrip:'Cancelled bus departure',advanceBusTrip:'Advanced bus stop',
  reassignBusDriver:'Reassigned a bus driver',
  adminAssignDriver:'Managed driver assignment',adminWithdrawOffer:'Withdrew driver offer',
  adminFinish:'Completed ride',reviewCase:'Reviewed dispute',reviewPayment:'Reviewed payment',
  reviewTopUp:'Reviewed transfer',reviewCashTopUp:'Reviewed cash top-up',reviewDriverPass:'Reviewed driver pass',
  reviewPayout:'Reviewed withdrawal',saveRules:'Changed program rules',saveCategory:'Saved ride category',
  saveCategoryPrograms:'Updated category rewards and promos',
  saveTopUpAccounts:'Changed top-up accounts',publishBulletin:'Published notice',clearBulletin:'Cleared notice',
}
function ActivityLog({events=[]}) {
  const [query,search]=useState('')
  const [limit,show]=useState(10)
  const list=events.filter(e=>matches(query,eventNames[e.action],e.ref,e.role,e.staffRef,e.result))
  return <section className="panel insight-panel insight-interactive">
    <h2>Admin activity</h2>
    <p>Latest 200 sign-ins and changes across all dates. References show the last eight characters of the record ID.</p>
    <input type="search" placeholder="Search action, role or reference" aria-label="Search admin activity"
      value={query} onChange={e=>{search(e.target.value);show(10)}}/>
    {!list.length?<p>No matching activity.</p>:<div className="heat-scroll" tabIndex={0} role="region" aria-label="Activity log">
      <table><thead><tr><th>Action</th><th>Role</th><th>Record</th><th>When (PKT)</th></tr></thead>
        <tbody>{list.slice(0,limit).map((e,i)=><tr key={i}>
          <th scope="row">{eventNames[e.action]??e.action}{e.result&&' · '+e.result}</th>
          <td>{e.role}{e.staffRef&&' · '+e.staffRef}</td><td>{e.ref??'—'}</td><td>{stamp(e.at)}</td>
        </tr>)}</tbody>
      </table></div>}
    {list.length>limit&&<button className="secondary" onClick={()=>show(limit+25)}>Show more</button>}
  </section>
}
