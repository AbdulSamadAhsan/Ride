import assert from 'node:assert/strict'
import {after,before,test} from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'
import {earningsFor} from '../shared/fare.mjs'
import {driverFunds} from '../shared/funds.mjs'

let server,PeriodStatement,EarningsSummary,PaymentPlan,RiderFare,chooseLanguage
before(async()=>{
  server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true},logLevel:'silent'})
  PeriodStatement=(await server.ssrLoadModule('/src/DriverFunds.jsx')).PeriodStatement
  EarningsSummary=(await server.ssrLoadModule('/src/Earnings.jsx')).EarningsSummary
  PaymentPlan=(await server.ssrLoadModule('/src/Wallet.jsx')).PaymentPlan
  RiderFare=(await server.ssrLoadModule('/src/Receipts.jsx')).RiderFare
  chooseLanguage=(await server.ssrLoadModule('/src/language.mjs')).chooseLanguage
})
after(async()=>{await server?.close()})
const render=(view,props)=>renderToStaticMarkup(createElement(view,props)).replace(/<[^>]*>/g,' ').replace(/\s+/g,' ')

test('driver statements and cash ride history itemize both waits and label tips independently of payment method',()=>{
  const paidAt=Date.UTC(2026,11,14,12)
  const fare={method:'cash',paidAt,subtotalCents:29450,waitingCents:1000,returnWaitCents:2400,
    bookingTipCents:10000,driverTipCents:7500,totalCents:50213}
  const base=earningsFor(0,fare.subtotalCents)
  const earnings={...base,tipCents:fare.driverTipCents,waitingCents:fare.waitingCents,
    returnWaitCents:fare.returnWaitCents,netCents:base.netCents+1000+2400+7500}
  const rides=[{status:'completed',fare,earnings}]
  const {weeks,months}=driverFunds(rides,[],paidAt)
  for(const text of [render(PeriodStatement,{periods:weeks,weekly:true}),
    render(PeriodStatement,{periods:months}),render(EarningsSummary,{rides})]) {
    assert.match(text,/Pickup waiting \+Rs 10\.00/)
    assert.match(text,/Return wait \+Rs 24\.00/)
    assert.match(text,/Tips \+Rs 75\.00/)
    assert.doesNotMatch(text,/Wallet tips/i)
    assert.match(text,/Rs 296\.24/)
  }
})

test('parcel checkout and outstanding receipt direct change to the recipient, including partial wallet payments',()=>{
  const checkout=(parcel,balance,held)=>render(PaymentPlan,{parcel,total:30000,plan:{
    ready:true,balance,split:{count:0},choice:{useWallet:held===30000,expectedWalletCents:held},
  }})
  const receipt=(walletPaidCents,paidAt)=>render(RiderFare,{ride:{service:{type:'parcel'}},
    fare:{totalCents:30000,baseCents:10000,timeCents:5000,distanceCents:15000,km:6,minutes:12,
      walletPaidCents,paidAt,method:paidAt?'cash':undefined}})
  for(const text of [checkout(true,0,0),checkout(true,40000,0),receipt(0)]) {
    assert.match(text,/recipient to pay Rs 300\.00 in cash or by transfer/)
    assert.match(text,/change directly to the recipient/)
    assert.doesNotMatch(text,/credit cash change to your wallet/)
  }
  for(const text of [checkout(true,5000,5000),receipt(5000)]) {
    assert.match(text,/recipient to pay Rs 250\.00 in cash on delivery/)
    assert.doesNotMatch(text,/or by transfer/)
  }
  assert.doesNotMatch(checkout(true,40000,30000),/recipient to pay/)
  assert.doesNotMatch(receipt(5000,Date.now()),/recipient to pay/)
  assert.match(checkout(false,0,0),/credit cash change to your wallet/)
  try {
    chooseLanguage('ur')
    assert.match(checkout(true,0,0),/پارسل وصول کرنے والا/)
    assert.match(receipt(5000),/بقایا رقم اسی کو واپس/)
  } finally {chooseLanguage('en')}
})
