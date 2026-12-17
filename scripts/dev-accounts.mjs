import {randomBytes} from 'node:crypto'
import {makeAccounts,memoryAccounts,passwordRecord} from '../shared/accounts.mjs'

// Loaded only by Vite dev/preview. Each server has an isolated set of users.
export async function localAuth() {
  const adminPassword=await passwordRecord(process.env.ROAM_LOCAL_ADMIN_PASSWORD || 'local-demo-only')
  return {
    accounts:makeAccounts({storage:memoryAccounts(),adminEmail:process.env.ROAM_LOCAL_ADMIN_EMAIL||'admin@example.test',adminPassword}),
    sourceSalt:randomBytes(32).toString('hex'),
  }
}
