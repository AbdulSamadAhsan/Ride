import {useEffect,useState} from 'react'
import {Store} from 'lucide-react'
import {serviceNames,deliveryKind} from '../../shared/market-kinds.mjs'
import {amount,FeedStatus,RefreshOrders,stamp,useOrders} from '../../src/OrderCards.jsx'
import {AccessError,serviceRequest} from './client.js'

function Review({application:a,feed}) {
  const decide=decision=>event=>{
    event.preventDefault()
    const form=new FormData(event.currentTarget)
    feed.run({action:'reviewMerchantApplication',id:a.id,revision:a.revision,decision,
      verified:form.has('verified'),licenceVerified:form.has('licenceVerified'),reason:form.get('reason')},
      decision==='approve'?a.name+' approved. The merchant can now manage this business.':a.name+' rejected. The merchant can edit and resubmit.')
  }
  return <article className="svc-card">
    <div className="svc-row"><strong>{serviceNames[a.kind]}</strong><span className="svc-status">{a.status}</span></div>
    <h3 dir="auto">{a.name}</h3>
    <div>{a.address}<br/><a href={'tel:'+a.phone}>{a.phone}</a></div>
    <div className="svc-info"><strong>{a.applicant||'Merchant account'}</strong><span>{a.email}</span>
      {deliveryKind(a.kind)&&<span>Delivery fee · {amount(a.fee)}</span>}
      {a.licence&&<span>Pharmacy licence · {a.licence}</span>}
    </div>
    <small>Submitted {stamp(a.submittedAt)}</small>
    {a.status==='pending'?<>
      <form className="svc" onSubmit={decide('approve')}>
        <label className="svc-check"><input type="checkbox" name="verified" required/>I verified the applicant’s identity and authority to manage this business.</label>
        {a.licence&&<label className="svc-check"><input type="checkbox" name="licenceVerified" required/>I verified the pharmacy licence and authority to dispense medicines.</label>}
        <button className="svc-btn" disabled={feed.busy}>Approve business</button>
      </form>
      <details>
        <summary>Reject application</summary>
        <form className="svc" onSubmit={decide('reject')}>
          <label>Reason for merchant<textarea name="reason" required minLength={3} maxLength={300}/></label>
          <button className="svc-danger" disabled={feed.busy}>Confirm rejection</button>
        </form>
      </details>
    </>:<>
      <small>Reviewed {stamp(a.reviewedAt)}</small>
      {a.reason&&<p>{a.reason}</p>}
    </>}
  </article>
}

export function MerchantReviews({access,logout,onCount}) {
  const [past,showPast]=useState(false)
  const feed=useOrders(async body=>{
    try{return await serviceRequest({...body,key:access,kind:'merchant'})}
    catch(e){if(e instanceof AccessError)logout();throw e}
  },'adminMerchantApplications')
  const all=feed.data?.applications??[]
  const pending=all.filter(a=>a.status==='pending')
  const list=past?all.filter(a=>a.status!=='pending'):pending
  const count=feed.data?pending.length:null
  useEffect(()=>{if(count!==null)onCount(count)},[count,onCount])
  return <section className="svc">
    <div className="svc-row"><h1><Store size={25}/> Merchant applications</h1><RefreshOrders feed={feed}/></div>
    <p className="svc-muted">Approval opens the business for requests and gives its applicant access. Verify the details independently before approving.</p>
    <div className="svc-tabs">
      {[false,true].map(history=><button key={String(history)} aria-pressed={past===history} disabled={feed.busy}
        onClick={()=>{feed.clear();showPast(history)}}>{history?'Reviewed':'Pending · '+pending.length}</button>)}
    </div>
    <FeedStatus feed={feed}/>
    {feed.data&&!list.length&&<p className="svc-card">No {past?'reviewed':'pending'} applications.</p>}
    <div className="svc-grid">{list.map(a=><Review key={a.id+':'+a.revision} application={a} feed={feed}/>)}</div>
  </section>
}
