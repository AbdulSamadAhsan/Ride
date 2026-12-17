// Run from the project root. The private handoff goes outside the source
// tree. Only the server-side verifier is printed for deployment.
import {randomInt} from 'node:crypto'
import {realpath,writeFile} from 'node:fs/promises'
import {basename,dirname,join,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {passwordRecord} from '../shared/accounts.mjs'

const [email,output,length='32']=process.argv.slice(2)
const size=Number(length)
if (!Number.isInteger(size) || size<6 || size>128) throw new Error('Choose a length of 6 to 128 characters.')
if (!email || !/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) || !output) {
  throw new Error('Provide the sign-in email and a new private file path outside the project.')
}
const location=join(await realpath(dirname(resolve(output))),basename(output))
const root=await realpath(fileURLToPath(new URL('../',import.meta.url)))
if (location.startsWith(root+sep)) throw new Error('Save credentials outside the project.')
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*+_-'
let password
do {
  password=Array.from({length:size},()=>alphabet[randomInt(alphabet.length)]).join('')
} while (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password) || !/[^\w]|_/.test(password))
const verifier=await passwordRecord(password)
const file=[
  'Roam Pakistan · Administrator sign-in',
  'https://roam-fleet-admin.vercel.app/', '',
  'Email',email,'','Password',password,'',
  'This email is a sign-in ID only. It has no mailbox.',
  'Store the login in a password manager. Keep this file private.',
  'Use Sign out to end each session on a shared device.', '',
].join('\n')
await writeFile(location,file,{mode:0o600,flag:'wx'})
console.log(verifier)
