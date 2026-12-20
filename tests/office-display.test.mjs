import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'

test('Fleet office distinguishes applied reward deductions from submitted bank and cash payments',async t=>{
  const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true},logLevel:'silent'})
  t.after(()=>server.close())
  const {ReviewDialog}=await server.ssrLoadModule('/src/Office.jsx')
  const render=(method,status,reference)=>{
    const entry={method,status,reference,amountCents:12500,plate:'ABC-123',createdAt:1700000000000}
    if(status==='confirmed')entry.reviewedAt=entry.createdAt
    return renderToStaticMarkup(createElement(ReviewDialog,{entry}))
  }
  const reward=render('reward','confirmed','RW-123')
  assert.match(reward,/Reward wallet/)
  assert.match(reward,/Applied/)
  assert.match(reward,/RW-123/)
  assert.doesNotMatch(reward,/Bank transfer|Submitted|<form/)
  const bank=render('transfer','pending','TR-123')
  assert.match(bank,/Bank transfer/)
  assert.match(bank,/Submitted/)
  assert.match(bank,/bank statement/)
  const cash=render('cash','confirmed','C-123')
  assert.match(cash,/Cash/)
  assert.match(cash,/Confirmed/)
  assert.doesNotMatch(cash,/Reward wallet|Applied/)
})
