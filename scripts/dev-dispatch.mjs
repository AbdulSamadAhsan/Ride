import {localAuth} from './dev-accounts.mjs'
import {makeSupport} from '../api/support.mjs'
import {makeDispatch} from '../api/dispatch.mjs'
import {pushService} from '../shared/call-push.mjs'

// Local Vite only. This separate queue never connects to Vercel storage.
async function mount(server) {
  let data = []
  let office
  let catalog
  let version = 0
  const handle = makeDispatch({
    push:pushService(),
    ...await localAuth(),
    reviewEnv:{},
    async read() {return structuredClone({rides:data,version,office,catalog})},
    async write(rides, expected, snapshot) {
      if (version !== expected) return false
      data = rides
      office = snapshot.office
      catalog = snapshot.catalog
      version++
      return true
    },
  })
  mountHandler(server,'/api/dispatch',handle)
  mountHandler(server,'/api/support',makeSupport({env:{}}))
}

function mountHandler(server,path,handle) {
  server.middlewares.use(path, async (req,res) => {
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const headers=new Headers()
      for (const name of ['content-type','cookie','origin','sec-fetch-site']) {
        if (req.headers[name]) headers.set(name,req.headers[name])
      }
      const reply = await handle(new Request('http://'+(req.headers.host||'localhost')+path,{
        method:req.method,
        headers,
        body:req.method === 'POST' ? Buffer.concat(chunks) : undefined,
      }))
      res.writeHead(reply.status,Object.fromEntries(reply.headers))
      res.end(await reply.text())
    } catch {
      res.writeHead(500)
      res.end()
    }
  })
}
export default {name:'dev-dispatch',configureServer:mount,configurePreviewServer:mount}
