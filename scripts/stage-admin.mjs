import { cp, writeFile } from 'node:fs/promises'
await cp('admin/api','admin/dist/api',{recursive:true})
await cp('admin/vercel.json','admin/dist/vercel.json')
await cp('public/roam.svg','admin/dist/roam.svg')
await writeFile('admin/dist/package.json',JSON.stringify({name:'roam-fleet-admin',private:true,type:'module'}))
