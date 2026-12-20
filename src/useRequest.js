import {isRoundTrip,roundTripRoute} from '../shared/round-trip.mjs'
import {riderSession} from './rider-scope.mjs'
import { useCallback, useEffect, useRef, useState } from 'react'
import { canCancelRide } from '../shared/customer.mjs'
import { activeKey, activeRide, dispatch, DispatchError, historyToken, newToken, readToken, updateCall } from './dispatch.js'
import { installCatalog, samePlan } from './rides.js'

function message(error) {
  return error instanceof DispatchError ? error.message : 'Allow browser storage to keep track of your ride.'
}

export function useRequest(showingReceipt,catalogRevision) {
  const [token, setToken] = useState(readToken)
  const [ride, setRide] = useState()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [walletVersion,refreshWallet] = useState(0)
  const [reconnect, setReconnect] = useState(0)
  const [chatOpen, setChatOpen] = useState(false)
  const version = useRef(0)
  const active = !!token && (!ride || activeRide(ride))
  const callDelay = ride?.call ? ride.call.answered ? 3000 : 1300 : 0
  const awaitingPayment = !!(token && ride?.fare && !ride.fare.paidAt && showingReceipt)
  const retry = () => setReconnect(n => n + 1)

  const account=riderSession()
  const restoreActive=useCallback(next=>{
    if(!account || riderSession()?.id!==account.id || !/^[a-f0-9]{64}$/.test(next) || readToken())return
    try {localStorage.setItem(activeKey,next)} catch {return}
    ++version.current
    setRide(undefined)
    setToken(next)
    setError('')
  },[account])

  // A scheduled ride may start matching while the rider is away. The
  // server supplies the next wake time so there's no idle polling loop.
  useEffect(()=>{
    if(!account || active || busy)return
    let stopped=false,loading=false,timer
    async function check() {
      if(stopped || loading || document.hidden || readToken())return
      loading=true
      clearTimeout(timer)
      try {
        const result=await dispatch({action:'repeatBookings',token:account.id})
        if(stopped)return
        if(result.activeToken)restoreActive(result.activeToken)
        else if(result.checkInMs)timer=setTimeout(check,Math.min(result.checkInMs,86400000))
      } catch {
        if(!stopped)timer=setTimeout(check,60000)
      } finally {loading=false}
    }
    check()
    document.addEventListener('visibilitychange',check)
    window.addEventListener('online',check)
    return ()=>{
      stopped=true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange',check)
      window.removeEventListener('online',check)
    }
  },[account,active,busy,restoreActive])

  function forget(key, closed) {
    if (closed) {
      try { historyToken() } catch { /* Current ride is still available in memory. */ }
    }
    if (readToken() === key) localStorage.removeItem(activeKey)
    // Pending payment can refresh in this tab without blocking the next booking.
    setToken(closed?.fare && !closed.fare.paidAt ? key : '')
  }

  useEffect(() => {
    const onStorage = (e) => {
      if (e.key !== activeKey || !e.newValue) return
      ++version.current
      setRide(undefined)
      setToken(e.newValue)
      setError('')
    }
    window.addEventListener('storage',onStorage)
    return () => window.removeEventListener('storage',onStorage)
  }, [])

  useEffect(() => {
    if ((!active && !awaitingPayment) || busy) return
    let fetching = false
    let stopped = false
    const waitForCreationUntil = Date.now() + 12000
    const sync = async (event) => {
      if (fetching || stopped || (document.hidden && !active && event?.type !== 'roam-call-wake')) return
      fetching = true
      const seq = version.current
      try {
        const started=performance.now()
        const {ride,now} = await dispatch({action:'status',token,includeScore:true})
        if (stopped || version.current !== seq) return
        if (ride.driverPosition) ride.positionClock=started-(ride.serverNow-ride.driverPosition.at)
        setRide(ride.searchStartedAt!=null && Number.isFinite(now)
          ? {...ride,searchClock:performance.now()-(now-ride.searchStartedAt)} : ride)
        setError('')
        if (!activeRide(ride)) forget(token,ride)
      } catch (err) {
        if (stopped || version.current !== seq) return
        if (awaitingPayment) {
          setError('Couldn’t refresh payment. Check your receipt in My rides.')
          return
        }
        // A second tab may see the recovery token while the first POST is still pending.
        if (!ride && err instanceof DispatchError && err.status === 404 && Date.now() < waitForCreationUntil) return
        if (err instanceof DispatchError && [401,404].includes(err.status)) {
          forget(token)
          setRide(undefined)
        }
        setError(message(err))
      } finally {fetching = false}
    }
    const delay = callDelay || (chatOpen ? 2400 : ride?.status === 'searching' || awaitingPayment ? 3500 : 4500)
    let timer = window.setInterval(sync,delay)
    const slow = awaitingPayment ? window.setTimeout(()=>{
      clearInterval(timer)
      timer = window.setInterval(sync,60000)
    }, 5 * 60000) : undefined
    if (!ride || reconnect || awaitingPayment || chatOpen || callDelay || (ride.driver && ride.pinRequired && !ride.startPin)) sync()
    document.addEventListener('visibilitychange',sync)
    window.addEventListener('roam-call-wake',sync)
    window.addEventListener('online',sync)
    return () => {
      stopped = true
      window.clearTimeout(slow)
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange',sync)
      window.removeEventListener('roam-call-wake',sync)
      window.removeEventListener('online',sync)
    }
  },[active,awaitingPayment,token,busy,ride?.status,ride?.plan.when,reconnect,chatOpen,callDelay])

  function onDriverUpdate(updated) {
    if (!ride || ride.id !== updated.id || !token) return
    // Fetch the rider-only wallet release before closing this rider session.
    if (updated.status === 'cancelled' || updated.status === 'expired' || updated.matchRound!==ride.matchRound) {
      ++version.current
      retry()
      return
    }
    ++version.current
    // Switching roles in one tab gets immediate status updates. Keep the two
    // roles' private fields separate, including ratings submitted before payment.
    const {earnings:_,call:_driverCall,riderRating:_riderRating,...publicRide} = updated
    if(updated.meter?.proposal) {
      const {netCents,...proposal}=updated.meter.proposal
      publicRide.meter={...updated.meter,proposal}
    }
    if(updated.routeChange) {
      const {netCents,...proposal}=updated.routeChange
      publicRide.routeChange=proposal
    }
    setRide(current=>current?.id===updated.id ? {
      ...publicRide,repeat:current.repeat,call:activeRide(updated) ? current.call : undefined,rating:current.rating,startPin:updated.pinRequired ? current.startPin : undefined,
      // A collection in driver mode can still carry the score at assignment.
      ...(current.status==='completed' && {driverScore:current.driverScore}),
      ...(activeRide(updated) && {shareVersion:current.shareVersion,tripShare:current.tripShare}),
      quotePriorPenaltyCents:activeRide(updated) ? current.quotePriorPenaltyCents : undefined,
      ...(updated.fare && current.quotePriorPenaltyCents && {fare:{...updated.fare,priorPenaltyCents:current.quotePriorPenaltyCents}}),
    } : current)
    setError('')
    if (!activeRide(updated)) forget(token,updated)
  }

  function onRated(updated,driverScore) {
    if (ride?.id !== updated.id) return
    ++version.current
    // History and the end screen can both show the same paid receipt.
    setRide(current=>current?.id===updated.id ? {...current,rating:updated.rating,driverScore:driverScore??current.driverScore,
      ...(updated.fare?.tipCents && {fare:updated.fare}),
      ...(updated.cashTopUp && {cashTopUp:updated.cashTopUp})} : current)
  }

  async function share(phone) {
    if (!ride || !token) throw new Error('This ride has ended.')
    const {phones} = await dispatch({action:'contactRider',token,id:ride.id,phone,matchRound:ride.matchRound})
    if (token !== readToken()) return
    ++version.current
    setRide(current=>current?.id===ride.id && current.matchRound===ride.matchRound && activeRide(current) ? {...current,phones} : current)
  }

  async function shareTrip(change) {
    if (!ride || !active || !token || readToken() !== token) throw new Error('Reopen the active ride to manage sharing.')
    try {
      const result = await dispatch({action:'shareTrip',token,id:ride.id,version:ride.shareVersion ?? 0,...change})
      if (token !== readToken()) return
      // A position upload finishing after Stop must never restore the link.
      if (change.op !== 'position') ++version.current
      setRide(current=>current?.id===ride.id && activeRide(current) && (current.shareVersion ?? 0) <= result.shareVersion
        ? {...current,shareVersion:result.shareVersion,tripShare:result.tripShare} : current)
    } catch (error) {
      if (token === readToken()) retry()
      throw error
    }
  }

  async function signal(info) {
    if (!ride || !token) throw new Error('This ride has ended.')
    const {call} = await dispatch({action:'callRider',token,id:ride.id,matchRound:ride.matchRound,...info})
    if (token !== readToken()) return
    ++version.current
    setRide(current=>current?.matchRound===ride.matchRound ? updateCall(current,ride.id,info,call) : current)
  }

  async function send(text, messageId) {
    if (!token || !ride?.driver || !activeRide(ride)) throw new Error('Chat is closed for this ride.')
    const {ride:updated} = await dispatch({action:'messageRider',token,id:ride.id,text,messageId,matchRound:ride.matchRound})
    // Ignore stale polls and never replace a newer ride status with a message response.
    if (token !== readToken()) return
    ++version.current
    setRide(current=>current?.id===updated.id && current.matchRound===updated.matchRound && activeRide(current)
      ? {...current,messages:updated.messages} : current)
  }

  async function confirm(plan, riderName, {pickupNote, requirePin}, payment, guest) {
    if (busy) return 'failed'
    const existing = readToken()
    if (existing) {
      // Another tab may have booked between review and confirmation.
      // Recover that request without discarding the route on this screen.
      setToken(existing)
      setRide(undefined)
      return 'existing'
    }
    ++version.current
    setBusy(true)
    setError('')
    const next = newToken()
    try {
      // The same secret can recover the request if the create response is lost.
      const profile = historyToken()
      localStorage.setItem(activeKey,next)
      const result = await dispatch({action:'create',catalogRevision,token:next,plan,riderName,guest,historyToken:profile,...payment,
        pickupNote:pickupNote || undefined,requirePin:requirePin || undefined})
      setRide(result.ride)
      setToken(next)
      const reviewed=isRoundTrip(payment.service) ? roundTripRoute(plan) : plan
      return samePlan(result.ride.plan,reviewed) && payment.service?.returnAt===result.ride.service?.returnAt ? 'booked' : 'existing'
    } catch (err) {
      setError(message(err))
      if (err instanceof DispatchError && err.catalog) installCatalog(err.catalog)
      if (err instanceof DispatchError && err.activeToken && readToken()===next) {
        // The same account booked on another device before this confirmation.
        localStorage.setItem(activeKey,err.activeToken)
        setRide(undefined)
        setToken(err.activeToken)
        return 'existing'
      }
      if (err instanceof DispatchError && !err.status) {
        setToken(next)
        setRide(undefined)
        return 'recovering'
      }
      if (err instanceof DispatchError && err.status === 409) refreshWallet(n=>n+1)
      forget(next)
      return 'failed'
    } finally {setBusy(false)}
  }

  async function cancelQuote() {
    if (!token || !ride) throw new Error('This request has ended.')
    return dispatch({action:'cancelQuote',token})
  }

  async function cancel(quote) {
    if (!token || busy || !ride || !canCancelRide(ride.status)) return
    ++version.current
    setBusy(true)
    try {
      const {ride} = await dispatch({action:'cancel',token,
        expectedChargeCents:quote.cancellation.chargeCents,
        expectedWalletPaidCents:quote.cancellation.walletPaidCents})
      setRide(ride)
      setError('')
      if (!activeRide(ride)) forget(token,ride)
    } catch (err) {
      if (err instanceof DispatchError && err.status === 409) retry()
      return message(err)
    } finally {setBusy(false)}
  }

  return {active,ride,token,restoreActive,error,busy,walletVersion,confirm,cancelQuote,cancel,retry,signal,share,shareTrip,send,setChatOpen,onDriverUpdate,onRated,clearError:()=>setError('')}
}
