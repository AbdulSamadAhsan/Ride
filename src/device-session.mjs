// These handles identify a session but cannot authorize requests. The second,
// secret half stays in a host-only HttpOnly cookie. Never persist bearer keys.
export const deviceKey=role=>'roam.'+role+'.device.1'
const valid=(role,token,key)=>typeof token==='string' && /^[a-f0-9]{64}$/.test(token)
  && typeof key==='string' && (role==='merchant'?/^ms_[a-f0-9]{64}$/:role==='driver'?/^ds_[a-f0-9]{64}$/:/^rs_[a-f0-9]{64}$/).test(key)

export function deviceSession(role) {
  try {
    const value=JSON.parse(localStorage.getItem(deviceKey(role)) || 'null')
    if (value && valid(role,value.token,value.key)) return {token:value.token,key:value.key}
  } catch { /* Guest use does not need persistent storage. */ }
}

export function rememberDevice(role,{token,key,persistent}) {
  if (persistent!==true || !valid(role,token,key)) throw new Error('Invalid device session.')
  localStorage.setItem(deviceKey(role),JSON.stringify({token,key}))
}

export function forgetDevice(role,key) {
  if (key && deviceSession(role)?.key===key) localStorage.removeItem(deviceKey(role))
}
