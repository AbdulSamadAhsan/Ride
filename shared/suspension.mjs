// Expiry is evaluated at the point of authorization. A timer, background job
// or successful admin refresh is never required to unblock an account.
const maxTime=Date.UTC(9999,11,31,18,59,59,999)
const deadline=value=>Number.isSafeInteger(value) && value>0 && value<=maxTime

export function isSuspended(user,now) {
  return !!user?.suspended && (!deadline(user.suspendedUntil) || user.suspendedUntil>now)
}

export function accessStatus(user,now) {
  const suspended=isSuspended(user,now)
  const timed=user.suspended && deadline(user.suspendedUntil)
  const automatic=timed && !suspended
  return {
    suspended,reason:suspended ? user.suspensionReason : undefined,
    changedAt:automatic ? user.suspendedUntil : user.suspensionChangedAt,
    ...(timed && suspended && {suspendedUntil:user.suspendedUntil}),
    ...(automatic && {autoRestored:true}),
  }
}

// Undefined retains the existing indefinite option. Invalid or conflicting
// fields must never turn a temporary restriction into a permanent one.
export function suspensionDeadline({suspended,durationMinutes,suspendedUntil},now) {
  if(durationMinutes===undefined && suspendedUntil===undefined)return undefined
  if(!suspended)return null
  if(durationMinutes!==undefined) {
    if(suspendedUntil!==undefined || !Number.isSafeInteger(durationMinutes) || durationMinutes<1)return null
    suspendedUntil=now+durationMinutes*60000
  }
  return deadline(suspendedUntil) && suspendedUntil>now ? suspendedUntil : null
}
