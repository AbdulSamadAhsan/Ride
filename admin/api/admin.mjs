// Dispatch verifies the password once and checks the resulting admin session
// on every request. Credentials never belong in this project's configuration.
const url = 'https://roam-city-rides.vercel.app/api/dispatch'
const headers = {'Content-Type':'application/json','Cache-Control':'private, no-store'}
const fail=(error,status)=>Response.json({error},{status,headers})
// Keep the dispatch credential out of JavaScript and browser storage.
// Each tab's random handle selects its own host-only cookie so signing in
// as a second user cannot change the identity of an already-open tab.
const tabHandle=value=>typeof value==='string' && /^ah_[a-f0-9]{32}$/.test(value)
const cookieName=handle=>'__Host-roam-'+handle
const tabCookie=(handle,key,seconds)=>
  cookieName(handle)+'='+key+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+seconds
function tabKey(request,handle) {
  const prefix=cookieName(handle)+'='
  const pair=request.headers.get('cookie')?.split(/;\s*/).find(c=>c.startsWith(prefix))
  const key=pair?.slice(prefix.length)
  if(/^as_[a-f0-9]{64}$/.test(key))return key
}

const busActions=['adminLiveBuses','adminBusTrips','saveBus','saveBusTrip','cancelBusTrip','advanceBusTrip']
const bookingActions={
  driverBusTrips:['includePayHistory'],startBusTrip:[],
  busLocation:['version','lat','lon','accuracy','shareWithFleet','stop'],
  boardBus:['ticketId','code','cashCents'],nextBusStop:['stopIndex','expectedTicketCount'],
  sellBusSeats:['from','to','seats','standingCount','name','requestId','cashCents'],
  cancelBusBooking:['ticketId','expectedWalletCents','reason'],
}
const operations={
  ...bookingActions,
  adminServices:['kind'],
  adminMerchantApplications:['kind'],
  reviewMerchantApplication:['kind','id','revision','decision','reason','verified','licenceVerified'],
  approveMerchant:['kind','id','revision','candidateId','verified'],
  saveBusiness:['kind','id','revision','name','address','phone','email','invite','fee','enabled','licence','verified'],
  saveMarketItem:['kind','businessId','id','revision','name','unit','category','price','stock','enabled','prescription','origin','destination','at',
    'resource','area','bedrooms','selfPrice','chauffeurPrice','opens','closes','duration','days','checked'],
  saveGroceryShop:['kind','revision','fee','address','enabled'],
  saveGroceryProduct:['kind','revision','id','price','stock','unit','name','category','enabled'],
  manageService:['kind','revision','id','step','driverId','reason','amount','provider','vehicle','plate','durationMinutes','contact','details','reference','verified','pharmacist','cash'],
  deleteBus:['id','revision'],deleteBusTrip:['id','scope','expected'],
  reassignBusDriver:['id','revision','expectedStatus','stopIndex','expectedTicketCount','expectedBoardedCount','driverId'],
  reviewPassengerReport:['id','decision','resolution'],setGuestBlock:['id','blocked','reason'],
  adminBusPayroll:[],saveBusPay:['driverId','revision','period','salaryCents','commissionBps'],
  recordBusPay:['driverId','revision','period','amountCents','reference'],
  adminRewards:[],saveWeeklyChallenge:['weekStart','revision','enabled','target','minRating','amountCents'],
  saveCategoryChallenge:['vehicle','period','periodStart','revision','catalogRevision','enabled','target','amountCents'],
  reviewDriverExpense:['id','decision','amountCents','note'],reviewDriverReward:['id','decision','amountCents','note'],
  payDriverReward:['id','amountCents','reference'],
  rewardWithdrawalDetails:['id'],
  saveWithdrawalMinimum:['minimumCents','revision'],
  saveDuesLimit:['limitCents','revision'],
  reviewRewardWithdrawal:['id','decision','amountCents','note','expectedStatus','expectedOffsetCents'],
  payRewardWithdrawal:['id','amountCents','reference','verified'],
  adminIncidents:[],viewIncidentPhoto:['id','index'],reviewIncident:['id','decision','note'],
}
const securityActions=['adminTeam','createStaff','revokeStaff','staffQueue','adminSecurity','startAdminTotp','confirmAdminTotp','disableAdminTotp','changeAdminPassword','changeBusDriverPassword']
const categoryFields=[
  'id','template','title','description','story','seats','intercityFares','intercityEligible','airportEligible','riderCounterSeconds','driverOfferSeconds',
  'baseCents','perKmCents','perMinuteCents','waitFreeMinutes','waitPerMinuteCents','minimumCents','cancelPercent','cancelFlatCents',
  'riderCommissionPercent','riderGstPercent','riderInsurancePercent','riderAirportPercent',
  'driverCommissionPercent','driverGstPercent','driverInsurancePercent','driverAirportPercent',
]

