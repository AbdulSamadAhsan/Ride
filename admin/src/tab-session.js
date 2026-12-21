// This tab keeps only a random handle and its last interaction. The server
// requires a separate HttpOnly cookie and verifies access on every request.
const storageKey='roam.admin.tab.v1'
export const tabHandle=value=>typeof value==='string' && /^ah_[a-f0-9]{32}$/.test(value)
export const inactive=(last,now=Date.now())=>now<last || now-last>=20*60_000

export function clearTab() {
  try { sessionStorage.removeItem(storageKey) } catch { /* Storage unavailable. */ }
}
export function saveTab(key,last) {
  if(!tabHandle(key))return
  try { sessionStorage.setItem(storageKey,JSON.stringify({key,last})) } catch { clearTab() }
}
export function readTab() {
  try {
    const item=JSON.parse(sessionStorage.getItem(storageKey))
    if(tabHandle(item?.key)&&Number.isSafeInteger(item.last))return {key:item.key,last:item.last}
  } catch { /* A missing or unreadable handle means a fresh sign-in. */ }
}
