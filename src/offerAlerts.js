const seenKey = 'roam.driver.seenOffers.1'

// Reassignment and a missed 30-second offer are separate events. Keep their
// order so a stale response or a refresh cannot ring again for the old offer.
export class OfferAlerts {
  seen = new Map()

  constructor() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(seenKey) || '[]')
      if (Array.isArray(saved)) for (const entry of saved) {
        if (!Array.isArray(entry)) continue
        const [id,deadline,round=0,offerRound=0] = entry
        if (typeof id==='string' && Number.isFinite(deadline) &&
            [round,offerRound].every(n=>Number.isSafeInteger(n) && n>=0))
          this.seen.set(id,{deadline,round,offerRound})
      }
    } catch { /* In-memory tracking also works with private storage disabled. */ }
  }

  shouldRing(online, offers, quiet, now=Date.now()) {
    let changed = false
    for (const [id,{deadline}] of this.seen) {
      if (!online || deadline<=now) {
        this.seen.delete(id)
        changed = true
      }
    }
    let fresh = false
    // Consume all the IDs even while muted, but sound only once per batch.
    if (online) for (const offer of offers) {
      const deadline=offer.alertUntil ?? offer.acceptBy ?? offer.expiresAt
      if (offer.status!=='searching' || !(deadline>now)) continue
      const round=offer.matchRound ?? 0
      const offerRound=offer.offerRound ?? 0
      const seen=this.seen.get(offer.id)
      if (seen && (round<seen.round || (round===seen.round && offerRound<=seen.offerRound))) continue
      this.seen.set(offer.id,{deadline,round,offerRound})
      fresh = true
    }
    if (fresh || changed) {
      try {
        if (this.seen.size) {
          const entries=Array.from(this.seen,([id,{deadline,round,offerRound}])=>
            offerRound ? [id,deadline,round,offerRound] : round ? [id,deadline,round] : [id,deadline])
          sessionStorage.setItem(seenKey,JSON.stringify(entries))
        } else sessionStorage.removeItem(seenKey)
      } catch { /* Storage is optional. */ }
    }
    return fresh && !quiet
  }
}
