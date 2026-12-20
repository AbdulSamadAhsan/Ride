import {createHmac,createCipheriv,createDecipheriv,randomBytes,timingSafeEqual} from 'node:crypto'

// Session keys never encode privileges. Resolve the current member and
// their exact permissions in the private accounts record on every request.
export const staffActions={
  busDriver:['driverBusTrips','busLocation','startBusTrip','boardBus','nextBusStop','sellBusSeats','cancelBusBooking'],
  verification:['adminDocuments','viewDocument','reviewDocument'],
  support:['staffQueue','reviewDriverReport'],
  finance:['staffQueue','reviewPayment','reviewTopUp','reviewCashTopUp'],
}
export function staffDirectory(security) {
  return (security.staff??[]).map(({id,name,email,role,createdAt})=>({id,name,email,role,createdAt}))
}
export const securityActions=['adminTeam','createStaff','revokeStaff','adminSecurity','startAdminTotp','confirmAdminTotp','disableAdminTotp','changeAdminPassword','changeBusDriverPassword']
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const period=30_000

// Each new seed is 160 bits, so its base32 representation needs no padding.
function manualKey(seed) {
  let buffer=0,bits=0,result=''
  for(const byte of seed) {
    buffer=(buffer<<8)|byte
    bits+=8
    while(bits>=5) {
      bits-=5
      result+=alphabet[(buffer>>>bits)&31]
    }
  }
  return result
}

// RFC 6238 with the interoperable six-digit SHA-1 profile. Only a newer
// counter can be spent, including in concurrent logins on separate servers.
function counterFor(seed,code,time,last) {
  if(typeof code!=='string'||!/^\d{6}$/.test(code)) return
  const current=Math.floor(time/period)
  let match
  for(const step of [current-1,current,current+1]) {
    if(step<0)continue
    const counter=Buffer.alloc(8)
    counter.writeBigUInt64BE(BigInt(step))
    const mac=createHmac('sha1',seed).update(counter).digest()
    const value=(mac.readUInt32BE(mac.at(-1)&15)&0x7fffffff)%1_000_000
    const expected=Buffer.from(String(value).padStart(6,'0'))
    if(timingSafeEqual(Buffer.from(code),expected) && step>last) match=step
  }
  return match
}

export function adminAuthenticator(verifier,adminId) {
  // The bootstrap verifier is a server-side secret kept outside account
  // storage. In-app password changes use a separate scrypt record.
  const key=createHmac('sha256',verifier).update('roam:admin:authenticator:v1:'+adminId).digest()
  function seal(seed) {
    const iv=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',key,iv)
    const data=Buffer.concat([cipher.update(seed),cipher.final()])
    return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64')
  }
  function check(record,code,time) {
    const data=Buffer.from(record.sealed,'base64')
    const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12))
    decipher.setAuthTag(data.subarray(12,28))
    const seed=Buffer.concat([decipher.update(data.subarray(28)),decipher.final()])
    const step=counterFor(seed,code,time,record.last)
    if(step===undefined)return false
    record.last=step
    return true
  }
  function start(sessionHash,time) {
    const seed=randomBytes(20)
    const pending={sealed:seal(seed),last:-1,sessionHash,expiresAt:time+10*60_000}
    return {pending,secret:manualKey(seed)}
  }
  return {check,start}
}