export function adminGateway(send) {
  return async function admin(request) {
    if (request.method!=='POST') return fail('Use POST.',405)
    if (request.headers.get('sec-fetch-site')==='cross-site') return fail('Use Roam Admin.',403)
    if (request.headers.get('content-type')?.split(';')[0].trim()!=='application/json') return fail('Expected JSON.',415)
    let body
    try {
      const text=await request.text()
      if (text.length>19000) return fail('Request is too large.',413)
      body=JSON.parse(text)
      if (text.length>5500 && body?.action!=='saveCategory') return fail('Request is too large.',413)
    } catch {return fail('Invalid request.',400)}
    if (![...Object.keys(operations),...busActions,...securityActions,'loginAdmin','resumeAdmin','logoutAdmin','adminOverview','adminLiveRides','adminAssignDriver','adminWithdrawOffer','adminDocuments','viewDocument','reviewDocument','reviewDriverReport','reviewCase','adminRefundRide','reviewPayment','reviewDriverPass','reviewPayout','adminEndOtp','adminFinish','saveRules','saveCategoryPrograms','saveCategory','reviewTopUp','reviewCashTopUp','saveTopUpAccounts','adminAccounts','adminRegisterDriver','setSuspension','adminWallet','adminCreditWallet','publishBulletin','clearBulletin'].includes(body?.action)) return fail('Invalid action.',400)
    const {action,id,decision,resolution,replyAt,otp,email,password}=body
    const handle=action!=='loginAdmin' && tabHandle(body.key)?body.key:undefined
    const tabLogin=action==='loginAdmin' && body.tabSession===true
    const loginHandle=tabLogin?'ah_'+crypto.randomUUID().replaceAll('-',''):undefined
    const site=request.headers.get('sec-fetch-site')
    if((tabLogin||handle) && site && site!=='same-origin')return fail('Use Roam Admin.',403)
    const key=handle?tabKey(request,handle):body.key
    let payload
    if (action==='loginAdmin') {
      if (typeof email!=='string'||!email.trim()||email.length>254||
          typeof password!=='string'||!password||password.length>128) return fail('Enter your admin email and password.',400)
      payload={action,email:email.trim(),password,code:body.code,...(body.busDriver===true && {busDriver:true})}
      if(tabLogin && body.rememberOwner===true)payload.adminHandle=loginHandle
    } else {
      if (typeof key!=='string'||!key.trim()||key.length>256) return fail('Sign in to Roam Admin.',401)
      payload={action,key,...(handle && {adminHandle:handle})}
      if (Object.hasOwn(bookingActions,action)) {
        if(!/^as_[a-f0-9]{64}$/.test(key))return fail('Sign in to Roam Admin.',401)
        Object.assign(payload,{id,revision:body.revision,walletTickets:true})
      }
      if (Object.hasOwn(operations,action)) for (const field of operations[action]) payload[field]=body[field]
      if (['startAdminTotp','disableAdminTotp','changeAdminPassword'].includes(action)) payload.password=password
      if (['confirmAdminTotp','disableAdminTotp','changeAdminPassword'].includes(action)) payload.code=body.code
      if (action==='changeAdminPassword') payload.newPassword=body.newPassword
      if (action==='changeBusDriverPassword') Object.assign(payload,{
        accountId:body.accountId,revision:body.revision,password,newPassword:body.newPassword,code:body.code,
      })
      if (action==='createStaff') Object.assign(payload,{password,code:body.code,name:body.name,email,role:body.role,driverId:body.driverId,newPassword:body.newPassword})
      if (action==='revokeStaff') Object.assign(payload,{password,code:body.code,id})
      if (action==='viewDocument') Object.assign(payload,{id,index:body.index})
      if (action==='reviewDocument') Object.assign(payload,{id,decision,reason:body.reason})
      if (action==='reviewDriverReport') Object.assign(payload,{id,decision,resolution})
      if (action==='reviewCase') Object.assign(payload,{id,decision,resolution,replyAt,expectedRefundCents:body.expectedRefundCents})
      if (action==='adminRefundRide') Object.assign(payload,{id,amountCents:body.amountCents,reason:body.reason})
      if (action==='adminRegisterDriver') {
        const {name,car,plate,vehicle,busOnly}=body.driver??{}
        Object.assign(payload,{email,password,gender:body.gender,cnic:body.cnic,driver:{name,car,plate,vehicle,busOnly}})
      }
      if (action==='setSuspension') {
        const {role,accountId,suspended,reason,durationMinutes,suspendedUntil,expectedChangedAt}=body
        Object.assign(payload,{role,accountId,suspended,reason,durationMinutes,suspendedUntil,expectedChangedAt})
      }
      if (action==='saveTopUpAccounts') payload.accounts=body.accounts
      if (action==='publishBulletin') Object.assign(payload,{id,audience:body.audience,message:body.message,minutes:body.minutes})
      if (action==='clearBulletin') payload.id=id
      if (action==='adminWallet' || action==='adminCreditWallet') payload.accountId=body.accountId
      if (action==='adminCreditWallet') {
        const {amountCents,expectedBalanceCents,note}=body
        Object.assign(payload,{id,amountCents,expectedBalanceCents,note})
      }
      if (action==='reviewPayment' || action==='reviewTopUp') Object.assign(payload,{id,decision})
      if (action==='reviewDriverPass') Object.assign(payload,{id,decision,feeCents:body.feeCents,percent:body.percent,verified:body.verified})
      if (action==='reviewPayout') Object.assign(payload,{id,decision,amountCents:body.amountCents,
        verified:body.verified,transferReference:body.transferReference})
      if (action==='reviewCashTopUp') Object.assign(payload,{id,decision,amountCents:body.amountCents,collector:body.collector})
      if (action==='saveBus') {
        const {id,revision,plate,capacity,standingCapacity,driverId}=body.bus??{}
        payload.bus={id,revision,plate,capacity,standingCapacity,driverId}
      }
      if (action==='saveBusTrip') {
        const {id,revision,status,name,city,plate,driverId,busId,busRevision,capacity,fareCents,departsAt,stops,segmentCents,repeat}=body.trip??{}
        if(!Array.isArray(stops) || stops.length>20)return fail('Check the bus stops.',400)
        if(segmentCents!==undefined && (!Array.isArray(segmentCents)||segmentCents.length>19))return fail('Check the segment prices.',400)
        payload.trip={id,revision,status,name,city,plate,driverId,busId,busRevision,capacity,fareCents,departsAt,
          scheduleVersion:body.trip.scheduleVersion,segmentCents,repeat:repeat===undefined?undefined:{frequency:repeat?.frequency,count:repeat?.count},
          stops:stops.map(stop=>({name:stop?.name,minutes:stop?.minutes,lat:stop?.lat,lon:stop?.lon}))}
      }
      if (action==='cancelBusTrip'||action==='advanceBusTrip') payload.expectedTicketCount=body.expectedTicketCount
      if (action==='cancelBusTrip') Object.assign(payload,{id,revision:body.revision})
      if (action==='advanceBusTrip') Object.assign(payload,{id,stopIndex:body.stopIndex,revision:body.revision,
        expectedBoardedCount:body.expectedBoardedCount})
      if (action==='adminAssignDriver') {
        const {driverId,mode,expectedVersion,expectedPlate}=body
        Object.assign(payload,{id,driverId,mode,expectedVersion,expectedPlate})
      }
      if (action==='adminWithdrawOffer')Object.assign(payload,{id,expectedVersion:body.expectedVersion})
      if (action==='adminEndOtp') payload.id=id
      if (action==='adminFinish') Object.assign(payload,{id,otp})
      if (action==='saveCategoryPrograms') Object.assign(payload,{revision:body.revision,vehicle:body.vehicle,programs:body.programs})
      if (action==='saveRules') Object.assign(payload,{revision:body.revision,rules:body.rules})
      if (action==='saveCategory') {
        const {revision,category}=body
        if (!Number.isSafeInteger(revision)||revision<0||!category||typeof category!=='object'||Array.isArray(category)) {
          return fail('Check the category details and try again.',400)
        }
        if (category.intercityEligible!==undefined&&typeof category.intercityEligible!=='boolean') {
          return fail('Choose whether to allow city-to-city rides.',400)
        }
        if (category.airportEligible!==undefined&&typeof category.airportEligible!=='boolean') {
          return fail('Choose whether to allow airport trips.',400)
        }
        payload.revision=revision
        payload.category=Object.fromEntries(categoryFields.map(field=>[field,category[field]]))
      }
    }
    try {
      const result=await send(url,{
        method:'POST',headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(22000),
        body:JSON.stringify(payload),
      })
      if (!result.headers.get('content-type')?.includes('application/json')) throw new Error()
      if (result.status>=500) throw new Error()
      if(tabLogin && result.ok) {
        const auth=await result.json()
        if(auth.requiresCode===true)return Response.json({requiresCode:true},{headers})
        if(!/^as_[a-f0-9]{64}$/.test(auth.key) || !Number.isSafeInteger(auth.expiresAt) ||
          !Number.isSafeInteger(auth.now) || auth.expiresAt<=auth.now)throw new Error()
        const cookie=tabCookie(loginHandle,auth.key,Math.ceil((auth.expiresAt-auth.now)/1000))
        return Response.json({...auth,key:loginHandle},{headers:{...headers,'Set-Cookie':cookie}})
      }
      if(handle && action==='resumeAdmin' && result.ok) {
        const auth=await result.json()
        if(!auth.persistent || auth.staffRole)return Response.json(auth,{headers})
        const seconds=Math.ceil((auth.expiresAt-auth.now)/1000)
        if(!Number.isSafeInteger(seconds)||seconds<=0)throw new Error()
        return Response.json(auth,{headers:{...headers,'Set-Cookie':tabCookie(handle,key,seconds)}})
      }
      const clear=handle && (action==='logoutAdmin' || result.status===401 ||
        (result.ok && ['changeAdminPassword','confirmAdminTotp','disableAdminTotp'].includes(action)))
      return new Response(result.body,{status:result.status,
        headers:clear?{...headers,'Set-Cookie':tabCookie(handle,'',0)}:headers})
    } catch {
      if (securityActions.includes(action)) return fail('Couldn’t confirm security settings. Check your account before retrying.',503)
      if (action==='adminLiveBuses')return fail('Couldn’t load live buses. Try again.',503)
      if (action==='adminLiveRides')return fail('Couldn’t load live rides. Try again.',503)
      if (action==='adminAssignDriver'||action==='adminWithdrawOffer')return fail('Couldn’t confirm the assignment update. Check Live rides before trying again.',503)
      if (action==='adminRegisterDriver') return fail('Couldn’t confirm registration. Refresh Accounts and check the email before trying again.',503)
      if (action==='adminWallet') return fail('Couldn’t load this wallet. Try again.',503)
      if (action==='adminCreditWallet') return fail('Couldn’t confirm the credit. Retry this same request or check Wallet top-ups before starting another.',503)
      if (action==='saveBus' || action==='deleteBus') return fail('Couldn’t confirm the bus update. Refresh Buses and check the plate before retrying.',503)
      if (action==='saveCategory') return fail('Couldn’t confirm the update. Refresh the categories before trying again.',503)
      return fail(['adminOverview','loginAdmin','resumeAdmin','logoutAdmin'].includes(action)?'Unable to reach Roam. Try again.':'Unable to verify this decision. Refresh before retrying.',503)
    }
  }
}
export const POST=adminGateway(fetch)
