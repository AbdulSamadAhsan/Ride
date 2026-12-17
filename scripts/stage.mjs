import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
const dependencies = {}
for (const name of ['@vercel/blob','@vercel/functions','web-push','pg']) {
  dependencies[name] = JSON.parse(await readFile('node_modules/'+name+'/package.json','utf8')).version
}
// Copy source files, never a symlink that could write the staged imports back into api/.
await cp('api', 'dist/api', {recursive:true,dereference:true})
await mkdir('dist/api/_lib',{recursive:true})
await cp('shared/totals.mjs', 'dist/shared/totals.mjs')
await cp('shared/help.mjs', 'dist/shared/help.mjs')
await cp('shared/customer.mjs', 'dist/shared/customer.mjs')
await cp('shared/arrival.mjs', 'dist/shared/arrival.mjs')
await cp('shared/funds.mjs', 'dist/shared/funds.mjs')
for (const name of ['region','phone','pakistan-time','catalog','waiting','change-recipient']) {
  await cp('shared/'+name+'.mjs','dist/shared/'+name+'.mjs')
}
// Server-only office and case review helpers must not be served as static files.
for (const name of ['top-ups','case-review','office','admin','call-push','accounts','postgres']) {
  const file = await readFile('shared/'+name+'.mjs','utf8')
  const staged=file.replace(/from '\.\/(phone|funds|totals|customer|catalog|change-recipient)\.mjs'/g,"from '../../shared/$1.mjs'")
  await writeFile('dist/api/_lib/'+name+'.mjs',staged)
}
await cp('shared/fare.mjs', 'dist/shared/fare.mjs')
await cp('shared/airport.mjs', 'dist/shared/airport.mjs')
await cp('shared/airport-centers.mjs', 'dist/shared/airport-centers.mjs')
await cp('shared/store.mjs', 'dist/api/_lib/store.mjs')
const handler = (await readFile('api/dispatch.mjs','utf8')).replace('../shared/postgres.mjs','./_lib/postgres.mjs')
await writeFile('dist/api/dispatch.mjs',handler.replace('../shared/top-ups.mjs','./_lib/top-ups.mjs').replace('../shared/accounts.mjs','./_lib/accounts.mjs').replace('../shared/store.mjs','./_lib/store.mjs').replace('../shared/office.mjs','./_lib/office.mjs').replace('../shared/call-push.mjs','./_lib/call-push.mjs'))
await writeFile('dist/package.json',JSON.stringify({
  name: 'roam-production',
  private: true,
  type: 'module',
  dependencies,
},null,2))
