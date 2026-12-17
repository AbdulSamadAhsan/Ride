import { ChartNoAxesColumn } from 'lucide-react'
import { currentDemand, pastDemand } from './driver-demand.mjs'
import './driver-demand.css'

function DemandTable({rows,headings,label}) {
  const max=Math.max(1,...rows.flatMap(row=>row.counts))
  return <div className="dd-grid">
    <table aria-label={label}>
      <thead><tr><th>Near</th>{headings.map(h=><th key={h}>{h}</th>)}<th>Total</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.area}>
        <th scope="row">{row.area}</th>
        {row.counts.map((n,i)=><td key={i} data-level={Math.ceil(n*4/max)}>{n}</td>)}
        <td><b>{row.total}</b></td>
      </tr>)}</tbody>
    </table>
  </div>
}

export function DriverDemand({offers}) {
  const rows=currentDemand(offers,performance.now())
  return <details className="dd-demand">
    <summary><ChartNoAxesColumn size={18} aria-hidden/>Demand heatmap</summary>
    <h3>Current requests</h3>
    {rows.length?<DemandTable rows={rows} headings={['Immediate','Scheduled']} label="Current requests by area"/>:
      <p>No current requests for your vehicle.</p>}
    <p>Only offers in your inbox. Darker cells mean more requests near each approximate landmark. Other areas lack a nearby landmark.</p>
  </details>
}

export function PickupHistory({rides}) {
  const rows=pastDemand(rides)
  return <section className="dd-history">
    <h3>Your pickup patterns</h3>
    {rows.length?<DemandTable rows={rows} headings={['00–06','06–12','12–18','18–24']} label="Your paid rides by pickup area and hour"/>:
      <p>Complete a paid ride to see pickup patterns.</p>}
    <p>Only your paid rides, grouped by approximate pickup area and scheduled or request hour in PKT. Darker cells mean more pickups.</p>
  </section>
}
