import {MerchantReviews} from './MerchantReviews.jsx'
import {marketKinds,serviceNames} from '../../shared/market-kinds.mjs'
import {ServiceDesk} from './ServiceDesk.jsx'
import LiveBuses from './LiveBuses.jsx'
import BusPayroll from './BusPayroll.jsx'
import DriverRewards from './DriverRewards.jsx'
import Incidents from './Incidents.jsx'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Store,Stethoscope,House,Scissors,Car,Utensils,Cross,Hotel,Plane,Wrench,Ambulance, ShoppingBasket, ArrowUpRight, UserRoundX, MapPinned, BadgeDollarSign, Award, Siren, Bus, BusFront, CircleAlert, ContactRound, CreditCard, FileQuestion, Flag, IdCard, LayoutDashboard, LogOut, Menu, PackageSearch,
  RefreshCw, Route, ShieldCheck, SquareCheck, Tags, Users, CarFront, Wallet, X, ChartColumn, Radio, Trophy,
} from 'lucide-react'
import { Brand } from './Brand.jsx'
import { Team } from './Team.jsx'
import { Security } from './Security.jsx'
import { sections, time, ref, money } from './model.js'
import { CategoryPrograms } from './CategoryPrograms.jsx'
import { Rules } from './Rules.jsx'
import { Categories, CategoryEditor } from './Categories.jsx'
import { AccessError, adminEndOtp, decide, overview } from './client.js'
import { CompleteRide } from './CompleteRide.jsx'
import { Overview } from './Overview.jsx'
import { LiveRides } from './LiveRides.jsx'
import { Buses } from './Buses.jsx'
import { BusRoutes } from './BusRoutes.jsx'
import { Leaderboard } from './Leaderboard.jsx'
import { Insights } from './Insights.jsx'
import { Records, Details } from './Records.jsx'
import { DuesLimit, DuesLimitEditor } from './DuesLimit.jsx'
import { RideRefund } from './RideRefund.jsx'
import { Review } from './Review.jsx'
import { Payouts, PayoutReview } from './Payouts.jsx'
import { DriverPasses, PassReview } from './DriverPasses.jsx'
import { TopUpAccountEditor, TopUpDestinations } from './TopUpAccounts.jsx'
import { Accounts } from './Accounts.jsx'
import { DriverDocuments, DriverReview } from './DriverReview.jsx'

const markets=Object.fromEntries(marketKinds.map(k=>[serviceNames[k],k]))
const icons=[LayoutDashboard,ChartColumn,Radio,Route,Store,ShoppingBasket,Ambulance,Utensils,Cross,Hotel,Plane,Wrench,Stethoscope,House,Scissors,Car,BusFront,MapPinned,Bus,ContactRound,BadgeDollarSign,CarFront,Trophy,Award,Users,ShieldCheck,Tags,CreditCard,Wallet,IdCard,Flag,UserRoundX,Siren,FileQuestion,PackageSearch]
const usesOwnFeed=page=>!!markets[page]||['Merchant applications','Groceries','Ambulance','Live rides','Bus routes','Live buses','Buses','Bus payroll','Driver rewards','Accident reports'].includes(page)
const pageLinks={'#merchant-applications':'Merchant applications',...Object.fromEntries(marketKinds.map(k=>['#'+k,serviceNames[k]])),'#ride-categories':'Ride categories','#groceries':'Groceries','#ambulance':'Ambulance','#passenger-reports':'Passenger reports','#bus-payroll':'Bus payroll','#driver-rewards':'Driver rewards','#accident-reports':'Accident reports',
  '#live-buses':'Live buses','#buses':'Buses','#bus-drivers':'Bus drivers','#bus-routes':'Bus routes','#drivers':'Drivers'}
