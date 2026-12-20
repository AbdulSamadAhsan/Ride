import { dispatchQueue } from '../shared/dispatch-wake.mjs'
import { makeDispatchWorker, productionDispatch } from './dispatch.mjs'

const wake=productionDispatch(process.env,undefined,makeDispatchWorker)

// This handler is a private Vercel Queue consumer. It exposes no additional
// actions on the public dispatch API. A failure here retries the wake.
export const POST=dispatchQueue.handleCallback(async message=>{
  if(process.env.VERCEL_ENV!=='production'||message?.version!==1)return
  const result=await wake()
  if(result instanceof Response && !result.ok)throw new Error('Dispatch storage unavailable')
})
