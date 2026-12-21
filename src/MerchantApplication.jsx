import {useState} from 'react'
import {ArrowRight,Store} from 'lucide-react'
import {businessNames,deliveryKind,marketKinds,serviceNames} from '../shared/market-kinds.mjs'
import {FeedStatus,stamp} from './OrderCards.jsx'

function ApplicationForm({feed,record,close}) {
  const [kind,choose]=useState(record?.kind??'')
  const [id]=useState(()=>record?.id??crypto.randomUUID().replaceAll('-',''))
  async function submit(event) {
    event.preventDefault()
    const form=new FormData(event.currentTarget)
    const saved=await feed.run({action:'applyMerchant',kind,id,revision:record?.revision??0,
      name:form.get('name'),phone:form.get('phone'),address:form.get('address'),
      fee:Math.round(Number(form.get('fee'))*100),licence:form.get('licence')},'Application submitted for admin review.')
    if(saved)close()
  }
  return <form className="svc-form md-application" onSubmit={submit}>
    <h2>{record?'Update application':'Register your business'}</h2>
    <p>Your business stays private until an admin approves it. After approval you can add listings and receive requests.</p>
    <label>Service
      <select required value={kind} onChange={e=>choose(e.target.value)}>
        <option value="" disabled>Choose a service</option>
        {marketKinds.map(k=><option key={k} value={k}>{serviceNames[k]}</option>)}
      </select>
    </label>
    <label>Business name<input name="name" required minLength={2} maxLength={80} autoComplete="organization" defaultValue={record?.name}/></label>
    <label>Business phone<input type="tel" name="phone" required maxLength={25} placeholder="03XX XXXXXXX" defaultValue={record?.phone}/></label>
    <label>{deliveryKind(kind)?'Pickup address':'Business address'}
      <input name="address" required minLength={5} maxLength={180} placeholder="Street, area and city" defaultValue={record?.address}/>
    </label>
    {deliveryKind(kind)&&<label>Delivery fee (Rs)
      <input type="number" required name="fee" min="0" max="100000" step=".01" defaultValue={record?record.fee/100:0}/>
    </label>}
    {kind==='medicine'&&<label>Pharmacy licence reference
      <input required name="licence" minLength={2} maxLength={80} defaultValue={record?.licence}/>
    </label>}
    {feed.error&&<FeedStatus feed={feed}/>}
    <div className="svc-actions">
      <button type="submit" className="svc-btn" disabled={feed.busy}>{record?'Resubmit application':'Submit for approval'}<ArrowRight size={17}/></button>
      <button type="button" className="svc-alt" disabled={feed.busy} onClick={()=>{feed.clear();close()}}>Cancel</button>
    </div>
  </form>
}

export function MerchantApplication({feed}) {
  const {stores,applications=[],pendingApproval}=feed.data
  const [editing,setEditing]=useState(()=>!stores.length&&!pendingApproval&&!applications.length?'new':null)
  const record=applications.find(a=>a.id===editing && a.status==='rejected')
  const outstanding=applications.filter(a=>a.status!=='approved')
  const start=id=>{feed.clear();setEditing(id)}
  if(editing==='new'||record)return <ApplicationForm feed={feed} record={record} close={()=>setEditing(null)}/>
  return <>
    {outstanding.map(a=><div className="svc-info" key={a.id}>
      <div className="svc-row"><strong>{a.name} · {businessNames[a.kind]}</strong>
        <span className="svc-status">{a.status==='pending'?'Pending approval':'Rejected'}</span>
      </div>
      <span>{a.address} · {a.phone}</span>
      <small>Submitted {stamp(a.submittedAt)}</small>
      {a.status==='pending'?<p>You can manage this business once an admin approves it.</p>:<>
        <p><strong>Admin feedback</strong> · {a.reason}</p>
        <div><button className="svc-alt" disabled={feed.busy} onClick={()=>start(a.id)}>Edit and resubmit</button></div>
      </>}
    </div>)}
    {!stores.length&&!outstanding.length&&!pendingApproval&&<p className="svc-info">No business linked yet. Register your business here or ask the admin to link an existing business to your account.</p>}
    <div><button className="svc-alt" disabled={feed.busy} onClick={()=>start('new')}><Store size={17}/>
      {stores.length||outstanding.length||pendingApproval?'Register another business':'Register your business'}
    </button></div>
  </>
}