const info={
  'Bus drivers':'Register dedicated drivers, manage account access and schedule a departure.',
  Overview:'Monitor bookings, collected fares and outstanding reviews.',
  Insights:'Track revenue, demand and driver activity across Pakistan.',
  Rides:'Open an in-progress ride to complete it with an admin OTP, or look up a past journey.',
  Drivers:'View drivers with ride assignments, their vehicles and balances.',
  Leaderboard:'Select a card to rank drivers by performance. Dates use Pakistan time.',
  Riders:'Bookings are grouped by rider history on each device. Select a rider to see their trips.',
  Accounts:'Register drivers, top up rider wallets and manage account access.',
  'Ride categories':'Set fares, rewards, driver bonuses and promo discounts for each ride category.',
  Payments:'Review driver passes, payouts and company payments against your records.',
  'Wallet top-ups':'Review cash and transfer requests or add credit directly to a rider’s wallet.',
  'Driver documents':'Verify identity, driving licences and vehicle registration.',
  'Passenger reports':'Review driver concerns, manage passenger access and reply to the driver.',
  'Driver reports':'Review rider concerns about drivers and reply to the rider.',
  Disputes:'Review rider reports, driver replies and fare assessments.',
  'Lost items':'Follow reports and driver replies. Riders close their own reports.',
}
export function Dashboard({access,initial,logout}) {
  const [data,setData]=useState(initial)
  const [receivedAt,setReceivedAt]=useState(Date.now)
  const updateMerchants=useCallback(pendingMerchants=>setData(d=>({...d,pendingMerchants})),[])
  const [route,setRoute]=useState(()=>({page:pageLinks[location.hash]??'Overview'}))
  const [selected,setSelected]=useState()
  const [error,setError]=useState('')
  const [success,setSuccess]=useState('')
  const [loading,setLoading]=useState(false)
  const [saving,setSaving]=useState(false)
  const [accountRefresh,setAccountRefresh]=useState(0)
  const [documentRefresh,setDocumentRefresh]=useState(0)
  const revision=useRef(0)
  const menu=useRef(null)
  const {page}=route
  const accountPage=page==='Accounts'||page==='Bus drivers'
  const separateFeed=usesOwnFeed(page)
  const driverMap=useMemo(()=>new Map(data.drivers.map(d=>[d.id,d])),[data.drivers])
  const navigate=(page,filter,day,rider)=>{
    menu.current?.close()
    setSelected(undefined)
    setSuccess('')
    if (separateFeed && !usesOwnFeed(page)) void refresh()
    setRoute({page,filter,day,rider})
    window.scrollTo(0,0)
  }
  // Allow a direct link to these sections after sign-in. Never put a
  // driver ID, form contents or session information in the URL.
  useEffect(()=>{
    const hash=Object.keys(pageLinks).find(key=>pageLinks[key]===page)
    if(hash || pageLinks[location.hash])history.replaceState(history.state,'',location.pathname+location.search+(hash??''))
  },[page])
  useEffect(()=>{
    const change=()=>{
      const target=pageLinks[location.hash]
      if(target && target!==page)navigate(target)
    }
    window.addEventListener('hashchange',change)
    return ()=>window.removeEventListener('hashchange',change)
  },[page])
  const counts={
    Payments:[data.payments,data.payouts,data.driverPasses].reduce((n,list)=>n+(list?.filter(p=>p.status==='pending').length??0),0),
    'Wallet top-ups':data.topUps?.filter(p=>p.status==='pending').length,
    'Merchant applications':data.pendingMerchants??0,
    'Driver documents':data.pendingDocuments??0,
    'Passenger reports':data.passengerReports?.filter(r=>r.status==='pending').length??0,
    'Driver reports':data.driverReports?.filter(r=>r.status==='pending').length??0,
    Disputes:data.cases.filter(c=>c.type!=='lost'&&c.status==='open').length,
    'Lost items':data.cases.filter(c=>c.type==='lost'&&c.status==='open').length,
  }
  async function refresh() {
    const version=++revision.current
    setLoading(true)
    try {
      const next=await overview(access)
      if (version!==revision.current) return
      setReceivedAt(Date.now())
      setData(current=>({
        ...next,
        catalog:next.catalog.revision<current.catalog.revision?current.catalog:next.catalog,
        topUpAccounts:(next.topUpAccounts?.revision??0)<(current.topUpAccounts?.revision??0)?current.topUpAccounts:next.topUpAccounts,
      }))
      setError('')
    } catch(e) {
      if (version!==revision.current) return
      if (e instanceof AccessError) logout('Your session ended. Sign in again.')
      else setError('Showing the last available data. '+(e).message)
    } finally {if(version===revision.current) setLoading(false)}
  }
  async function generate(id) {
    try {return await adminEndOtp(access,id)}
    catch(e) {
      if (e instanceof AccessError) logout('Your session ended. Sign in again.')
      throw e
    }
  }
  function walletChanged(credit) {
    if (credit) setData(current=>({...current,topUps:[credit,...(current.topUps??[]).filter(item=>item.id!==credit.id)]}))
    void refresh()
  }
  async function save(decision) {
    ++revision.current
    setLoading(false)
    setSaving(true)
    try {
      const {catalog,accounts,bulletin}=await decide(access,decision)
      setSelected(undefined)
      if(decision.action==='publishBulletin'||decision.action==='clearBulletin') {
        setData(previous=>({...previous,bulletin}))
      } else if(decision.action==='saveCategoryPrograms') {
        setData(previous=>({...previous,catalog}))
        setSuccess(catalog.categories[decision.vehicle].title+' rewards and promos saved for new bookings.')
        window.scrollTo(0,0)
      } else if(decision.action==='saveCategory'||decision.action==='saveRules') {
        if(catalog) setData(previous=>({...previous,catalog}))
        setSuccess(decision.action==='saveRules'?'Fleet rules saved.':decision.category.title+' saved for new bookings.')
        window.scrollTo(0,0)
      } else if(decision.action==='saveDuesLimit') {
        setSuccess(decision.limitCents===null?'Driver dues limit turned off.':'Driver dues limit set to '+money(decision.limitCents)+'.')
        window.scrollTo(0,0)
      } else if(decision.action==='saveTopUpAccounts') {
        if(accounts) setData(previous=>({...previous,topUpAccounts:accounts}))
        setSuccess('Receiving accounts saved.')
        window.scrollTo(0,0)
      } else if(decision.action==='reviewTopUp'||decision.action==='reviewCashTopUp') {
        setSuccess(decision.decision==='confirmed'?'Top-up confirmed and rider wallet credited.':'Top-up rejected. The wallet balance is unchanged.')
        window.scrollTo(0,0)
      } else if(decision.action==='adminRefundRide' || (decision.action==='reviewCase' && decision.expectedRefundCents>0)) {
        const amount=decision.amountCents??decision.expectedRefundCents
        setSuccess((decision.action==='reviewCase'?'Dispute supported. ':'')+money(amount)+' refunded to the rider’s wallet.')
        window.scrollTo(0,0)
      } else if(decision.action==='adminFinish') {
        setSuccess('Ride '+ref(decision.id)+' completed by Fleet Office.')
        window.scrollTo(0,0)
      } else if(decision.action==='reviewDriverPass') {
        setSuccess(decision.decision==='confirmed'?'Driver pass active for 30 days.':'Driver pass rejected.')
        window.scrollTo(0,0)
      } else if(decision.action==='reviewPayout') {
        setSuccess(decision.decision==='confirmed'?'Driver payout recorded.':'Payout request rejected.')
        window.scrollTo(0,0)
      } else if(['reviewDocument','reviewDriverReport','reviewPassengerReport'].includes(decision.action)) {
        const document=decision.action==='reviewDocument'
        if(document) setDocumentRefresh(n=>n+1)
        setSuccess((document?'Document ':decision.action==='reviewPassengerReport'?'Passenger report ':'Driver report ')+decision.decision+'.')
        window.scrollTo(0,0)
      } else setSuccess(decision.action==='reviewPayment'?'Payment '+decision.decision+'.':'Dispute decision saved.')
      await refresh()
    } catch(e) {
      if (e instanceof AccessError) logout('Your session ended. Sign in again.')
      else throw e
    } finally {setSaving(false)}
  }
  useEffect(()=>{
    if(!success) return
    const timer=setTimeout(()=>setSuccess(''),5500)
    return ()=>clearTimeout(timer)
  },[success])
  useEffect(()=>{
    if(saving || selected || separateFeed || accountPage||page==='Driver documents') return
    const update=()=>{if(!document.hidden) void refresh()}
    const timer=setInterval(update,page==='Insights'?30000:60000)
    document.addEventListener('visibilitychange',update)
    window.addEventListener('online',update)
    return ()=>{
      clearInterval(timer)
      document.removeEventListener('visibilitychange',update)
      window.removeEventListener('online',update)
    }
  },[saving,selected,page,separateFeed])
  useEffect(()=>{
    const desktop=window.matchMedia('(min-width: 961px)')
    const close=()=>{if(desktop.matches) menu.current?.close()}
    desktop.addEventListener('change',close)
    return ()=>{desktop.removeEventListener('change',close);revision.current++}
  },[])
  const sidebar=<div className="sidebar">
    <div className="brand-row"><Brand/><button className="menu-close" aria-label="Close menu" onClick={()=>menu.current?.close()}><X size={21}/></button></div>
    <nav aria-label="Admin">
      {sections.map((tab,i)=>{
        const Icon=icons[i]
        return <div key={tab}>
          {i===0&&<p>Fleet</p>}{tab==='Payments'&&<p>Review</p>}
          <button aria-current={page===tab?'page':undefined} onClick={()=>navigate(tab)}>
            <Icon size={19}/>{tab}{!!counts[tab]&&<b aria-hidden>{counts[tab]}</b>}
          </button>
        </div>
      })}
    </nav>
    <div className="side-footer">
      <button className="security-link" aria-haspopup="dialog" onClick={()=>{menu.current?.close();setSelected({kind:'team'})}}>
        <Users size={17}/>Admin team
      </button>
      <button className="security-link" aria-haspopup="dialog" onClick={()=>{menu.current?.close();setSelected({kind:'security'})}}>
        <ShieldCheck size={17}/>Account security
      </button>
      <a href="https://roam-city-rides.vercel.app/" target="_blank" rel="noopener noreferrer">Open Roam <ArrowUpRight size={16}/></a>
      <div className="operator">
        <b>FA</b><span>Fleet admin<small>Roam Pakistan</small></span>
        <button title="Sign out" aria-label="Sign out" onClick={()=>logout()}><LogOut size={18}/></button>
      </div>
    </div>
  </div>
  return <div className="app">
    <aside>{sidebar}</aside>
    <dialog ref={menu} className="nav-drawer" aria-label="Main menu" onClick={e=>{if(e.target===menu.current) menu.current.close()}}>{sidebar}</dialog>
    <div className="mobile-heading"><Brand/><button aria-label="Open menu" onClick={()=>menu.current?.showModal()}><Menu size={23}/></button></div>
    <main className="workspace">
      {!separateFeed&&<header className="heading">
        <div><h1>{page==='Overview'?'Fleet overview':page}</h1><p>{info[page]}</p></div>
        {page==='Driver documents'?<button className="icon" aria-label="Refresh documents" title="Refresh documents"
          onClick={()=>setDocumentRefresh(n=>n+1)}><RefreshCw size={17}/></button>:
        accountPage?<button className="icon" aria-label="Refresh accounts" title="Refresh accounts"
          onClick={()=>{setAccountRefresh(n=>n+1);void refresh()}}><RefreshCw size={17}/></button>:<div className="sync">
          <span className={error?'stale':''}>{error?'Last update':'Updated'} {time(data.now)} PKT</span>
          <button className="icon" aria-label="Refresh data" title="Refresh data" disabled={loading||saving}
            onClick={()=>void refresh()}><RefreshCw className={loading?'spin':''} size={17}/></button>
        </div>}
      </header>}
      {page==='Bus drivers'&&<div className="team-bus-link">
        <div><strong>Bus driver role</strong><p>Dedicated bus drivers automatically get access to their assigned bookings. You can revoke or restore access here.</p></div>
        <button type="button" className="secondary" onClick={()=>setSelected({kind:'team',bus:true})}>
          <Users size={17} aria-hidden/>Manage booking access
        </button>
      </div>}
      {success&&<div className="flash" role="status"><SquareCheck size={17}/>{success}</div>}
      {error&&!separateFeed&&!accountPage&&<div className="flash warn" role="alert"><CircleAlert size={17}/>{error} <button onClick={()=>void refresh()}>Retry</button></div>}
      {page==='Drivers'&&<DuesLimit policy={data.duesPolicy} drivers={data.drivers} busy={loading||saving||!!error}
        open={disable=>setSelected({kind:'duesLimit',disable})}/>}
      {page==='Payments'&&<>
        <DriverPasses items={data.driverPasses} now={data.now} select={setSelected} busy={saving || loading}/>
        <Payouts items={data.payouts} drivers={driverMap} select={setSelected} busy={saving || loading}/>
      </>}
      {page==='Wallet top-ups'&&<>
        <section className="panel panel-title direct-credit">
          <h2>Direct wallet credit</h2>
          <button className="primary" disabled={saving} onClick={()=>navigate('Accounts','rider')}>
            <Wallet size={17} aria-hidden/>Top up a rider
          </button>
        </section>
        <TopUpDestinations accounts={data.topUpAccounts} busy={saving}
          edit={()=>setSelected({kind:'accounts',accounts:data.topUpAccounts??{revision:0}})}/>
      </>}
      {page==='Merchant applications'?<MerchantReviews access={access} logout={logout} onCount={updateMerchants}/>:
        markets[page]||page==='Groceries'||page==='Ambulance'?
        <ServiceDesk key={page} kind={markets[page]??(page==='Groceries'?'grocery':'ambulance')} access={access} logout={logout}/>:
        page==='Live rides'?
        <LiveRides key={route.filter} access={access} initialId={route.filter} logout={logout}/>:
        page==='Live buses'?
        <LiveBuses access={access} logout={logout}/>:
        page==='Bus payroll'?
        <BusPayroll access={access} logout={logout} showDrivers={()=>navigate('Bus drivers')}/>:
        page==='Driver rewards'?
        <DriverRewards access={access} logout={logout}/>:
        page==='Accident reports'?
        <Incidents access={access} logout={logout}/>:
        page==='Buses'?
        <Buses key={route.filter} access={access} logout={logout} initialDriverId={route.filter}
          onSchedule={busId=>navigate('Bus routes',{busId})} showDrivers={()=>navigate('Bus drivers')}/>:
        page==='Bus routes'?
        <BusRoutes key={route.filter?.busId??route.filter?.driverId} access={access} logout={logout}
          initialBusId={route.filter?.busId} initialDriverId={route.filter?.driverId}
          showBuses={()=>navigate('Buses')} showDrivers={()=>navigate('Bus drivers')}/>:
        page==='Leaderboard'?
        <Leaderboard data={data} drivers={driverMap} select={setSelected}/>:
        page==='Insights'?
        <Insights data={data} receivedAt={receivedAt} drivers={driverMap} select={setSelected} navigate={navigate}/>:
        page==='Overview'?
        <Overview data={data} counts={counts} drivers={driverMap} navigate={navigate} select={setSelected} save={save} saving={saving}/>:
        accountPage?
        <Accounts key={page} onGrant={driver=>setSelected({kind:'team',bus:true,driver})} access={access} logout={logout} refreshKey={accountRefresh}
          initialRole={page==='Bus drivers'?'bus':route.filter} busDirectory={page==='Bus drivers'}
          onSchedule={driverId=>navigate('Bus routes',{driverId})} onAssignBus={driverId=>navigate('Buses',driverId)}
          categories={data.catalog.categories} onDriverAdded={refresh} onWalletChange={walletChanged}/>:
        page==='Driver documents'?
        <DriverDocuments key={route.filter} access={access} logout={logout} data={data} refreshKey={documentRefresh}
          filter={route.filter} select={setSelected} onCount={pendingDocuments=>setData(d=>({...d,pendingDocuments}))}/>:
        page==='Ride categories'?
        <><Rules catalog={data.catalog} busy={saving} save={save}/>
        <Categories catalog={data.catalog} busy={saving} openPrograms={vehicle=>setSelected({kind:'programs',vehicle,catalog:data.catalog})}
          open={item=>setSelected({kind:'category',item,catalog:data.catalog})}/></>:
        <Records key={[page,route.filter,route.day,route.rider].join('/')} page={page} data={data} drivers={driverMap} select={setSelected}
          loading={['Driver reports','Passenger reports'].includes(page)&&loading} filter={route.filter} day={route.day} rider={route.rider} navigate={navigate}/>}
    </main>
    {selected&&(selected.kind==='team'?
      <Team access={access} driver={selected.driver} refreshAccounts={()=>setAccountRefresh(n=>n+1)} busesOnly={selected.bus} logout={logout} close={()=>setSelected(undefined)}/>:
      selected.kind==='security'?
      <Security access={access} logout={logout} close={()=>setSelected(undefined)}/>:
      selected.kind==='duesLimit'?
      <DuesLimitEditor policy={data.duesPolicy} drivers={data.drivers} disable={selected.disable}
        busy={saving} save={save} close={()=>setSelected(undefined)}
        refresh={()=>{setSelected(undefined);void refresh()}}/>:
      selected.kind==='accounts'?
      <TopUpAccountEditor current={selected.accounts} save={save} close={()=>setSelected(undefined)}/>:
      selected.kind==='programs'?
      <CategoryPrograms catalog={selected.catalog} vehicle={selected.vehicle} save={save} close={()=>setSelected(undefined)}
        refresh={()=>{setSelected(undefined);void refresh()}}/>:
      selected.kind==='category'?
      <CategoryEditor catalog={selected.catalog} current={selected.item} save={save} close={()=>setSelected(undefined)}
        refresh={()=>{setSelected(undefined);void refresh()}}/>:
      selected.kind==='complete'?
      <CompleteRide ride={selected.item} clockOffset={data.now-receivedAt} generate={generate} save={save} close={()=>setSelected(undefined)}/>:
      selected.kind==='driverPass'?
      <PassReview entry={selected.item} save={save} close={()=>setSelected(undefined)}/>:
      selected.kind==='payout'?
      <PayoutReview entry={selected.item} driver={selected.driver} close={()=>setSelected(undefined)} save={save}/>:
      selected.kind==='refund'?
      <RideRefund ride={selected.item} save={save} close={retry=>{setSelected(undefined);if(retry) void refresh()}}/>:
      selected.kind==='review'?
      <Review entry={selected.item} data={data} close={()=>setSelected(undefined)} save={save}/>:
      ['document','driverReport','passengerReport'].includes(selected.kind)?
      <DriverReview key={selected.item.id} selection={selected} access={access} logout={logout} save={save}
        close={retry=>{
          setSelected(undefined)
          if (retry) {
            if(selected.kind==='document') setDocumentRefresh(n=>n+1)
            void refresh()
          }
        }}/>:
      <Details selection={selected} track={id=>navigate('Live rides',id)} data={data} drivers={driverMap} close={()=>setSelected(undefined)} select={setSelected}/>)}
  </div>
}
