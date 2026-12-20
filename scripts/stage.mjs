import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
const dependencies = {}
for (const name of ['@vercel/blob','@vercel/functions','@vercel/queue','web-push','pg']) {
  dependencies[name] = JSON.parse(await readFile('node_modules/'+name+'/package.json','utf8')).version
}
// Copy source files, never a symlink that could write the staged imports back into api/.
await cp('api', 'dist/api', {recursive:true,dereference:true})
await mkdir('dist/api/_lib',{recursive:true})
// Default new modules to server-only. Keep the public import graph explicit.
const shared=new Set(['programs','totals','help','customer','arrival','funds','rules','region','phone','pakistan-time',
  'catalog','market-kinds','landmarks','waiting','change-recipient','fare','airport','airport-centers'])
for (const file of await readdir('shared')) {
  if (!file.endsWith('.mjs')) continue
  if (shared.has(file.slice(0,-4))) {
    await cp('shared/'+file,'dist/shared/'+file)
    continue
  }
  const source=await readFile('shared/'+file,'utf8')
  const staged=source.replace(/(['"])\.\/([\w-]+)\.mjs\1/g,(path,q,name)=>
    shared.has(name) ? q+'../../shared/'+name+'.mjs'+q : path)
  await writeFile('dist/api/_lib/'+file,staged)
}
await cp('vercel.json','dist/vercel.json')
for(const name of ['dispatch','dispatch-wake']) {
  const handler=await readFile('api/'+name+'.mjs','utf8')
  await writeFile('dist/api/'+name+'.mjs',handler.replace(/\.\.\/shared\/([\w-]+)\.mjs/g,
    (path,module)=>shared.has(module) ? path : './_lib/'+module+'.mjs'))
}
await writeFile('dist/package.json',JSON.stringify({
  name: 'roam-production',
  private: true,
  type: 'module',
  dependencies,
},null,2))
