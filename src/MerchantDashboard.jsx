import {useEffect,useState} from 'react'
import {ArrowUpRight,CheckCheck,Clock3,History,Inbox,LogOut,MapPin,Package,Phone,Search,Wallet} from 'lucide-react'
import {businessNames,deliveryKind} from '../shared/market-kinds.mjs'
import {ListingShelf,Work} from './BusinessDesk.jsx'
import {amount,FeedStatus,RefreshOrders,useOrders} from './OrderCards.jsx'
import {MerchantApplication} from './MerchantApplication.jsx'
import {MerchantAccount,merchantRequest,signOutMerchant,useMerchantSession} from './MerchantAccount.jsx'
import {businessOrders,searchOrders} from './merchant-orders.mjs'
import './merchant-dashboard.css'

function MerchantLogin() {
  return <main className="md-login">
    <div className="md-intro">
      <h1>Your business<br/>on Roam.</h1>
      <img src="/merchant-store.svg" width="600" height="360" alt=""/>
    </div>
    <section>
      <MerchantAccount/>
    </section>
  </main>
}

function Metric({icon:Icon,label,children}) {
  return <div><span><Icon size={17}/>{label}</span><strong>{children}</strong></div>
}

function Business({store,feed}) {
  const [tab,setTab]=useState('active')
  const [query,search]=useState('')
  const [editing,edit]=useState(null)
  const {active,history,fulfilled,total}=businessOrders(feed.data.orders,store.id)
  const orders=deliveryKind(store.kind)?'orders':'bookings'
  const tabs=[['active',Inbox,'Active '+orders],['history',History,'History'],['list',Package,store.kind==='food'?'Menu':'Listings']]
  const visible=searchOrders(tab==='active'?active:history,query)
  function change(next) {
    if(next===tab)return
    feed.clear()
    edit(null)
    search('')
    setTab(next)
  }
  return <>
    <div className="md-business">
      <div className="svc-row">
        <h2 dir="auto" aria-description={store.kind==='food'?'Restaurant dashboard':undefined}>{store.name}</h2>
        <span className="md-open" data-open={store.enabled}>{store.enabled?'Open':'Closed'}</span>
      </div>
      <div className="md-contact">
        <span><MapPin size={16}/>{store.address}</span>
        <span><Phone size={15}/>{store.phone}</span>
      </div>
      <div className="md-metrics">
        <Metric icon={Clock3} label={'Active '+orders}>{active.length}</Metric>
        <Metric icon={CheckCheck} label="Fulfilled">{fulfilled}</Metric>
        {store.kind!=='property'&&<Metric icon={Wallet} label="Fulfilled value">{amount(total)}</Metric>}
        <Metric icon={Package} label="Listed items">{store.products.filter(p=>p.enabled).length}</Metric>
      </div>
    </div>
    <div className="md-work">
      <div className="md-tools">
        <div className="md-tabs" role="group" aria-label="Manage business">
          {tabs.map(([key,Icon,label])=><button key={key} disabled={feed.busy} aria-pressed={tab===key} onClick={()=>change(key)}>
            <Icon size={17}/>{label}
          </button>)}
        </div>
        {tab!=='list'&&<div className="md-search"><Search size={18}/><input type="search" value={query} aria-label={'Search '+orders}
          placeholder="Reference, name or item" onChange={e=>search(e.target.value)}/></div>}
      </div>
      {tab==='list'?<ListingShelf store={store} editing={editing} edit={edit} feed={feed} merchant/>:
        visible.length?<div className="svc-grid">{visible.map(o=><Work key={o.id+':'+o.revision} o={o} feed={feed} merchant/>)}</div>:
          <div className="md-empty"><Inbox size={32}/>
            {query.trim()?<><h3>No results</h3><button className="svc-alt" onClick={()=>search('')}>Clear search</button></>:
              tab==='history'?<h3>No past {orders} yet</h3>:<>
                <h3>No active {orders}</h3>
                <p>{store.enabled?'New '+orders+' will appear here automatically.':'This business is closed to new requests. Contact your fleet admin to reopen.'}</p>
              </>}
          </div>}
    </div>
  </>
}

function Workspace({account}) {
  const [selected,select]=useState('')
  const feed=useOrders(body=>merchantRequest(account,body),'merchantServices')
  const stores=feed.data?.stores??[]
  const store=stores.find(s=>s.id===selected)??stores[0]
  useEffect(()=>{if(store&&store.id!==selected)select(store.id)},[selected,store?.id])
  return <main className="md-space svc">
    <div className="md-heading">
      <div><h1>Merchant dashboard</h1><p>{account.email}</p></div>
      <div className="md-switch">
        {store&&<select aria-label="Business" value={store.id} disabled={feed.busy} onChange={e=>{feed.clear();select(e.target.value)}}>
          {stores.map(s=><option value={s.id} key={s.id}>{s.name} · {businessNames[s.kind]}</option>)}
        </select>}
        <RefreshOrders feed={feed}/>
      </div>
    </div>
    <FeedStatus feed={feed}/>
    {feed.data?.pendingApproval&&<div className="svc-info" role="status"><strong>Waiting for admin approval</strong>
      Contact the fleet admin to confirm your identity. Your business will appear here after approval.
    </div>}
    {feed.data&&<MerchantApplication feed={feed}/>}
    {store&&<Business key={store.id} store={store} feed={feed}/>}
  </main>
}

export function MerchantDashboard() {
  const {account,loading,error:sessionError,retry,refresh}=useMerchantSession()
  const [busy,setBusy]=useState(false)
  const [error,fail]=useState('')
  useEffect(()=>{document.title='Merchant dashboard · Roam Pakistan'},[])
  async function logout() {
    setBusy(true)
    try {await signOutMerchant(account)}
    catch(e){fail(e.message)}
    finally{setBusy(false)}
  }
  return <div className="md-root">
    <header><div className="md-bar">
      <a className="logo" href="/" aria-label="Roam home"><img src="/roam.svg" alt=""/>Roam</a>
      <span>Merchant</span>
      <a href="/">Open Roam <ArrowUpRight size={17}/></a>
      {account&&<button onClick={logout} disabled={busy} aria-label="Sign out of merchant account"><LogOut size={17}/>Sign out</button>}
    </div></header>
    {error&&<p role="alert" className="error">{error}</p>}
    {sessionError&&<p role="alert" className="error">{sessionError}</p>}
    {loading?<p className="account-restore" role="status">Loading merchant account…</p>:retry?
      <div className="account-restore"><button className="primary" onClick={refresh}>Try again</button></div>:
      account?<Workspace key={account.key} account={account}/>:<MerchantLogin/>}
  </div>
}
