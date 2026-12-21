import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import {localAuth} from '../scripts/dev-accounts.mjs'
import { makeDispatch } from '../api/dispatch.mjs'
import { adminGateway } from './api/admin.mjs'

// Development and preview requests always use an isolated in-memory office.
async function localOffice(server) {
  let catalog, office, version=0
  const local=makeDispatch({
    ...await localAuth(),
    read:async()=>structuredClone({rides:[],archives:[],version,catalog,office}),
    write:async(_,expected,snapshot)=>{
      if (version!==expected) return false
      catalog=snapshot.catalog
      office=snapshot.office
      version++
      return true
    },
  })
  const handle=adminGateway((_,init)=>local(new Request('http://localhost/api/dispatch',init)))
  server.middlewares.use('/api/admin',async(req,res)=>{
    const chunks=[]
    for await(const chunk of req) chunks.push(chunk)
    const reply=await handle(new Request('http://localhost/api/admin',{
      method:req.method,headers:{'content-type':req.headers['content-type']??'',
        cookie:req.headers.cookie??'','sec-fetch-site':req.headers['sec-fetch-site']??''},
      body:req.method==='POST'?Buffer.concat(chunks):undefined,
    }))
    res.writeHead(reply.status,Object.fromEntries(reply.headers))
    res.end(await reply.text())
  })
}
export default defineConfig({
  publicDir:false,
  plugins:[react(),{name:'local-office',configureServer:localOffice,configurePreviewServer:localOffice}],
  build:{rolldownOptions:{output:{codeSplitting:{groups:[{name:'react',test:/node_modules\/(react|react-dom|scheduler)\//}]}}}},
})
