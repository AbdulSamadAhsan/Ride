import {dispatch} from './dispatch.js'

// Browser tabs mirror confirmed availability. Visibility, connectivity and
// component cleanup never send an offline decision on the driver's behalf.
export const offlineKey=(token)=>'roam.driver.offline.1.'+token
export function isOffline(token) {
  try {return localStorage.getItem(offlineKey(token))==='1'} catch {return false}
}
export function rememberAvailability(token,offline) {
  try {
    if (offline) localStorage.setItem(offlineKey(token),'1')
    else localStorage.removeItem(offlineKey(token))
  } catch { /* Keep the choice in this tab when storage is disabled. */ }
}

export async function setDriverAvailability({token,key,driver},online) {
  const response=await dispatch({action:'setDriverAvailability',token,key,online,expectedPlate:driver.plate})
  if(response.online!==online)throw new Error('Couldn’t confirm availability. Refresh your dashboard.')
  rememberAvailability(token,!online)
}
