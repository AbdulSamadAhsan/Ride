// Only opaque handles are kept in web storage. The gateway also requires
// an HttpOnly cookie and dispatch verifies the owner or staff role.
const storageKey='roam.admin.tab.v1'
export const ownerKey='roam.admin.owner.v1'
export const tabHandle=value=>typeof value==='string' && /^ah_[a-f0-9]{32}$/.test(value)
export const inactive=(last,now=Date.now())=>now<last || now-last>=20*60_000

export function clearTab(key) {
  try { sessionStorage.removeItem(storageKey) } catch { /* Storage unavailable. */ }
  try {
    if(key && localStorage.getItem(ownerKey)===key)localStorage.removeItem(ownerKey)
  } catch { /* Storage unavailable. */ }
}
export function saveTab(key,last,persistent=false) {
  if(!tabHandle(key))return
  if(persistent) {
    try {
      localStorage.setItem(ownerKey,key)
      sessionStorage.removeItem(storageKey)
      return
    } catch { /* Private contexts may only support tab storage. */ }
  }
  try { sessionStorage.setItem(storageKey,JSON.stringify({key,last,...(persistent&&{persistent})})) }
  catch { clearTab() }
}
export function readTab() {
  try {
    const item=JSON.parse(sessionStorage.getItem(storageKey))
    if(tabHandle(item?.key)&&Number.isSafeInteger(item.last))return {key:item.key,last:item.last,
      ...(item.persistent===true && {persistent:true})}
  } catch { /* Check for a remembered owner below. */ }
  try {
    // A dedicated driver link must not open the fleet owner's dashboard.
    if(globalThis.location?.hash==='#bus-driver')return
    const key=localStorage.getItem(ownerKey)
    if(tabHandle(key))return {key,persistent:true}
  } catch { /* Sign in again if browser storage is unavailable. */ }
}
